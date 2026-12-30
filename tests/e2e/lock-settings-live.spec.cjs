// Lock settings, name and greeting must follow every good preferences load, a
// confirmed save and a vault swap, without a reload. Mocked (ADR 0001).
// Synthetic fixtures only.

const { test, expect } = require('@playwright/test')
const { mockBootstrap, gate } = require('./helpers/mock-bootstrap.cjs')

const MINUTE = 60 * 1000
const DEV_STATUS = {
  dev_mode: true,
  active_vault: { label: 'A', path: 'C:\\synthetic_a' },
  available_vaults: [
    { label: 'A', path: 'C:\\synthetic_a' },
    { label: 'B', path: 'C:\\synthetic_b' },
  ],
}
const VAULT_A = {
  first_run_tour_complete: true,
  onboarding_complete: true,
  pin_setup_dismissed: true,
  lock_on_launch: false,
  idle_lock_enabled: false,
  idle_timeout: 15,
  vision_enabled: true,
  vision_model: 'llava:13b',
  context_length: null,
  onboarding_profile_answers: { identity: 'Alex, they/them' },
}

const app = (page) => page.locator('.app-layout')
const lock = (page) => page.getByText('Ember is locked', { exact: true })
const greeting = (page) => page.locator('.chat-empty-title')
const idleToggle = (page) => page.locator('label[aria-label="Toggle idle lock"] input')
const idleTimeout = (page) => page.getByLabel('Idle timeout minutes')
const fails = (check) => expect(check).rejects.toThrow()

/** `state.saved` is the vault's preferences; a PATCH merges into it unless `refuse`. */
async function setup(page, { prefs = {}, prefsFail = false } = {}) {
  // Greetings carry the name on a low roll only.
  await page.addInitScript(() => { Math.random = () => 0 })
  await mockBootstrap(page, { pinStatus: { pin_set: true } })
  await page.clock.install()
  const state = { saved: { ...VAULT_A, ...prefs }, fail: prefsFail, refuse: false, holdNext: null, gets: 0 }
  await page.route('**/v1/preferences', async (route, request) => {
    if (request.method() === 'PATCH') {
      if (state.refuse) return route.fulfill({ status: 503, json: { detail: 'synthetic' } })
      state.saved = { ...state.saved, ...request.postDataJSON() }
      return route.fulfill({ json: state.saved })
    }
    state.gets++
    const { saved, fail, holdNext } = state
    state.holdNext = null
    await holdNext?.promise
    if (fail) return route.fulfill({ status: 500, json: { detail: 'synthetic' } })
    return route.fulfill({ json: saved })
  })
  await page.route('**/v1/developer/status', (route) => route.fulfill({ json: DEV_STATUS }))
  await page.route('**/v1/developer/vault/swap', (route) => {
    state.onSwap?.()
    return route.fulfill({ json: { active_vault: 'C:\\synthetic_b', label: 'B' } })
  })
  await page.goto('/')
  return state
}

async function openSettings(page, tab) {
  await page.locator('.app-header-btn[aria-label="Open settings"]').click()
  await page.locator('.settings-tab', { hasText: tab }).click()
}

/** Close Settings and wait for the preferences reply that closing asks for. */
async function closeSettings(page) {
  const reply = page.waitForResponse((r) => r.url().endsWith('/v1/preferences') && r.request().method() === 'GET')
  await page.keyboard.press('Escape')
  await expect(page.locator('.settings-page')).toHaveCount(0)
  await reply
}

const saveReply = (page) => page.waitForResponse((r) => r.request().method() === 'PATCH')

async function swap(page) {
  await openSettings(page, 'Developer')
  await page.getByTestId('dev-vault-option-B').click()
  await expect(page.getByTestId('dev-vault-badge')).toHaveText('B')
}

test.describe('Lock settings apply without a reload', () => {
  test('turning idle lock on locks, with Settings still open', async ({ page }) => {
    await setup(page)
    await openSettings(page, 'Security')
    await expect(idleToggle(page)).toBeEnabled()
    const saved = saveReply(page)
    await idleToggle(page).evaluate((el) => el.click())
    await saved
    await expect(idleToggle(page)).toBeChecked()
    await page.clock.fastForward(15 * MINUTE)
    await expect(lock(page)).toBeVisible()
  })

  test('control: a refused save does not lock', async ({ page }) => {
    const state = await setup(page)
    state.refuse = true
    await openSettings(page, 'Security')
    await expect(idleToggle(page)).toBeEnabled()
    await idleToggle(page).evaluate((el) => el.click())
    await expect(page.getByText("Couldn't save this setting. Try again.")).toBeVisible()
    await page.clock.fastForward(15 * MINUTE)
    await fails(expect(lock(page)).toBeVisible({ timeout: 500 }))
  })

  test('a new time applies at once', async ({ page }) => {
    await setup(page, { prefs: { idle_lock_enabled: true } })
    await openSettings(page, 'Security')
    const saved = saveReply(page)
    await idleTimeout(page).selectOption('5')
    await saved
    await expect(idleTimeout(page)).toHaveValue('5')
    await page.clock.fastForward(5 * MINUTE)
    await expect(lock(page)).toBeVisible()
  })

  test('control: a refused new time keeps the old one', async ({ page }) => {
    const state = await setup(page, { prefs: { idle_lock_enabled: true } })
    state.refuse = true
    await openSettings(page, 'Security')
    await idleTimeout(page).selectOption('5')
    await expect(page.getByText("Couldn't save this setting. Try again.")).toBeVisible()
    await page.clock.fastForward(5 * MINUTE)
    await fails(expect(lock(page)).toBeVisible({ timeout: 500 }))
    await page.clock.fastForward(10 * MINUTE)
    await expect(lock(page)).toBeVisible()
  })

  test('an older reply that lands late does not undo a saved change', async ({ page }) => {
    const state = await setup(page)
    await openSettings(page, 'Security')
    await expect(idleToggle(page)).toBeEnabled()
    const held = gate()
    state.holdNext = held // the reload that closing Settings asks for, with idle lock off
    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-page')).toHaveCount(0)
    await expect.poll(() => state.holdNext).toBeNull()

    await openSettings(page, 'Security')
    await expect(idleToggle(page)).toBeEnabled()
    const before = state.gets
    await idleToggle(page).evaluate((el) => el.click())
    await expect.poll(() => state.gets).toBeGreaterThan(before)
    const late = page.waitForResponse((r) => r.url().endsWith('/v1/preferences') && r.request().method() === 'GET')
    held.release()
    await (await late).finished()
    await page.clock.fastForward(15 * MINUTE)
    await expect(lock(page)).toBeVisible()
  })
})

test.describe('A good load after a failed start', () => {
  async function unlocked(page) {
    const state = await setup(page, { prefsFail: true })
    await page.route('**/v1/security/pin/verify', (route) => route.fulfill({ json: { valid: true } }))
    await page.getByLabel('PIN', { exact: true }).fill('0000')
    await page.getByRole('button', { name: 'Unlock' }).click()
    await expect(app(page)).toBeVisible()
    await expect(greeting(page)).not.toContainText('Alex')
    return state
  }

  test('replaces the assumed lock settings and shows the name', async ({ page }) => {
    const state = await unlocked(page)
    await openSettings(page, 'Security')
    state.fail = false
    await closeSettings(page)
    await expect(greeting(page)).toContainText('Alex')
    await page.clock.fastForward(15 * MINUTE)
    await fails(expect(lock(page)).toBeVisible({ timeout: 500 }))
  })

  test('control: another failed load keeps assuming idle lock is on', async ({ page }) => {
    await unlocked(page)
    await openSettings(page, 'Security')
    await closeSettings(page)
    await fails(expect(greeting(page)).toContainText('Alex', { timeout: 500 }))
    await page.clock.fastForward(15 * MINUTE)
    await expect(lock(page)).toBeVisible()
  })
})

test.describe('Vault swap', () => {
  const VAULT_B = {
    ...VAULT_A,
    idle_lock_enabled: true,
    idle_timeout: 5,
    onboarding_profile_answers: { identity: 'Robin, they/them' },
  }

  test("applies the new vault's lock settings and name", async ({ page }) => {
    const state = await setup(page)
    await expect(greeting(page)).toContainText('Alex')
    state.onSwap = () => { state.saved = VAULT_B }
    await swap(page)
    await expect(greeting(page)).toContainText('Robin')
    await page.clock.fastForward(5 * MINUTE)
    await expect(lock(page)).toBeVisible()
  })

  test('control: without a swap the old name and lock settings stay', async ({ page }) => {
    await setup(page)
    await openSettings(page, 'Developer')
    await expect(greeting(page)).toContainText('Alex')
    await page.clock.fastForward(5 * MINUTE)
    await fails(expect(lock(page)).toBeVisible({ timeout: 500 }))
  })

  test('a failed load clears the old name at once and assumes idle lock at 15 minutes', async ({ page }) => {
    const state = await setup(page)
    await expect(greeting(page)).toContainText('Alex')
    state.onSwap = () => { state.fail = true }
    await swap(page)
    await expect(greeting(page)).not.toContainText('Alex')
    await expect(greeting(page)).toBeVisible()
    await page.clock.fastForward(14 * MINUTE)
    await expect(lock(page)).toHaveCount(0)
    await page.clock.fastForward(1 * MINUTE)
    await expect(lock(page)).toBeVisible()
  })
})
