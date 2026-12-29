import { readFile } from 'node:fs/promises'

// The renderer never awaits, so requests can share one instance. Only the returned
// bytes leave the call. A resize can grow memory and invalidate every prior view.
export async function loadRenderer(wasm) {
  const module = await WebAssembly.compile(await readFile(wasm))
  let api
  function render(view) {
    const data = view ? Buffer.from(JSON.stringify(view)) : Buffer.alloc(0)
    if (!api) {
      api = new WebAssembly.Instance(module).exports
      api.__wasm_call_ctors?.()
    }
    const input = api.blood_alloc(data.length || 1, 16) >>> 0
    try {
      if (!input) throw new RangeError('Blood input allocation failed')
      new Uint8Array(api.memory.buffer, input, data.length).set(data)
      let capacity = 64 * 1024
      while (capacity <= 16 * 1024 * 1024) {
        const allocated = capacity
        const output = api.blood_alloc(allocated, 16) >>> 0
        if (!output) throw new RangeError('Blood output allocation failed')
        try {
          const length = api.render(input, data.length, output, capacity) >>> 0
          if (!length) throw new Error('Blood rejected the view or produced empty markup')
          if (length <= capacity) return Buffer.from(new Uint8Array(api.memory.buffer, output, length))
          capacity = length
        } finally {
          api.blood_free(output, allocated)
        }
      }
      throw new RangeError('Rendered page exceeds 16 MiB')
    } catch (error) {
      // A trap can leave an interrupted allocator. Never reuse that instance.
      api = null
      throw error
    } finally {
      api?.blood_free(input, data.length || 1)
    }
  }

  const routes = new Map()
  for (const route of JSON.parse(render().toString())) {
    const { path, limit, events } = route
    if (!/^\/(?!_bb(?:\/|$))[a-zA-Z0-9_/-]*$/.test(path) || path.includes('//') ||
        routes.has(path) || !(limit || events) || limit > 500 || events > 100) {
      throw new Error('Invalid or duplicate Bloodboard page: ' + path)
    }
    routes.set(path, route)
  }
  if (!routes.has('/')) throw new Error('Declare a page at /')
  return { routes, render }
}
