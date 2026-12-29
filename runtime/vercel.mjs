import { randomBytes } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { buffer } from 'node:stream/consumers'
import { board } from '@vercel/board'
import { local } from '@vercel/board/backend-local'

const { env } = process

// The SDK's public fetch hook keeps its handles and caches across invocations.
// The credential belongs only to the current request, including SDK retries.
const identity = new AsyncLocalStorage()
export function deploymentFetch(url, options) {
  const token = identity.getStore()
  if (!token || new URL(url).origin !== 'https://api.vercel.com') throw Error('Invalid Board transport')
  const headers = new Headers(options.headers)
  headers.set('authorization', 'Bearer ' + token)
  return fetch(url, { ...options, headers, redirect: 'error' })
}

export async function connect({ api, channels, writable = false, profile = null, oidc = false }) {
  const handles = new Map()
  if (!channels?.length) throw new Error('Provide at least one Board channel')
  for (const channel of channels) {
    if (!channel || channel.includes('*') || channel.endsWith('/') || channel.includes(',') || handles.has(channel)) {
      throw new Error('Only exact Board channel paths are supported')
    }
    const can = { [channel]: writable ? ['read', 'post', 'label'] : ['read'] }
    handles.set(channel, api.as(profile, { can }))
  }
  // A deployment gets its token only at request time. Its stable Board actor
  // is enough to render task controls. Board authorizes each write separately.
  const actor = !writable ? '' : oidc
    ? `vercel:project:${env.VERCEL_PROJECT_ID}:${env.VERCEL_ENV}${profile ? '+' + profile : ''}`
    : (await handles.get(channels[0]).me()).actor
  const key = randomBytes(32).toString('hex')
  const sdk = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + key) return res.writeHead(403).end()
    const abort = new AbortController()
    res.on('close', () => abort.abort())
    try {
      const team = handles.get(decodeURIComponent(req.headers['x-bloodboard-channel']))
      if (!team || (!writable && req.method !== 'GET')) return res.writeHead(403).end()
      const token = oidc && req.headers['x-vercel-oidc-token']
      if (oidc && !token) {
        console.error('Board request missing deployment identity')
        return res.writeHead(502).end()
      }
      const body = req.method === 'POST' ? await buffer(req) : undefined
      const response = await identity.run(token, () => team.request(req.url, {
        method: req.method, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12000)]),
        body,
      }))
      const data = await response.arrayBuffer()
      if (response.status >= 500 && response.status !== 501) console.error('Board request failed', response.status)
      res.writeHead(response.status, { 'content-type': 'application/json' }).end(new Uint8Array(data))
    } catch {
      if (!res.destroyed) { console.error('Board transport unavailable'); res.writeHead(502).end() }
    }
  })
  sdk.listen(0, '127.0.0.1')
  await once(sdk, 'listening')
  return {
    env: {
      BLOODBOARD_SDK_PORT: String(sdk.address().port), BLOODBOARD_SDK_KEY: key,
      BLOODBOARD_SDK_OIDC: oidc ? '1' : '0',
      BLOODBOARD_CHANNELS: [...handles.keys()].join(','), BLOODBOARD_SDK_ACTOR: actor,
    },
    close() { sdk.close(); sdk.closeAllConnections() },
  }
}

if (import.meta.main) {
  const { BLOODBOARD_MODE: mode = 'demo', BLOODBOARD_WRITE: write } = env
  const name = process.argv[2] || 'console'
  if (!['demo', 'local', 'vercel'].includes(mode) || !/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('Invalid mode or app')
  const demo = mode === 'demo'
  if (!['0', '1', undefined].includes(write)) throw new Error('BLOODBOARD_WRITE must be 0 or 1')
  const backend = mode === 'vercel' ? null : local({ memory: demo })
  const oidc = !backend && env.VERCEL === '1' && env.BLOODBOARD_ACCESS === 'vercel' && !env.BOARD_URL
  const api = backend ? board({ backend }) : board({
    team: env.VERCEL_ORG_ID, name: env.BOARD_NAME, ensure: false,
    fetch: oidc ? deploymentFetch : undefined,
  })
  let channels
  if (demo) {
    const sample = await import('../examples/seed.mjs')
    await sample.seed(api)
    channels = sample.demoChannels
  } else channels = (env.BLOODBOARD_CHANNELS ?? 'engineering').split(',').map(s => s.trim())
  const sdk = await connect({
    api, oidc, channels, profile: backend ? null : env.BOARD_PROFILE,
    writable: write === undefined ? !!backend : write === '1',
  })
  const settings = { ...sdk.env, PORT: env.PORT, BLOODBOARD_MODE: mode }
  for (const key of ['LIVE', 'ORIGIN', 'CONTAINER', 'TITLE', 'PROXY_KEY']) {
    settings['BLOODBOARD_' + key] = env['BLOODBOARD_' + key]
  }
  const child = spawn('./.build/' + name, [], { stdio: 'inherit', env: settings })
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal))
  try {
    const [code] = await once(child, 'exit')
    process.exitCode = code ?? 0
  } finally {
    sdk.close()
    await backend?.close()
  }
}
