import { createServer } from 'node:http'
import { Readable } from 'node:stream'

// For development or a single local operator. The Fetch handler can also be
// mounted behind an application's own authentication and authorization.
export function listen(handler, port = 3000) {
  const server = createServer(async (req, res) => {
    const host = req.headers.host
    const address = server.address()
    if (!address || !['127.0.0.1:' + address.port, 'localhost:' + address.port].includes(host)) {
      res.writeHead(403).end()
      return
    }
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    try {
      const response = await handler(new Request('http://' + host + req.url, {
        method: req.method,
        headers: req.headers,
        body: req.method === 'POST' ? Readable.toWeb(req) : null,
        duplex: 'half',
        signal: controller.signal,
      }))
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(new Uint8Array(await response.arrayBuffer()))
    } catch (error) {
      if (controller.signal.aborted) return
      console.error(error)
      res.writeHead(500).end('Could not render dashboard.')
    }
  })
  server.listen(port, '127.0.0.1')
  return server
}
