// Steps and checks shared by the Settings and lock screen specs.

const { expect } = require('@playwright/test')

const app = (page) => page.locator('.app-layout')
const lock = (page) => page.getByText('Ember is locked', { exact: true })

/** Positive control: passes only when `check` fails. */
const fails = (check) => expect(check).rejects.toThrow()

async function openSettingsTab(page, name) {
  await page.locator('.app-header-btn[aria-label="Open settings"]').click()
  await page.locator('.settings-tab', { hasText: name }).click()
}

/** Unlock from the lock screen. The spec mocks the PIN check. */
async function unlock(page) {
  await page.getByLabel('PIN', { exact: true }).fill('0000')
  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect(app(page)).toBeVisible()
}

/** With Settings open: swap to vault B of `mockVaults`. */
async function swapToVaultB(page) {
  await page.locator('.settings-tab', { hasText: 'Developer' }).click()
  await page.getByTestId('dev-vault-option-B').click()
  await expect(page.getByTestId('dev-vault-badge')).toHaveText('B')
}

module.exports = { app, lock, fails, openSettingsTab, unlock, swapToVaultB }
