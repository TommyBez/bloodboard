import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { block } from '@vercel/board'
import { connect, deploymentFetch } from '../runtime/vercel.mjs'
import { start, polls } from './harness.mjs'

async function fixture(t, options = {}) {
  const app = await start({ mode: 'memory', channels: ['dev', 'dev/api'], ...options })
  t.after(app.close)
  return app
}

test('the demo serves the selected channel and hides unknown URLs', async t => {
  const app = await start()
  t.after(app.close)
  const page = await app.get('/?channel=engineering')
  const doc = await page.text()
  assert.equal(page.status, 200)
  assert.equal(page.headers.get('cache-control'), 'no-store')
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.match(doc, /Agent overview/)
  assert.match(doc, /Atlas/)
  assert.match(doc, /Demo board/)
  assert.doesNotMatch(doc.match(/<header[\s\S]*?<\/header>/)[0], /id="live"|\b(Live|Snapshot)\b/)
  assert.match(doc, /<h2>Recent activity/)
  assert.equal((await app.get('/not-a-page')).status, 404)
  assert.equal((await app.get('/.board/local.db')).status, 404)
})

test('only content-versioned assets get long-lived private caching', async t => {
  const { get } = await fixture(t)
  const doc = await (await get('/')).text()
  const urls = [...doc.matchAll(/(?:src|href)="([^"]+\?v=\d+)"/g)].map(m => m[1])
  for (const path of ['/_bb/live.js', '/_bb/board.css', '/_bb/logo.svg']) {
    const url = urls.find(u => u.startsWith(path + '?'))
    assert.ok(url, path)
    const asset = await get(url)
    assert.equal(asset.status, 200)
    assert.match(asset.headers.get('cache-control'), /^private, max-age=31536000, immutable$/)
    assert.doesNotMatch((await get(path + '?v=old')).headers.get('cache-control'), /immutable/)
    if (path.endsWith('.js')) assert.ok(gzipSync(await asset.text(), { level: 9 }).length <= 2048)
    if (path.endsWith('.css')) {
      const css = await asset.text()
      assert.match(css, /url\(\/worlds\.svg\?v=\d+\)/)
    }
  }
  assert.equal((await get('/?v=1')).headers.get('cache-control'), 'no-store')
})

test('an events-only dashboard uses a single SDK feed request and no summary reads', async t => {
  const calls = []
  const { api, get } = await fixture(t, { app: 'pulse', channels: ['dev'], writable: false, observe: url => calls.push(url) })
  await api.post('dev', 'A new build is ready')
  const doc = await (await get('/')).text()
  assert.match(doc, /A new build is ready/)
  assert.match(doc, /Pulse/)
  assert.doesNotMatch(doc, /class="pages"/)
  assert.deepEqual(calls.map(url => url.pathname), ['/events'])
  assert.equal(calls[0].searchParams.get('channel'), 'dev')
  assert.equal(calls[0].searchParams.get('last'), '20')
  assert.equal((await get('/tasks')).status, 404)
})

test('the same page handles a GET and a native form submission, then redirects to its new thread', async t => {
  const { api, get, post } = await fixture(t, { channels: ['dev'], live: '0' })
  for (const path of ['/', '/inbox', '/tasks', '/threads', '/activity']) {
    assert.equal((await get(path)).status, 200)
    const result = await post({ action: 'task', text: 'Submitted on ' + path }, path)
    assert.equal(result.status, 303)
    const url = new URL(result.headers.get('location'), 'http://localhost')
    assert.equal(url.pathname, path)
    const { message } = await api.thread(url.searchParams.get('thread'))
    assert.equal(message.text, 'Submitted on ' + path)
  }
})

test('a task, reply, hold, and release persist through the native SDK', async t => {
  const { api, get, post } = await fixture(t)
  const result = await post({ action: 'task', text: 'Ship the docs' }, '/tasks?compose=task')
  assert.equal(result.status, 303)
  const url = new URL(result.headers.get('location'), 'http://localhost')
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
  const id = new URL(created.headers.get('location'), 'http://localhost').searchParams.get('thread')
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
  assert.doesNotMatch(doc, /Test (conversation|patch|other)/)
  assert.equal((await get('/tasks?state=bad')).status, 400)
  assert.equal((await get('/threads?before=bad')).status, 400)
})

test('the thread displays structured results returned by Board', async t => {
  const { api, get } = await fixture(t)
  await api.createSchema({
    name: 'metrics', version: 1,
    schema: { type: 'object', properties: { passed: { type: 'integer' } }, required: ['passed'] },
  })
  const report = passed => 'Run summary\n\n' + block('metrics@1', { passed })
  const { id } = await api.post('dev', { text: report(14), labels: { area: 'web' } })
  const doc = await (await get('/threads?thread=' + id)).text()
  assert.match(doc, /metrics@1/)
  assert.match(doc, /passed.*14/)
})

test('scope is exact, including reads and writes by opaque thread ID', async t => {
  const { api, get, post } = await fixture(t)
  const secret = await api.post('private', 'private thread')
  const sibling = await api.post('dev/api', 'sibling thread')
  assert.equal((await get('/threads?channel=private')).status, 404)
  for (const root of [secret, sibling]) {
    const response = await get('/?thread=' + root.id)
    assert.equal(response.status, 404)
    assert.doesNotMatch(await response.text(), /private thread|sibling thread/)
    assert.equal((await post({ action: 'reply', id: root.id, text: 'outside' })).status, 404)
    assert.equal((await api.thread(root.id)).replies.length, 0)
  }
  assert.equal((await get('/threads?channel=dev%2Fapi&thread=' + sibling.id)).status, 200)
  for (const invalid of ['*', 'dev/', '']) {
    await assert.rejects(connect({ api, channels: [invalid] }), /exact Board channel/)
  }
})

test('writes require explicit permission, a same-origin form, and bounded input', async t => {
  const { api, post, get } = await fixture(t)
  const body = { action: 'post', text: 'Hello' }
  assert.equal((await post(body, '/', 'https://other.invalid')).status, 403)
  assert.equal((await get('/', { method: 'POST', body: new URLSearchParams(body) })).status, 403)
  assert.equal((await post({ ...body, text: 'a'.repeat(132000) })).status, 413)
  const readOnly = await fixture(t, { api, writable: false })
  assert.equal((await readOnly.post(body)).status, 403)
  const html = await (await readOnly.get('/?compose=post')).text()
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

test('a live page returns the updated HTML in the same request as the change', async t => {
  const waiting = polls()
  const { get, api } = await fixture(t, waiting)
  const page = await (await get('/tasks')).text()
  const cursor = page.match(/data-cursor="([^"]+)"/)[1]
  const headers = { 'x-bloodboard-after': encodeURIComponent(cursor) }
  const pending = get('/tasks?channel=dev', { headers })
  await waiting.started(pending)
  await api.tasks.create('dev/api', 'Private rollout')
  await api.tasks.create('dev', 'Review the rollout')
  const result = await pending
  assert.equal(result.status, 200)
  assert.equal(result.headers.get('cache-control'), 'no-store')
  const html = await result.text()
  assert.match(html, /Review the rollout/)
  assert.doesNotMatch(html, /Private rollout/)
  assert.notEqual(html.match(/data-cursor="([^"]+)"/)[1], cursor)
  assert.equal((await get('/tasks?channel=private', { headers })).status, 404)
})

test('an idle live page advances its opaque cursor without re-reading the channel', async t => {
  const calls = []
  const api = { as: () => ({ async request(path) {
    calls.push(path)
    return Response.json({ events: [], cursor: 'new +&/?#' })
  } }) }
  const { get } = await fixture(t, { api, writable: false })
  const headers = { 'x-bloodboard-after': encodeURIComponent('a+b /?&') }
  const res = await get('/tasks', { headers })
  assert.equal(res.status, 204)
  assert.equal(decodeURIComponent(res.headers.get('x-bloodboard-cursor')), 'new +&/?#')
  assert.equal(await res.text(), '')
  assert.equal(calls.length, 1)
  const url = new URL(calls[0], 'https://board.invalid')
  assert.equal(url.pathname, '/events')
  assert.equal(url.searchParams.get('channel'), 'dev')
  assert.equal(url.searchParams.get('after'), 'a+b /?&')
  assert.ok(Number(url.searchParams.get('wait')) > 0)
})

test('a filtered view cannot reveal unfiltered content through preloaded pages or dialogs', async t => {
  const { get, api } = await fixture(t)
  const { id } = await api.post('dev', 'Unrelated conversation')
  await api.reply(id, 'A reply from another thread')
  const response = await get('/threads?q=missing')
  assert.equal(response.status, 200)
  assert.doesNotMatch(await response.text(), /Unrelated conversation|A reply from another thread/)
})

test('older pages preserve query options and have no overlap', async t => {
  const { api, get } = await fixture(t)
  await api.tasks.createMany('dev', Array.from({ length: 53 }, (_, i) => ({ text: 'Batch ' + i })))
  const page = await (await get('/tasks?state=ready&q=Batch')).text()
  const link = page.match(/href="([^"]+before=[^"]+)">Older/)[1].replaceAll('&amp;', '&')
  const params = new URL(link, 'http://localhost').searchParams
  assert.equal(params.get('q'), 'Batch')
  assert.equal(params.get('state'), 'ready')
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
  current = await start(options)
  await current.post({ action: 'task', text: 'Persist me' })
  await current.close()
  current = await start(options)
  const doc = await (await current.get('/')).text()
  assert.match(doc, /Persist me/)
  assert.doesNotMatch(doc, /Optimize edge cache headers/)
})

test('JSON uses the same filters and thread UI with no script, live endpoint or writes', async t => {
  const { get, post } = await fixture(t, { mode: 'json' })
  const doc = await (await get('/')).text()
  assert.match(doc, /Optimize edge cache headers/)
  assert.doesNotMatch(doc, /<script|\/live\.js|#vercel|<time|New task/)
  assert.equal((await get('/_bb/live.js')).status, 404)
  assert.equal((await post({ action: 'task', text: 'Not allowed' })).status, 403)
  const detail = await (await get('/tasks?q=amounts&state=blocked&thread=copy')).text()
  assert.match(detail, /Two versions of the pricing/)
  assert.doesNotMatch(detail, /Validate webhook|method="post"/)
  assert.equal((await get('/?thread=missing')).status, 404)
  assert.equal((await get('/?channel=private')).status, 404)
})

test('a custom queue uses the main dashboard, with only the views its data supports', async t => {
  const { get, post } = await fixture(t, { mode: 'custom', app: 'queue' })
  const doc = await (await get('/')).text()
  assert.match(doc, /Review the checkout flow/)
  assert.doesNotMatch(doc, /<script|New task|#vercel|\/activity|\/threads/)
  assert.equal((await get('/threads')).status, 404)
  assert.equal((await get('/?channel=private')).status, 404)
  const page = await (await get('/tasks?state=blocked&thread=checkout')).text()
  assert.match(page, /Waiting for test credentials/)
  assert.doesNotMatch(page, /Update the release notes/)
  assert.equal((await post({ action: 'post', text: 'No' })).status, 403)
})

test('only the platform transport receives request-scoped identity, including concurrent reads', async t => {
  const outbound = []
  const entered = Promise.withResolvers()
  const fetchLocal = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (input, init) => {
    if (new URL(input).hostname === '127.0.0.1') return fetchLocal(input, init)
    assert.equal(new URL(input).origin, 'https://api.vercel.com')
    assert.equal(init.redirect, 'error')
    outbound.push([new URL(input).searchParams.get('text'), init.headers.get('authorization')])
    return Response.json({ threads: [], cursor: 'next' })
  })
  const api = { as: () => ({ async request(path) {
    const url = new URL(path, 'https://api.vercel.com')
    if (url.searchParams.get('text') === 'first') await entered.promise
    else entered.resolve()
    assert.throws(() => deploymentFetch('https://other.invalid/', {}))
    return deploymentFetch(url, {})
  } }) }
  const { get } = await fixture(t, { api, mode: 'vercel', oidc: true })
  const read = text => get('/threads?q=' + text, { headers: { 'x-vercel-oidc-token': 'test-only-' + text } })
  const pages = await Promise.all([read('first'), read('second')])
  for (const page of pages) {
    assert.equal(page.status, 200)
    assert.doesNotMatch(await page.text(), /test-only-/)
  }
  assert.equal((await get('/threads')).status, 502)
  assert.deepEqual(outbound.sort(), [['first', 'Bearer test-only-first'], ['second', 'Bearer test-only-second']])
  assert.throws(() => deploymentFetch('https://api.vercel.com', {}))
})

test('protected ingress can forward many headers without removing the head limits', async t => {
  const { get } = await fixture(t, { mode: 'json' })
  const headers = n => Object.fromEntries(Array.from({ length: n }, (_, i) => ['x-trace-' + i, '1']))
  assert.equal((await get('/_bb/health', { headers: { ...headers(64), cookie: 'a='.padEnd(9400, 'x') } })).status, 200)
  assert.equal((await get('/', { headers: headers(140) })).status, 431)
  assert.equal((await get('/', { headers: { cookie: 'a='.padEnd(34000, 'x') } })).status, 431)
})

test('a stalled Board request does not stall health or navigation with live updates off', { timeout: 8000 }, async t => {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const api = { as: () => ({ async request(path) {
    const { pathname, searchParams } = new URL(path, 'https://board.invalid')
    if (searchParams.get('text') === 'slow') {
      entered.resolve()
      await release.promise
    }
    if (searchParams.get('text') === 'error' || (pathname === '/threads' && searchParams.get('limit') === '1')) {
      return new Response('private upstream error', { status: 503 })
    }
    return Response.json({ threads: [], cursor: 'next' })
  } }) }
  const { get } = await fixture(t, { api, writable: false, live: '0' })
  const slow = get('/threads?q=slow')
  await entered.promise
  try {
    for (const [path, status] of [['/_bb/health', 200], ['/tasks', 200], ['/_bb/ready', 503], ['/threads?q=error', 502]]) {
      const response = await get(path, { signal: AbortSignal.timeout(1200) })
      assert.equal(response.status, status)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.doesNotMatch(await response.text(), /private upstream/)
    }
  } finally {
    release.resolve()
    assert.equal((await slow).status, 200)
  }
})

test('pending live tabs do not block navigation or new work', { timeout: 8000 }, async t => {
  const waiting = polls(2)
  const { get, post } = await fixture(t, waiting)
  const doc = await (await get('/threads')).text()
  const cursor = doc.match(/data-cursor="([^"]+)"/)[1]
  const poll = () => get('/threads', { headers: { 'x-bloodboard-after': encodeURIComponent(cursor) } })
  const tabs = Promise.all([poll(), poll(), poll(), poll()])
  await waiting.started(tabs)
  assert.equal((await get('/tasks', { signal: AbortSignal.timeout(2000) })).status, 200)
  assert.equal((await post({ action: 'task', text: 'Wake up all tabs' })).status, 303)
  for (const change of await tabs) assert.match(await change.text(), /Wake up all tabs/)
})

test('excess live tabs get Retry-After while normal reads keep a worker', { timeout: 8000 }, async t => {
  const release = Promise.withResolvers()
  const api = { as: () => ({ async request(path) {
    if (new URL(path, 'https://board.invalid').searchParams.has('wait')) {
      await release.promise
      return Response.json({ events: [], cursor: 'next' })
    }
    return Response.json({ threads: [], cursor: 'next' })
  } }) }
  const { get } = await fixture(t, { api, writable: false })
  const poll = () => get('/tasks', { headers: { 'x-bloodboard-after': 'old' } })
  const pending = Array.from({ length: 20 }, poll)
  try {
    const excess = await Promise.race(pending)
    assert.equal(excess.status, 503)
    assert.equal(excess.headers.get('cache-control'), 'no-store')
    assert.match(excess.headers.get('retry-after'), /^\d+$/)
    assert.equal((await get('/tasks', { signal: AbortSignal.timeout(1500) })).status, 200)
  } finally { release.resolve() }
  const responses = await Promise.all(pending)
  assert.ok(responses.some(r => r.ok))
  assert.ok(responses.every(r => r.ok || r.status === 503))
  assert.equal((await poll()).status, 204)
})

test('Board with live updates off serves no JavaScript and still accepts native forms', async t => {
  const { get, post, api } = await fixture(t, { live: '0' })
  const html = await (await get('/')).text()
  assert.doesNotMatch(html, /<script|\/live\.js|<template|id="live"|>Snapshot</)
  assert.equal((await get('/_bb/live.js')).status, 404)
  assert.equal((await post({ action: 'task', text: 'No script' })).status, 303)
  assert.equal((await api.threads({ channel: 'dev' })).threads[0].message.text, 'No script')
})
