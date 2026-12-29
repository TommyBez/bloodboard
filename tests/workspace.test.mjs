import assert from 'node:assert/strict'
import test from 'node:test'
import { start, polls } from './harness.mjs'

const channels = ['engineering', 'design', 'marketing', 'support', 'releases']
const cursor = doc => JSON.parse(doc.match(/data-cursor="([^"]+)"/)[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&'))
const after = positions => ({ headers: { 'x-bloodboard-after': encodeURIComponent(JSON.stringify(positions)) } })

async function workspace(t, options = {}) {
  const app = await start({ mode: 'memory', channels, ...options })
  t.after(app.close)
  return app
}

test('one bounded, concurrent task read per channel with independent, opaque resume positions', async t => {
  const calls = []
  const barrier = Promise.withResolvers()
  const api = { as(profile, { can }) {
    const [channel] = Object.keys(can)
    assert.deepEqual(can, { [channel]: ['read'] })
    return { async request(path, { method }) {
      assert.equal(method, 'GET')
      const url = new URL(path, 'https://board.invalid')
      assert.equal(url.searchParams.get('channel'), channel)
      calls.push(url)
      if (url.pathname === '/threads') {
        if (calls.length === channels.length) barrier.resolve()
        await barrier.promise
        return Response.json({ threads: [], cursor: channel + ' & +/' })
      }
      assert.equal(url.pathname, '/events')
      assert.equal(url.searchParams.get('after'), channel + ' & +/')
      return Response.json({ events: [], cursor: channel + '?next' })
    } }
  } }
  const { get } = await workspace(t, { api, writable: false })
  const page = await get('/', { signal: AbortSignal.timeout(2500) })
  assert.equal(page.status, 200)
  const positions = cursor(await page.text())
  assert.deepEqual(calls.map(url => url.searchParams.get('channel')).sort(), [...channels].sort())
  for (const { pathname, searchParams } of calls) {
    assert.equal(pathname, '/threads')
    assert.equal(searchParams.get('limit'), '100')
    assert.deepEqual(searchParams.getAll('label'), ['board.task'])
  }
  assert.deepEqual(positions, Object.fromEntries(channels.map(c => [c, c + ' & +/'])))
  calls.length = 0
  const idle = await get('/inbox', after(positions))
  assert.equal(idle.status, 204)
  assert.equal(calls.length, channels.length)
  assert.deepEqual(JSON.parse(decodeURIComponent(idle.headers.get('x-bloodboard-cursor'))),
    Object.fromEntries(channels.map(c => [c, c + '?next'])))
  calls.length = 0
  assert.equal((await get('/', after({ private: 'forged' }))).status, 200)
  assert.equal(calls.length, channels.length)
  assert.ok(calls.every(url => url.pathname === '/threads'))
})

test('an event in the last channel wakes the whole page without waiting for idle feeds', async t => {
  const waiting = polls(channels.length)
  const { get, api } = await workspace(t, waiting)
  const doc = await (await get('/')).text()
  const positions = cursor(doc)
  const res = get('/inbox', { ...after(positions), signal: AbortSignal.timeout(2500) })
  await waiting.started(res)
  const { task } = await api.tasks.create('releases', 'Sign off on version 2.4')
  const change = await res
  assert.equal(change.status, 200)
  const fresh = cursor(await change.text())
  assert.notEqual(fresh.releases, positions.releases)
  await api.tasks.block(task.id, 'Waiting on a go decision')
  const next = await get('/inbox', { ...after(fresh), signal: AbortSignal.timeout(2500) })
  assert.equal(next.status, 200)
  assert.match(await next.text(), /Sign off on version 2.4/)
})

test('a revoked channel never yields a partial workspace or a synthetic zero', async t => {
  const api = { as: (_, { can }) => ({ request: async () => can.support
    ? new Response(null, { status: 403 }) : Response.json({ threads: [], cursor: 'ok' }) }) }
  const { get } = await workspace(t, { api, writable: false })
  assert.equal((await get('/')).status, 403)
  assert.equal((await get('/inbox')).status, 403)
  assert.equal((await get('/inbox?channel=engineering')).status, 200)
})

test('creating a task from the workspace requires an explicit allowed channel, with or without live updates', async t => {
  const { get, post, api } = await workspace(t, { channels: ['all', 'design/mobile'], live: '0' })
  const path = '/inbox?compose=task'
  assert.ok((await (await get('/inbox')).text()).includes('href="' + path + '"'))
  const form = await (await get(path)).text()
  assert.ok(form.includes('name="channel"') && form.includes('#design/mobile') && !form.includes('<script'))
  const data = { action: 'task', text: 'Verify the mobile menu' }
  assert.equal((await post(data, path)).status, 400)
  assert.equal((await post({ ...data, channel: 'private' }, path)).status, 404)
  assert.equal((await post({ ...data, channel: 'all', action: 'post' }, path)).status, 400)
  const created = await post({ ...data, channel: 'design/mobile' }, path)
  assert.equal(created.status, 303)
  const location = created.headers.get('location')
  const target = new URL(location, 'http://localhost')
  assert.equal(target.pathname, '/inbox')
  assert.equal(target.searchParams.get('in'), 'design/mobile')
  const id = target.searchParams.get('thread')
  assert.equal((await api.thread(id)).message.channel, 'design/mobile')
  assert.equal((await post({ action: 'block', id, text: 'Missing device' }, location)).status, 303)
  assert.equal((await api.thread(id)).message.task.state, 'blocked')
})

test('a task owned by another Board identity accepts replies without offering owner controls', async t => {
  const { get, post, api } = await workspace(t)
  const other = api.as('triage')
  const { task } = await other.tasks.create('support', 'Review the account request')
  await other.tasks.block(task.id, 'Awaiting the customer')
  const path = '/inbox?in=support&thread=' + task.id
  for (const url of ['/inbox', path, '/tasks?channel=support&thread=' + task.id]) {
    const doc = await (await get(url)).text()
    assert.ok(doc.includes('Awaiting the customer') && doc.includes('value="reply"'))
    assert.ok(!doc.includes('Unblock task'))
  }
  assert.equal((await post({ action: 'unblock', id: task.id }, path)).status, 403)
  assert.equal((await post({ action: 'reply', id: task.id, text: 'Customer confirmed' }, path)).status, 303)
  assert.equal((await api.thread(task.id)).replies[0].text, 'Customer confirmed')
})

test('a workspace dialog binds reads and writes to the named channel and task', async t => {
  const { get, post, api } = await workspace(t, { channels: ['all', 'design/mobile'] })
  const { task } = await api.tasks.create('design/mobile', 'Keep the modal open')
  const hidden = await api.post('internal', 'Outside the configured workspace')
  const other = await api.post('all', 'A different authorized channel')
  await api.tasks.block(task.id, 'Review <both> choices')
  const doc = await (await get('/inbox')).text()
  assert.match(doc, /Review &lt;both&gt; choices/)
  assert.doesNotMatch(doc, /Outside the configured workspace|A different authorized channel/)
  const path = '/inbox?in=design%2Fmobile&thread=' + task.id
  const detail = await get(path)
  assert.equal(detail.status, 200)
  assert.match(await detail.text(), /Keep the modal open/)
  assert.equal((await get('/inbox?channel=all&in=design%2Fmobile&thread=' + task.id)).status, 400)
  assert.equal((await get('/inbox?in=internal&thread=' + hidden.id)).status, 404)
  assert.equal((await get('/inbox?in=all&thread=' + task.id)).status, 404)
  assert.equal((await post({ action: 'task', text: 'Ambiguous' }, '/')).status, 400)
  assert.equal((await post({ action: 'reply', id: other.id, text: 'Wrong target' }, path)).status, 400)
  assert.equal((await post({ action: 'reply', id: other.id, text: 'Wrong scope' },
    '/inbox?in=design%2Fmobile&thread=' + other.id)).status, 404)
  assert.equal((await api.thread(other.id)).replies.length, 0)
  const result = await post({ action: 'unblock', id: task.id }, path)
  assert.equal(result.status, 303)
  const target = new URL(result.headers.get('location'), 'http://localhost')
  assert.equal(target.pathname, '/inbox')
  assert.equal(target.searchParams.get('in'), 'design/mobile')
  assert.equal(target.searchParams.get('thread'), task.id)
  assert.equal((await api.thread(task.id)).message.task.state, 'ready')
  assert.equal((await get('/inbox?channel=all')).status, 200)
})
