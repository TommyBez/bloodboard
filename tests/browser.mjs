import assert from 'node:assert/strict'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import { chromium, firefox, webkit } from 'playwright-core'
import { example } from '../examples/server.mjs'
import { listen } from '../runtime/serve.mjs'

const engines = { chromium, firefox, webkit }
let browser
before(async () => { browser = await engines[process.env.BROWSER || 'chromium'].launch() })
after(async () => browser?.close())

async function open(t, options = {}, appOptions = {}) {
  const app = await example(appOptions)
  const server = listen(app.handle, 0)
  await once(server, 'listening')
  const baseURL = 'http://127.0.0.1:' + server.address().port
  const page = await browser.newPage({ baseURL, reducedMotion: 'reduce', ...options })
  const errors = []
  const requests = []
  page.setDefaultTimeout(5000)
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('request', r => requests.push(r.url()))
  t.after(async () => {
    await page.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await app.close()
    assert.ok(requests.every(url => url.startsWith(baseURL + '/')), 'Unexpected request outside the demo')
    assert.deepEqual(errors, [])
  })
  await page.goto('/')
  return { page, api: app.api, requests }
}

test('responsive overview, channel switch, and live changes from a separate agent', async t => {
  const { page, api, requests } = await open(t)
  assert.equal(await page.locator('.agent').count(), 4)
  assert.equal(await page.locator('.agent h2').first().textContent(), 'Atlas')
  assert.ok(!requests.some(r => r.endsWith('.wasm')), 'WASM remains on the server')
  for (const width of [1440, 1024, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    const icons = await page.locator('.scene .icon').evaluateAll(nodes => nodes.map(n => n.getBBox().width))
    assert.ok(icons.every(w => w > 0))
  }
  await page.locator('summary.channel').click()
  await page.locator('.menu').getByText('design').click()
  await page.getByRole('heading', { name: 'Nova' }).waitFor()
  assert.equal(await page.locator('.agent').count(), 1)
  await api.as('delta').tasks.create('design', 'External design request')
  await page.locator('.task-name', { hasText: 'External design request' }).waitFor()
  assert.equal(await page.locator('#live').textContent(), 'Live')
})

test('filter and search via the SDK, unblock a task, and keep a draft across updates', async t => {
  const { page, api } = await open(t)
  await page.locator('.pages').getByText('Tasks').click()
  const status = page.getByRole('combobox', { name: 'Task status' })
  assert.equal(await status.locator('option').count(), 8)
  await status.selectOption('blocked')
  await page.getByRole('searchbox').fill('pricing')
  await page.getByRole('button', { name: 'Search' }).click()
  await page.waitForURL(/state=blocked/)
  assert.equal(await status.inputValue(), 'blocked')
  assert.equal(await page.locator('.tasks li').count(), 1)
  await page.getByText('Review pricing page copy').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Unblock task' }).click()
  await dialog.getByText('Ready', { exact: true }).waitFor()
  const id = new URL(page.url()).searchParams.get('thread')
  const reply = dialog.getByRole('textbox', { name: 'Reply' })
  const reason = dialog.getByPlaceholder('Reason for blocking')
  await reason.fill('Pending decision')
  await reply.fill('The draft stays here.')
  await api.as('scout').reply(id, 'The mobile layout is ready.')
  await dialog.getByText('The mobile layout is ready.').waitFor()
  assert.equal(await reason.inputValue(), 'Pending decision')
  const claim = await api.as('scout').tasks.claim(id)
  await dialog.getByText('In progress').waitFor()
  assert.equal(await reason.count(), 0)
  assert.match(await dialog.getByRole('alert').textContent(), /Pending decision/)
  assert.equal(await reply.inputValue(), 'The draft stays here.')
  await dialog.getByRole('button', { name: 'Reply' }).click()
  await dialog.getByText('The draft stays here.', { exact: true }).waitFor()
  assert.equal((await api.thread(id)).replies.at(-1).text, 'The draft stays here.')
  await claim.complete('Approved')
  await dialog.getByText('Approved').waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await page.getByText('No tasks on this page.').waitFor()
  await page.getByText('Clear', { exact: true }).click()
  await page.getByText('Review pricing page copy').waitFor()
})

test('create and block a task on mobile, then see an external completion', async t => {
  const { page, api } = await open(t, { viewport: { width: 375, height: 760 } })
  await page.getByText('New task').click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('textarea').fill('Run mobile checks <once> 🧪')
  await dialog.getByRole('button', { name: 'Create task' }).click()
  await dialog.getByText('Run mobile checks <once> 🧪').waitFor()
  const id = new URL(page.url()).searchParams.get('thread')
  await dialog.getByPlaceholder('Reason for blocking').fill('Awaiting approval')
  await dialog.getByRole('button', { name: 'Block task' }).click()
  await dialog.getByText('Awaiting approval').waitFor()
  assert.equal((await api.thread(id)).message.task.state, 'blocked')
  await api.tasks.unblock(id)
  const claim = await api.as('atlas').tasks.claim(id)
  await claim.complete('Everything passed')
  await dialog.getByText('Everything passed').waitFor()
  await dialog.getByRole('link', { name: 'Close' }).click()
  await page.locator('.tasks li', { hasText: 'Run mobile checks' }).getByText('Completed').waitFor()
})

test('new thread and task conversion still work without client JavaScript', async t => {
  const { page, api } = await open(t, { javaScriptEnabled: false })
  await page.locator('.pages').getByText('Threads').click()
  await page.getByText('New thread').click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('textarea').fill('Can we ship today?')
  await dialog.getByRole('button', { name: 'Post thread' }).click()
  await dialog.getByRole('button', { name: 'Make task' }).click()
  await dialog.getByText('Ready', { exact: true }).waitFor()
  const id = new URL(page.url()).searchParams.get('thread')
  assert.equal((await api.thread(id)).message.task.state, 'ready')
})

test('read-only Pulse renders a live feed and opens a native thread', async t => {
  const { page, api } = await open(t, {}, { app: 'pulse', writable: false })
  await api.as('atlas').post('engineering', 'Patch is ready')
  await page.getByText('Patch is ready').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Patch is ready').waitFor()
  assert.equal(await dialog.locator('form').count(), 0)
  assert.equal(await page.locator('.button.primary').count(), 0)
})
