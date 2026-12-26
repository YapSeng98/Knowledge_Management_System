// Lumen pieces both pages share (the approved design, mock/hightech/README): icons, rings, dates in words,
// the toast (with Undo or a link), and the sheets. No inline styles anywhere (the CSP has no
// 'unsafe-inline'): numbers a ring needs are set through the CSSOM (paintVars), never in markup.

export const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

// 24 px grid, 1.8 stroke, currentColor (the Lumen set)
const P = {
  route: '<circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="5" r="2.5"/><path d="M8.5 19H16a3.5 3.5 0 0 0 0-7H8a3.5 3.5 0 0 1 0-7h7.5"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  plan: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4M8 14h3M8 17h6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v1.5M12 19.5V21M3 12h1.5M19.5 12H21M5.6 5.6l1 1M17.4 17.4l1 1M5.6 18.4l1-1M17.4 6.6l1-1"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  ext: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  sync: '<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8M4 13a8 8 0 0 0 14.5 4.5L20 16"/><path d="M4 3v5h5M20 21v-5h-5"/>',
  link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
  play: '<path d="M8 5.5v13l10-6.5z"/>',
  note: '<path d="M5 3h10l4 4v14H5z"/><path d="M15 3v4h4M8 12h8M8 16h5"/>',
  undo: '<path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4"/>',
  today: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
}
export const icon = (n, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n] || ''}</svg>`
export const MARK = '<svg class="mk" viewBox="0 0 32 32" aria-hidden="true"><path d="M16 3l11 6.3v13.4L16 29 5 22.7V9.3z" fill="none" stroke="currentColor" stroke-width="2" opacity=".55"/><path d="M16 9.5l5.6 3.2v6.6L16 22.5l-5.6-3.2v-6.6z" fill="currentColor" opacity=".9"/><circle cx="27" cy="9.3" r="2.6" fill="currentColor"/></svg>'

/** A tick ring lit to p % (0-100). size: a class (r28, r34, r40, r44, r72, r104). */
export const ring = (p, size, inner = '', cls = '', label = null) => `<div class="ring ${size} ${cls}" data-p="${Math.max(0, Math.min(100, Math.floor(p)))}" role="img" aria-label="${esc(label ?? Math.floor(p) + '%')}">${inner}</div>`
/** A segmented ring: one segment per session, lit to p %. */
export const segRing = (p, n, size, inner = '', cls = '', label = null) => `<div class="ring ring--seg ${size} ${cls}" data-p="${Math.max(0, Math.min(100, Math.floor(p)))}" data-n="${Math.max(1, Math.min(60, n))}" role="img" aria-label="${esc(label ?? Math.floor(p) + '%')}">${inner}</div>`
/** A category mark: the catalog colour (already checked by catalog-view cssColour) set through the CSSOM. */
export const catDot = (colour) => `<i class="cdot" data-c="${esc(colour)}" aria-hidden="true"></i>`

/** Set the ring numbers and category colours of everything just drawn (CSSOM: allowed by the CSP). */
export function paintVars (root) {
  for (const el of root.querySelectorAll('[data-p]')) el.style.setProperty('--p', el.dataset.p)
  for (const el of root.querySelectorAll('[data-n]')) el.style.setProperty('--n', el.dataset.n)
  for (const el of root.querySelectorAll('[data-c]')) el.style.setProperty('--c', el.dataset.c)
  for (const el of root.querySelectorAll('[data-w]')) el.style.setProperty('--w', el.dataset.w + '%')
}

// ---------------------------------------------------------------- dates and times in words
const pad = (n) => String(n).padStart(2, '0')
const s2d = (s) => new Date(s + 'T00:00:00')
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "Thu 24 Dec" (the year only when it isn't this year: "Sun 3 Jan 2027"). */
export function dayWords (s, now = Date.now()) {
  if (!s) return ''
  const d = s2d(s)
  if (Number.isNaN(d.getTime())) return ''
  return `${WD[d.getDay()]} ${d.getDate()} ${MO[d.getMonth()]}` + (d.getFullYear() !== new Date(now).getFullYear() ? ' ' + d.getFullYear() : '')
}
export const dayOfTime = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
export const hhmm = (t) => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()) }
export function addDay (s, n) { const d = s2d(s); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
export const weekdayLetter = (s) => WD[s2d(s).getDay()][0]
export const dayNumber = (s) => s2d(s).getDate()
/** "2 h 20 min", "50 min", "1 h". */
export function minutesWords (m) {
  m = Math.round(Number(m) || 0)
  if (m < 60) return m + ' min'
  return Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '')
}
export const hoursWords = (h) => (h < 1 ? Math.round(h * 60) + ' min' : (Number.isInteger(h) ? h : h.toFixed(1)) + ' h')
/** "as of 21:10" (with the day when it isn't today). */
export function asOfWords (t, now = Date.now()) {
  if (!t) return ''
  return 'as of ' + (dayOfTime(t) === dayOfTime(now) ? hhmm(t) : dayWords(dayOfTime(t), now) + ', ' + hhmm(t))
}

// ---------------------------------------------------------------- toast
let toastTimer = null
/**
 * A short message at the top right (laptop) or above the tab bar (phone). opts.action: { label, href }
 * (a link, e.g. Open Planner) or { label, run } (e.g. Undo, offered for 10 s). Every toast is a live region.
 */
export function toast (msg, opts = {}) {
  const t = document.getElementById('toast'); if (!t) return
  clearTimeout(toastTimer)
  const sub = opts.sub ? `<div class="meta">${esc(opts.sub)}</div>` : ''
  let act = ''
  if (opts.action?.href) act = `<a class="btn" id="toastAct" href="${esc(opts.action.href)}" target="_blank" rel="noopener noreferrer">${esc(opts.action.label)}${icon('ext', 'i14')}</a>`
  else if (opts.action?.run) act = `<button class="btn" type="button" id="toastAct">${opts.action.icon ? icon(opts.action.icon, 'i14') : ''}${esc(opts.action.label)}</button>`
  t.innerHTML = `<span class="t-mark${opts.warn ? ' warn' : ''}">${icon(opts.warn ? 'x' : 'check', 'i16')}</span><div class="t-msg"><div class="t-main">${esc(msg)}</div>${sub}</div>${act}`
  // a sheet (a modal <dialog>) sits in the top layer: the toast moves into it, so it is never hidden behind it;
  // when that sheet closes (Save in the editor closes it right after its "Updated" toast) the toast moves on to
  // the sheet below it or the page, so its Undo stays on screen for the whole 10 s
  rehome(t)
  t.hidden = false
  const a = document.getElementById('toastAct')
  if (a && opts.action?.run) a.addEventListener('click', () => { hideToast(); opts.action.run() }, { once: true })
  toastTimer = setTimeout(hideToast, opts.ms || (opts.action ? 10_000 : 4_000))
}
const watched = new WeakSet() // the sheets that move the toast on when they close
function rehome (t) {
  const host = [...document.querySelectorAll('dialog[open]')].pop() || document.body
  if (t.parentElement !== host) host.appendChild(t)
  if (host.tagName === 'DIALOG' && !watched.has(host)) {
    watched.add(host)
    host.addEventListener('close', () => { watched.delete(host); if (t.parentElement === host && !t.hidden) rehome(t) }, { once: true })
  }
}
export function hideToast () { const t = document.getElementById('toast'); if (t) { t.hidden = true; t.innerHTML = '' } clearTimeout(toastTimer) }

// ---------------------------------------------------------------- sheets (native <dialog>: focus stays inside, Esc closes)
export function openSheet (dlg) {
  if (!dlg) return
  if (!dlg.open) dlg.showModal()
  dlg.scrollTop = 0
  const body = dlg.querySelector('.sheet-body'); if (body) body.scrollTop = 0
}
export function closeSheet (dlg) { if (dlg?.open) dlg.close() }
/** Close a sheet when its backdrop (outside the panel) is tapped. */
export function closeOnBackdrop (dlg) {
  dlg.addEventListener('click', (e) => {
    if (e.target !== dlg) return
    const r = dlg.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close()
  })
}

/** The theme: dark (the default) or light, kept on this device (js/theme.js applies it before paint). */
export function wireTheme () {
  const btns = document.querySelectorAll('[data-theme-toggle]')
  const paint = () => {
    const light = document.documentElement.dataset.theme === 'light'
    for (const b of btns) { b.innerHTML = icon(light ? 'moon' : 'sun'); b.setAttribute('aria-label', light ? 'Dark theme' : 'Light theme'); b.title = b.getAttribute('aria-label') }
  }
  for (const b of btns) {
    b.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'
      document.documentElement.dataset.theme = next
      try { localStorage.setItem('kms2:theme', next) } catch {}
      paint()
    })
  }
  paint()
}
