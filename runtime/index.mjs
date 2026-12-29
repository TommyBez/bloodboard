import { readFile } from 'node:fs/promises'
import { BoardError } from '@vercel/board'
import { snapshot, write } from './board.mjs'
import { loadRenderer } from './wasm.mjs'

const contentTypes = {
  'board.css': 'text/css',
  'board.js': 'text/javascript',
  'icons.svg': 'image/svg+xml',
}
const noStore = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const error = (status, text) => new Response(text, { status, headers: noStore })
const json = value => Response.json(value, { headers: noStore })
const states = new Set(['', 'waiting', 'ready', 'claimed', 'blocked', 'completed', 'failed', 'canceled'])

async function readForm(request) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return
  const chunks = []
  let size = 0
  for await (const chunk of request.body ?? []) {
    if ((size += chunk.length) > 128 * 1024) return
    chunks.push(chunk)
  }
  return new URLSearchParams(Buffer.concat(chunks).toString())
}

// Create a Fetch handler for one trusted Board identity. Use a separate handle
// per permission boundary. Never derive channels or the identity from a URL.
export async function createDashboard({
  board, wasm, channels, writable = false, profile = null, source = 'Vercel Board',
  styles = '', assets = {},
}) {
  if (!Array.isArray(channels) || !channels.length) throw new Error('Provide at least one Board channel')
  channels = [...new Set(channels)]
  const teams = new Map()
  for (const channel of channels) {
    if (typeof channel !== 'string' || !channel || channel.includes('*') || channel.endsWith('/')) {
      throw new Error('Only exact Board channel paths are supported')
    }
    const can = { [channel]: writable ? ['read', 'post', 'label'] : ['read'] }
    teams.set(channel, board.as(profile, { can }))
  }
  const { routes, render } = await loadRenderer(wasm)
  const files = new Map(Object.entries(assets))
  for (const [file, type] of Object.entries(contentTypes)) {
    const bytes = await readFile(new URL(file, import.meta.url))
    files.set('/_bb/' + file, [type, file === 'board.css' ? bytes + '\n' + styles : bytes])
  }

  return async function handle(request) {
    const { origin, pathname, searchParams: params } = new URL(request.url)
    const method = request.method
    if (method === 'GET' && files.has(pathname)) {
      const [type, data] = files.get(pathname)
      return new Response(data, { headers: {
        'content-type': type, 'cache-control': 'private, max-age=300',
        'x-content-type-options': 'nosniff',
      } })
    }
    const channel = params.get('channel') ?? channels[0]
    const team = teams.get(channel)
    if (!team) return error(404, 'Unknown channel')
    try {
      if (method === 'GET' && pathname === '/_bb/changes') {
        const after = params.get('after')
        if (!after) return error(400, 'Missing Board cursor')
        const { events, cursor } = await team.poll({ channel, after, wait: 25 }, request.signal)
        return json({ changed: events.length > 0, cursor })
      }
      const route = routes.get(pathname)
      if (!route) return error(404, 'Page not found')
      if (method === 'POST') {
        if (!writable || request.headers.get('origin') !== origin) return error(403, 'Write refused')
        const form = await readForm(request)
        const id = form && await write(team, channel, form)
        if (!id) return error(400, 'Check the action and enter a message.')
        params.delete('compose')
        params.set('thread', id)
        const url = pathname + '?' + params
        return request.headers.get('accept') === 'application/json'
          ? json({ url })
          : new Response(null, { status: 303, headers: { ...noStore, location: url } })
      }
      if (method !== 'GET') return error(405, 'Method not allowed')
      if (!states.has(params.get('state') || '')) return error(400, 'Unknown task state')
      const view = await snapshot(team, route, params, channel)
      return new Response(render({ ...view, source, channels, writable }), { headers: {
        ...noStore,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
        'referrer-policy': 'same-origin',
      } })
    } catch (e) {
      if (request.signal.aborted) return new Response(null, { status: 499 })
      if (e instanceof BoardError) {
        const status = e.status >= 400 && e.status <= 599 ? e.status : 502
        return error(status, 'Board request failed (' + e.code + ').')
      }
      throw e
    }
  }
}
