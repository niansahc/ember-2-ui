// "Forgot PIN?" shows why a reset was refused. Mocked (ADR 0001). Synthetic
// fixtures only. The API key header is covered in src/api/ember.test.js.

const { test, expect } = require('@playwright/test')
const { mockBootstrap } = require('./helpers/mock-bootstrap.cjs')

const RESET_FAILED = "Couldn't reset your PIN. Try again."
const text = (page, value) => page.getByText(value, { exact: true })

async function recover(page, reply) {
  await mockBootstrap(page, { pinStatus: { pin_set: true }, preferences: { lock_on_launch: true } })
  await page.route('**/v1/security/pin/recover', reply)
  await page.goto('/')
  await page.getByRole('button', { name: 'Forgot PIN?' }).click()
  await page.getByLabel('Recovery passphrase').fill('synthetic passphrase')
  await page.getByLabel('New PIN', { exact: true }).fill('0000')
  await page.getByLabel('Confirm new PIN').fill('0000')
  await page.getByRole('button', { name: 'Reset PIN' }).click()
}

test.describe('PIN recovery', () => {
  for (const [status, detail] of [
    [403, 'Cross-site request rejected'],
    [403, 'Invalid recovery passphrase'],
    [503, 'PIN service unavailable. Try again.'],
    [401, 'Invalid or missing API key'],
  ]) {
    test(`${status}: shows "${detail}"`, async ({ page }) => {
      await recover(page, (route) => route.fulfill({ status, json: { detail } }))
      await expect(text(page, detail)).toBeVisible()
    })
  }

  for (const [name, reply] of [
    ['a refusal without a reason', (route) => route.fulfill({ status: 500, body: 'synthetic' })],
    ['a reason that is not text', (route) => route.fulfill({ status: 422, json: { detail: [{ loc: ['body'] }] } })],
    ['network failure', (route) => route.abort('failed')],
  ]) {
    test(`${name}: shows the general message`, async ({ page }) => {
      await recover(page, reply)
      await expect(text(page, RESET_FAILED)).toBeVisible()
    })
  }

  test('429 keeps its message', async ({ page }) => {
    await recover(page, (route) => route.fulfill({ status: 429, json: { detail: 'synthetic' } }))
    await expect(text(page, 'Too many attempts. Try again in 5 minutes.')).toBeVisible()
  })

  test('control: a good reset shows success and no error', async ({ page }) => {
    await recover(page, (route) => route.fulfill({ json: { status: 'ok' } }))
    await expect(text(page, 'PIN updated. Returning to login.')).toBeVisible()
    await expect(text(page, RESET_FAILED)).toHaveCount(0)
    await expect(text(page, 'Ember is locked')).toBeVisible()
  })
})
