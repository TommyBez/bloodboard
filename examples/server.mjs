import { setImmediate } from 'node:timers/promises'
import { readFile } from 'node:fs/promises'
import { board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { createDashboard } from 'bloodboard'
import { listen } from '../runtime/serve.mjs'
import { seed } from './seed.mjs'

const file = path => new URL(path, import.meta.url)

export async function example({
  app = 'console', mode = 'demo', channels, writable = mode !== 'vercel',
  name, team, dir, profile,
} = {}) {
  if (!['demo', 'local', 'vercel'].includes(mode)) throw new Error('Use demo, local, or vercel')
  if (!/^[a-z][a-z0-9_]*$/.test(app)) throw new Error('Invalid example name')
  const demo = mode === 'demo'
  const backend = mode === 'vercel' ? undefined : local({ memory: demo, dir })
  const api = backend ? board({ backend }) : board({ team, name, ensure: false })
  if (demo) await seed(api)
  const handle = await createDashboard({
    board: api,
    profile,
    wasm: file('../.build/' + app + '.wasm'),
    channels: demo ? ['engineering', 'design', 'releases'] : channels,
    writable,
    source: demo ? 'Demo board' : backend ? 'Local board' : 'Vercel Board',
    styles: await readFile(file('./' + app + '/style.css'), 'utf8'),
    assets: app === 'console' ? {
      '/worlds.svg': ['image/svg+xml', await readFile(file('./console/worlds.svg'))],
      '/geist.woff2': ['font/woff2', await readFile(new URL(import.meta.resolve('@fontsource-variable/geist/files/geist-latin-wght-normal.woff2')))],
    } : {},
  })
  async function close() {
    // Let Board's in-flight event consumers finish before closing local SQLite.
    await setImmediate()
    await backend?.close()
  }
  return { handle, api, close }
}

if (import.meta.main) {
  const { PORT, BLOODBOARD_MODE, BLOODBOARD_CHANNELS, BLOODBOARD_WRITE, BOARD_NAME, VERCEL_ORG_ID } = process.env
  const mode = BLOODBOARD_MODE || 'demo'
  const dashboard = await example({
    app: process.argv[2], mode,
    channels: BLOODBOARD_CHANNELS?.split(',').map(c => c.trim()) ?? ['engineering'],
    writable: BLOODBOARD_WRITE === undefined ? mode !== 'vercel' : BLOODBOARD_WRITE === '1',
    name: BOARD_NAME, team: VERCEL_ORG_ID, profile: mode === 'vercel' ? process.env.BOARD_PROFILE : undefined,
  })
  const server = listen(dashboard.handle, Number(PORT ?? 3000))
  server.once('listening', () => console.log('Bloodboard (' + mode + ')  http://127.0.0.1:' + server.address().port))
  function stop() {
    server.close(() => dashboard.close())
    server.closeAllConnections()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
