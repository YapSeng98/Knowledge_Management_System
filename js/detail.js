// One item, shared by both pages: its row in a list, and its sheet (side panel on a laptop, bottom sheet on
// a phone) with Plan it, the sessions from the Planner, Catch up, Re-plan, Mark done, notes and editing.
// Planner changes always show the exact change first and happen only on a button that names it (rule 15).
import { itemState, toast, progressOf } from './app.js'
import { previewOf, estimateFor, localDay, PlanError } from './plans.js'
import { splitDates } from './planner-link.js'
import { esc, icon, ring, segRing, catDot, paintVars, dayWords, addDay, weekdayLetter, dayNumber, minutesWords, hoursWords, asOfWords, plural, openSheet, closeSheet, closeOnBackdrop } from './ui.js'
import { cleanLine, cleanUrl, cleanNote, LIMITS } from './migrate-v1.js'

const $ = (id) => document.getElementById(id)
const LEVEL = ['Foundation', 'Working', 'Expert']
const today = () => localDay(Date.now())
const tomorrow = () => addDay(today(), 1)
const LAST = 'kms2:plan-last'
const lastChoices = () => { try { return JSON.parse(localStorage.getItem(LAST) || '{}') || {} } catch { return {} } }

// ---------------------------------------------------------------- the row and its words
/** The ring for an item: ✓ full when done, ○ empty when not planned, segmented by sessions when planned. */
export function itemRing (s, size = 'r40') {
  if (s.kind === 'done') return ring(100, size, '<b>✓</b>', 'ring--glow', 'Done')
  if (s.kind === 'none') return ring(0, size, '<b class="dim">○</b>', '', 'Not planned')
  if (s.kind === 'waiting') return segRing(0, Math.max(1, s.v.parts || 1), size, '<b class="dim">◷</b>', '', 'Waiting to send to Planner')
  return segRing(s.v.ring, s.v.parts, size, `<b>${esc(s.v.done)}/${esc(s.v.parts)}</b>`, s.v.done ? 'ring--glow' : '', `${s.v.done} of ${s.v.parts} sessions, ${s.v.ring}%`)
}
/** The status in the spec's exact words, with a shape (never colour alone). */
export function statusWords (s) {
  const v = s.v
  const rm = v?.removed ? ` · ${v.removed} removed in Planner` : ''
  if (s.kind === 'done') return { cls: 'st--ok', text: '✓ Done' + (s.doneAt ? ' · ' + dayWords(localDay(s.doneAt)) : '') }
  if (s.kind === 'none') return { cls: '', text: 'Not planned' }
  if (s.kind === 'waiting') return { cls: 'st--accent', text: v.error ? '◷ Waiting to send to Planner · ' + v.error : '◷ Waiting to send to Planner' }
  if (s.kind === 'behind') return { cls: 'st--warn', text: '▲ ' + plural(v.behind, 'session', 'sessions') + ' overdue' + rm }
  if (s.kind === 'planned') return { cls: 'st--accent', text: `◔ Planned · ${v.done} of ${v.parts}` + (v.next ? ' · next ' + dayWords(v.next) : '') + rm }
  return { cls: 'st--accent', text: `◑ Partial · ${v.done} of ${v.parts} sessions` + rm }
}
const nextOpen = (v) => (v?.sessions || []).filter((x) => x.state === 'o').sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.part - b.part))[0] || null

/** One list row: ring (tap = done), title (tap = the sheet), type · estimate · site, status, one action. */
export function itemRow (ctx, it, extra = '') {
  const s = itemState(ctx, it.key)
  const st = statusWords(s)
  const host = it.url ? it.url.replace(/^https?:\/\//, '').replace(/\/$/, '').slice(0, 48) : ''
  const est = s.d.estimate || estimateFor(it.type)
  let act = ''
  if (s.kind === 'none') act = `<button class="btn btn--primary btn-sm" type="button" data-plan="${esc(it.key)}">${icon('plus', 'i15')}Plan it</button>`
  else if (['planned', 'partial', 'behind'].includes(s.kind)) { const n = nextOpen(s.v) || s.v.sessions[0]; act = `<a class="btn btn-sm" href="${esc(ctx.taskUrl(n?.id))}" target="_blank" rel="noopener noreferrer" data-open-planner="${esc(it.key)}">Open in Planner${icon('ext', 'i13')}</a>` }
  const id = it.key.slice(4)
  return `<div class="row item${s.kind === 'done' ? ' is-done-item' : ''}${extra}" data-key="${esc(it.key)}">` +
    `<button class="ringbtn${s.kind === 'done' ? ' on' : ''}" type="button" data-done="${esc(id)}" role="checkbox" aria-checked="${s.kind === 'done'}" aria-label="Done: ${esc(it.title)}">${itemRing(s)}</button>` +
    `<div class="r-main"><button class="r-title" type="button" data-open="${esc(it.key)}">${esc(it.title)}</button>` +
    `<div class="r-sub"><span>${esc(it.type)}</span><span class="dim">·</span><span>${esc(hoursWords(est))}</span>${host ? `<span class="dim">·</span><span class="host">${esc(host)}</span>` : ''}${it.mine ? '<span class="badge">yours</span>' : ''}${it.edited ? '<span class="badge">edited</span>' : ''}</div>` +
    `<div class="r-st"><span class="st ${st.cls}">${esc(st.text)}</span></div>${s.d.note ? `<div class="r-note">${esc(s.d.note.slice(0, 160))}</div>` : ''}</div>` +
    `<div class="r-end"><button class="star${s.d.star ? ' on' : ''}" type="button" data-star="${esc(id)}" aria-pressed="${!!s.d.star}" aria-label="Star: ${esc(it.title)}">${icon('star')}</button>${act}</div></div>`
}

// ---------------------------------------------------------------- done and star (with Undo)
export async function toggleStar (ctx, key) {
  const on = !ctx.store.get(key)?.star
  const it = ctx.items.map.get(key)
  await ctx.change([{ key, mutate: (d) => { if (on) { d.star = true; d.starAt = Date.now() } else { delete d.star; delete d.starAt } } }], on ? 'Starred' : 'Star removed', { sub: it?.title })
}
/** Mark done (manual wins, at once) or not done. With sessions still open in the Planner, ask what to do with them. */
export async function toggleDone (ctx, key, detail) {
  const s = itemState(ctx, key)
  const it = ctx.items.map.get(key)
  if (s.kind === 'done' && !s.manual) { toast('Done in your Planner. Untick a session there to open it again.', { sub: it?.title }); return }
  const on = s.kind !== 'done'
  await ctx.change([{ key, mutate: (d) => { if (on) { d.done = true; d.doneAt = Date.now() } else { delete d.done; delete d.doneAt } } }], on ? 'Marked done' : 'Marked not done', { sub: it?.title })
  if (on && s.v && ['planned', 'partial', 'behind'].includes(s.v.state) && s.v.sessions.some((x) => x.state === 'o')) detail.open(key, 'done')
}

// ---------------------------------------------------------------- the sheet
export function initDetail (ctx) {
  const dlg = $('dlgItem'); closeOnBackdrop(dlg)
  const body = dlg.querySelector('.sheet-body'); const foot = dlg.querySelector('.sheet-foot')
  let key = null; let view = 'main'; let form = null; let cu = null; let rp = null; let rpShown = null; let busy = false; let againMode = false
  // stale: a redraw waited while the owner typed in a field; composing: an input method (e.g. Chinese) is composing in the note box
  let stale = false; let composing = false
  // a note typed but not saved yet, per item: kept on every redraw (a tap, a sync, the 45 s Planner read) and
  // when the sheet closes, until Save note (or the page closes)
  const drafts = new Map()
  dlg.addEventListener('close', () => { key = null; if (/^#\/item\//.test(location.hash)) history.replaceState(null, '', location.pathname + location.search) })

  function open (k, v = 'main') {
    key = k; view = v; form = null; cu = null; rp = null; againMode = false
    const s = itemState(ctx, k)
    if (s.kind === 'none' && v === 'main') form = newForm(k)
    render(); openSheet(dlg)
  }
  function newForm (k) {
    const L = lastChoices()
    return { mode: 'date', date: tomorrow(), start: L.start || '20:00', hours: L.hours || 1, n: L.n || 4, window: L.window || 14, from: tomorrow(), weekdays: !!L.weekdays, estimate: ctx.store.get(k)?.estimate || estimateFor(ctx.items.map.get(k)?.type), err: '' }
  }
  const choices = (f) => (f.mode === 'date' ? { mode: 'date', date: f.date } : f.mode === 'block' ? { mode: 'block', date: f.date, start: f.start, hours: Number(f.hours) } : { mode: 'split', n: Number(f.n), hours: Number(f.hours), window: Number(f.window), from: f.from, weekdays: !!f.weekdays, start: f.start || '' })

  function head (it, s) {
    const crumb = `${catDot(it.catInfo?.accent || '#888')}${esc(it.trackName)} · ${LEVEL[it.level] || ''} · ${esc(it.type)}`
    return `<div class="sh-top"><span class="lbl">${crumb}</span><button class="icon-btn" type="button" data-x aria-label="Close">${icon('x')}</button></div>` +
      (['planned', 'partial', 'behind', 'done'].includes(s.kind) && s.v.parts ? '' : `<h2 class="h2 sh-title" id="itemTitle">${esc(it.title)}</h2>`) +
      (it.url ? `<a class="meta accent sh-link" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(it.url.replace(/^https?:\/\//, '').replace(/\/$/, '').slice(0, 60))}${icon('ext', 'i14')}</a>` : '')
  }

  /** Draw `html` into the sheet body around the note box already there (same item): every node except the box and its
      wrappers is replaced; the wrappers take the new attributes. false when there is no box to keep (then draw it all). */
  let noteFor = null
  function keepNoteBox (html) {
    const old = body.querySelector('#noteIn')
    if (!old || noteFor !== key) return false
    const tmp = document.createElement('div'); tmp.innerHTML = html
    const nu = tmp.querySelector('#noteIn')
    if (!nu) return false
    const chain = (n, top) => { const a = []; for (let x = n; x && x !== top; x = x.parentNode) a.unshift(x); return a }
    const po = chain(old, body); const pn = chain(nu, tmp)
    if (po.length !== pn.length || po.some((x, i) => x.tagName !== pn[i].tagName)) return false
    let ao = body; let an = tmp
    for (let i = 0; i < po.length; i++) {
      const keep = po[i]; const kids = [...an.childNodes]; const at = kids.indexOf(pn[i])
      for (const c of [...ao.childNodes]) if (c !== keep) ao.removeChild(c)
      for (const c of kids.slice(0, at)) ao.insertBefore(c, keep)
      for (const c of kids.slice(at + 1)) ao.appendChild(c)
      for (const a of [...keep.attributes]) if (!pn[i].hasAttribute(a.name)) keep.removeAttribute(a.name)
      for (const a of [...pn[i].attributes]) if (keep.getAttribute(a.name) !== a.value) keep.setAttribute(a.name, a.value)
      ao = keep; an = pn[i]
    }
    if (old.value !== nu.value) old.value = nu.value // a note saved elsewhere, with no draft here; a typed draft is already its value
    return true
  }
  /** The control that has focus, as a selector, so focus comes back to it after a redraw. */
  function focusKey () {
    const a = document.activeElement
    if (!a || a === dlg || !dlg.contains(a)) return null
    if (a.id) return '#' + CSS.escape(a.id)
    for (const k of ['act', 'view', 'mode', 'hours', 'step', 'wd', 'cwd', 'rwd', 'rstep']) if (a.dataset?.[k] !== undefined) return `[data-${k}="${CSS.escape(a.dataset[k])}"]`
    return null
  }
  function render () {
    if (!key) return
    const it = ctx.items.map.get(key)
    if (!it) { closeSheet(dlg); return }
    const s = itemState(ctx, key)
    if (view === 'done' && s.kind !== 'done') view = 'main' // Mark done was undone: nothing to close or remove
    dlg.setAttribute('aria-label', it.title)
    let html = ''; let f = ''
    if (view === 'catchup') ({ html, f } = catchUpView(it, s))
    else if (view === 'replan') ({ html, f } = replanView(it, s))
    else if (view === 'done') ({ html, f } = doneView(it, s))
    else ({ html, f } = mainView(it, s))
    const fk = focusKey()
    // typing in the note box: its text comes back from drafts; its cursor, selection and scroll come back here (T-3)
    const ni = document.activeElement?.id === 'noteIn' && dlg.contains(document.activeElement) ? document.activeElement : null
    const caret = ni ? { s: ni.selectionStart, e: ni.selectionEnd, d: ni.selectionDirection, top: ni.scrollTop } : null
    const bodyTop = body.scrollTop
    stale = false
    // the note box itself stays (the same element, never taken out of the page), so an iPhone keyboard stays open and
    // the box keeps its own undo history (CR should-fix 2); everything around it is drawn new
    if (!keepNoteBox(html)) body.innerHTML = html
    noteFor = key
    foot.innerHTML = f
    paintVars(dlg)
    if (fk) dlg.querySelector(fk)?.focus({ preventScroll: true })
    if (caret) { const n2 = $('noteIn'); if (n2) { try { n2.setSelectionRange(caret.s, caret.e, caret.d) } catch {} n2.scrollTop = caret.top } body.scrollTop = bodyTop }
  }

  // ---- main: status and sessions, or the Plan it form
  function mainView (it, s) {
    let html = head(it, s); let f = ''
    const v = s.v
    if (!againMode && ['planned', 'partial', 'behind', 'done', 'waiting'].includes(s.kind) && v.sessions?.length) {
      const st = statusWords(s)
      html += `<div class="ph-hero">${s.kind === 'done' ? ring(100, 'r104', '<div><b>✓</b></div>', 'ring--glow', 'Done') : segRing(v.ring, v.parts, 'r104', `<div><b>${esc(v.ring)}</b><small>%</small></div>`, v.ring ? 'ring--glow' : '', `${v.ring}%`)}` +
        `<div class="ph-text">${['planned', 'partial', 'behind', 'done'].includes(s.kind) ? `<h2 class="h2 sh-title" id="itemTitle">${esc(it.title)}</h2>` : ''}<div class="st ${st.cls}">${esc(st.text)}</div>` +
        (v.minutes ? `<div class="meta">Time spent ${esc(minutesWords(v.minutes))}</div>` : '') + '</div></div>'
      if (s.kind !== 'waiting') html += `<div class="src-line"><span class="live${v.live ? '' : ' off'}"></span>${v.live ? 'From your Planner' : 'Saved in Knowledge'}<span${v.live ? ' data-asof-live' : ''}>${v.asOf ? ' · ' + esc(asOfWords(v.asOf)) : ''}</span></div>`
      if (v.pending) html += `<div class="field"><div class="st st--accent">◷ Your last change is waiting to send to your Planner. It sends by itself when Knowledge and the Planner answer.</div></div>`
      if (v.refused) html += `<div class="field warnbox"><div class="st st--warn">▲ Knowledge did not accept the last change to this plan. It stays on this device and is tried again when the plan next changes.</div></div>`
      if (s.kind === 'behind') html += `<div class="field warnbox"><div class="st st--warn">▲ ${esc(plural(v.behind, 'session is', 'sessions are'))} past ${v.behind === 1 ? 'its' : 'their'} date.</div><button class="btn btn--primary" type="button" data-view="catchup">${icon('sync', 'i16')}Catch up</button></div>`
      if (v.removed && s.kind !== 'done' && !v.open) html += `<div class="field warnbox"><div class="st">${esc(plural(v.removed, 'session was', 'sessions were'))} removed in the Planner and the rest are done.</div><div class="btnrow"><button class="btn" type="button" data-act="markdone">Mark done</button><button class="btn" type="button" data-act="plan1">Plan 1 more</button></div></div>`
      html += '<div class="field"><span class="lbl">Sessions</span><ol class="tline">' + v.sessions.map((x) => sessionLi(x, v, s)).join('') + '</ol></div>'
      if (s.kind === 'waiting') {
        html += `<div class="field"><span class="src-line">${icon('sync', 'i14')}${ctx.signedIn ? 'Sends by itself when Knowledge and the Planner answer.' : 'Sign in with your Planner account to send it.'}</span></div>`
        f = `<button class="btn" type="button" data-act="cancelwait">Cancel this plan</button><span class="sp"></span>${ctx.signedIn ? `<button class="btn btn--primary" type="button" data-act="sendnow">${icon('sync', 'i16')}Send now</button>` : `<button class="btn btn--primary" type="button" data-act="signin">Sign in</button>`}`
      } else if (s.kind === 'done') {
        f = `${s.manual ? '<button class="btn" type="button" data-act="undone">Mark not done</button>' : ''}<span class="sp"></span><button class="btn btn--primary" type="button" data-act="again">${icon('plus', 'i16')}Plan it again</button>`
      } else {
        const n = nextOpen(v) || v.sessions[0]
        f = `<button class="btn" type="button" data-view="replan">Re-plan</button><button class="btn" type="button" data-act="markdone">Mark done</button><span class="sp"></span><a class="btn btn--primary" href="${esc(ctx.taskUrl(n?.id))}" target="_blank" rel="noopener noreferrer" data-open-planner>Open in Planner${icon('ext', 'i14')}</a>`
      }
    } else if (s.kind === 'done' && !againMode) {
      html += `<div class="field"><div class="st st--ok">${esc(statusWords(s).text)}</div></div>`
      f = `<button class="btn" type="button" data-act="undone">Mark not done</button><span class="sp"></span><button class="btn btn--primary" type="button" data-act="again">${icon('plus', 'i16')}Plan it</button>`
    } else {
      if (!form) form = newForm(key)
      html += planForm(it)
      f = `<button class="btn" type="button" data-x>Cancel</button><span class="sp"></span><button class="btn btn--primary" type="button" id="planAdd" data-act="add">${icon('plan', 'i16')}Add to Planner</button>`
    }
    html += notesAndTools(it, s)
    return { html, f }
  }
  function sessionLi (x, v, s) {
    const next = nextOpen(v)
    const cls = x.state === 'd' ? 'tl-done' : x.state === 'x' ? 'tl-removed' : x.state === 'w' ? 'tl-plan' : (next && next.part === x.part ? 'tl-next' : 'tl-plan')
    const overdue = x.state === 'o' && x.due < today()
    const isToday = x.state === 'o' && x.due === today()
    const words = x.state === 'd' ? '✓ Done' + (x.minutes ? ' · ' + minutesWords(x.minutes) + ' focus' : '') : x.state === 'x' ? '✕ Removed in Planner' : x.state === 'w' ? '◷ Waiting to send' : overdue ? '▲ Overdue' + (x.steps ? ' · steps ' + x.steps : '') : (isToday ? '◷ Today' : (next && next.part === x.part ? '◷ Next' : '○ Planned')) + (x.steps ? ' · steps ' + x.steps : '') + (x.minutes ? ' · ' + minutesWords(x.minutes) + ' focus' : '')
    const links = x.id && x.state !== 'w' && x.state !== 'x' ? `<span class="tl-acts"><a class="lnk" href="${esc(ctx.taskUrl(x.id))}" target="_blank" rel="noopener noreferrer" aria-label="Open part ${x.part} in Planner">Open${icon('ext', 'i13')}</a>${x.state === 'o' && x.due <= today() ? `<a class="lnk" href="${esc(ctx.taskUrl(x.id, true))}" target="_blank" rel="noopener noreferrer" aria-label="Start focus on part ${x.part} in the Planner">${icon('play', 'i13')}Start focus</a>` : ''}</span>` : ''
    return `<li class="${cls}"><span class="node" aria-hidden="true">${x.state === 'd' ? icon('check') : esc(x.part)}</span><div class="tl-main"><div class="tl-h">Part ${esc(x.part)} · ${esc(dayWords(x.due))}${x.start ? ' · ' + esc(x.start) : ''}</div><div class="meta${overdue ? ' st--warn' : ''}">${esc(words)}</div>${links}</div></li>`
  }

  function planForm (it) {
    const fm = form
    let parts = []; let err = fm.err
    try { parts = previewOf(choices(fm), { allowTimeBlock: ctx.plans.allowTimeBlock, today: today() }) } catch (e) { err = err || e.message }
    const days = Array.from({ length: 14 }, (_, i) => addDay(fm.mode === 'split' ? fm.from : today(), i))
    const on = new Map(parts.map((p) => [p.due, p.part]))
    const strip = `<div class="d14" role="img" aria-label="${esc(parts.length ? 'Sessions on ' + parts.map((p) => dayWords(p.due)).join(', ') : 'No sessions yet')}">` + days.map((d) => `<div class="dc${on.has(d) ? ' on' : ''}"><span class="wd">${weekdayLetter(d)}</span><b>${on.get(d) || ''}</b><span class="dn">${dayNumber(d)}</span></div>`).join('') + '</div>'
    const chip = (h) => `<button class="chip" type="button" data-hours="${h}" aria-pressed="${Number(fm.hours) === h}">${h < 1 ? h * 60 + 'm' : h + ' h'}</button>`
    const total = parts.length * (fm.mode === 'date' ? 0 : Number(fm.hours) || 0)
    let html = `<div class="field"><div class="fhead"><span class="lbl lbl--accent">Plan it</span><span class="meta">Estimate <input class="inl" id="pEst" type="number" min="0" max="1000" step="0.5" value="${esc(fm.estimate)}" aria-label="Estimate in hours"> h</span></div>` +
      `<div class="seg" role="group" aria-label="When"><button type="button" data-mode="date" aria-pressed="${fm.mode === 'date'}">A date</button><button type="button" data-mode="block" aria-pressed="${fm.mode === 'block'}">A time block</button><button type="button" data-mode="split" aria-pressed="${fm.mode === 'split'}">Split</button></div></div>`
    html += `<div class="field"><div class="fhead"><span class="lbl">Next 14 days · ${esc(plural(parts.length, 'session', 'sessions'))}</span></div>${strip}</div>`
    html += '<div class="field"><div class="kv">'
    if (fm.mode !== 'split') html += `<div><label class="lbl" for="pDate">Date</label><input class="inp" id="pDate" type="date" value="${esc(fm.date)}" min="${today()}"></div>`
    if (fm.mode === 'split') {
      html += `<div><span class="lbl">Sessions</span><div class="stepper"><button type="button" data-step="-1" aria-label="Fewer sessions">−</button><b class="data" id="pN">${esc(fm.n)}</b><button type="button" data-step="1" aria-label="More sessions">+</button></div></div>`
      html += `<div><label class="lbl" for="pWindow">Over the next</label><div class="inrow"><input class="inp num" id="pWindow" type="number" min="1" max="90" value="${esc(fm.window)}"> days</div><label class="lbl sub" for="pFrom">from</label><input class="inp" id="pFrom" type="date" value="${esc(fm.from)}" min="${today()}"></div>`
    }
    if (fm.mode !== 'date') {
      html += `<div><span class="lbl">Length</span><div class="opts">${[0.5, 1, 1.5, 2].map(chip).join('')}</div><div class="inrow"><input class="inp num" id="pHours" type="number" min="0.25" max="12" step="0.25" value="${esc(fm.hours)}" aria-label="Length in hours"> h</div></div>`
      html += `<div><label class="lbl" for="pStart">Start time${fm.mode === 'split' ? ' (optional)' : ''}</label><input class="inp" id="pStart" type="time" value="${esc(fm.start)}"></div>`
    }
    html += '</div>'
    if (fm.mode === 'split') html += `<div class="seg" role="group" aria-label="Days"><button type="button" data-wd="0" aria-pressed="${!fm.weekdays}">Any day</button><button type="button" data-wd="1" aria-pressed="${!!fm.weekdays}">Weekdays only</button></div>`
    html += '</div>'
    html += `<div class="field"><div class="fhead"><span class="lbl">Preview · ${esc(plural(parts.length, 'session', 'sessions'))}${total ? ' · ' + esc(hoursWords(total)) : ''}</span></div><div class="preview" id="planPreview">` +
      parts.map((p) => `<div class="pv"><span class="pv-n data">${p.part}</span><div class="pv-t"><div class="pv-d">${esc(dayWords(p.due))}</div><div class="meta">${p.start ? esc(p.start + (p.end ? '–' + p.end : '')) : 'All day'} · Study: ${esc(it.title.slice(0, 100))}${parts.length > 1 ? ' · part ' + p.part : ''}</div></div></div>`).join('') + '</div>' +
      `<p class="err" role="alert" id="planErr">${esc(err || '')}</p>` +
      '<div class="meta small">Public holidays are not skipped. Move a session in the Planner and Knowledge keeps the new date.</div></div>' +
      `<div class="field"><span class="src-line">${icon('link', 'i14')}Sends the title, dates and link only. Your notes stay in Knowledge.</span></div>`
    return html
  }

  const noteWords = (d) => (drafts.has(key) && drafts.get(key) !== (d.note || '') ? 'Not saved yet · ' : d.noteAt ? 'Edited ' + dayWords(localDay(d.noteAt)) + ' · ' : '') + 'stays in Knowledge'
  function notesAndTools (it, s) {
    const d = s.d
    const text = drafts.has(key) ? drafts.get(key) : (d.note || '')
    return `<div class="field"><label class="lbl" for="noteIn">Notes</label><textarea class="inp note-in" id="noteIn" rows="4" placeholder="What you learned, where you stopped…">${esc(text)}</textarea>` +
      `<div class="btnrow"><span class="meta small" id="noteState">${esc(noteWords(d))}</span><span class="sp"></span><button class="btn btn-sm" type="button" data-act="savenote">Save note</button></div></div>` +
      `<div class="field"><div class="btnrow wrap"><button class="btn btn-sm${d.star ? ' on' : ''}" type="button" data-act="star" aria-pressed="${!!d.star}">${icon('star', 'i15')}${d.star ? 'Starred' : 'Star'}</button>` +
      (s.kind === 'done' && s.manual ? '' : s.kind !== 'done' ? '<button class="btn btn-sm" type="button" data-act="markdone">Mark done</button>' : '') +
      `<button class="btn btn-sm" type="button" data-act="edit">${icon('note', 'i15')}Edit</button>` +
      (it.edited ? '<button class="btn btn-sm" type="button" data-act="reset">Reset to the catalog</button>' : '') +
      (it.mine ? '<button class="btn btn-sm" type="button" data-act="delete">Delete</button>' : '') + '</div></div>'
  }

  // ---- Catch up: preview first, dates only, the owner taps
  function catchUpView (it, s) {
    if (!cu) { const o = s.v.opts || {}; cu = { from: tomorrow(), window: 7, weekdays: !!o.weekdays, err: '' } }
    let moves = []; let err = cu.err
    try { moves = ctx.plans.catchUpPreview(key, cu) } catch (e) { err = err || e.message }
    const go = moves.filter((m) => m.from !== m.to)
    let html = head(it, { kind: 'none' }) + '<div class="field"><span class="lbl lbl--accent">Catch up</span><p class="meta">Spread the open sessions again from a new day. Done sessions stay as they are.</p>' +
      `<div class="kv"><div><label class="lbl" for="cuFrom">From</label><input class="inp" id="cuFrom" type="date" value="${esc(cu.from)}" min="${today()}"></div><div><label class="lbl" for="cuWin">Over the next</label><div class="inrow"><input class="inp num" id="cuWin" type="number" min="1" max="90" value="${esc(cu.window)}"> days</div></div></div>` +
      `<div class="seg" role="group" aria-label="Days"><button type="button" data-cwd="0" aria-pressed="${!cu.weekdays}">Any day</button><button type="button" data-cwd="1" aria-pressed="${cu.weekdays}">Weekdays only</button></div></div>`
    html += '<div class="field"><span class="lbl">The change</span><div class="preview" id="cuPreview">' + moves.map((m) => `<div class="pv"><span class="pv-n data">${m.part}</span><div class="pv-t"><div class="pv-d">${m.from === m.to ? 'Stays ' + esc(dayWords(m.to)) : `<s>${esc(dayWords(m.from))}</s> → ${esc(dayWords(m.to))}`}</div><div class="meta">Part ${m.part}${m.start ? ' · ' + esc(m.start) : ''}</div></div></div>`).join('') + '</div>' +
      `<p class="err" role="alert">${esc(err || '')}</p><div class="meta small">Changes only these dates in your Planner (the time stays the same). Titles, notes, steps and focus time stay.</div></div>`
    const f = `<button class="btn" type="button" data-view="main">Back</button><span class="sp"></span><button class="btn btn--primary" type="button" id="cuGo" data-act="catchup"${go.length ? '' : ' disabled'}>${go.length ? 'Move ' + esc(plural(go.length, 'session', 'sessions')) : 'Nothing to move'}</button>`
    return { html, f }
  }
  // ---- Re-plan: preview first
  function replanView (it, s) {
    if (!rp) { const o = s.v.opts || {}; rp = { n: Math.max(1, s.v.sessions.filter((x) => x.state === 'o').length || 1), from: tomorrow(), window: o.window || 14, weekdays: !!o.weekdays, err: '' } }
    let pre = null; let err = rp.err
    try { if (!err || rp.changed) pre = previewReplan() } catch (e) { err = e.message }
    rpShown = pre // the tap sends exactly this preview (plans.replan refuses if the Planner changed since)
    let html = head(it, { kind: 'none' }) + '<div class="field"><span class="lbl lbl--accent">Re-plan</span><p class="meta">Done sessions stay. The open ones get new dates; more sessions add parts, fewer remove the last open ones (to the Planner\'s Recently deleted).</p>' +
      `<div class="kv"><div><span class="lbl">Open sessions</span><div class="stepper"><button type="button" data-rstep="-1" aria-label="Fewer sessions">−</button><b class="data">${esc(rp.n)}</b><button type="button" data-rstep="1" aria-label="More sessions">+</button></div></div>` +
      `<div><label class="lbl" for="rpWin">Over the next</label><div class="inrow"><input class="inp num" id="rpWin" type="number" min="1" max="90" value="${esc(rp.window)}"> days</div><label class="lbl sub" for="rpFrom">from</label><input class="inp" id="rpFrom" type="date" value="${esc(rp.from)}" min="${today()}"></div></div>` +
      `<div class="seg" role="group" aria-label="Days"><button type="button" data-rwd="0" aria-pressed="${!rp.weekdays}">Any day</button><button type="button" data-rwd="1" aria-pressed="${rp.weekdays}">Weekdays only</button></div></div>`
    let label = 'Re-plan'
    if (pre) {
      const mv = pre.move.filter((m) => m.from !== m.to)
      html += '<div class="field"><span class="lbl">The change</span><div class="preview">' +
        pre.move.map((m) => `<div class="pv"><span class="pv-n data">${m.part}</span><div class="pv-t"><div class="pv-d">${m.from === m.to ? 'Stays ' + esc(dayWords(m.to)) : `<s>${esc(dayWords(m.from))}</s> → ${esc(dayWords(m.to))}`}</div></div></div>`).join('') +
        pre.add.map((a) => `<div class="pv"><span class="pv-n data">${a.part}</span><div class="pv-t"><div class="pv-d">New · ${esc(dayWords(a.due))}</div><div class="meta">Study: ${esc(it.title.slice(0, 80))} · part ${a.part}</div></div></div>`).join('') +
        pre.remove.map((r) => `<div class="pv"><span class="pv-n data">${r.part}</span><div class="pv-t"><div class="pv-d"><s>${esc(dayWords(r.due))}</s> · to Recently deleted</div></div></div>`).join('') +
        `</div><div class="meta small">The plan becomes ${esc(plural(pre.total, 'session', 'sessions'))}.</div></div>`
      label = [mv.length && 'move ' + mv.length, pre.add.length && 'add ' + pre.add.length, pre.remove.length && 'remove ' + pre.remove.length].filter(Boolean).join(', ')
      label = label ? 'Re-plan: ' + label : 'Nothing to change'
    }
    html += `<p class="err" role="alert">${esc(err || '')}</p>`
    const f = `<button class="btn" type="button" data-view="main">Back</button><span class="sp"></span><button class="btn btn--primary" type="button" id="rpGo" data-act="replan"${pre && label !== 'Nothing to change' ? '' : ' disabled'}>${esc(label)}</button>`
    return { html, f }
  }
  /** The Re-plan preview: the same rule as plans.replan (dry run), drawn at once (no Planner call). */
  function previewReplan () {
    const v = ctx.plans.view(key)
    const open = v.sessions.filter((s) => s.state === 'o').sort((a, b) => a.part - b.part)
    let dates
    try { dates = splitDates(rp.from, rp.n, Number(rp.window), rp.weekdays) } catch (e) { throw new PlanError('choice', e.message) }
    const keep = open.slice(0, rp.n); const drop = open.slice(rp.n)
    const maxPart = Math.max(0, ...(v.stored?.sessions || []).map((s) => s.part))
    return { move: keep.map((s, i) => ({ part: s.part, id: s.id, from: s.due, to: dates[i] })), add: dates.slice(keep.length).map((due, i) => ({ part: maxPart + 1 + i, due })), remove: drop.map((s) => ({ part: s.part, id: s.id, due: s.due })), total: v.sessions.filter((s) => s.state === 'd').length + rp.n }
  }
  // ---- Mark done with sessions still open (spec v2 §1.5, Q2)
  function doneView (it, s) {
    const open = (s.v?.sessions || []).filter((x) => x.state === 'o')
    const html = head(it, { kind: 'none' }) + `<div class="field"><div class="st st--ok">✓ Marked done</div><p class="meta">${esc(plural(open.length, 'session is', 'sessions are'))} still open in your Planner: ${esc(open.map((x) => 'part ' + x.part + ' (' + dayWords(x.due) + ')').join(', '))}. What should happen to ${open.length === 1 ? 'it' : 'them'}?</p>` +
      '<div class="choices"><button class="btn" type="button" data-act="closeopen">Close them <span class="meta">mark done in the Planner</span></button><button class="btn" type="button" data-act="removeopen">Remove them <span class="meta">to Recently deleted</span></button><button class="btn" type="button" data-act="keepopen">Keep them <span class="meta">change nothing</span></button></div></div>'
    return { html, f: '<span class="sp"></span><button class="btn" type="button" data-act="keepopen">Close</button>' }
  }

  // ---- taps
  async function act (a, el) {
    if (busy) return
    const it = ctx.items.map.get(key); if (!it) return
    const s = itemState(ctx, key)
    try {
      busy = true
      if (a === 'add') await addToPlanner(it)
      else if (a === 'star') await toggleStar(ctx, key)
      else if (a === 'markdone') { if (s.kind !== 'done') await toggleDone(ctx, key, api) }
      else if (a === 'undone') await toggleDone(ctx, key, api)
      else if (a === 'again' || a === 'plan1') { if (a === 'plan1') { view = 'replan'; rp = { n: 1, from: tomorrow(), window: 7, weekdays: false, err: '' } } else { form = newForm(key); view = 'main'; againMode = true } }
      else if (a === 'savenote') await saveNote(it)
      else if (a === 'edit') openEditor(ctx, key)
      else if (a === 'reset') await ctx.change([{ key, mutate: (d) => { delete d.edit } }], 'Reset to the catalog', { sub: it.title })
      else if (a === 'delete') { closeSheet(dlg); await ctx.change([{ key, deleted: true }], 'Deleted "' + it.title.slice(0, 60) + '"') }
      else if (a === 'cancelwait') { await ctx.plans.cancelWaiting(key); toast('Plan cancelled: nothing was sent to your Planner', { sub: it.title }) }
      else if (a === 'sendnow') { await ctx.syncPlanner(); const v = ctx.plans.view(key); if (v.state === 'waiting') toast('Still waiting: ' + (ctx.plans.status.error?.message || 'the Planner did not answer yet'), { warn: true }) }
      else if (a === 'signin') { closeSheet(dlg); ctx.openAccount() }
      else if (a === 'catchup') {
        const moves = ctx.plans.catchUpPreview(key, cu).filter((m) => m.from !== m.to)
        el.disabled = true; el.textContent = 'Moving…'
        const n = await ctx.plans.moveSessions(key, moves)
        await ctx.syncPlanner()
        view = 'main'
        toast(plural(n, 'session', 'sessions') + ' moved in your Planner', { sub: it.title, action: { label: 'Open Planner', href: ctx.taskUrl(moves[0]?.id) } })
      } else if (a === 'replan') {
        if (!rpShown) return
        el.disabled = true; el.textContent = 'Re-planning…'
        const pre = await ctx.plans.replan(key, { n: rp.n, from: rp.from, window: Number(rp.window), weekdays: rp.weekdays }, false, rpShown)
        await ctx.syncPlanner()
        view = 'main'
        if (pre.waiting) toast('Re-plan saved: waiting to send to your Planner', { sub: (pre.error ? pre.error + '. ' : '') + 'It sends by itself when Knowledge and the Planner answer.' })
        else toast('Re-planned: ' + plural(pre.total, 'session', 'sessions') + ' in your Planner', { sub: it.title })
      } else if (a === 'closeopen' || a === 'removeopen') {
        if (s.kind !== 'done') { view = 'main'; return } // Mark done was undone meanwhile
        el.disabled = true
        const n = await ctx.plans.closeOpen(key, a === 'removeopen' ? 'remove' : 'close')
        await ctx.syncPlanner()
        view = 'main'
        toast(plural(n, 'session', 'sessions') + (a === 'removeopen' ? ' removed from' : ' closed in') + ' your Planner', { sub: it.title })
      } else if (a === 'keepopen') { view = 'main' }
    } catch (e) {
      const msg = e instanceof PlanError || e?.message ? e.message : String(e)
      if (view === 'catchup' && cu) cu.err = msg
      else if (view === 'replan' && rp) { rp.err = msg; rp.changed = e?.code === 'changed' } // changed: the new preview shows with the message
      else if (form) form.err = msg
      toast(msg, { warn: true })
    } finally { busy = false; render() }
  }
  async function addToPlanner (it) {
    const fm = form; if (!fm) return
    fm.err = ''
    const c = choices(fm)
    let parts
    try { parts = previewOf(c, { allowTimeBlock: ctx.plans.allowTimeBlock, today: today() }) } catch (e) { fm.err = e.message; return }
    try { localStorage.setItem(LAST, JSON.stringify({ start: fm.start, hours: Number(fm.hours), n: Number(fm.n), window: Number(fm.window), weekdays: !!fm.weekdays })) } catch {}
    const est = Number(fm.estimate)
    if (Number.isFinite(est) && est >= 0 && est <= 1000 && est !== (ctx.store.get(key)?.estimate || estimateFor(it.type))) await ctx.store.edit(key, (d) => { d.estimate = est })
    const btn = $('planAdd'); if (btn) { btn.disabled = true; btn.textContent = 'Adding…' }
    const r = await ctx.plans.planIt(key, c)
    againMode = false
    if (r.already) { // another device planned it at the same moment: Knowledge kept that plan, not this one (S-2)
      closeSheet(dlg)
      toast('Already planned on another device: Knowledge kept that plan', { sub: it.title })
      return
    }
    const when = parts.length > 1 ? dayWords(parts[0].due) + ' to ' + dayWords(parts.at(-1).due) : dayWords(parts[0].due)
    const time = parts[0].start ? ' · ' + parts[0].start : ''
    if (r.ok) {
      closeSheet(dlg)
      toast(plural(r.count, 'session', 'sessions') + ' added to your Planner', { sub: when + time, action: { label: 'Open Planner', href: ctx.taskUrl(r.firstId) }, ms: 10_000 })
    } else {
      closeSheet(dlg)
      toast('Saved on this device: waiting to send to your Planner', { sub: ctx.signedIn ? (r.error || 'It sends by itself when Knowledge and the Planner answer.') : 'Sign in with your Planner account to send it.', action: ctx.signedIn ? null : { label: 'Sign in', run: () => ctx.openAccount() }, warn: false })
    }
  }
  async function saveNote (it) {
    const raw = $('noteIn')?.value ?? ''
    let cut = false
    const note = cleanNote(raw.trim(), (m) => { if (/shortened/.test(m)) cut = true }) || ''
    const cur = ctx.store.get(key)?.note || ''
    if (note === cur) { drafts.delete(key); toast(cut ? 'Your note was cut to 20,000 characters, the most Knowledge keeps' : 'No change to the note'); return }
    // the typed note stays in the box (drafts) until it is saved on this device (T-2)
    const saved = await ctx.change([{ key, mutate: (d) => { if (note) { d.note = note; d.noteAt = Date.now() } else { delete d.note; delete d.noteAt } } }], cut ? 'Note saved, but cut to 20,000 characters (the most Knowledge keeps)' : note ? 'Note saved' : 'Note removed', { sub: it.title }).catch((e) => { toast('Your note is not saved yet: ' + (e?.message || e), { warn: true }); return 0 })
    if (saved) { drafts.delete(key); const st = $('noteState'); if (st) st.textContent = noteWords(ctx.store.get(key) || {}) }
  }

  body.addEventListener('click', onTap); foot.addEventListener('click', onTap)
  function onTap (e) {
    const t = e.target.closest('button, a'); if (!t) return
    if (t.hasAttribute('data-x')) { closeSheet(dlg); return }
    if (t.dataset.view) { view = t.dataset.view; if (view === 'catchup') cu = null; if (view === 'replan') rp = null; render(); return }
    if (t.dataset.act) { act(t.dataset.act, t); return }
    if (form && t.dataset.mode) { form.mode = t.dataset.mode; form.err = ''; render(); return }
    if (form && t.dataset.hours) { form.hours = Number(t.dataset.hours); form.err = ''; render(); return }
    if (form && t.dataset.step) { form.n = Math.max(2, Math.min(20, Number(form.n) + Number(t.dataset.step))); form.err = ''; render(); return }
    if (form && t.dataset.wd !== undefined) { form.weekdays = t.dataset.wd === '1'; form.err = ''; render(); return }
    if (cu && t.dataset.cwd !== undefined) { cu.weekdays = t.dataset.cwd === '1'; cu.err = ''; render(); return }
    if (rp && t.dataset.rwd !== undefined) { rp.weekdays = t.dataset.rwd === '1'; rp.err = ''; rp.changed = false; render(); return }
    if (rp && t.dataset.rstep) { rp.n = Math.max(1, Math.min(20, rp.n + Number(t.dataset.rstep))); rp.err = ''; rp.changed = false; render() }
  }
  body.addEventListener('change', (e) => {
    const t = e.target
    if (form) {
      if (t.id === 'pDate') form.date = t.value
      else if (t.id === 'pFrom') form.from = t.value
      else if (t.id === 'pWindow') form.window = Number(t.value)
      else if (t.id === 'pHours') form.hours = Number(t.value)
      else if (t.id === 'pStart') form.start = t.value
      else if (t.id === 'pEst') { form.estimate = Number(t.value); return }
      else return
      form.err = ''; render(); return
    }
    if (cu && ['cuFrom', 'cuWin'].includes(t.id)) { if (t.id === 'cuFrom') cu.from = t.value; else cu.window = Number(t.value); cu.err = ''; render(); return }
    if (rp && ['rpFrom', 'rpWin'].includes(t.id)) { if (t.id === 'rpFrom') rp.from = t.value; else rp.window = Number(t.value); rp.err = ''; rp.changed = false; render() }
  })
  body.addEventListener('input', (e) => {
    if (e.target.id !== 'noteIn' || !key) return
    drafts.set(key, e.target.value)
    const st = $('noteState'); if (st) st.textContent = noteWords(ctx.store.get(key) || {})
  })
  // a redraw that waited (a field had focus, or an input method was composing) happens once that is over (T-1). While a
  // button's own action runs (busy), the action draws the sheet itself when it ends.
  const catchUp = () => setTimeout(() => {
    if (!stale || !key || !dlg.open || busy) return
    const a = document.activeElement
    if (a && dlg.contains(a) && /^(TEXTAREA|INPUT|SELECT)$/.test(a.tagName) && (a.id !== 'noteIn' || composing)) return
    render()
  }, 0)
  // A mouse press inside the sheet moves focus on mousedown (focusout), before mouseup and click: a catch-up drawn then
  // replaces the pressed button and the click is lost (CR sequence a; Chromium gives the button as relatedTarget, WebKit
  // gives none). So during a press inside the sheet the catch-up waits for the click, or for the release when no click
  // comes. A touch moves focus at the tap's end, after the release, so it goes straight on, as before.
  let pressing = false; let holding = false
  dlg.addEventListener('pointerdown', () => { pressing = true }, true)
  const released = () => { pressing = false }
  window.addEventListener('pointerup', released, true); window.addEventListener('pointercancel', released, true)
  function catchUpAfterPress () {
    if (holding) return
    holding = true
    const go = () => {
      if (!holding) return
      holding = false; dlg.removeEventListener('click', go); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', up, true)
      catchUp()
    }
    const up = () => setTimeout(go, 0) // the click, if any, comes in the same task as the release: the redraw runs after it
    dlg.addEventListener('click', go) // the dialog's own bubble phase: after the sheet's click handlers (body, foot)
    window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', up, true)
  }
  dlg.addEventListener('focusout', () => { if (stale && pressing) catchUpAfterPress(); else catchUp() })
  body.addEventListener('compositionstart', (e) => { if (e.target.id === 'noteIn') composing = true })
  body.addEventListener('compositionend', (e) => { if (e.target.id === 'noteIn') { composing = false; catchUp() } })

  const api = {
    open,
    /** Draw again with the newest data. While the owner types in the note box it redraws around the text (its draft and
        cursor come back); a date or a choice being edited, or an input method composing, waits until focus leaves. */
    refresh () {
      if (!key || !dlg.open) return
      const a = document.activeElement
      if (a && dlg.contains(a) && /^(TEXTAREA|INPUT|SELECT)$/.test(a.tagName) && (a.id !== 'noteIn' || composing)) { stale = true; return }
      render()
    },
    get key () { return key },
  }
  return api
}

// ---------------------------------------------------------------- add or edit a resource
export function initEditor (ctx) {
  const dlg = $('dlgEdit'); if (!dlg) return
  closeOnBackdrop(dlg)
  $('editCancel').addEventListener('click', () => dlg.close())
  $('editForm').addEventListener('submit', async (e) => {
    e.preventDefault()
    const key = dlg.dataset.key || ''
    const title = cleanLine($('eTitle').value, LIMITS.title)
    if (!title) { $('editErr').textContent = 'A title is needed'; return }
    let url = $('eUrl').value.trim()
    if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url
    if (url) { url = cleanUrl(url); if (!url) { $('editErr').textContent = 'That link is not a web address'; return } } else url = null
    const skill = cleanLine($('eSkill').value, LIMITS.skill) || ''
    const C = ctx.items.C
    const sk = C.tracks.find((s) => s.name === skill)
    const level = Number($('eLevel').value); const type = cleanLine($('eType').value, LIMITS.type) || 'doc'
    const fields = { title, url, skill, cat: sk ? sk.cat : 0, level, type }
    if (key.startsWith('own:')) await ctx.change([{ key, mutate: (d) => Object.assign(d, fields) }], 'Updated', { sub: title })
    else if (key.startsWith('res:')) await ctx.change([{ key, mutate: (d) => { d.edit = fields } }], 'Updated', { sub: title })
    else {
      const nk = 'own:u' + Date.now()
      await ctx.change([{ key: nk, mutate: (d) => Object.assign(d, fields) }], 'Added to ' + (skill || 'your own track'), { sub: title })
    }
    dlg.close()
  })
}
export function openEditor (ctx, key = '') {
  const dlg = $('dlgEdit'); if (!dlg) return
  const it = key ? ctx.items.map.get(key) : null
  dlg.dataset.key = key
  $('editTitle').textContent = it ? 'Edit resource' : 'Add resource'
  $('eTitle').value = it?.title || ''
  $('eUrl').value = it?.url || ''
  $('eSkill').value = it ? it.trackName : ''
  $('eLevel').value = String(it?.level ?? 0)
  $('eType').value = it?.type || 'doc'
  $('editErr').textContent = ''
  $('skillList').innerHTML = ctx.items.C.tracks.map((s) => '<option>' + esc(s.name) + '</option>').join('')
  $('editSave').textContent = it ? 'Save changes' : 'Add'
  openSheet(dlg)
  $('eTitle').focus()
}

export { progressOf }
