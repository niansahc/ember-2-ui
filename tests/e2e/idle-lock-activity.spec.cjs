// Typing and clicking must keep postponing the idle lock, even when a click
// re-renders the app within a second. Mocked (ADR 0001). Synthetic fixtures only.

const { test, expect } = require('@playwright/test')
const { mockBootstrap } = require('./helpers/mock-bootstrap.cjs')

const MINUTE = 60 * 1000
const DRAFT = 'synthetic draft'

const input = (page) => page.locator('[aria-label="Message input"]')
const lock = (page) => page.getByText('Ember is locked', { exact: true })
const fails = (check) => expect(check).rejects.toThrow()

/** Open and close Settings with the page clock stopped: a click, then a re-render within the second. */
async function setup(page) {
  await mockBootstrap(page, {
    pinStatus: { pin_set: true },
    preferences: { idle_lock_enabled: true, idle_timeout: 15 },
  })
  await page.clock.install()
  await page.goto('/')
  await expect(input(page)).toBeVisible()
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 5000))
  await page.locator('.app-header-btn[aria-label="Open settings"]').click()
  await expect(page.locator('.settings-page')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.settings-page')).toHaveCount(0)
  await input(page).fill(DRAFT)
}

test('typing every 5 minutes keeps the app open and the draft', async ({ page }) => {
  await setup(page)
  for (let i = 0; i < 4; i++) {
    await page.clock.runFor(5 * MINUTE)
    await expect(lock(page)).toHaveCount(0)
    await input(page).press('End')
  }
  await expect(input(page)).toHaveValue(DRAFT)
})

test('control: no typing for 15 minutes locks', async ({ page }) => {
  await setup(page)
  await page.clock.runFor(15 * MINUTE)
  await expect(lock(page)).toBeVisible()
  await fails(expect(lock(page)).toHaveCount(0, { timeout: 500 }))
})
