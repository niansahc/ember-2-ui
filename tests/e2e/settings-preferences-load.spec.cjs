// A failed GET /v1/preferences must not look like saved settings, and must not
// write anything back. Preferences are mocked (ADR 0001). Synthetic fixtures only.

const { test, expect } = require('@playwright/test')
const { mockBootstrap, gate } = require('./helpers/mock-bootstrap.cjs')

const LOAD_ERROR = "Couldn't load this setting."

// Every value differs from what the UI falls back to.
const SAVED = {
  first_run_tour_complete: true,
  onboarding_complete: true,
  pin_setup_dismissed: true,
  conversational_style: 'thoughtful',
  lock_on_launch: true,
  idle_lock_enabled: true,
  idle_timeout: 30,
  deviation_enabled: true,
  web_search: true,
  web_search_autonomous: true,
  vision_enabled: true,
  vision_model: 'llama3.2-vision:11b',
  context_length: 8192,
}

const TOGGLES = {
  Security: ['Toggle lock on launch', 'Toggle idle lock'],
  Features: ['Toggle web search', 'Toggle autonomous web search', 'Toggle vision model', 'Toggle deviation detection'],
}

const toggle = (page, name) => page.locator(`label[aria-label="${name}"] input`)
const tab = (page, name) => page.locator('.settings-tab', { hasText: name })
const errors = (page) => page.getByText(LOAD_ERROR, { exact: true })
const styleRadios = (page) => page.locator('input[name="conversational_style"]')
const contextSelect = (page) => page.getByLabel('Context length tokens')
const openSettings = (page) => page.locator('.app-header-btn[aria-label="Open settings"]').click()

/** The app boots on a good reply; `state` then decides what Settings gets. */
async function setup(page, { saved = SAVED, pinSet = false } = {}) {
  await mockBootstrap(page, { pinStatus: { pin_set: pinSet } })
  const state = { saved: { ...saved, lock_on_launch: false }, fail: false, hold: null, patches: [] }
  await page.route('**/v1/preferences', async (route, request) => {
    if (request.method() === 'PATCH') {
      state.patches.push(request.postDataJSON())
      return route.fulfill({ json: state.saved })
    }
    await state.hold?.promise
    if (state.fail) return route.fulfill({ status: 500, json: { detail: 'synthetic' } })
    return route.fulfill({ json: state.saved })
  })
  await page.goto('/')
  await page.waitForSelector('.app-layout', { timeout: 15000 })
  state.saved = saved
  return state
}

test.describe('Settings preferences load', () => {
  test('a failed load shows every row as not loaded', async ({ page }) => {
    const state = await setup(page)
    state.fail = true
    await openSettings(page)

    await expect(errors(page)).toHaveCount(1)
    await expect(styleRadios(page)).toHaveCount(3)
    for (const radio of await styleRadios(page).all()) {
      await expect(radio).toBeDisabled()
      await expect(radio).not.toBeChecked()
    }

    await tab(page, 'Security').click()
    await expect(errors(page)).toHaveCount(2)
    for (const name of TOGGLES.Security) {
      await expect(toggle(page, name)).toBeDisabled()
      await expect(toggle(page, name)).not.toBeChecked()
    }
    await expect(page.getByLabel('Idle timeout minutes')).toHaveCount(0)

    await tab(page, 'Features').click()
    await expect(errors(page)).toHaveCount(5)
    for (const name of TOGGLES.Features) {
      await expect(toggle(page, name)).toBeDisabled()
      await expect(toggle(page, name)).not.toBeChecked()
    }
    await expect(page.locator('label[aria-label="Toggle autonomous web search"]')).not.toHaveAttribute('title')
    await expect(page.getByLabel('Vision model', { exact: true })).toHaveCount(0)
    await expect(contextSelect(page)).toBeDisabled()
    await expect(contextSelect(page).locator('option')).toHaveCount(0)
  })

  test('control: a good load shows the saved values and no error text', async ({ page }) => {
    const state = await setup(page)
    state.saved = { ...SAVED, lock_on_launch: true }
    await openSettings(page)

    await expect(page.locator('input[value="thoughtful"]')).toBeChecked()
    await expect(page.locator('input[value="thoughtful"]')).toBeEnabled()

    await tab(page, 'Security').click()
    for (const name of TOGGLES.Security) await expect(toggle(page, name)).toBeChecked()
    await expect(page.getByLabel('Idle timeout minutes')).toHaveValue('30')

    await tab(page, 'Features').click()
    for (const name of TOGGLES.Features) await expect(toggle(page, name)).toBeChecked()
    await expect(contextSelect(page)).toHaveValue('8192')
    await expect(
      expect(errors(page)).toHaveCount(5, { timeout: 500 }),
    ).rejects.toThrow()
  })

  test('a failed load writes no preferences', async ({ page }) => {
    const state = await setup(page)
    state.fail = true
    const failed = page.waitForResponse((r) => r.url().includes('/v1/preferences') && r.status() === 500)
    await openSettings(page)
    await (await failed).finished()
    await page.evaluate(() => new Promise((r) => setTimeout(r, 300)))
    expect(state.patches).toHaveLength(0)
  })

  test('control: a load with no vision keys writes them once', async ({ page }) => {
    const { vision_enabled, vision_model, ...noVision } = SAVED
    const state = await setup(page, { saved: noVision })
    await openSettings(page)
    await expect.poll(() => state.patches.length).toBe(1)
    expect(() => expect(state.patches).toHaveLength(0)).toThrow()
  })

  for (const [pinSet, button] of [[true, 'Change PIN'], [false, 'Set up PIN']]) {
    test(`a failed load with pin_set ${pinSet} still offers "${button}"`, async ({ page }) => {
      const state = await setup(page, { pinSet })
      state.fail = true
      await openSettings(page)
      await tab(page, 'Security').click()
      await expect(errors(page)).toHaveCount(2)
      await expect(page.locator('.settings-action-btn', { hasText: button })).toBeVisible()
    })
  }

  test('while loading, controls are disabled with no error text', async ({ page }) => {
    const state = await setup(page)
    state.hold = gate()
    await openSettings(page)
    await expect(styleRadios(page).first()).toBeDisabled()
    await tab(page, 'Features').click()
    for (const name of TOGGLES.Features) await expect(toggle(page, name)).toBeDisabled()
    await expect(contextSelect(page)).toBeDisabled()
    await expect(errors(page)).toHaveCount(0)

    state.hold.release()
    await expect(toggle(page, 'Toggle web search')).toBeEnabled()
    await expect(toggle(page, 'Toggle web search')).toBeChecked()
    await expect(contextSelect(page)).toHaveValue('8192')
  })

  test('mobile 375px: the failed state has no horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    const state = await setup(page)
    state.fail = true
    await openSettings(page)
    await tab(page, 'Features').click()
    await expect(errors(page)).toHaveCount(5)
    const overflow = await page.locator('.settings-content').evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
})
