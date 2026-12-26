// Settings > Features > Context length. GET /model and /v1/preferences are mocked
// (ADR 0001); this lane proves the UI half of context_length_default.
// Synthetic fixtures only.

const { test, expect } = require('@playwright/test')
const { mockBootstrap, gate } = require('./helpers/mock-bootstrap.cjs')

const DEFAULTS = { 'qwen3:8b': 16384, 'llama3.2:3b': 3276 }

const select = (page) => page.getByLabel('Context length tokens')
const defaultEntry = (page) => select(page).locator('option[value=""]')
const isBareModel = (request) => /\/model\/?$/.test(new URL(request.url()).pathname)

/**
 * Stateful /model and /v1/preferences. `patches` collects every PATCH body that
 * carries context_length. `onModelGet` may hold or replace a GET /model reply.
 */
async function setup(page, { saved = null, older = false, onModelGet } = {}) {
  await mockBootstrap(page)
  const state = { model: 'qwen3:8b', saved, failPreferences: false, patches: [] }

  await page.route('**/model', async (route, request) => {
    if (!isBareModel(request)) return route.fallback()
    if (request.method() === 'POST') {
      state.model = request.postDataJSON().model
      return route.fulfill({ json: { ok: true, model: state.model } })
    }
    const body = { model: state.model, available: Object.keys(DEFAULTS) }
    if (!older) body.context_length_default = DEFAULTS[state.model]
    if (onModelGet) await onModelGet()
    return route.fulfill({ json: body })
  })

  await page.route('**/v1/preferences', async (route, request) => {
    if (request.method() === 'PATCH') {
      const patch = request.postDataJSON()
      if ('context_length' in patch) {
        state.patches.push(patch)
        state.saved = patch.context_length
      }
    } else if (state.failPreferences) {
      return route.fulfill({ status: 500, json: { detail: 'synthetic' } })
    }
    return route.fulfill({
      json: {
        first_run_tour_complete: true,
        onboarding_complete: true,
        pin_setup_dismissed: true,
        vision_enabled: true,
        vision_model: 'llama3.2-vision:11b',
        context_length: state.saved,
      },
    })
  })

  await page.goto('/')
  await page.waitForSelector('.app-layout', { timeout: 15000 })
  return state
}

async function openSettings(page) {
  await page.locator('.app-header-btn[aria-label="Open settings"]').click()
  await expect(page.locator('.settings-tabs')).toBeVisible()
}

// By text, not accessible name: the tab labels are display:none on mobile.
const tab = (page, name) => page.locator('.settings-tab', { hasText: name })
const closeSettings = (page) => page.locator('[aria-label="Close settings"], .settings-close-btn').first().click()

async function openRow(page) {
  await openSettings(page)
  await tab(page, 'Features').click()
  await expect(select(page)).toBeVisible()
}

test.describe('Settings context length', () => {
  test('opening and closing Settings sends no context_length PATCH', async ({ page }) => {
    const state = await setup(page)
    await openRow(page)
    await expect(select(page)).toBeEnabled()
    await expect(defaultEntry(page)).toHaveText('Default (16384)')
    await expect(select(page)).toHaveValue('')
    await closeSettings(page)
    // A second open gives a late write from the first one time to show up.
    await openRow(page)
    await expect(select(page)).toBeEnabled()
    expect(state.patches).toHaveLength(0)
  })

  test('control: choosing 8192 sends one context_length PATCH', async ({ page }) => {
    const state = await setup(page)
    await openRow(page)
    await expect(select(page)).toBeEnabled()
    await select(page).selectOption('8192')
    await expect.poll(() => state.patches).toEqual([{ context_length: 8192 }])
    // The zero-PATCH assertion above fails once a PATCH happens.
    expect(() => expect(state.patches).toHaveLength(0)).toThrow()
  })

  test('choosing Default sends null', async ({ page }) => {
    const state = await setup(page, { saved: 8192 })
    await openRow(page)
    await expect(select(page)).toHaveValue('8192')
    await select(page).selectOption('')
    await expect.poll(() => state.patches).toEqual([{ context_length: null }])
  })

  test('the Default number updates after a model switch', async ({ page }) => {
    await setup(page)
    await openRow(page)
    await expect(defaultEntry(page)).toHaveText('Default (16384)')
    await tab(page, 'General').click()
    await page.locator('.model-list-item', { hasText: 'llama3.2:3b' }).click()
    await expect(page.locator('.model-list-item-active', { hasText: 'llama3.2:3b' })).toBeVisible()
    await tab(page, 'Features').click()
    await expect(defaultEntry(page)).toHaveText('Default (3276)')
  })

  test('a late reply for an earlier switch does not overwrite the number', async ({ page }) => {
    const held = gate()
    let holdNext = false
    let holding = false
    await setup(page, {
      onModelGet: async () => {
        if (!holdNext) return
        holdNext = false
        holding = true
        await held.promise
      },
    })
    await openSettings(page)
    const item = (name) => page.locator('.model-list-item', { hasText: name })
    await expect(item('llama3.2:3b')).toBeVisible()
    holdNext = true
    await item('llama3.2:3b').click() // its confirming GET is held
    await expect.poll(() => holding).toBe(true)
    const confirmed = page.waitForResponse((r) => isBareModel(r.request()) && r.request().method() === 'GET')
    await item('qwen3:8b').click()
    await confirmed
    const late = page.waitForResponse((r) => isBareModel(r.request()) && r.request().method() === 'GET')
    held.release()
    await (await late).finished()
    await tab(page, 'Features').click()
    await expect(defaultEntry(page)).toHaveText('Default (16384)')
  })

  test('a saved number that is not listed is added and selected', async ({ page }) => {
    await setup(page, { saved: 6553 })
    await openRow(page)
    await expect(select(page)).toHaveValue('6553')
    await expect(select(page).locator('option[value="6553"]')).toHaveCount(1)
  })

  test('older backend without context_length_default: the entry reads "Default"', async ({ page }) => {
    await setup(page, { older: true })
    await openRow(page)
    await expect(select(page)).toBeEnabled()
    await expect(defaultEntry(page)).toHaveText('Default')
  })

  test('failed preferences request on reopen disables the row', async ({ page }) => {
    const state = await setup(page, { saved: 8192 })
    await openRow(page)
    await expect(select(page)).toBeEnabled()
    await closeSettings(page)
    state.failPreferences = true
    await openRow(page)
    await expect(select(page)).toBeDisabled()
    await expect(select(page)).toHaveValue('')
  })

  test('mobile 375px: the row fits with no horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    await setup(page)
    await openRow(page)
    await expect(defaultEntry(page)).toHaveText('Default (16384)')
    const box = await select(page).boundingBox()
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(375)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
})
