import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// Node's test runner isolates this file in its own process. Both ends get a
// temporary CLI login directory. No linked Vercel project or real tenant.
test('Board HTTP mode works against an independent authenticated vb serve', { timeout: 15000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'bloodboard-http-'))
  process.env.HOME = home
  process.env.XDG_CONFIG_HOME = join(home, 'config')
  for (const key of Object.keys(process.env)) {
    if (/^(VERCEL_|BOARD_|ACTIONS_ID_TOKEN_)/.test(key)) delete process.env[key]
  }
  const cli = fileURLToPath(new URL('dist/cli.mjs', import.meta.resolve('@vercel/board/package.json')))
  const child = spawn(process.execPath, [
    cli, 'serve', '--dir', join(home, 'data'), '--port', '0', '--no-inspect', '--no-open',
  ], { cwd: home, stdio: ['ignore', 'pipe', 'inherit'] })
  const exit = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGINT')
    await exit
    await rm(home, { recursive: true, force: true })
  })
  const [line] = await Promise.race([once(child.stdout, 'data'), exit])
  const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+\/api\/board/)?.[0]
  assert.ok(url, 'Board must have started on loopback')
  process.env.BOARD_URL = url
  const { example } = await import('../examples/server.mjs')
  const { board } = await import('@vercel/board')
  const agent = board().as('echo')
  const { task } = await agent.tasks.create('work', 'Test a separate HTTP client')
  const other = await agent.post('elsewhere', 'Outside the channel')
  const dashboard = await example({ mode: 'vercel', channels: ['work'] })
  const origin = 'http://localhost:3000'
  const response = await dashboard.handle(new Request(origin))
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.match(html, /Test a separate HTTP client/)
  assert.match(html, /Read only/)
  assert.doesNotMatch(html, /Outside the channel/)
  assert.equal((await dashboard.handle(new Request(origin + '/?thread=' + other.id))).status, 404)
  const writable = await example({ mode: 'vercel', channels: ['work'], writable: true })
  const reply = id => writable.handle(new Request(origin, {
    method: 'POST', headers: { origin }, body: new URLSearchParams({ action: 'reply', id, text: 'Received' }),
  }))
  assert.equal((await reply(other.id)).status, 404)
  assert.equal((await reply(task.id)).status, 303)
  assert.equal((await agent.thread(task.id)).replies[0].text, 'Received')
  const after = html.match(/data-cursor="([^"]+)"/)[1]
  const changes = await dashboard.handle(new Request(origin + '/_bb/changes?after=' + encodeURIComponent(after), {
    signal: AbortSignal.timeout(2500),
  }))
  assert.equal((await changes.json()).changed, true)
})
