const warning = document.querySelector('#sync-error')
const editable = 'input:not([type=hidden]),textarea'

function show(dialog) {
  if (!dialog) return
  dialog.close()
  dialog.showModal()
  dialog.oncancel = e => { e.preventDefault(); dialog.querySelector('.close').click() }
  dialog.onkeydown = e => {
    if (e.target.matches('textarea') && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.target.form.requestSubmit()
  }
}
show(document.querySelector('dialog'))

// A change can arrive after a tab switch. Select the same view in the incoming
// document before applying its regions, without another trip to the store.
function visit(doc, url, push = false) {
  const { pathname, search } = url
  const main = doc.querySelector('main')
  if (!doc.querySelector('[data-live="views"]') || warning.textContent ||
      url.origin !== location.origin || url.hash) return false
  const find = (key, value) => doc.querySelector('template[data-' + key + '="' + CSS.escape(value) + '"]')
  const next = pathname !== main.dataset.page && find('page', pathname)
  if (next === null) return false
  const bare = !search && (next ? next.content.firstElementChild : main).dataset.bare === 'true'
  const modal = !bare && search !== doc.body.dataset.base && find('dialog', search)
  if (modal === null) return false
  if (push) history.pushState(null, '', url)
  const old = doc.querySelector('dialog')
  old?.close()
  old?.remove()
  if (next) {
    main.replaceWith(next.content)
    next.content.append(main)
    next.dataset.page = main.dataset.page
    const active = doc.querySelector('main').dataset
    doc.title = active.title
    for (const a of doc.querySelectorAll('.pages a')) a.ariaCurrent = a.pathname === pathname ? 'page' : 'false'
    for (const a of doc.querySelectorAll('.menu a')) a.pathname = a.search ? pathname : active.all
    if (push) scrollTo(0, 0)
  }
  if (modal) {
    const dialog = document.importNode(modal.content.firstElementChild, true)
    for (const a of dialog.querySelectorAll('a')) a.pathname = pathname
    doc.body.append(dialog)
    if (doc === document) show(dialog)
  }
  return true
}

document.addEventListener('click', e => {
  const a = e.target.closest('a[href]')
  if (a && !e.defaultPrevented && !e.button && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey &&
      !a.target && !a.hasAttribute('download') && visit(document, new URL(a.href), true)) e.preventDefault()
})
window.onpopstate = () => { if (!location.hash && !visit(document, new URL(location.href))) location.reload() }

function refresh(page) {
  const dialog = document.querySelector('dialog')
  for (const region of document.querySelectorAll('[data-live]')) {
    const next = page.querySelector('[data-live="' + CSS.escape(region.dataset.live) + '"]')
    const input = region.querySelector(editable)
    if (!next || (input && (input.value || input === document.activeElement) && next.querySelector(editable))) continue
    if (input?.value && dialog) dialog.querySelector('#feedback').textContent = 'The task changed. Unsent draft “' + input.value + '”'
    region.replaceWith(next)
  }
  document.body.dataset.cursor = page.body.dataset.cursor
}

let controller
async function follow() {
  controller?.abort()
  if (document.hidden) return
  controller = new AbortController()
  const { signal } = controller
  let retry = 1000
  while (!signal.aborted) {
    try {
      const url = location.href
      const res = await fetch(url, { signal, headers: { 'x-bloodboard-after': encodeURIComponent(document.body.dataset.cursor) } })
      if ([401, 403, 404].includes(res.status)) { warning.textContent = 'Offline'; return }
      if (!res.ok) throw Error()
      warning.textContent = ''
      if (res.status === 204) {
        const cursor = res.headers.get('x-bloodboard-cursor')
        if (!cursor) throw Error()
        document.body.dataset.cursor = decodeURIComponent(cursor)
        retry = 1000
        continue
      }
      if (res.headers.get('x-bloodboard-live') !== '1') throw Error()
      const page = new DOMParser().parseFromString(await res.text(), 'text/html')
      if (!page.body.dataset.cursor) throw Error()
      if (signal.aborted || (location.href !== url && !visit(page, new URL(location.href)))) continue
      refresh(page)
      retry = 1000
    } catch {
      if (signal.aborted) return
      warning.textContent = 'Reconnecting'
      await new Promise(resolve => setTimeout(resolve, retry))
      retry = Math.min(30000, retry * 2)
    }
  }
}

document.addEventListener('visibilitychange', follow)
document.addEventListener('submit', () => controller?.abort())
window.onpagehide = () => controller?.abort()
window.onpageshow = e => { if (e.persisted) follow() }
follow()
