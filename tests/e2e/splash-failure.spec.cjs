// A failed health check must say so, never open the app on invented data
// (ADR 0003). Mocked (ADR 0001). Synthetic fixtures only.

const { test, expect } = require('@playwright/test')
const { mockBootstrap } = require('./helpers/mock-bootstrap.cjs')

const UNREACHABLE = "Can't reach Ember. Check that it's running, then try again."

const app = (page) => page.locator('.app-layout')
const error = (page) => page.getByText(UNREACHABLE, { exact: true })
const retry = (page) => page.getByRole('button', { name: 'Retry connection' })
const fails = (check) => expect(check).rejects.toThrow()

async function setup(page, mode) {
  await mockBootstrap(page)
  const state = { mode }
  await page.route('**/api/health', (route) => {
    if (state.mode === '500') return route.fulfill({ status: 500, json: { detail: 'synthetic' } })
    if (state.mode === 'abort') return route.abort('failed')
    return route.fallback()
  })
  await page.goto('/')
  return state
}

test.describe('Splash', () => {
  for (const mode of ['500', 'abort']) {
    test(`health check ${mode}: says so and keeps the app closed`, async ({ page }) => {
      await setup(page, mode)
      await expect(error(page)).toBeVisible()
      await expect(retry(page)).toBeVisible()
      // Longer than the 1.5 s the removed mock took to open the app.
      await page.evaluate(() => new Promise((r) => setTimeout(r, 2500)))
      await expect(app(page)).toHaveCount(0)
      await expect(error(page)).toBeVisible()
    })
  }

  test('control: a good health check opens the app with no error', async ({ page }) => {
    await setup(page, 'ok')
    await expect(app(page)).toBeVisible()
    await fails(expect(app(page)).toHaveCount(0, { timeout: 500 }))
    await expect(error(page)).toHaveCount(0)
  })

  test('Retry opens the app once Ember answers', async ({ page }) => {
    const state = await setup(page, '500')
    await expect(error(page)).toBeVisible()
    state.mode = 'ok'
    await retry(page).click()
    await expect(app(page)).toBeVisible()
  })

  test('mobile 375px: the message fits', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 })
    await setup(page, '500')
    await expect(error(page)).toBeVisible()
    const box = await error(page).boundingBox()
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(375)
  })
})
