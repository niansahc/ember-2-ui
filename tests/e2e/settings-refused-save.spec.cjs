// A refused preference save must go back to the last saved value and say so.
// Mocked (ADR 0001). Synthetic fixtures only.

const { test, expect } = require('@playwright/test')
const { mockBootstrap, gate } = require('./helpers/mock-bootstrap.cjs')

const SAVE_ERROR = "Couldn't save this setting. Try again."
const SURVEY_ERROR = "Couldn't open the survey. Try again."
const PREFS = {
  conversational_style: 'casual',
  lock_on_launch: false,
  idle_lock_enabled: true,
  idle_timeout: 30,
  web_search: true,
  web_search_autonomous: false,
  vision_enabled: true,
  vision_model: 'llava:13b',
  context_length: 8192,
  deviation_enabled: false,
}

const errors = (page) => page.getByText(SAVE_ERROR, { exact: true })
const fails = (check) => expect(check).rejects.toThrow()

// The native input is sr-only with no size, so a normal click misses it.
const flip = (name, key, before) => ({
  key,
  control: (page) => page.locator(`label[aria-label="${name}"] input`),
  change: (el) => el.evaluate((input) => input.click()),
  shows: (el, saved) => expect(el).toBeChecked({ checked: saved ? !before : before }),
  sent: !before,
})
const pick = (name, key, before, after, value = after) => ({
  key,
  control: (page) => page.getByLabel(name, { exact: true }),
  change: (el) => el.selectOption(after),
  shows: (el, saved) => expect(el).toHaveValue(saved ? after : before),
  sent: value,
})
const CONTROLS = [
  {
    tab: 'General',
    key: 'conversational_style',
    control: (page) => page.locator('input[value="thoughtful"]'),
    change: (el) => el.evaluate((input) => input.click()),
    shows: (el, saved) => expect(el).toBeChecked({ checked: saved }),
    sent: 'thoughtful',
  },
  { tab: 'Security', ...flip('Toggle lock on launch', 'lock_on_launch', false) },
  { tab: 'Security', ...flip('Toggle idle lock', 'idle_lock_enabled', true) },
  { tab: 'Security', ...pick('Idle timeout minutes', 'idle_timeout', '30', '5', 5) },
  { tab: 'Features', ...flip('Toggle web search', 'web_search', true) },
  { tab: 'Features', ...flip('Toggle autonomous web search', 'web_search_autonomous', false) },
  { tab: 'Features', ...flip('Toggle vision model', 'vision_enabled', true) },
  { tab: 'Features', ...pick('Vision model', 'vision_model', 'llava:13b', 'llama3.2-vision:11b') },
  { tab: 'Features', ...pick('Context length tokens', 'context_length', '8192', '4096', 4096) },
  { tab: 'Features', ...flip('Toggle deviation detection', 'deviation_enabled', false) },
]

/** `state.reply(body)` answers each PATCH: a status, or a promise of one, or 'abort'. */
async function setup(page) {
  await mockBootstrap(page, {
    preferences: PREFS,
    model: { available: ['qwen3:8b', 'llava:13b', 'llama3.2-vision:11b'] },
  })
  const state = { patches: [], reply: () => 200 }
  await page.route('**/v1/preferences', async (route, request) => {
    if (request.method() !== 'PATCH') return route.fallback()
    const body = request.postDataJSON()
    state.patches.push(body)
    const reply = await state.reply(body)
    if (reply === 'abort') return route.abort('failed')
    return route.fulfill({ status: reply, json: reply === 200 ? { ...PREFS, ...body } : { detail: 'synthetic' } })
  })
  await page.goto('/')
  await page.waitForSelector('.app-layout', { timeout: 15000 })
  return state
}

async function openTab(page, name) {
  await page.locator('.app-header-btn[aria-label="Open settings"]').click()
  await page.locator('.settings-tab', { hasText: name }).click()
}

test.describe('Refused preference saves', () => {
  for (const { tab, key, control, change, shows, sent } of CONTROLS) {
    test(`${key}: a refused save goes back and says so`, async ({ page }) => {
      const state = await setup(page)
      state.reply = () => 503
      await openTab(page, tab)
      await expect(control(page)).toBeEnabled()
      await change(control(page))
      await expect(errors(page)).toHaveCount(1)
      await shows(control(page), false)
      expect(state.patches).toEqual([{ [key]: sent }])
    })

    test(`control: ${key}: a good save keeps the new value with no error`, async ({ page }) => {
      const state = await setup(page)
      await openTab(page, tab)
      await expect(control(page)).toBeEnabled()
      await change(control(page))
      await expect.poll(() => state.patches).toEqual([{ [key]: sent }])
      await shows(control(page), true)
      await fails(expect(errors(page)).toHaveCount(1, { timeout: 500 }))
    })
  }

  test('a network failure goes back too, and a good retry clears the message', async ({ page }) => {
    const state = await setup(page)
    state.reply = () => 'abort'
    await openTab(page, 'Security')
    const { control, change, shows } = CONTROLS[1]
    await expect(control(page)).toBeEnabled()
    await change(control(page))
    await expect(errors(page)).toHaveCount(1)
    await shows(control(page), false)
    state.reply = () => 200
    await change(control(page))
    await expect(errors(page)).toHaveCount(0)
    await shows(control(page), true)
  })

  test('a late refusal of an older change does not undo a newer saved one', async ({ page }) => {
    const state = await setup(page)
    const held = gate()
    state.reply = async (body) => {
      if (body.idle_timeout !== 5) return 200
      await held.promise
      return 503
    }
    await openTab(page, 'Security')
    const timeout = page.getByLabel('Idle timeout minutes')
    await timeout.selectOption('5')
    await timeout.selectOption('60')
    await expect.poll(() => state.patches.length).toBe(2)
    const late = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.status() === 503)
    held.release()
    await (await late).finished()
    await fails(expect(errors(page)).toHaveCount(1, { timeout: 500 }))
    await expect(timeout).toHaveValue('60')
  })

  test('mobile 375px: the message fits', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 })
    const state = await setup(page)
    state.reply = () => 503
    await openTab(page, 'Features')
    for (const { control, change } of CONTROLS.filter((c) => c.tab === 'Features' && c.key !== 'vision_model')) {
      await expect(control(page)).toBeEnabled()
      await change(control(page))
    }
    await expect(errors(page)).toHaveCount(5)
    const overflow = await page.locator('.settings-content').evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
})

test.describe('Edit Onboarding Survey', () => {
  const survey = (page) => page.getByRole('button', { name: 'Edit Onboarding Survey' })
  const surveyError = (page) => page.getByText(SURVEY_ERROR, { exact: true })

  async function countLoads(page) {
    const loads = []
    page.on('request', (r) => { if (r.isNavigationRequest()) loads.push(r.url()) })
    return loads
  }

  test('a refused save says so and does not reload', async ({ page }) => {
    const state = await setup(page)
    const loads = await countLoads(page)
    state.reply = () => 503
    await openTab(page, 'Memory')
    await survey(page).click()
    await expect(surveyError(page)).toBeVisible()
    await page.evaluate(() => new Promise((r) => setTimeout(r, 300)))
    expect(loads).toHaveLength(0)
    await expect(page.locator('.settings-page')).toBeVisible()
  })

  test('control: a good save reloads the page', async ({ page }) => {
    await setup(page)
    const loads = await countLoads(page)
    await openTab(page, 'Memory')
    await survey(page).click()
    await expect.poll(() => loads.length).toBe(1)
    await expect(surveyError(page)).toHaveCount(0)
  })
})
