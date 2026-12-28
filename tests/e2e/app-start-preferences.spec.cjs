// A failed GET /v1/preferences or GET /v1/security/pin/status at app start must
// not read as "no lock" or "new user". Both are mocked (ADR 0001). Synthetic
// fixtures only.

const { test, expect } = require('@playwright/test')
const { mockBootstrap, gate } = require('./helpers/mock-bootstrap.cjs')

const PREFS_BANNER = "Couldn't load your preferences. Refresh to try again."
const PIN_ERROR = "Couldn't check your PIN."
const MINUTE = 60 * 1000

const SAVED = {
  first_run_tour_complete: true,
  onboarding_complete: true,
  pin_setup_dismissed: true,
  lock_on_launch: false,
  idle_lock_enabled: false,
  idle_timeout: 15,
  web_search: false,
  deviation_enabled: false,
  vision_enabled: true,
}

const app = (page) => page.locator('.app-layout')
const lock = (page) => page.getByText('Ember is locked', { exact: true })
const onboarding = (page) => page.locator('[class^="onboarding"]').first()
const pinSetup = (page) => page.locator('.pin-setup-overlay')
const featureIcons = (page) => page.locator('.app-feature-icon')
const tour = (page) => page.locator('.ember-tour-step')
const banner = (page) => page.getByText(PREFS_BANNER, { exact: true })
const pinError = (page) => page.getByText(PIN_ERROR, { exact: true })
const tryAgain = (page) => page.getByRole('button', { name: 'Try again' })
const hold = (page) => page.getByTestId('start-check')

/** The same check the other test makes, expected to fail here. */
const fails = (check) => expect(check).rejects.toThrow()

/**
 * `prefsMode` / `pinMode`: 'ok' | '500' | 'abort' | 'hang'. Read per request,
 * so a test can change the reply between a failure and a retry.
 */
async function setup(page, { prefs = {}, pinSet = false, prefsMode = 'ok', pinMode = 'ok', holdPin = null, holdPrefs = null } = {}) {
  await mockBootstrap(page)
  await page.clock.install()
  const state = { prefs: { ...SAVED, ...prefs }, pinSet, prefsMode, pinMode, patches: [] }

  async function reply(route, mode, json) {
    if (mode === 'hang') return
    if (mode === 'abort') return route.abort('failed')
    if (mode === '500') return route.fulfill({ status: 500, json: { detail: 'synthetic' } })
    return route.fulfill({ json })
  }
  await page.route('**/v1/preferences', async (route, request) => {
    if (request.method() === 'PATCH') {
      state.patches.push(request.postDataJSON())
      return route.fulfill({ json: state.prefs })
    }
    await holdPrefs?.promise
    return reply(route, state.prefsMode, state.prefs)
  })
  await page.route('**/v1/security/pin/status', async (route) => {
    await holdPin?.promise
    return reply(route, state.pinMode, { pin_set: state.pinSet })
  })
  await page.route('**/v1/security/pin/verify', (route) => route.fulfill({ json: { valid: true } }))
  await page.goto('/')
  return state
}

/**
 * Stop the page clock, which otherwise keeps running in real time: on a slow
 * machine the 8 s request timeout could pass before a "still pending" check.
 */
async function freeze(page) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
}

async function unlock(page) {
  await page.getByLabel('PIN', { exact: true }).fill('0000')
  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect(app(page)).toBeVisible()
}

test.describe('App start: preferences fail to load', () => {
  for (const prefsMode of ['500', 'abort']) {
    test(`PIN set, preferences ${prefsMode}: locks, no onboarding`, async ({ page }) => {
      await setup(page, { pinSet: true, prefsMode })
      await expect(lock(page)).toBeVisible()
      await expect(onboarding(page)).toHaveCount(0)
      await unlock(page)
      await expect(onboarding(page)).toHaveCount(0)
      await expect(banner(page)).toBeVisible()
    })
  }

  test('PIN set, preferences hang: holds, then locks at the timeout', async ({ page }) => {
    await setup(page, { pinSet: true, prefsMode: 'hang' })
    await expect(hold(page)).toBeVisible()
    await freeze(page)
    await page.clock.runFor(2000)
    await expect(hold(page)).toBeVisible()
    await expect(app(page)).toHaveCount(0)
    await page.clock.runFor(8000)
    await expect(lock(page)).toBeVisible()
  })

  test('control: a good load with lock_on_launch off does not lock or show the banner', async ({ page }) => {
    await setup(page, { pinSet: true })
    await expect(app(page)).toBeVisible()
    await fails(expect(lock(page)).toBeVisible({ timeout: 500 }))
    await fails(expect(banner(page)).toBeVisible({ timeout: 500 }))
  })

  test('control: a good load for a new user shows onboarding', async ({ page }) => {
    await setup(page, { pinSet: true, prefs: { onboarding_complete: false } })
    await expect(onboarding(page)).toBeVisible()
    await fails(expect(onboarding(page)).toHaveCount(0, { timeout: 500 }))
  })

  test('no PIN: chat opens with no lock, onboarding, PIN setup or feature icons', async ({ page }) => {
    await setup(page, { prefsMode: '500' })
    await expect(app(page)).toBeVisible()
    await expect(banner(page)).toBeVisible()
    await expect(lock(page)).toHaveCount(0)
    await expect(onboarding(page)).toHaveCount(0)
    await expect(pinSetup(page)).toHaveCount(0)
    await expect(featureIcons(page)).toHaveCount(0)
  })

  test('control: a good load shows PIN setup when it was never dismissed', async ({ page }) => {
    await setup(page, { prefs: { pin_setup_dismissed: false } })
    await expect(pinSetup(page)).toBeVisible()
    await fails(expect(pinSetup(page)).toHaveCount(0, { timeout: 500 }))
  })

  test('control: a good load shows the feature icons that are on', async ({ page }) => {
    await setup(page, { prefs: { web_search: true, deviation_enabled: true } })
    await expect(featureIcons(page)).toHaveCount(2)
    await fails(expect(featureIcons(page)).toHaveCount(0, { timeout: 500 }))
  })

  test('nothing from the app shows while preferences are pending', async ({ page }) => {
    const held = gate()
    await setup(page, { pinSet: true, holdPrefs: held, prefs: { lock_on_launch: true } })
    await expect(hold(page)).toBeVisible()
    await freeze(page)
    await page.clock.runFor(2000)
    await expect(app(page)).toHaveCount(0)
    await expect(hold(page)).toHaveText('')
    held.release()
    await expect(lock(page)).toBeVisible()
  })

  // Preferences answer straight away here, so only the hold keeps the tour off.
  test('no tour while the PIN status is pending; it starts once released', async ({ page }) => {
    const held = gate()
    await setup(page, { holdPin: held, prefs: { first_run_tour_complete: false } })
    await expect(hold(page)).toBeVisible()
    await freeze(page)
    await page.clock.runFor(2000)
    await expect(tour(page)).toHaveCount(0)
    await expect(app(page)).toHaveCount(0)
    held.release()
    await expect(app(page)).toBeVisible()
    await page.clock.resume()
    await expect(tour(page)).toBeVisible()
  })

  test('after unlocking from a failed load, 15 idle minutes lock again', async ({ page }) => {
    await setup(page, { pinSet: true, prefsMode: '500' })
    await unlock(page)
    await page.clock.fastForward(14 * MINUTE)
    await expect(app(page)).toBeVisible()
    await page.clock.fastForward(1 * MINUTE)
    await expect(lock(page)).toBeVisible()
  })

  test('control: a good load with idle lock off stays open for the same time', async ({ page }) => {
    await setup(page, { pinSet: true, prefs: { lock_on_launch: true } })
    await unlock(page)
    await page.clock.fastForward(14 * MINUTE)
    await page.clock.fastForward(1 * MINUTE)
    await fails(expect(lock(page)).toBeVisible({ timeout: 500 }))
    await expect(app(page)).toBeVisible()
  })

  test('the banner fits a 375px screen', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 })
    await setup(page, { prefsMode: '500' })
    await expect(banner(page)).toBeVisible()
    const box = await banner(page).boundingBox()
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(375)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  })
})

test.describe('App start: PIN status fails to load', () => {
  for (const pinMode of ['500', 'abort']) {
    test(`PIN status ${pinMode}: says so and keeps the app closed`, async ({ page }) => {
      await setup(page, { pinSet: true, pinMode })
      await expect(pinError(page)).toBeVisible()
      await expect(tryAgain(page)).toBeVisible()
      await expect(app(page)).toHaveCount(0)
      await expect(lock(page)).toHaveCount(0)
    })
  }

  test('PIN status hangs: holds, then says so at the timeout', async ({ page }) => {
    await setup(page, { pinSet: true, pinMode: 'hang' })
    await expect(hold(page)).toBeVisible()
    await freeze(page)
    await page.clock.runFor(2000)
    await expect(hold(page)).toBeVisible()
    await expect(pinError(page)).toHaveCount(0)
    await page.clock.runFor(8000)
    await expect(pinError(page)).toBeVisible()
    await expect(app(page)).toHaveCount(0)
  })

  test('both requests fail: the app stays closed', async ({ page }) => {
    await setup(page, { pinSet: true, pinMode: '500', prefsMode: '500' })
    await expect(pinError(page)).toBeVisible()
    await expect(app(page)).toHaveCount(0)
  })

  test('control: a good status opens the app with no error', async ({ page }) => {
    await setup(page)
    await expect(app(page)).toBeVisible()
    await fails(expect(app(page)).toHaveCount(0, { timeout: 500 }))
    await fails(expect(pinError(page)).toBeVisible({ timeout: 500 }))
  })

  test('Try again locks when a PIN is set', async ({ page }) => {
    const state = await setup(page, { pinSet: true, pinMode: '500', prefs: { lock_on_launch: true } })
    await expect(pinError(page)).toBeVisible()
    state.pinMode = 'ok'
    await tryAgain(page).click()
    await expect(lock(page)).toBeVisible()
  })

  test('Try again opens the app when no PIN is set', async ({ page }) => {
    const state = await setup(page, { pinMode: '500' })
    await expect(pinError(page)).toBeVisible()
    state.pinMode = 'ok'
    await tryAgain(page).click()
    await expect(app(page)).toBeVisible()
    await expect(pinError(page)).toHaveCount(0)
  })

  test('Try again shows the error again when it still fails', async ({ page }) => {
    const state = await setup(page, { pinSet: true, pinMode: '500' })
    await expect(pinError(page)).toBeVisible()
    state.pinMode = 'hang'
    await tryAgain(page).click()
    await expect(pinError(page)).toHaveCount(0)
    await expect(hold(page)).toBeVisible()
    await page.clock.runFor(9000)
    await expect(pinError(page)).toBeVisible()
  })
})

test.describe('First-run tour: preferences fail to load', () => {
  const tourWrites = (state) => state.patches.filter((p) => 'first_run_tour_complete' in p)

  test('no tour, and nothing recorded as seen', async ({ page }) => {
    const state = await setup(page, { prefsMode: '500' })
    await expect(app(page)).toBeVisible()
    await page.waitForLoadState('networkidle')
    await page.clock.runFor(3000)
    await expect(tour(page)).toHaveCount(0)
    expect(tourWrites(state)).toHaveLength(0)
  })

  test('control: a good load with the tour not seen starts it, and skipping records it', async ({ page }) => {
    const state = await setup(page, { prefs: { first_run_tour_complete: false } })
    await expect(app(page)).toBeVisible()
    await page.waitForLoadState('networkidle')
    await page.clock.runFor(3000)
    await fails(expect(tour(page)).toHaveCount(0, { timeout: 500 }))
    await page.getByRole('button', { name: 'Skip tour' }).click()
    await expect.poll(() => tourWrites(state).length).toBeGreaterThan(0)
    expect(() => expect(tourWrites(state)).toHaveLength(0)).toThrow()
  })
})
