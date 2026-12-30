// Settings > Security must not read a failed PIN check as "no PIN", and a PIN
// set elsewhere (409) must be explained. Mocked (ADR 0001). Synthetic fixtures only.

const { test, expect } = require('@playwright/test')
const { mockBootstrap, gate } = require('./helpers/mock-bootstrap.cjs')

const CHECK_ERROR = "Couldn't check your PIN."
const ALREADY_SET = 'A PIN is already set. You can change it in Settings, under Security.'
const MINUTE = 60 * 1000
const PASSPHRASE = 'synthetic passphrase for tests only'

const setUp = (page) => page.locator('.settings-action-btn', { hasText: 'Set up PIN' })
const change = (page) => page.getByTestId('settings-change-pin')
const checkError = (page) => page.getByText(CHECK_ERROR, { exact: true })
const tryAgain = (page) => page.locator('#settings-panel-security').getByRole('button', { name: 'Try again' })
const lock = (page) => page.getByText('Ember is locked', { exact: true })
const app = (page) => page.locator('.app-layout')
const fails = (check) => expect(check).rejects.toThrow()

/** The app boots on "no PIN"; `state.mode` then decides what Settings gets. */
async function setup(page, { prefs = {}, body = { pin_set: false } } = {}) {
  await mockBootstrap(page, { preferences: prefs })
  const state = { mode: 'ok', body: { pin_set: false }, hold: null }
  await page.route('**/v1/security/pin/status', async (route) => {
    await state.hold?.promise
    if (state.mode === 'abort') return route.abort('failed')
    if (state.mode === '500') return route.fulfill({ status: 500, json: { detail: 'synthetic' } })
    return route.fulfill({ json: state.body })
  })
  await page.goto('/')
  await expect(app(page)).toBeVisible()
  state.body = body
  return state
}

async function openSecurity(page) {
  await page.locator('.app-header-btn[aria-label="Open settings"]').click()
  await page.locator('.settings-tab', { hasText: 'Security' }).click()
}

test.describe('Settings PIN status', () => {
  for (const [name, mode, body] of [
    ['status 500', '500'],
    ['network failure', 'abort'],
    ['a reply without true or false', 'ok', {}],
  ]) {
    test(`${name}: says so and offers no PIN button`, async ({ page }) => {
      const state = await setup(page, { body })
      state.mode = mode
      await openSecurity(page)
      await expect(checkError(page)).toBeVisible()
      await expect(setUp(page)).toHaveCount(0)
      await expect(change(page)).toHaveCount(0)
    })
  }

  test('pending: no PIN button and no error, then the button once it answers', async ({ page }) => {
    const state = await setup(page)
    state.hold = gate()
    await openSecurity(page)
    await expect(page.getByText('Lock on launch')).toBeVisible()
    await expect(setUp(page)).toHaveCount(0)
    await expect(checkError(page)).toHaveCount(0)
    state.hold.release()
    await expect(setUp(page)).toBeVisible()
  })

  test('control: a confirmed "no PIN" shows "Set up PIN" and no error', async ({ page }) => {
    await setup(page)
    await openSecurity(page)
    await expect(setUp(page)).toBeVisible()
    await fails(expect(setUp(page)).toHaveCount(0, { timeout: 500 }))
    await fails(expect(checkError(page)).toBeVisible({ timeout: 500 }))
  })

  test('Try again shows the real button once the check works', async ({ page }) => {
    const state = await setup(page, { body: { pin_set: true } })
    state.mode = '500'
    await openSecurity(page)
    await expect(checkError(page)).toBeVisible()
    state.mode = 'ok'
    await tryAgain(page).click()
    await expect(change(page)).toBeVisible()
    await expect(checkError(page)).toHaveCount(0)
  })

  test('reopening checks again instead of showing the last answer', async ({ page }) => {
    const state = await setup(page)
    await openSecurity(page)
    await expect(setUp(page)).toBeVisible()
    await page.keyboard.press('Escape')
    state.mode = '500'
    await openSecurity(page)
    await expect(checkError(page)).toBeVisible()
    await expect(setUp(page)).toHaveCount(0)
  })

  test('mobile 375px: the failed state fits', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    const state = await setup(page)
    state.mode = '500'
    await openSecurity(page)
    await expect(checkError(page)).toBeVisible()
    const overflow = await page.locator('.settings-content').evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
})

test.describe('Setting a PIN when one already exists', () => {
  async function submitPin(page, reply) {
    await page.route('**/v1/security/pin/set', (route) => route.fulfill(reply))
    await openSecurity(page)
    await setUp(page).click()
    await page.locator('.pin-setup-btn-primary', { hasText: 'Set up PIN' }).click()
    await page.getByLabel('PIN (4+ characters)').fill('0000')
    await page.getByLabel('Confirm PIN').fill('0000')
    await page.getByLabel('Recovery passphrase (20+ characters)').fill(PASSPHRASE)
    await page.getByLabel('Confirm recovery passphrase').fill(PASSPHRASE)
    await page.getByRole('button', { name: 'Confirm', exact: true }).click()
  }

  test('409: says where to change it, and idle lock then works', async ({ page }) => {
    await page.clock.install()
    await setup(page, { prefs: { idle_lock_enabled: true } })
    await submitPin(page, { status: 409, json: { detail: 'A PIN is already set' } })
    await expect(page.getByText(ALREADY_SET, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(app(page)).toBeVisible()
    await page.clock.fastForward(15 * MINUTE)
    await expect(lock(page)).toBeVisible()
  })

  test('control: another refusal shows its own reason and does not mark a PIN as set', async ({ page }) => {
    await page.clock.install()
    await setup(page, { prefs: { idle_lock_enabled: true } })
    await submitPin(page, { status: 503, json: { detail: 'Synthetic reason' } })
    await expect(page.getByText('Synthetic reason', { exact: true })).toBeVisible()
    await fails(expect(page.getByText(ALREADY_SET, { exact: true })).toBeVisible({ timeout: 500 }))
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(app(page)).toBeVisible()
    await page.clock.fastForward(15 * MINUTE)
    await fails(expect(lock(page)).toBeVisible({ timeout: 500 }))
  })

  test('control: a 200 finishes setup', async ({ page }) => {
    await setup(page)
    await submitPin(page, { json: { status: 'ok' } })
    await expect(page.getByText("You're all set.")).toBeVisible()
    await expect(page.getByText(ALREADY_SET, { exact: true })).toHaveCount(0)
  })
})
