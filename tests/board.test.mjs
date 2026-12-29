import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { block, board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { createDashboard } from 'bloodboard'
import { example } from '../examples/server.mjs'
import { snapshot } from '../runtime/board.mjs'
import { loadRenderer } from '../runtime/wasm.mjs'

const origin = 'http://127.0.0.1:3080'
const wasm = new URL('../.build/console.wasm', import.meta.url)
const request = (path, body, from = origin) => new Request(origin + path, body && {
  method: 'POST', headers: { origin: from }, body: new URLSearchParams(body),
})

async function fixture(t, options = {}) {
  const backend = local({ memory: true })
  t.after(async () => { await setImmediate(); await backend.close() })
  const api = board({ backend })
  const handle = await createDashboard({ board: api, wasm, channels: ['dev', 'dev/api'], writable: true, ...options })
  return {
    api, handle,
    get: path => handle(request(path)),
    post: (body, path = '/', from) => handle(request(path, body, from)),
  }
}

test('the Blood module declares its routes and the example renders native Board data', async t => {
  const { routes } = await loadRenderer(wasm)
  assert.deepEqual([...routes.keys()], ['/', '/tasks', '/threads', '/activity'])
  const app = await example()
  t.after(app.close)
  const page = await app.handle(request('/'))
  const doc = await page.text()
  assert.equal(page.status, 200)
  assert.equal(page.headers.get('cache-control'), 'no-store')
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.match(doc, /Agent overview/)
  assert.match(doc, /Atlas/)
  assert.match(doc, /Demo board/)
  assert.match(doc, /<h2>Recent activity/)
  assert.equal(doc.match(/class="agent tone-/g).length, 4)
  assert.equal((await app.handle(request('/not-a-page'))).status, 404)
  assert.equal((await app.handle(request('/.board/local.db'))).status, 404)
})

test('an events-only dashboard uses a single SDK feed request and no summary reads', async t => {
  const backend = local({ memory: true })
  t.after(async () => { await setImmediate(); await backend.close() })
  const team = board({ backend })
  await team.post('dev', 'A new build is ready')
  const calls = []
  const traced = { as(profile, opts) {
    const scoped = team.as(profile, opts)
    return {
      poll: (...args) => { calls.push('poll'); return scoped.poll(...args) },
      threads: (...args) => { calls.push('threads'); return scoped.threads(...args) },
    }
  } }
  const handle = await createDashboard({
    board: traced, channels: ['dev'], wasm: new URL('../.build/pulse.wasm', import.meta.url),
  })
  const doc = await (await handle(request('/'))).text()
  assert.match(doc, /A new build is ready/)
  assert.match(doc, /Pulse/)
  assert.doesNotMatch(doc, /class="pages"/)
  assert.deepEqual(calls, ['poll'])
  assert.equal((await handle(request('/tasks'))).status, 404)
})

test('a task, reply, hold, and release persist through the native SDK', async t => {
  const { api, get, post } = await fixture(t)
  const result = await post({ action: 'task', text: 'Ship the docs' }, '/tasks?compose=task')
  assert.equal(result.status, 303)
  const url = new URL(result.headers.get('location'), origin)
  const id = url.searchParams.get('thread')
  assert.equal(url.searchParams.has('compose'), false)
  assert.equal((await api.thread(id)).message.task.state, 'ready')
  assert.equal((await post({ action: 'reply', id, text: 'Needs approval.' })).status, 303)
  assert.equal((await api.thread(id)).replies[0].text, 'Needs approval.')
  assert.equal((await post({ action: 'block', id, text: 'Waiting on approval.' })).status, 303)
  assert.equal((await api.thread(id)).message.task.state, 'blocked')
  assert.match(await (await get('/tasks?thread=' + id)).text(), /Waiting on approval./)
  assert.equal((await post({ action: 'unblock', id })).status, 303)
  assert.equal((await api.thread(id)).message.task.state, 'ready')
  assert.equal((await post({ action: 'task', text: '  ' })).status, 400)
  assert.equal((await post({ action: 'unsupported', id })).status, 400)
})

test('convert a thread in place, follow a claim, and reopen a failed task', async t => {
  const { api, post, get } = await fixture(t)
  const created = await post({ action: 'post', text: 'Run integration tests' })
  const id = new URL(created.headers.get('location'), origin).searchParams.get('thread')
  assert.equal((await post({ action: 'convert', id })).status, 303)
  const claim = await api.as('delta').tasks.claim(id)
  const doc = await (await get('/tasks?state=claimed&thread=' + id)).text()
  assert.match(doc, /Delta/)
  assert.ok(!doc.includes(claim.token))
  assert.equal((await post({ action: 'block', id, text: 'outdated edit' })).status, 409)
  await claim.fail('Missing env')
  assert.match(await (await get('/tasks?thread=' + id)).text(), /Missing env/)
  assert.equal((await post({ action: 'reopen', id })).status, 303)
  assert.equal((await api.thread(id)).message.task.state, 'ready')
})

test('the Board label and text filters work with task state and channel paths', async t => {
  const { api, get } = await fixture(t)
  await api.post('dev/api', 'Test conversation')
  await api.tasks.create('dev/api', 'Test patch')
  await api.tasks.create('dev/api', { text: 'Test migration', claim: true })
  await api.tasks.create('dev', 'Test other')
  const doc = await (await get('/tasks?channel=dev%2Fapi&q=Test&state=claimed')).text()
  assert.match(doc, /Test migration/)
  assert.match(doc, /value="claimed" selected/)
  assert.doesNotMatch(doc, /Test (conversation|patch|other)/)
  assert.equal((await get('/tasks?state=bad')).status, 400)
  assert.equal((await get('/threads?before=bad')).status, 400)
})

test('Board filters page labels and validates structured agent results', async t => {
  const { api } = await fixture(t)
  await api.createSchema({
    name: 'metrics', version: 1,
    schema: { type: 'object', properties: { passed: { type: 'integer' } }, required: ['passed'] },
  })
  const report = passed => 'Run summary\n\n' + block('metrics@1', { passed })
  await api.post('dev', { text: report(14), labels: { area: 'web' } })
  await api.post('dev', { text: report(7), labels: { area: 'mobile' } })
  await assert.rejects(api.post('dev', { text: report('fourteen') }))
  const page = { path: '/', limit: 25, tasks: false, labels: ['area=web'], events: 10 }
  const view = await snapshot(api, page, new URLSearchParams(), 'dev')
  assert.equal(view.threads.length, 1)
  assert.equal(view.events.length, 1)
  assert.deepEqual(view.threads[0].message.blocks, [{ schema: 'metrics', version: 1, json: '{"passed":14}' }])
})

test('scope is exact, including reads and writes by opaque thread ID', async t => {
  const { api, get, post } = await fixture(t)
  const secret = await api.post('private', 'private thread')
  const sibling = await api.post('dev/api', 'sibling thread')
  assert.equal((await get('/threads?channel=private')).status, 404)
  assert.equal((await get('/_bb/changes?channel=private&after=0')).status, 404)
  for (const root of [secret, sibling]) {
    const response = await get('/?thread=' + root.id)
    assert.equal(response.status, 404)
    assert.doesNotMatch(await response.text(), /private thread|sibling thread/)
    assert.equal((await post({ action: 'reply', id: root.id, text: 'outside' })).status, 404)
    assert.equal((await api.thread(root.id)).replies.length, 0)
  }
  assert.equal((await get('/threads?channel=dev%2Fapi&thread=' + sibling.id)).status, 200)
  for (const invalid of ['*', 'dev/', '']) {
    await assert.rejects(createDashboard({ board: api, wasm, channels: [invalid] }), /exact Board channel/)
  }
})

test('writes require explicit permission, a same-origin form, and bounded input', async t => {
  const { api, post, handle } = await fixture(t)
  const body = { action: 'post', text: 'Hello' }
  assert.equal((await post(body, '/', 'https://other.invalid')).status, 403)
  assert.equal((await handle(new Request(origin, { method: 'POST', body: new URLSearchParams(body) }))).status, 403)
  assert.equal((await post({ ...body, text: 'a'.repeat(132000) })).status, 400)
  const readOnly = await createDashboard({ board: api, wasm, channels: ['dev'] })
  assert.equal((await readOnly(request('/', body))).status, 403)
  const html = await (await readOnly(request('/?compose=post'))).text()
  assert.doesNotMatch(html, /method="post"|New task/)
  assert.deepEqual((await api.threads({ channel: 'dev' })).threads, [])
})

test('untrusted messages and query text remain data, including after a large render', async t => {
  const { api, get } = await fixture(t)
  const input = '<script>alert(1)</script> "Caffè" & ☕'
  const { id } = await api.post('dev', input)
  for (let i = 0; i < 10; i++) await api.reply(id, 'x'.repeat(8000) + ' tail-' + i)
  const html = await (await get('/threads?thread=' + id)).text()
  assert.ok(html.length > 65536)
  assert.match(html, /tail-9/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script>alert/)
  const q = '"><script>alert(1)</script>'
  const next = await (await get('/threads?q=' + encodeURIComponent(q))).text()
  assert.doesNotMatch(next, /<script>alert|tail-9/)
  assert.match(next, /&quot;&gt;&lt;script&gt;/)
  assert.ok(next.length < 65536)
})

test('a busy thread opens on its latest replies and expands to its full history on demand', async t => {
  const { api, get } = await fixture(t)
  const { id } = await api.post('dev', 'Worker logs')
  for (let i = 1; i <= 52; i++) await api.reply(id, 'Line [' + i + ']')
  const doc = await (await get('/threads?q=Worker&thread=' + id)).text()
  assert.match(doc, /Latest 50 replies/)
  assert.doesNotMatch(doc, /Line \[2\]/)
  assert.match(doc, /Line \[3\]/)
  assert.match(doc, /Line \[52\]/)
  const link = doc.match(/href="([^"]+)">Show full thread/)[1].replaceAll('&amp;', '&')
  assert.match(link, /q=Worker/)
  const full = await (await get(link)).text()
  assert.match(full, /Replies · 52/)
  assert.match(full, /Line \[1\]/)
  assert.doesNotMatch(full, /Show full thread/)
})

test('live requests resume from the snapshot cursor without exposing event payloads', async t => {
  const { api, get, handle } = await fixture(t)
  const doc = await (await get('/threads')).text()
  const cursor = doc.match(/data-cursor="([^"]+)"/)[1]
  assert.equal((await get('/_bb/changes')).status, 400)
  const path = '/_bb/changes?after=' + encodeURIComponent(cursor)
  const poll = handle(new Request(origin + path, { signal: AbortSignal.timeout(2500) }))
  await api.post('dev/api', 'hidden to dev')
  await api.post('dev', 'wake up')
  const change = await (await poll).json()
  assert.deepEqual(Object.keys(change).sort(), ['changed', 'cursor'])
  assert.equal(change.changed, true)
  assert.notEqual(change.cursor, cursor)
  const updated = await (await get('/threads')).text()
  assert.match(updated, /wake up/)
  assert.doesNotMatch(updated, /hidden to dev/)
})

test('older pages preserve query options and have no overlap', async t => {
  const { api, get } = await fixture(t)
  await api.tasks.createMany('dev', Array.from({ length: 53 }, (_, i) => ({ text: 'Batch ' + i })))
  const page = await (await get('/tasks?state=ready&q=Batch')).text()
  const link = page.match(/href="([^"]+before=[^"]+)">Older/)[1].replaceAll('&amp;', '&')
  assert.match(link, /q=Batch&state=ready/)
  const older = await (await get(link)).text()
  const rows = doc => [...doc.matchAll(/class="task-name">(Batch \d+)</g)].map(m => m[1])
  assert.equal(rows(page).length, 50)
  assert.equal(rows(older).length, 3)
  assert.equal(new Set([...rows(page), ...rows(older)]).size, 53)
  assert.match(older, /Latest/)
})

test('local mode persists across process-style restarts without demo content', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bloodboard-'))
  let current
  t.after(async () => {
    await current?.close()
    await rm(dir, { recursive: true, force: true })
  })
  const options = { mode: 'local', channels: ['work'], dir }
  current = await example(options)
  await current.handle(request('/', { action: 'task', text: 'Persist me' }))
  await current.close()
  current = await example(options)
  const doc = await (await current.handle(request('/'))).text()
  assert.match(doc, /Persist me/)
  assert.doesNotMatch(doc, /Optimize edge cache headers/)
})
