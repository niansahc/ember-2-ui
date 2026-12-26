// Every Settings tab is found by role and name, including below the mobile
// breakpoint where only the icon is drawn.

const { test, expect } = require('@playwright/test')
const { mockBootstrap } = require('./helpers/mock-bootstrap.cjs')

const NAMES = ['General', 'Appearance', 'Security', 'Memory', 'Features', 'About', 'Developer']

const tabNamed = (page, name) =>
  page.getByRole('tablist', { name: 'Settings sections' }).getByRole('tab', { name, exact: true })

async function openSettings(page, viewport) {
  await page.setViewportSize(viewport)
  await mockBootstrap(page)
  await page.route('**/developer/status', (route) =>
    route.fulfill({ json: { dev_mode: true, available_vaults: [] } }))
  await page.goto('/')
  await page.waitForSelector('.app-layout', { timeout: 15000 })
  // Not the header button: below the breakpoint it sits in the overflow menu.
  await page.keyboard.press('Control+,')
  await expect(page.getByTestId('settings-tab-developer')).toBeVisible()
}

const DESKTOP = { width: 1280, height: 800 }
const MOBILE = { width: 375, height: 800 }

test.describe('Settings tab names', () => {
  for (const [label, viewport] of [['desktop', DESKTOP], ['375px', MOBILE]]) {
    test(`${label}: each tab has its name`, async ({ page }) => {
      await openSettings(page, viewport)
      for (const name of NAMES) await expect(tabNamed(page, name)).toHaveCount(1)
      await tabNamed(page, 'Features').click()
      await expect(page.locator('#settings-panel-features')).toBeVisible()
    })
  }

  test('375px: the label takes no visible width', async ({ page }) => {
    await openSettings(page, MOBILE)
    for (const label of await page.locator('.settings-tab-label').all()) {
      const box = await label.boundingBox()
      expect(box?.width ?? 0).toBeLessThanOrEqual(1)
    }
  })

  test('control: with the label removed from the tree, the name lookup fails', async ({ page }) => {
    await openSettings(page, MOBILE)
    await page.addStyleTag({ content: '.settings-tab-label { display: none !important; }' })
    await expect(
      expect(tabNamed(page, 'Features')).toHaveCount(1, { timeout: 500 }),
    ).rejects.toThrow()
  })
})
