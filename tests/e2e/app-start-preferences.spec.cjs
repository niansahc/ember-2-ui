// A failed GET /v1/preferences or GET /v1/security/pin/status at app start must
// not read as "no lock" or "new user". Both are mocked (ADR 0001). Synthetic
// fixtures only.

const fs = require('fs')
const { test, expect } = require('@playwright/test')
const { mockBootstrap, mockConversationTurns, gate } = require('./helpers/mock-bootstrap.cjs')

const PREFS_BANNER = "Couldn't load your preferences. Refresh to try again."
const PIN_ERROR = "Couldn't check your PIN."
const MINUTE = 60 * 1000
const SAVED_ID = 'sess_synthetic000001'
const SAVED_TEXT = 'Synthetic saved reply'
const DEV_STATUS = {
  dev_mode: true,
  active_vault: { label: 'A', path: 'C:\\synthetic_a' },
  available_vaults: [
    { label: 'A', path: 'C:\\synthetic_a' },
    { label: 'B', path: 'C:\\synthetic_b' },
  ],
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
 * `state.prefsBody` replaces the preferences reply once set. `pinBody` replaces
 * the PIN status reply. `saved` stores a conversation to restore, whose loads
 * are counted in `state.turnLoads`. Downloads are counted in `state.downloads`.
 */
async function setup(page, { prefs = {}, pinSet = false, prefsMode = 'ok', pinMode = 'ok', holdPin = null, holdPrefs = null, pinBody, saved = false, dev = false } = {}) {
  await mockBootstrap(page, {
    preferences: { web_search: false, ...prefs },
    pinStatus: { pin_set: pinSet },
  })
  await page.clock.install()
  const state = { prefsMode, pinMode, prefsBody: null, patches: [], turnLoads: 0, downloads: [] }
  page.on('download', (d) => state.downloads.push(d))

  async function reply(route, mode) {
    if (mode === 'hang') return
    if (mode === 'abort') return route.abort('failed')
    if (mode === '500') return route.fulfill({ status: 500, json: { detail: 'synthetic' } })
    return route.fallback() // 'ok': mockBootstrap answers
  }
  await page.route('**/v1/preferences', async (route, request) => {
    if (request.method() === 'PATCH') {
      state.patches.push(request.postDataJSON())
      return route.fulfill({ json: {} })
    }
    await holdPrefs?.promise
    if (state.prefsMode === 'ok' && state.prefsBody) return route.fulfill({ json: state.prefsBody })
    return reply(route, state.prefsMode)
  })
  await page.route('**/v1/security/pin/status', async (route) => {
    await holdPin?.promise
    if (state.pinMode === 'ok' && pinBody !== undefined) return route.fulfill({ json: pinBody })
    return reply(route, state.pinMode)
  })
  await page.route('**/v1/security/pin/verify', (route) => route.fulfill({ json: { valid: true } }))
  if (saved) {
    await mockConversationTurns(page, () => {
      state.turnLoads++
      return { turns: [{ id: 't1', role: 'assistant', content: SAVED_TEXT, timestamp: '2026-10-01T12:00:00+00:00' }] }
    })
    await page.addInitScript((id) => localStorage.setItem('ember_active_session', id), SAVED_ID)
  }
  if (dev) await page.route('**/v1/developer/status', (route) => route.fulfill({ json: DEV_STATUS }))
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

const savedText = (page) => page.getByText(SAVED_TEXT, { exact: true })
const savedId = (page) => page.evaluate(() => localStorage.getItem('ember_active_session'))
const settingsPage = (page) => page.locator('.settings-page')
const webSearchIcon = (page) => page.locator('.app-feature-icon[title="Web search is on"]')

async function openSettings(page) {
  await page.locator('.app-header-btn[aria-label="Open settings"]').click()
  await expect(settingsPage(page)).toBeVisible()
}

/** Close Settings and wait for the preferences reply that closing asks for. */
async function closeSettings(page) {
  const reply = page.waitForResponse((r) => r.url().endsWith('/v1/preferences') && r.request().method() === 'GET')
  await page.keyboard.press('Escape')
  await expect(settingsPage(page)).toHaveCount(0)
  await reply
}

async function swapVault(page, onSwap) {
  await page.route('**/v1/developer/vault/swap', (route) => {
    onSwap()
    return route.fulfill({ json: { active_vault: 'C:\\synthetic_b', label: 'B' } })
  })
  await openSettings(page)
  await page.getByTestId('settings-tab-developer').click()
  const reply = page.waitForResponse((r) => r.url().endsWith('/v1/preferences') && r.request().method() === 'GET')
  await page.getByTestId('dev-vault-option-B').click()
  await reply
}

/**
 * The positive control for every "no download while closed" test: the same key,
 * once open, downloads. Exactly one download in total means the earlier press
 * did nothing.
 */
async function expectOnlyThisExport(page, state) {
  await expect(savedText(page)).toBeVisible()
  await page.keyboard.press('Control+Shift+E')
  await expect.poll(() => state.downloads.length).toBeGreaterThan(0)
  expect(fs.readFileSync(await state.downloads[0].path(), 'utf8')).toContain(SAVED_TEXT)
  expect(state.downloads).toHaveLength(1)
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

test.describe('Before unlock: saved conversation and shortcuts', () => {
  test('launch lock: the conversation loads only after unlock, and export waits for it', async ({ page }) => {
    const state = await setup(page, { pinSet: true, saved: true, prefs: { lock_on_launch: true } })
    await expect(lock(page)).toBeVisible()
    await page.keyboard.press('Control+Shift+E')
    expect(state.turnLoads).toBe(0)
    await unlock(page)
    await expectOnlyThisExport(page, state)
    expect(state.turnLoads).toBe(1)
  })

  test('PIN status pending: no conversation request and no export', async ({ page }) => {
    const held = gate()
    const state = await setup(page, { saved: true, holdPin: held })
    await expect(hold(page)).toBeVisible()
    await freeze(page)
    await page.clock.runFor(2000)
    await page.keyboard.press('Control+Shift+E')
    expect(state.turnLoads).toBe(0)
    held.release()
    await expectOnlyThisExport(page, state)
    expect(state.turnLoads).toBe(1)
  })

  test('PIN status failed: no conversation request and no export', async ({ page }) => {
    const state = await setup(page, { saved: true, pinMode: '500' })
    await expect(pinError(page)).toBeVisible()
    await page.keyboard.press('Control+Shift+E')
    expect(state.turnLoads).toBe(0)
    state.pinMode = 'ok'
    await tryAgain(page).click()
    await expectOnlyThisExport(page, state)
    expect(state.turnLoads).toBe(1)
  })

  test('idle lock: no export, and unlocking does not load the conversation again', async ({ page }) => {
    const state = await setup(page, { pinSet: true, saved: true, prefs: { idle_lock_enabled: true } })
    await expect(savedText(page)).toBeVisible()
    await page.clock.fastForward(15 * MINUTE)
    await expect(lock(page)).toBeVisible()
    await page.keyboard.press('Control+Shift+E')
    await unlock(page)
    await expectOnlyThisExport(page, state)
    expect(state.turnLoads).toBe(1)
  })

  test('Ctrl+N does nothing while locked; control: it clears the conversation once open', async ({ page }) => {
    await setup(page, { pinSet: true, saved: true, prefs: { lock_on_launch: true } })
    await expect(lock(page)).toBeVisible()
    await page.keyboard.press('Control+n')
    expect(await savedId(page)).toBe(SAVED_ID)
    await unlock(page)
    await expect(savedText(page)).toBeVisible()
    await page.keyboard.press('Control+n')
    await expect(savedText(page)).toHaveCount(0)
    expect(await savedId(page)).toBeNull()
  })

  test('Ctrl+, does nothing while locked; control: it opens Settings once open', async ({ page }) => {
    await setup(page, { pinSet: true, prefs: { lock_on_launch: true } })
    await expect(lock(page)).toBeVisible()
    await page.keyboard.press('Control+,')
    await unlock(page)
    await expect(settingsPage(page)).toHaveCount(0)
    await page.keyboard.press('Control+,')
    await expect(settingsPage(page)).toBeVisible()
  })
})

test.describe('PIN status without true or false', () => {
  for (const pinBody of [{}, { pin_set: null }, { pin_set: 'false' }, { detail: 'synthetic' }]) {
    test(`${JSON.stringify(pinBody)}: a failed check, the app stays closed`, async ({ page }) => {
      await setup(page, { pinBody })
      await expect(pinError(page)).toBeVisible()
      await expect(app(page)).toHaveCount(0)
    })
  }

  test('control: false opens the app with no error', async ({ page }) => {
    await setup(page, { pinBody: { pin_set: false } })
    await expect(app(page)).toBeVisible()
    await fails(expect(pinError(page)).toBeVisible({ timeout: 500 }))
  })
})

test.describe('Later preferences loads: banner and feature icons', () => {
  test('closing Settings with a good load clears the banner', async ({ page }) => {
    const state = await setup(page, { prefsMode: '500' })
    await expect(banner(page)).toBeVisible()
    await openSettings(page)
    state.prefsMode = 'ok'
    await closeSettings(page)
    await expect(banner(page)).toHaveCount(0)
  })

  test('control: closing Settings with another failure keeps the banner and shows no icons', async ({ page }) => {
    await setup(page, { prefsMode: '500' })
    await expect(banner(page)).toBeVisible()
    await openSettings(page)
    await closeSettings(page)
    await fails(expect(banner(page)).toHaveCount(0, { timeout: 500 }))
    await expect(featureIcons(page)).toHaveCount(0)
  })

  test('a vault swap with a good load clears the banner', async ({ page }) => {
    const state = await setup(page, { prefsMode: '500', dev: true })
    await expect(banner(page)).toBeVisible()
    await swapVault(page, () => { state.prefsMode = 'ok' })
    await closeSettings(page)
    await expect(banner(page)).toHaveCount(0)
  })

  test('a failed load on closing Settings keeps the icons that were on', async ({ page }) => {
    const state = await setup(page, { prefs: { web_search: true, deviation_enabled: true } })
    await expect(featureIcons(page)).toHaveCount(2)
    await openSettings(page)
    state.prefsMode = '500'
    await closeSettings(page)
    await fails(expect(featureIcons(page)).not.toHaveCount(2, { timeout: 500 }))
  })

  test('a failed load after a vault swap does not turn web search on', async ({ page }) => {
    const state = await setup(page, { dev: true })
    await expect(app(page)).toBeVisible()
    await swapVault(page, () => { state.prefsMode = '500' })
    await fails(expect(webSearchIcon(page)).toHaveCount(1, { timeout: 500 }))
  })

  test('control: a good load changes the icons, on closing Settings and after a swap', async ({ page }) => {
    const state = await setup(page, { dev: true })
    await expect(app(page)).toBeVisible()
    await expect(featureIcons(page)).toHaveCount(0)
    await openSettings(page)
    state.prefsBody = { web_search: true, deviation_enabled: false }
    await closeSettings(page)
    await expect(webSearchIcon(page)).toHaveCount(1)
    await swapVault(page, () => { state.prefsBody = { web_search: false, deviation_enabled: false } })
    await expect(webSearchIcon(page)).toHaveCount(0)
  })
})
