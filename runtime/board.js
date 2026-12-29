// Leave routing and forms to the browser. Refresh only marked regions when
// Board reports a change. The editor and search field stay mounted.
const connection = document.querySelector('#live')
const dialog = document.querySelector('dialog')
const menu = document.querySelector('.channels')
const feedback = document.querySelector('#feedback')
const status = text => { connection.textContent = text; connection.dataset.state = text }
let sending = false

if (dialog) {
  dialog.close()
  dialog.showModal()
  const close = () => location.replace(dialog.querySelector('.close').href)
  dialog.addEventListener('cancel', event => { event.preventDefault(); close() })
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close()
  })
  if (!dialog.querySelector('.message')) dialog.querySelector('textarea')?.focus()
}

document.addEventListener('click', event => {
  if (menu && !menu.contains(event.target)) menu.open = false
})
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && menu?.open) {
    menu.open = false
    menu.querySelector('summary').focus()
  }
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && event.target.matches('textarea')) {
    event.target.form.requestSubmit()
  }
})

document.addEventListener('submit', async event => {
  const form = event.target
  if (form.method !== 'post' || !dialog?.contains(form)) return
  event.preventDefault()
  if (sending) return
  sending = true
  controller?.abort()
  const button = form.querySelector('button')
  feedback.textContent = ''
  button.disabled = true
  try {
    const response = await fetch(location.href, {
      method: 'POST', headers: { accept: 'application/json' },
      body: new URLSearchParams(new FormData(form)),
    })
    if (response.ok) {
      location.replace((await response.json()).url)
      return
    }
    feedback.textContent = await response.text()
  } catch {
    feedback.textContent = 'Could not confirm the change. Check the thread before retrying.'
  }
  feedback.scrollIntoView({ block: 'nearest' })
  button.disabled = false
  sending = false
  connect()
})

function updateTimes() {
  for (const time of document.querySelectorAll('time[data-at]')) {
    const date = new Date(Number(time.dataset.at))
    const s = (Date.now() - date) / 1000
    const [value, unit] = s < 3600 ? [s / 60, 'm'] : s < 86400 ? [s / 3600, 'h'] : [s / 86400, 'd']
    time.textContent = s < 60 ? 'now' : Math.floor(value) + unit
    time.dateTime = date.toISOString()
    time.title = date.toLocaleString()
  }
}

async function refresh(signal) {
  const response = await fetch(location.href, { signal })
  if (!response.ok) throw new Error('Refresh failed')
  const page = new DOMParser().parseFromString(await response.text(), 'text/html')
  for (const region of document.querySelectorAll('[data-live]')) {
    const next = page.querySelector('[data-live="' + CSS.escape(region.dataset.live) + '"]')
    if (!next) continue
    const input = region.querySelector('input:not([type=hidden]), textarea')
    if (input && (input.value || input === document.activeElement)) {
      if (region.dataset.live !== 'actions' || next.querySelector('.block')) continue
      if (input.value) feedback.textContent = 'The task changed. Your reason “' + input.value + '” was not submitted.'
    }
    region.replaceWith(next)
  }
  updateTimes()
  return page.body.dataset.cursor
}

let cursor = document.body.dataset.cursor
let controller
async function follow(signal) {
  let retry = 1000
  let dirty = false
  while (!signal.aborted) {
    try {
      if (dirty || !cursor) {
        cursor = await refresh(signal)
        dirty = false
      }
      const params = new URLSearchParams({ channel: document.body.dataset.channel, after: cursor })
      const response = await fetch('/_bb/changes?' + params, { signal })
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        status('Offline')
        return
      }
      if (!response.ok) {
        if (response.status === 400) dirty = true
        throw new Error('Board unavailable')
      }
      const result = await response.json()
      dirty = result.changed
      if (!dirty) cursor = result.cursor
      retry = 1000
      status('Live')
    } catch {
      if (signal.aborted) return
      status('Reconnecting')
      await new Promise(resolve => setTimeout(resolve, retry))
      retry = Math.min(30000, retry * 2)
    }
  }
}

function connect() {
  controller?.abort()
  if (document.hidden || sending) return
  controller = new AbortController()
  status('Live')
  follow(controller.signal)
}

updateTimes()
setInterval(updateTimes, 30000)
document.addEventListener('visibilitychange', connect)
window.addEventListener('pagehide', () => controller?.abort())
window.addEventListener('pageshow', event => { if (event.persisted) connect() })
connect()
