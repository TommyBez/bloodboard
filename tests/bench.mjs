import { readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { example } from '../examples/server.mjs'
import { snapshot } from '../runtime/board.mjs'
import { loadRenderer } from '../runtime/wasm.mjs'

const wasm = new URL('../.build/console.wasm', import.meta.url)
const app = await example()
const { routes, render } = await loadRenderer(wasm)
const url = new URL('http://127.0.0.1/')
const view = {
  ...await snapshot(app.api, routes.get('/'), url.searchParams, 'engineering'),
  channels: ['engineering', 'design', 'releases'], source: 'Demo board', writable: true,
}

async function measure(label, count, run) {
  const values = []
  for (let i = 0; i < 50 + count; i++) {
    const start = performance.now()
    const bytes = await run()
    if (bytes < 1000) throw new Error('Empty response')
    if (i >= 50) values.push(performance.now() - start)
  }
  values.sort((a, b) => a - b)
  const p = n => values[Math.ceil(values.length * n / 100) - 1].toFixed(3)
  console.log(label, { samples: count, median_ms: p(50), p95_ms: p(95) })
}

try {
  console.log(process.version, process.platform, process.arch, {
    threads: view.threads.length, events: view.events.length,
  })
  await measure('Blood render including JSON and byte transfer', 1000, () => render(view).length)
  await measure('Fetch handler including in-memory Board reads', 200, async () => {
    const response = await app.handle(new Request(url))
    if (!response.ok) throw new Error('HTTP ' + response.status)
    return (await response.arrayBuffer()).byteLength
  })
  for (const asset of ['console.wasm', '/', '/_bb/board.js', '/_bb/board.css', '/_bb/icons.svg', '/worlds.svg', '/geist.woff2']) {
    const body = asset === 'console.wasm' ? await readFile(wasm)
      : Buffer.from(await (await app.handle(new Request(new URL(asset, url)))).arrayBuffer())
    console.log(asset, { bytes: body.length, gzip_bytes: gzipSync(body).length })
  }
} finally {
  await app.close()
}
