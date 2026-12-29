import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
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
  const { serverProcess, start } = await import('./harness.mjs')
  const cli = fileURLToPath(new URL('dist/cli.mjs', import.meta.resolve('@vercel/board/package.json')))
  const child = spawn(process.execPath, [
    cli, 'serve', '--dir', join(home, 'data'), '--port', '0', '--no-inspect', '--no-open',
  ], { cwd: home, stdio: ['ignore', 'pipe', 'inherit'] })
  const server = serverProcess(child, child.stdout)
  t.after(async () => {
    await server.close('SIGINT')
    await rm(home, { recursive: true, force: true })
  })
  process.env.BOARD_URL = await server.url
  const { board } = await import('@vercel/board')
  const agent = board().as('echo')
  const { task } = await agent.tasks.create('work', 'Test a separate HTTP client')
  const other = await agent.post('elsewhere', 'Outside the channel')
  const dashboard = await start({ mode: 'vercel', channels: ['work'] })
  t.after(dashboard.close)
  const response = await dashboard.get('/')
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.match(html, /Test a separate HTTP client/)
  assert.match(html, /Read only/)
  assert.doesNotMatch(html, /Outside the channel/)
  assert.equal((await dashboard.get('/?thread=' + other.id)).status, 404)
  const writable = await start({ mode: 'vercel', channels: ['work'], writable: true })
  t.after(writable.close)
  const reply = id => writable.post({ action: 'reply', id, text: 'Received' })
  assert.equal((await reply(other.id)).status, 404)
  assert.equal((await reply(task.id)).status, 303)
  assert.equal((await agent.thread(task.id)).replies[0].text, 'Received')
  const after = html.match(/data-cursor="([^"]+)"/)[1]
  const refresh = await dashboard.get('/?thread=' + task.id, { headers: { 'x-bloodboard-after': encodeURIComponent(after) } })
  assert.equal(refresh.headers.get('x-bloodboard-live'), '1')
  const updated = await refresh.text()
  assert.match(updated, /Test a separate HTTP client/)
  assert.match(updated, /Received/)
  assert.doesNotMatch(updated, /Outside the channel|method="post"/)
})
