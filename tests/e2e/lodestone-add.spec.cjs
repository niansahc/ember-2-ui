// "Add value" in Settings > Memory must save. Mocked (ADR 0001). Synthetic
// fixtures only.

const { test, expect } = require('@playwright/test')
const { mockBootstrap } = require('./helpers/mock-bootstrap.cjs')

const VALUE = 'Synthetic added value'

async function addValue(page, reply) {
  await mockBootstrap(page)
  const posts = []
  await page.route('**/v1/lodestone', (route, request) => {
    if (request.method() !== 'POST') return route.fulfill({ json: { records: [] } })
    posts.push(request.postDataJSON())
    return reply(route)
  })
  await page.goto('/')
  await page.waitForSelector('.app-layout', { timeout: 15000 })
  await page.locator('.app-header-btn[aria-label="Open settings"]').click()
  await page.locator('.settings-tab', { hasText: 'Memory' }).click()
  await page.getByRole('button', { name: 'View Lodestone Values' }).click()
  await page.getByRole('button', { name: '+ Add value' }).first().click()
  await page.getByPlaceholder('Write a value statement...').fill(VALUE)
  await page.locator('.lodestone-add-form').getByRole('button', { name: 'Save' }).click()
  return posts
}

const added = (page) => page.locator('.lodestone-value', { hasText: VALUE })

test('a new Lodestone value is sent and shown', async ({ page }) => {
  const posts = await addValue(page, (route) => route.fulfill({
    json: { status: 'created', record: { id: 'rec_new', value: VALUE, confirmed: true, metadata: { taxonomy_category: 'character' } } },
  }))
  await expect(added(page)).toBeVisible()
  await expect(page.locator('.lodestone-add-form')).toHaveCount(0)
  expect(posts).toEqual([{ value: VALUE, taxonomy_category: 'character', source: 'user_input' }])
})

test('control: a refused one is not shown, and the text stays in the form', async ({ page }) => {
  const posts = await addValue(page, (route) => route.fulfill({ status: 503, json: { detail: 'synthetic' } }))
  await expect.poll(() => posts.length).toBe(1)
  await expect(added(page)).toHaveCount(0)
  await expect(page.getByPlaceholder('Write a value statement...')).toHaveValue(VALUE)
})
