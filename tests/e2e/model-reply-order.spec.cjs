// Only the newest GET /model reply may set the current model, the context
// default and the header. /model, preferences and provider keys are mocked
// (ADR 0001). Synthetic fixtures only.

const { test, expect } = require('@playwright/test')
const { mockBootstrap, gate } = require('./helpers/mock-bootstrap.cjs')

const DEFAULTS = { 'qwen3:8b': 16384, 'llama3.2:3b': 3276 }
const CLOUD = { id: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5' }

const isBareModel = (request) => /\/model\/?$/.test(new URL(request.url()).pathname)
const item = (page, name) => page.locator('.model-list-item', { hasText: name })
const activeItem = (page, name) => page.locator('.model-list-item-active', { hasText: name })
const header = (page) => page.locator('.app-model-indicator')
const headerReads = (model) => `Current model: ${model}. Click to change.`
const tab = (page, name) => page.locator('.settings-tab', { hasText: name })
const defaultEntry = (page) => page.getByLabel('Context length tokens').locator('option[value=""]')
const closeSettings = (page) => page.getByLabel('Close settings').click()
const openSettings = (page) => page.locator('.app-header-btn[aria-label="Open settings"]').click()

async function setup(page) {
  await mockBootstrap(page)
  const state = { model: 'qwen3:8b', holdGet: null, holdPost: {} }

  await page.route('**/provider-key/*', (route) => route.fulfill({ json: { configured: true } }))
  await page.route('**/model', async (route, request) => {
    if (!isBareModel(request)) return route.fallback()
    if (request.method() === 'POST') {
      const { model } = request.postDataJSON()
      await state.holdPost[model]?.promise
      state.model = model
      return route.fulfill({ json: { ok: true, model } })
    }
    // The body is fixed before any hold, so a held reply is an old one.
    const body = {
      model: state.model,
      available: Object.keys(DEFAULTS),
      context_length_default: DEFAULTS[state.model],
    }
    const held = state.holdGet
    state.holdGet = null
    if (held) {
      held.arrived = true
      await held.promise
    }
    return route.fulfill({ json: body })
  })

  await page.goto('/')
  await page.waitForSelector('.app-layout', { timeout: 15000 })
  return state
}

/** Holds the next GET /model. release() resolves once the page has handled the reply. */
function holdNextGet(page, state) {
  const held = gate()
  state.holdGet = held
  return {
    arrived: () => expect.poll(() => held.arrived).toBe(true),
    async release() {
      const response = page.waitForResponse((r) => isBareModel(r.request()) && r.request().method() === 'GET')
      held.release()
      await (await response).finished()
      await page.evaluate(() => new Promise((r) => setTimeout(r, 100)))
    },
  }
}

const confirmedSwitch = (page) =>
  page.waitForResponse((r) => isBareModel(r.request()) && r.request().method() === 'GET')

test.describe('Model reply order', () => {
  test('two switches, first reply last: the second model stays', async ({ page }) => {
    const state = await setup(page)
    await openSettings(page)
    await expect(activeItem(page, 'qwen3:8b')).toBeVisible()

    const late = holdNextGet(page, state)
    await item(page, 'llama3.2:3b').click()
    await late.arrived()
    const confirmed = confirmedSwitch(page)
    await item(page, 'qwen3:8b').click()
    await (await confirmed).finished()
    await late.release()

    await expect(activeItem(page, 'qwen3:8b')).toBeVisible()
    await expect(header(page)).toHaveAttribute('aria-label', headerReads('qwen3:8b'))
    await tab(page, 'Features').click()
    await expect(defaultEntry(page)).toHaveText('Default (16384)')
  })

  test('control: a held switch reply with no later switch applies', async ({ page }) => {
    const state = await setup(page)
    await openSettings(page)
    await expect(activeItem(page, 'qwen3:8b')).toBeVisible()

    const late = holdNextGet(page, state)
    await item(page, 'llama3.2:3b').click()
    await late.arrived()
    await late.release()

    await expect(header(page)).toHaveAttribute('aria-label', headerReads('llama3.2:3b'))
    await expect(
      expect(activeItem(page, 'qwen3:8b')).toBeVisible({ timeout: 500 }),
    ).rejects.toThrow()
  })

  test('a cloud model picked while the open-time reply is held stays', async ({ page }) => {
    const state = await setup(page)
    const late = holdNextGet(page, state)
    await openSettings(page)
    await late.arrived()

    await page.locator('.model-tab', { hasText: 'Cloud' }).click()
    const confirmed = confirmedSwitch(page)
    await item(page, CLOUD.name).click()
    await (await confirmed).finished()
    await late.release()

    await expect(activeItem(page, CLOUD.name)).toBeVisible()
    await expect(header(page)).toHaveAttribute('aria-label', headerReads(CLOUD.id))
  })

  test('control: with no pick, the held open-time reply applies to the list and header', async ({ page }) => {
    const state = await setup(page)
    state.model = 'llama3.2:3b' // changed elsewhere; the header still has the boot value
    const late = holdNextGet(page, state)
    await openSettings(page)
    await late.arrived()
    await late.release()

    await expect(activeItem(page, 'llama3.2:3b')).toBeVisible()
    await expect(header(page)).toHaveAttribute('aria-label', headerReads('llama3.2:3b'))
  })

  test('a close-time reply arriving after a later switch leaves the header alone', async ({ page }) => {
    const state = await setup(page)
    await openSettings(page)
    await expect(activeItem(page, 'qwen3:8b')).toBeVisible()

    const late = holdNextGet(page, state)
    await closeSettings(page)
    await late.arrived()
    await openSettings(page)
    await item(page, 'llama3.2:3b').click()
    await expect(header(page)).toHaveAttribute('aria-label', headerReads('llama3.2:3b'))
    await late.release()

    await expect(header(page)).toHaveAttribute('aria-label', headerReads('llama3.2:3b'))
  })

  test('control: with no later switch, the close-time reply applies', async ({ page }) => {
    const state = await setup(page)
    await openSettings(page)
    await expect(activeItem(page, 'qwen3:8b')).toBeVisible()

    state.model = 'llama3.2:3b'
    const late = holdNextGet(page, state)
    await closeSettings(page)
    await late.arrived()
    await late.release()

    await expect(header(page)).toHaveAttribute('aria-label', headerReads('llama3.2:3b'))
  })

  test('switches applied by the server in reverse order: the UI shows the server model', async ({ page }) => {
    const state = await setup(page)
    await openSettings(page)
    await expect(activeItem(page, 'qwen3:8b')).toBeVisible()

    state.holdPost['llama3.2:3b'] = gate()
    await item(page, 'llama3.2:3b').click()
    const confirmed = confirmedSwitch(page)
    await item(page, 'qwen3:8b').click()
    await (await confirmed).finished()
    state.holdPost['llama3.2:3b'].release()

    await expect(activeItem(page, 'llama3.2:3b')).toBeVisible()
    await expect(header(page)).toHaveAttribute('aria-label', headerReads('llama3.2:3b'))
    await tab(page, 'Features').click()
    await expect(defaultEntry(page)).toHaveText('Default (3276)')
  })
})
