// The lock screen says "Incorrect PIN" only when the backend says so, and PIN
// recovery shows the backend's reason. Mocked (ADR 0001). Synthetic fixtures only.

const { test, expect } = require('@playwright/test')
const { mockBootstrap, gate } = require('./helpers/mock-bootstrap.cjs')

const CHECK_FAILED = "Couldn't check your PIN. Try again."
const LOCKED_OUT = 'Too many attempts. Try again in 5 minutes.'

const app = (page) => page.locator('.app-layout')
const pin = (page) => page.getByLabel('PIN', { exact: true })
const unlock = (page) => page.getByRole('button', { name: 'Unlock', exact: true })
const text = (page, value) => page.getByText(value, { exact: true })
const fails = (check) => expect(check).rejects.toThrow()

/** Boot to the lock screen. `state.reply` answers each PIN check. */
async function setup(page) {
  await mockBootstrap(page, { pinStatus: { pin_set: true }, preferences: { lock_on_launch: true } })
  const state = { reply: (route) => route.fulfill({ json: { valid: true } }), checks: 0 }
  await page.route('**/v1/security/pin/verify', (route) => {
    state.checks++
    return state.reply(route)
  })
  await page.goto('/')
  await expect(text(page, 'Ember is locked')).toBeVisible()
  return state
}

async function tryPin(page, value = '0000') {
  await pin(page).fill(value)
  await unlock(page).click()
}

const wrongPin = (route) => route.fulfill({ json: { valid: false, remaining_attempts: 2 } })

test.describe('Lock screen: the PIN check fails', () => {
  for (const [name, reply] of [
    ['503', (route) => route.fulfill({ status: 503, json: { detail: 'synthetic' } })],
    ['500', (route) => route.fulfill({ status: 500, body: 'synthetic' })],
    ['network failure', (route) => route.abort('failed')],
    ['a reply without true or false', (route) => route.fulfill({ json: {} })],
  ]) {
    test(`${name}: says it couldn't check, keeps the PIN and the attempts count`, async ({ page }) => {
      const state = await setup(page)
      state.reply = wrongPin
      await tryPin(page)
      await expect(text(page, '2 attempts remaining')).toBeVisible()

      state.reply = reply
      await tryPin(page, '1111')
      await expect(text(page, CHECK_FAILED)).toBeVisible()
      await expect(text(page, 'Incorrect PIN')).toHaveCount(0)
      await expect(pin(page)).toHaveValue('1111')
      await expect(text(page, '2 attempts remaining')).toBeVisible()
      await expect(app(page)).toHaveCount(0)

      state.reply = (route) => route.fulfill({ json: { valid: true } })
      await unlock(page).click()
      await expect(app(page)).toBeVisible()
    })
  }

  test('no answer: says so after 8 seconds', async ({ page }) => {
    await page.clock.install()
    const state = await setup(page)
    state.reply = () => {}
    await tryPin(page)
    await expect.poll(() => state.checks).toBe(1)
    await expect(text(page, CHECK_FAILED)).toHaveCount(0)
    await page.clock.runFor(9000)
    await expect(text(page, CHECK_FAILED)).toBeVisible()
    await expect(unlock(page)).toBeEnabled()
  })

  test('control: a wrong PIN says so, clears the box and shows the attempts left', async ({ page }) => {
    const state = await setup(page)
    state.reply = wrongPin
    await tryPin(page)
    await expect(text(page, 'Incorrect PIN')).toBeVisible()
    await expect(pin(page)).toHaveValue('')
    await expect(text(page, '2 attempts remaining')).toBeVisible()
    await fails(expect(text(page, 'Incorrect PIN')).toHaveCount(0, { timeout: 500 }))
    await expect(text(page, CHECK_FAILED)).toHaveCount(0)
  })

  test('control: 429 still shows the lockout', async ({ page }) => {
    const state = await setup(page)
    state.reply = (route) => route.fulfill({ status: 429, json: { detail: 'synthetic' } })
    await tryPin(page)
    await expect(text(page, LOCKED_OUT)).toBeVisible()
    await expect(unlock(page)).toBeDisabled()
  })

  test('a second submit while checking sends nothing; one after the reply does', async ({ page }) => {
    const state = await setup(page)
    const held = gate()
    state.reply = async (route) => { await held.promise; return wrongPin(route) }
    await pin(page).fill('0000')
    // Two submits in one tick, before React can disable the button.
    await page.locator('.lock-form').evaluate((form) => { form.requestSubmit(); form.requestSubmit() })
    await expect(unlock(page)).toBeDisabled()
    await pin(page).press('Enter')
    held.release()
    await expect(text(page, 'Incorrect PIN')).toBeVisible()
    expect(state.checks).toBe(1)
    await tryPin(page)
    await expect.poll(() => state.checks).toBe(2)
  })

  test('mobile 375px: the message fits', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 })
    const state = await setup(page)
    state.reply = (route) => route.abort('failed')
    await tryPin(page)
    await expect(text(page, CHECK_FAILED)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  })
})
