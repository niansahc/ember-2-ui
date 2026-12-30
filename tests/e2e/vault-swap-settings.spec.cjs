// A vault swap must not leave the old vault's records or settings on screen in
// Settings. Mocked (ADR 0001). Synthetic fixtures only.

const { test, expect } = require('@playwright/test')
const { mockBootstrap } = require('./helpers/mock-bootstrap.cjs')

const DEV_STATUS = {
  dev_mode: true,
  active_vault: { label: 'A', path: 'C:\\synthetic_a' },
  available_vaults: [
    { label: 'A', path: 'C:\\synthetic_a' },
    { label: 'B', path: 'C:\\synthetic_b' },
  ],
}
const record = (id, value) => ({ id, value, confirmed: false, metadata: { taxonomy_category: 'character' } })
const VAULTS = {
  A: { style: 'casual', records: [record('rec_a', 'Synthetic value A')], bytes: 1024 },
  B: { style: 'thoughtful', records: [record('rec_b', 'Synthetic value B')], bytes: 2048 },
}

const text = (page, value) => page.getByText(value, { exact: true })
const tab = (page, name) => page.locator('.settings-tab', { hasText: name })
const radio = (page, value) => page.locator(`input[value="${value}"]`)

async function setup(page) {
  await mockBootstrap(page)
  const state = { vault: 'A', prefsFail: false }
  await page.route('**/v1/developer/status', (route) => route.fulfill({ json: DEV_STATUS }))
  await page.route('**/v1/developer/vault/swap', (route) => {
    state.vault = 'B'
    state.onSwap?.()
    return route.fulfill({ json: { active_vault: 'C:\\synthetic_b', label: 'B' } })
  })
  await page.route('**/v1/preferences', (route, request) => {
    if (request.method() !== 'GET') return route.fulfill({ json: {} })
    if (state.prefsFail) return route.fulfill({ status: 500, json: { detail: 'synthetic' } })
    return route.fulfill({
      json: {
        first_run_tour_complete: true,
        onboarding_complete: true,
        pin_setup_dismissed: true,
        vision_enabled: true,
        vision_model: 'llava:13b',
        conversational_style: VAULTS[state.vault].style,
      },
    })
  })
  await page.route('**/v1/lodestone', (route) => route.fulfill({ json: { records: VAULTS[state.vault].records } }))
  await page.route('**/v1/vault/storage', (route) => route.fulfill({ json: { current_bytes: VAULTS[state.vault].bytes } }))
  await page.goto('/')
  await page.waitForSelector('.app-layout', { timeout: 15000 })
  await page.locator('.app-header-btn[aria-label="Open settings"]').click()
  return state
}

async function openMemory(page) {
  await tab(page, 'Memory').click()
  const expand = page.getByRole('button', { name: 'View Lodestone Values' })
  if (await expand.getAttribute('aria-expanded') === 'false') await expand.click()
}

async function swap(page) {
  await tab(page, 'Developer').click()
  await page.getByTestId('dev-vault-option-B').click()
  await expect(page.getByTestId('dev-vault-badge')).toHaveText('B')
}

test.describe('Settings after a vault swap', () => {
  test("shows the new vault's records and storage, not the old ones", async ({ page }) => {
    await setup(page)
    await openMemory(page)
    await expect(text(page, 'Synthetic value A')).toBeVisible()
    await expect(text(page, '1.0 KB')).toBeVisible()
    await swap(page)
    await openMemory(page)
    await expect(text(page, 'Synthetic value B')).toBeVisible()
    await expect(text(page, 'Synthetic value A')).toHaveCount(0)
    await expect(text(page, '2.0 KB')).toBeVisible()
    await expect(text(page, '1.0 KB')).toHaveCount(0)
  })

  test('control: without a swap the records stay', async ({ page }) => {
    await setup(page)
    await openMemory(page)
    await expect(text(page, 'Synthetic value A')).toBeVisible()
    await tab(page, 'Developer').click()
    await openMemory(page)
    await expect(text(page, 'Synthetic value A')).toBeVisible()
    await expect(text(page, 'Synthetic value B')).toHaveCount(0)
  })

  test('an open "Add value" form does not carry over', async ({ page }) => {
    await setup(page)
    await openMemory(page)
    await page.getByRole('button', { name: '+ Add value' }).first().click()
    const box = page.getByPlaceholder('Write a value statement...')
    await box.fill('synthetic draft')
    // Control: it does survive changing tabs.
    await tab(page, 'Developer').click()
    await openMemory(page)
    await expect(box).toHaveValue('synthetic draft')
    await swap(page)
    await openMemory(page)
    await expect(text(page, 'Synthetic value B')).toBeVisible()
    await expect(box).toHaveCount(0)
  })

  test("the preference rows show the new vault's values", async ({ page }) => {
    await setup(page)
    await expect(radio(page, 'casual')).toBeChecked()
    await swap(page)
    await tab(page, 'General').click()
    await expect(radio(page, 'thoughtful')).toBeChecked()
    await expect(radio(page, 'casual')).not.toBeChecked()
  })

  test('a failed load after the swap shows no old value', async ({ page }) => {
    const state = await setup(page)
    await expect(radio(page, 'casual')).toBeChecked()
    state.onSwap = () => { state.prefsFail = true }
    await swap(page)
    await tab(page, 'General').click()
    await expect(text(page, "Couldn't load this setting.")).toBeVisible()
    await expect(radio(page, 'casual')).not.toBeChecked()
  })
})
