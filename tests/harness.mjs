import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'
import { demoChannels, seed } from '../examples/seed.mjs'
import { connect } from '../runtime/vercel.mjs'

async function loopback(stream) {
  const lines = createInterface({ input: stream, signal: AbortSignal.timeout(10000) })
  let diagnostic = ''
  for await (const line of lines) {
    const url = line.match(/http:\/\/127\.0\.0\.1:\d+(?:\/api\/board)?/)?.[0]
    if (url) return url
    if (line.trim()) diagnostic = line
  }
  throw Error(diagnostic || 'Server did not announce a loopback URL')
}

export function serverProcess(child, output = child.stderr) {
  // A failed spawn emits error and close, but no exit.
  const closed = new Promise(resolve => child.once('close', resolve))
  return {
    url: once(child, 'spawn').then(() => loopback(output)),
    async close(signal) {
      if (child.pid && child.exitCode === null) child.kill(signal)
      await closed
    },
  }
}

function trace(api, observe) {
  return { as(profile, grants) {
    const scope = api.as(profile, grants)
    return {
      me: () => scope.me(),
      request(path, init) {
        const response = scope.request(path, init)
        observe(new URL(path, 'https://board.invalid'))
        return response
      },
    }
  } }
}

export function polls(count = 1) {
  const { promise, resolve } = Promise.withResolvers()
  return {
    observe({ pathname, searchParams }) {
      if (pathname === '/events' && searchParams.has('after') && --count === 0) resolve()
    },
    async started(response) {
      if (await Promise.race([promise, response])) throw Error('The live request ended before all Board polls started')
    },
  }
}

export async function start({
  app = 'console', mode = 'demo', channels = demoChannels,
  api, dir, writable = mode !== 'vercel', file, live, oidc = false, observe,
} = {}) {
  const native = mode === 'json' || mode === 'custom'
  const backend = native || api || mode === 'vercel' ? null : local({ memory: mode !== 'local', dir })
  let sdk, server
  async function close() {
    await server?.close()
    sdk?.close()
    await backend?.close()
  }
  try {
    if (!native) {
      api ??= backend ? board({ backend }) : board({ ensure: false })
      if (mode === 'demo') await seed(api)
      sdk = await connect({ api: observe ? trace(api, observe) : api, channels, writable, oidc })
    }
    server = serverProcess(spawn('./.build/' + app, [], {
      env: { ...sdk?.env, PORT: '0', BLOODBOARD_MODE: mode === 'memory' ? 'local' : mode, BLOODBOARD_FILE: file, BLOODBOARD_LIVE: live },
      stdio: ['ignore', 'inherit', 'pipe'],
    }))
    const url = await server.url
    return {
      api, url, close,
      get: (path, opts) => fetch(url + path, { signal: AbortSignal.timeout(7000), ...opts }),
      post: (body, path = native ? '/' : '/?channel=' + encodeURIComponent(channels[0]), origin = url) => fetch(url + path, {
        method: 'POST', signal: AbortSignal.timeout(7000), headers: { origin }, body: new URLSearchParams(body), redirect: 'manual',
      }),
    }
  } catch (error) {
    await close()
    throw error
  }
}
