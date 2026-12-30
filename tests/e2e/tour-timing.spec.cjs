// The first-run tour waits for whatever else covers the app, and only
// finishing or skipping it counts as seen. Mocked (ADR 0001). Synthetic
// fixtures only.

const { test, expect } = require('@playwright/test')
const { mockBootstrap } = require('./helpers/mock-bootstrap.cjs')

const MINUTE = 60 * 1000

const app = (page) => page.locator('.app-layout')
const tour = (page) => page.locator('.ember-tour-step')
const lock = (page) => page.getByText('Ember is locked', { exact: true })
const settings = (page) => page.locator('.settings-page')
const fails = (check) => expect(check).rejects.toThrow()

async function setup(page, { prefs = {}, pinSet = false } = {}) {
  await mockBootstrap(page, { pinStatus: { pin_set: pinSet } })
  await page.clock.install()
  const state = {
    saved: {
      first_run_tour_complete: false,
      onboarding_complete: true,
      pin_setup_dismissed: true,
      vision_enabled: true,
      vision_model: 'llava:13b',
      ...prefs,
    },
    tourWrites: 0,
  }
  await page.route('**/v1/preferences', (route, request) => {
    if (request.method() === 'PATCH') {
      const change = request.postDataJSON()
      if ('first_run_tour_complete' in change) state.tourWrites++
      state.saved = { ...state.saved, ...change }
    }
    return route.fulfill({ json: state.saved })
  })
  await page.route('**/write-state', (route) => route.fulfill({ json: {} }))
  await page.route('**/v1/security/pin/verify', (route) => route.fulfill({ json: { valid: true } }))
  await page.goto('/')
  return state
}

/** Long enough for the tour's own 1 s delay to pass. */
async function settle(page) {
  await page.waitForLoadState('networkidle')
  await page.clock.runFor(3000)
}

test('the tour waits for onboarding and the Settings it opens, then starts', async ({ page }) => {
  const state = await setup(page, { prefs: { onboarding_complete: false } })
  await expect(page.locator('.onboarding').first()).toBeVisible()
  await settle(page)
  await expect(tour(page)).toHaveCount(0)

  await page.getByRole('button', { name: 'Skip all' }).click()
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await expect(settings(page)).toBeVisible()
  await settle(page)
  await expect(tour(page)).toHaveCount(0)
  expect(state.tourWrites).toBe(0)

  await page.keyboard.press('Escape')
  await expect(settings(page)).toHaveCount(0)
  await settle(page)
  await expect(tour(page)).toBeVisible()
  await fails(expect(tour(page)).toHaveCount(0, { timeout: 500 }))
})

test('the tour does not start over About opened from Settings', async ({ page }) => {
  await setup(page)
  await expect(app(page)).toBeVisible()
  await page.keyboard.press('Control+,')
  await page.locator('.settings-tab', { hasText: 'About' }).click()
  await settings(page).getByRole('button', { name: 'About Ember' }).click()
  await expect(settings(page)).toHaveCount(0)
  await settle(page)
  await expect(tour(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await settle(page)
  await expect(tour(page)).toBeVisible()
})

test('an idle lock during the tour records nothing, and the tour starts again', async ({ page }) => {
  const state = await setup(page, { pinSet: true, prefs: { idle_lock_enabled: true, idle_timeout: 15 } })
  await expect(app(page)).toBeVisible()
  await settle(page)
  await expect(tour(page)).toBeVisible()
  await page.clock.fastForward(15 * MINUTE)
  await expect(lock(page)).toBeVisible()
  await expect(tour(page)).toHaveCount(0)
  await settle(page)
  expect(state.tourWrites).toBe(0)

  await page.getByLabel('PIN', { exact: true }).fill('0000')
  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect(app(page)).toBeVisible()
  await settle(page)
  await expect(tour(page)).toBeVisible()
  // Control: skipping does record it.
  await page.getByRole('button', { name: 'Skip tour' }).click()
  await expect.poll(() => state.tourWrites).toBe(1)
})

test('a skipped tour does not come back when Settings closes', async ({ page }) => {
  const state = await setup(page)
  await expect(app(page)).toBeVisible()
  await settle(page)
  await page.getByRole('button', { name: 'Skip tour' }).click()
  await expect.poll(() => state.tourWrites).toBe(1)
  // Even when the save did not stick.
  state.saved.first_run_tour_complete = false
  await page.keyboard.press('Control+,')
  await expect(settings(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await settle(page)
  await expect(tour(page)).toHaveCount(0)
})
