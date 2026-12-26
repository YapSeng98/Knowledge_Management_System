// Knowledge plans (P1): Plan it, the read-back from the Planner, and the changes Knowledge makes to its
// own Planner tasks after a tap (design §6, §15 D8-D10; Planner linking contract v2).
// - A plan is built ONCE (planner-link.js buildPlan, with "taken" read from ALL live Planner tasks on those
//   dates), stored whole in Knowledge (PUT /v1/plans), and the device sends the Worker's returned row
//   (replayItems). A retry on any device = the stored row again, never a rebuild, so no task is renamed
//   or made twice (4 tasks, never 8).
// - Offline or signed out, Plan it is kept on this device as a request ("Waiting to send to Planner") and
//   built once when both Knowledge and the Planner answer.
// - The Planner decides each session (date, done, steps, focus time); Knowledge reads its own tasks back
//   (source = kb, deleted ones too), works out the ring with planStatus, and saves that status in Knowledge
//   so other devices can show it with its age ("as of hh:mm").
// - Knowledge changes its own tasks only after a tap that says what changes: Catch up (dates), Re-plan,
//   and Close / Remove the open sessions when an item is marked done.
// Everything outside (the Worker, the Planner, the clock, storage) is passed in, so Node tests run this
// file against the real worker.js and the real Planner sync_push (PGlite).
import * as L from './planner-link.js'

export const PLANNER_SITE = 'https://yapseng98.github.io/Personal-Planning/'
export const POLL_MS = 45_000 // read the Planner back every 45 s while the page is visible (a tick shows within 60 s)
export const ESTIMATE_BY_TYPE = { video: 1, doc: 2, course: 6, book: 8, practice: 2, site: 1 } // hours (spec v2 §1.2)
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const pad = (n) => String(n).padStart(2, '0')

/** The owner's calendar day on this device, as YYYY-MM-DD. */
export const localDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
/** The Planner's link that opens one task (contract v2), or with focus=1 to start its focus timer. */
export function taskUrl (id, focus = false) {
  if (!ID_RE.test(String(id || ''))) return PLANNER_SITE
  return PLANNER_SITE + '#/task/' + id + (focus ? '?focus=1' : '')
}
export const estimateFor = (type) => ESTIMATE_BY_TYPE[String(type || '').toLowerCase()] ?? 1

export class PlanError extends Error {
  constructor (code, message) { super(message); this.code = code }
}

// ---------------------------------------------------------------- choices -> dates and preview
/**
 * The owner's choices in the Plan it panel:
 *   { mode: 'date', date }                                    an all-day task
 *   { mode: 'block', date, start: 'HH:MM', hours }            a time block (contract v2)
 *   { mode: 'split', n, hours, window, from, weekdays, start } N sessions over the next X days
 * Returns the parts as { part, due, start, end } or throws a PlanError in plain words.
 */
export function previewOf (c, { allowTimeBlock = true, today } = {}) {
  if (!c || !['date', 'block', 'split'].includes(c.mode)) throw new PlanError('choice', 'Choose A date, A time block or Split')
  let dates
  if (c.mode === 'split') {
    const n = Number(c.n); const w = Number(c.window)
    if (!(Number.isInteger(n) && n >= 2 && n <= 20)) throw new PlanError('choice', 'Sessions must be 2 to 20')
    if (!(Number.isInteger(w) && w >= 1 && w <= 90)) throw new PlanError('choice', 'Days must be 1 to 90')
    if (!L.isDay(c.from)) throw new PlanError('choice', 'Pick the first day')
    try { dates = L.splitDates(c.from, n, w, !!c.weekdays) } catch (e) { throw new PlanError('choice', e.message) }
  } else {
    if (!L.isDay(c.date)) throw new PlanError('choice', 'Pick a date')
    dates = [c.date]
  }
  if (today && dates[0] < today) throw new PlanError('choice', 'Pick today or a later day')
  const start = c.mode === 'date' ? null : (c.start || null)
  const hours = c.mode === 'date' ? null : Number(c.hours)
  if (c.mode === 'block' && !start) throw new PlanError('choice', 'Pick a start time')
  if (hours !== null && !(hours >= 0.25 && hours <= 12)) throw new PlanError('choice', 'Length must be 15 minutes to 12 hours')
  if (start && !allowTimeBlock && c.mode === 'block') throw new PlanError('choice', 'Time blocks are not open yet')
  return dates.map((due, i) => {
    let end = null
    if (start && hours !== null) {
      try { end = L.timeBlock(due, start, hours).timeBlockEnd.slice(11) } catch (e) { throw new PlanError('choice', e.message) }
    }
    return { part: i + 1, due, start, end }
  })
}
const buildArgs = (c) => ({ start: c.mode === 'date' ? null : (c.start || null), hours: c.mode === 'date' ? null : Number(c.hours) })

// ---------------------------------------------------------------- status
const partOf = (r) => L.parseSourceRef(r.source_ref)?.part
/** A part's stored date and time block on a day: a block only when the Planner row has one (the Worker
    refuses a block that is not on the part's day, so a block cleared in the Planner is cleared here too). */
const blockOf = (due, tbs, tbe) => ({ due, timeBlockStart: tbs ? `${due}T${String(tbs).slice(11, 16)}` : null, timeBlockEnd: tbs && tbe ? `${due}T${String(tbe).slice(11, 16)}` : null })
const samePreview = (a, b) => { const k = (x) => JSON.stringify([(x?.move || []).map((m) => [m.part, m.id, m.from, m.to]), (x?.add || []).map((m) => [m.part, m.due]), (x?.remove || []).map((m) => [m.part, m.id, m.due])]); return k(a) === k(b) }
const minutesOf = (r) => Math.max(Math.round((Number(r.actual_hours) || 0) * 60), (Array.isArray(r.focus_log) ? r.focus_log : []).filter((x) => !x.del).reduce((a, x) => a + (x.m || 0), 0))

/**
 * Ring and status of one stored plan from the Planner rows (READ_COLUMNS). Parts that Knowledge itself
 * removed in a Re-plan (stored as removed) are left out, so the total becomes done + open (spec v2 §1.5);
 * parts deleted in the Planner stay in the total (the ring never rises by deleting).
 */
export function statusOf (plan, rows, today) {
  const mine = rows.filter((r) => { const p = L.parseSourceRef(r.source_ref); return p && p.itemKey === plan.key && p.plan === plan.plan })
  const knRemoved = new Set((plan.sessions || []).filter((s) => s.removed).map((s) => s.part))
  const active = (plan.sessions || []).filter((s) => !s.removed).map((s) => s.part).sort((a, b) => a - b)
  const idx = new Map(active.map((p, i) => [p, i + 1])); let extra = active.length
  const mapped = []
  for (const r of mine) {
    const p = partOf(r)
    if (knRemoved.has(p)) continue
    let k = idx.get(p); if (!k) { k = ++extra; idx.set(p, k) }
    mapped.push({ ...r, source_ref: `${plan.key}#${plan.plan}.${k}` })
  }
  const st = L.planStatus({ parts: active.length, rows: mapped, today, sent: plan.state !== 'sending' })
  // the session list for the detail sheet (compact, so it also fits the stored status, max 4 KB)
  const byPart = new Map(mine.map((r) => [partOf(r), r]))
  const p = (plan.sessions || []).filter((s) => !s.removed).map((s) => {
    const r = byPart.get(s.part)
    const state = !r ? (plan.state === 'sending' ? 'w' : 'x') : (r.deleted || r.state === 'cancelled') ? 'x' : r.state === 'done' ? 'd' : 'o'
    const steps = r && Array.isArray(r.checklist) ? r.checklist.filter((x) => !x.del) : []
    const tb = r?.time_block_start ? String(r.time_block_start).slice(11, 16) : (r ? null : s.start || null)
    return [s.part, r?.due || s.due, state, r && state !== 'x' ? minutesOf(r) : 0, tb, steps.length ? steps.filter((x) => x.done).length + '/' + steps.length : '']
  })
  return { ...st, p }
}
const STATUS_KEYS = ['state', 'ring', 'parts', 'done', 'open', 'removed', 'behind', 'next', 'doneAt', 'minutes', 'p']
const sameStatus = (a, b) => STATUS_KEYS.every((k) => JSON.stringify(a?.[k] ?? null) === JSON.stringify(b?.[k] ?? null))

// ---------------------------------------------------------------- a saved status, checked before use
// The status is saved by whichever device read the Planner last, and the Worker keeps it as given (any
// object up to 4 KB). So before the page uses one it is checked here: numbers made numbers and kept in
// range, the session list made [part, day, o|d|x|w, minutes, HH:MM|null, 'k/n'|''] rows. A status that
// doesn't fit is not used (the page then shows the stored sessions), so it can never break the page.
const SHOWN_STATES = ['sending', 'planned', 'partial', 'behind', 'done', 'removed']
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const whole = (x, lo, hi) => { const n = Number(x); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.floor(n))) : lo }
/** A random mark for one Plan it request (not secret; only compared with itself). */
function requestId () {
  const c = globalThis.crypto
  if (c?.randomUUID) return c.randomUUID()
  const b = new Uint8Array(16); if (c?.getRandomValues) c.getRandomValues(b); else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256)
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}
export function cleanStatus (s) {
  if (!s || typeof s !== 'object' || Array.isArray(s) || !SHOWN_STATES.includes(s.state)) return null
  if (!Array.isArray(s.p) || s.p.length > 60 || !s.p.every((x) => Array.isArray(x) && x.length === 6)) return null
  const p = []
  for (const [part, due, st, minutes, start, steps] of s.p) {
    if (!(Number.isInteger(part) && part >= 1 && part <= 60) || !L.isDay(due) || !['o', 'd', 'x', 'w'].includes(st)) return null
    p.push([part, due, st, whole(minutes, 0, 1e6), typeof start === 'string' && HHMM_RE.test(start) ? start : null, typeof steps === 'string' && /^\d{1,3}\/\d{1,3}$/.test(steps) ? steps : ''])
  }
  return { state: s.state, ring: whole(s.ring, 0, 100), parts: whole(s.parts, 0, 60), done: whole(s.done, 0, 60), open: whole(s.open, 0, 60), removed: whole(s.removed, 0, 60), behind: whole(s.behind, 0, 60), next: L.isDay(s.next) ? s.next : null, doneAt: whole(s.doneAt, 0, 8.64e15), minutes: whole(s.minutes, 0, 1e7), p }
}
/** The owner's Plan it choices kept with a plan (status.opts), checked the same way. */
export function cleanOpts (o) {
  const out = {}
  if (!o || typeof o !== 'object') return out
  if (typeof o.start === 'string' && HHMM_RE.test(o.start)) out.start = o.start
  if (o.hours != null && Number(o.hours) >= 0.25 && Number(o.hours) <= 12) out.hours = Number(o.hours)
  if (Number.isInteger(Number(o.window)) && Number(o.window) >= 1 && Number(o.window) <= 90) out.window = Number(o.window)
  if (typeof o.weekdays === 'boolean') out.weekdays = o.weekdays
  return out
}

/**
 * A stored plan with this device's own changes on top (patch).
 * - mark: 'sending' (a Re-plan stored but not all in the Planner yet: the same retry marker as Plan it) or
 *   'planned' (all of it reached the Planner).
 * - status: the newer check wins, but never over a plan that is still sending (another device's status
 *   check of the old plan must not drop a Re-plan that is still on its way).
 * - rp: the Re-plan's moves and removals still to reach the Planner (kept in status.rp; null clears it).
 */
export function applyPatch (srv, patch) {
  if (!patch) return srv
  const out = structuredClone(srv)
  if (patch.mark) out.state = patch.mark
  if (patch.status && out.state !== 'sending' && (!srv.checked_at || patch.checked_at >= srv.checked_at)) { out.status = patch.status; out.state = patch.state; out.checked_at = patch.checked_at }
  if ('rp' in patch) { out.status = { ...(out.status || {}) }; if (patch.rp) out.status.rp = patch.rp; else delete out.status.rp }
  if ('deleted' in patch) out.deleted = patch.deleted
  if (patch.parts) {
    for (const [part, ch] of Object.entries(patch.parts)) {
      const s = out.sessions.find((x) => x.part === Number(part))
      if (s) { Object.assign(s, ch); for (const k of Object.keys(ch)) if (ch[k] === null) delete s[k] }
    }
  }
  if (patch.added) for (const s of patch.added) if (!out.sessions.some((x) => x.part === s.part)) out.sessions.push(s)
  out.sessions.sort((a, b) => a.part - b.part)
  return out
}

/** One more change on top of this device's patch (patchPlan). */
function mergePatch (old, ch) {
  const patch = { ...(old || {}) }
  if (ch.parts) { patch.parts = { ...(patch.parts || {}) }; for (const [k, v] of Object.entries(ch.parts)) patch.parts[k] = { ...(patch.parts[k] || {}), ...v } }
  if (ch.added?.length) patch.added = [...(patch.added || []), ...ch.added]
  if ('deleted' in ch) patch.deleted = ch.deleted
  if (ch.mark) patch.mark = ch.mark
  if ('rp' in ch) patch.rp = ch.rp
  return patch
}

// ---------------------------------------------------------------- the store
const nextLv = (lv, now) => Math.max((Number(lv) || 0) + 1, now)

export class PlanStore {
  /**
   * adapter: store.js memoryAdapter()/idbAdapter() (its own IndexedDB "kms-v2-plans");
   * api: createApi(); planner: { userId(), taken(dates), readBack(), push(items) } (planner-api.js);
   * getToken(force): the Planner access token for the Worker; now(): this device's clock;
   * serverNow(): the Worker's clock as this device knows it; itemInfo(itemKey): { title, url } or null.
   */
  constructor ({ adapter, api, planner, getToken, now = () => Date.now(), serverNow, itemInfo, allowTimeBlock = true, channel = null }) {
    Object.assign(this, { adapter, api, planner, getToken, now, itemInfo, allowTimeBlock, channel })
    this.serverNow = serverNow || now
    this.rows = new Map(); this.cursor = 0; this.back = null; this.listeners = new Set()
    this.lost = new Set() // plan keys this page lost to another device's same-moment plan (in memory only)
    this.status = { phase: 'local', error: null, planner: null }
    this.notices = []
    if (channel) channel.onmessage = () => { this.reload().catch(() => {}) }
  }

  async open () {
    for (const r of await this.adapter.getAll()) this.rows.set(r.key, r)
    this.cursor = Number(await this.adapter.getMeta('cursor')) || 0
    this.back = await this.adapter.getMeta('readback')
    return this
  }
  async reload () {
    this.rows = new Map((await this.adapter.getAll()).map((r) => [r.key, r]))
    this.cursor = Number(await this.adapter.getMeta('cursor')) || 0
    this.back = await this.adapter.getMeta('readback')
    this.emit('data')
  }
  on (fn) { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  emit (kind = 'data') { for (const fn of this.listeners) { try { fn(kind, this) } catch (e) { console.error(e) } } }
  setStatus (s) { this.status = { ...this.status, ...s }; this.emit('status') }
  notice (n) { this.notices.push(n); this.emit('notice') }

  /** Write rows read fresh from this device (compare and swap on lv, as store.js): make(cur) -> row or null. */
  async write (keys, make) {
    let todo = [...keys]; let total = 0
    for (let round = 0; round < 10 && todo.length; round++) {
      const now = this.now(); const out = []
      for (const key of todo) {
        const fresh = await this.adapter.get(key)
        const cur = fresh || this.rows.get(key) || null
        const row = make(cur ? structuredClone(cur) : null, key)
        if (!row) continue
        out.push({ ...row, key, lv: nextLv(cur?.lv, now), blv: fresh ? Number(fresh.lv) || 0 : 0 })
      }
      if (!out.length) break
      const kept = (await this.adapter.putRows(out)) || []
      const lost = new Set(kept.map((k) => k.key))
      for (const r of out) if (!lost.has(r.key)) { const { blv, ...c } = r; this.rows.set(r.key, c); total++ }
      for (const k of kept) this.rows.set(k.key, k)
      todo = [...lost]
    }
    if (total && this.channel) { try { this.channel.postMessage({ t: 'plans' }) } catch {} }
    if (total) this.emit('data')
    return total
  }

  /** Every plan row of one item (stored or waiting), oldest plan first. */
  plansFor (item) { return [...this.rows.values()].filter((r) => r.item === item).sort((a, b) => a.plan - b.plan) }
  eff (r) { return r.srv ? applyPatch(r.srv, r.patch) : null }
  nextPlanNumber (item) { return Math.max(0, ...this.plansFor(item).map((r) => r.plan)) + 1 }
  /** Plans not yet all in the Planner: requests kept on this device, and stored plans still sending (a new
      plan or a Re-plan). A cancelled or dropped request is not waiting. */
  waiting () { return [...this.rows.values()].filter((r) => (r.req && !r.srv && !r.dropped) || (r.srv && !this.eff(r).deleted && this.eff(r).state === 'sending')).length }
  /** Stored plans whose last change Knowledge did not accept (shown; tried again when the plan next changes). */
  refused () { return [...this.rows.values()].filter((r) => r.srv && r.err).length }

  /**
   * What the pages show for one item: the latest plan's ring and status.
   * state: none | waiting | planned | partial | behind | done | removed. live: from a Planner read-back
   * (asOf = its time) or from the status saved in Knowledge (asOf = when that device checked; checked by
   * cleanStatus first). pending: a Re-plan stored in Knowledge, still on its way to the Planner.
   * refused: Knowledge did not accept this plan's last change.
   */
  view (item, today = localDay(this.now())) {
    const rows = this.plansFor(item).filter((r) => !(r.srv ? this.eff(r).deleted : r.dropped))
    const req = rows.filter((r) => r.req && !r.srv && !r.dropped).pop()
    if (req) {
      let p = []; try { p = previewOf(req.req.choices, { allowTimeBlock: this.allowTimeBlock }) } catch {}
      return { state: 'waiting', plan: req.plan, row: req, ring: 0, parts: p.length, done: 0, sessions: p.map((x) => ({ part: x.part, due: x.due, start: x.start, state: 'w', minutes: 0 })), asOf: null, error: req.err || null, opts: {} }
    }
    const r = rows.filter((x) => x.srv).pop()
    if (!r) return { state: 'none', plan: null }
    const p = this.eff(r)
    const live = this.back && Array.isArray(this.back.rows)
    const sending = p.state === 'sending'
    const active = p.sessions.filter((s) => !s.removed)
    const plain = () => ({ state: sending ? 'sending' : 'planned', ring: 0, parts: active.length, done: 0, open: sending ? 0 : active.length, removed: 0, behind: 0, next: null, doneAt: 0, minutes: 0, p: active.map((s) => [s.part, s.due, sending ? 'w' : 'o', 0, s.start || null, '']) })
    const st = live ? statusOf(p, this.back.rows, today) : (cleanStatus(p.status) || plain())
    const state = st.state === 'sending' ? 'waiting' : st.state
    const ids = new Map(p.sessions.map((s) => [s.part, s]))
    const sessions = st.p.map(([part, due, s, minutes, start, steps]) => ({ part, due, state: s, minutes, start, steps, id: ids.get(part)?.id, title: ids.get(part)?.title }))
    const asOf = live ? this.back.at : whole(p.checked_at, 0, 8.64e15) || null
    return { state, plan: r.plan, row: r, stored: p, ring: st.ring, parts: st.parts || sessions.length, done: st.done, open: st.open, removed: st.removed, behind: st.behind, next: st.next, doneAt: st.doneAt, minutes: st.minutes, sessions, asOf, live: !!live, error: null, pending: sending && state !== 'waiting', refused: !!r.err, opts: cleanOpts(p.status?.opts) }
  }

  /** Is the item in the Planner now (a plan that is not done, removed or dropped)? */
  active (item) { const v = this.view(item); return ['waiting', 'planned', 'partial', 'behind'].includes(v.state) ? v : null }

  // ---------------------------------------------------------------- Plan it
  /**
   * Plan an item. Online and signed in: built, stored in Knowledge, sent to the Planner (a few seconds).
   * Otherwise kept here as "Waiting to send" and sent by the next sync. Never a second plan for an item
   * that is already planned. Returns { ok, waiting?, count, firstId?, error? }.
   */
  async planIt (item, choices) {
    const a = this.active(item)
    if (a) throw new PlanError('already', a.state === 'waiting' ? 'Already waiting to send to your Planner' : `Already planned: ${a.done} of ${a.parts}`)
    if (!this.itemInfo(item)) throw new PlanError('item', 'That item is not in Knowledge')
    const parts = previewOf(choices, { allowTimeBlock: this.allowTimeBlock })
    const plan = this.nextPlanNumber(item)
    const key = `${item}#${plan}`
    // id: this request's own mark, sent in the stored plan's status (status.req), so a reply that never came back can't
    // make this device's own plan look like another device's (CR should-fix 4)
    await this.write([key], (cur) => (cur ? null : { item, plan, req: { choices, at: this.serverNow(), id: requestId() }, srv: null, patch: null, dirty: false }))
    const res = await this.sync()
    const row = this.rows.get(key)
    // another device planned this item at the same moment: Knowledge kept its plan, not this one
    if (this.lost.has(key) || row?.dropped === 'already') return { ok: false, already: true, count: row?.srv ? row.srv.sessions.length : 0 }
    const sent = row?.srv && this.eff(row).state !== 'sending' // every part reached the Planner
    if (sent) return { ok: true, count: parts.length, firstId: row.srv.sessions[0]?.id }
    return { ok: false, waiting: true, count: parts.length, error: row?.err || res?.error || null, code: res?.code }
  }

  /** Cancel a plan still waiting to send (nothing reached the Planner yet). */
  async cancelWaiting (item) {
    const r = this.plansFor(item).filter((x) => x.req && !x.srv && !x.dropped).pop()
    if (!r) return 0
    return this.write([r.key], (cur) => (cur && !cur.srv ? { ...cur, dropped: 'cancelled' } : null))
  }

  // ---------------------------------------------------------------- sync
  /** light: the 45 s poll — read the Planner back (and save a changed status) without pulling Knowledge's
      plans, unless something is waiting to send. Keeps the Worker's daily requests low. A full sync asked
      for while a light one runs (Plan it, a change) runs straight after it as a full round, and light or
      full is decided again on every round, so nothing new waits for the next 5-minute sync. */
  sync ({ light = false } = {}) {
    if (this.syncing) { if (!light) { this.again = true; this.forceFull = true } return this.syncing }
    this.syncing = (async () => {
      let res
      let n = 0
      do {
        this.again = false
        const full = this.forceFull; this.forceFull = false
        const lite = light && !full && !this.waiting() && ![...this.rows.values()].some((r) => r.patch && !r.err)
        res = await this.syncOnce(lite)
      } while (this.again && (res.ok || this.forceFull) && ++n < 3)
      return res
    })().finally(() => { this.syncing = null })
    return this.syncing
  }

  async syncOnce (lite = false) {
    let token = await this.getToken(false)
    if (!token) { this.setStatus({ phase: 'local', error: null }); return { ok: false, code: 'signed-out' } }
    const run = async (fn) => {
      try { return await fn(token) } catch (e) {
        if (e?.code !== 'auth') throw e
        token = await this.getToken(true); if (!token) throw e
        return fn(token)
      }
    }
    let workerOk = false; let err = null
    try {
      if (!lite) { await this.pushDirty(run); await this.pull(run) }
      workerOk = true
    } catch (e) { err = e }
    let plannerErr = null
    try {
      const uid = await this.planner.userId()
      if (workerOk && !lite) {
        await this.sendRequests(run, uid)
        await this.resend(run)
      }
      await this.readBack(run, workerOk)
      // a Knowledge task in the Planner for a plan this device doesn't know yet (made on another device):
      // pull Knowledge's plans now rather than at the next 5-minute sync
      if (lite && this.back.rows.some((r) => { const p = L.parseSourceRef(r.source_ref); return p && !this.rows.has(`${p.itemKey}#${p.plan}`) })) { this.forceFull = true; this.again = true }
    } catch (e) { plannerErr = e }
    const e = err || plannerErr
    // a light read asks the Planner only: it can't tell that Knowledge is back, so a Knowledge problem stays until a full sync
    if (lite && !e && this.status.error && this.status.side === 'knowledge') return { ok: true }
    const phase = !e ? 'synced' : (e.code === 'auth' || e.code === 'planner_auth') ? 'auth' : (e.code === 'not_allowed' || e.code === 'not_owner_db') ? 'denied' : (e.retry || e.code === 'offline' || e.code === 'planner_offline') ? 'offline' : 'error'
    // side: which one failed, for the banner's words (Knowledge's own calls first, then the Planner's)
    this.setStatus({ phase, side: err ? 'knowledge' : plannerErr ? 'planner' : null, error: e ? { code: e.code || 'error', message: e.message || String(e) } : null, lastSync: e ? this.status.lastSync : this.now() })
    return { ok: !e, code: e?.code, error: e?.message }
  }

  /** Send this device's changes to stored plans (rev-checked; a conflict takes the Worker's row and puts
      this device's change back on top). */
  async pushDirty (run) {
    for (let round = 0; round < 4; round++) {
      const dirty = [...this.rows.values()].filter((r) => r.srv && r.patch && !r.err)
      if (!dirty.length) return
      const chunks = []; let cur = []; let parts = 0
      for (const r of dirty) {
        const n = this.eff(r).sessions.length
        if (cur.length && (cur.length >= 10 || parts + n > 120)) { chunks.push(cur); cur = []; parts = 0 }
        cur.push(r); parts += n
      }
      if (cur.length) chunks.push(cur)
      for (const chunk of chunks) {
        const sent = chunk.map((r) => ({ key: r.key, lv: r.lv, body: this.putBody(r) }))
        const out = await run((t) => this.api.putPlans(sent.map((x) => x.body), t))
        const byKey = new Map(sent.map((x, i) => [x.key, { res: out.results?.[i], lv: x.lv }]))
        const undone = []
        await this.write([...byKey.keys()], (c, key) => {
          const { res, lv } = byKey.get(key)
          if (!c || !res) return null
          if (res.ok) return { ...c, srv: res.row, patch: c.lv === lv ? null : c.patch, err: null, undo: null }
          if (res.code === 'conflict' && res.current) return { ...c, srv: res.current } // the patch goes again on top of it
          // a Re-plan Knowledge will not store is undone here (it would never be sent): nothing changed
          if (c.undo && c.patch?.mark === 'sending' && c.srv.state !== 'sending') { undone.push(c.item); return { ...c, patch: c.undo.patch, undo: null, err: null } }
          return { ...c, err: String(res.error || 'refused') }
        })
        for (const item of undone) if (item !== this.quiet) this.notice({ kind: 'replan-refused', item })
      }
    }
  }
  putBody (r) {
    const p = this.eff(r)
    return { key: p.key, plan: p.plan, planner_user: p.planner_user, planned_at: p.planned_at, sessions: p.sessions, state: p.state, status: p.status || {}, checked_at: p.checked_at ?? null, deleted: !!p.deleted, base_rev: r.srv.rev, edited_at: Math.max(this.serverNow(), (r.srv.edited_at || 0) + 1) }
  }

  async pull (run) {
    for (let page = 0; page < 100; page++) {
      const out = await run((t) => this.api.getPlans(this.cursor, t))
      const list = out.plans || []
      if (list.length) {
        const byKey = new Map(list.map((p) => [`${p.key}#${p.plan}`, p]))
        const already = []
        await this.write([...byKey.keys()], (c, key) => {
          const p = byKey.get(key)
          if (c && c.srv && c.srv.rev >= p.rev) return null
          // this device's waiting plan: another device planned it first; with this request's own mark it is this device's
          // own plan, stored by a send whose reply was lost
          if (c?.req && !c.srv && !(c.req.id && p.status?.req === c.req.id)) { already.push(p.key); this.lost.add(key) }
          return { ...(c || {}), item: p.key, plan: p.plan, srv: p, patch: c?.patch || null, req: null, err: null } // a newer row: this device's change is tried again on top
        })
        for (const item of already) this.notice({ kind: 'already', item })
      }
      if (Number.isFinite(out.cursor) && out.cursor !== this.cursor) { this.cursor = out.cursor; await this.adapter.setMeta('cursor', this.cursor) }
      if (!out.more) break
    }
  }

  /** Plans made while offline or signed out: built once now (fresh "taken"), stored, then sent. */
  async sendRequests (run, uid) {
    const waiting = [...this.rows.values()].filter((r) => r.req && !r.srv && !r.dropped && !r.err)
    for (const w of waiting) {
      // planned meanwhile on another device (any plan number): drop this request, never a second plan
      const other = this.plansFor(w.item).filter((r) => r.srv && r.key !== w.key && !this.eff(r).deleted)
      if (other.some((r) => { const v = statusOf(this.eff(r), this.back?.rows || [], localDay(this.now())); return !['done', 'removed'].includes(this.back ? v.state : (this.eff(r).status?.state || 'planned')) })) {
        await this.write([w.key], (c) => (c && !c.srv ? { ...c, dropped: 'already' } : null))
        this.notice({ kind: 'already', item: w.item })
        continue
      }
      const info = this.itemInfo(w.item)
      if (!info) { await this.write([w.key], (c) => (c ? { ...c, err: 'That item is no longer in Knowledge' } : null)); continue }
      const c = w.req.choices
      let dates
      try { dates = previewOf(c, { allowTimeBlock: this.allowTimeBlock }).map((x) => x.due) } catch (e) { await this.write([w.key], (r) => (r ? { ...r, err: e.message } : null)); continue }
      const taken = L.takenFromRows(await this.planner.taken(dates))
      const built = await L.buildPlan({ item: info, itemKey: w.item, plan: w.plan, plannerUserId: uid, dates, ...buildArgs(c), allowTimeBlock: this.allowTimeBlock, taken, now: this.serverNow() })
      built.status = w.req.id ? { opts: c, req: w.req.id } : { opts: c }
      const out = await run((t) => this.api.putPlans([{ ...built, checked_at: null, deleted: false, base_rev: 0, edited_at: this.serverNow() }], t))
      const res = out.results?.[0]
      if (res?.ok) await this.write([w.key], (r) => ({ ...(r || {}), item: w.item, plan: w.plan, srv: res.row, req: null, patch: null, err: null }))
      else if (res?.code === 'conflict' && res.current) {
        await this.write([w.key], (r) => ({ ...(r || {}), item: w.item, plan: w.plan, srv: res.current, req: null, patch: null }))
        if (!(w.req.id && res.current.status?.req === w.req.id)) { this.lost.add(w.key); this.notice({ kind: 'already', item: w.item }) } // else: this device's own, stored before
      } else await this.write([w.key], (r) => (r ? { ...r, err: String(res?.error || 'Knowledge did not accept the plan') } : null))
    }
  }

  /**
   * Plans stored in Knowledge but not yet all in the Planner (state 'sending': a new plan or a Re-plan; made
   * on this device or another one, or cut off by a crash or a lost connection): send the stored parts again
   * (the same bytes), and a Re-plan's moves and removals (status.rp) with the Re-plan's own time, so anything
   * changed in the Planner since still wins. Then mark it planned. Only what Knowledge has stored is sent.
   */
  async resend (run) {
    const list = [...this.rows.values()].filter((r) => r.srv && !r.err && !this.eff(r).deleted && this.eff(r).state === 'sending')
    let rows = null; const marks = []
    const isOpen = (x) => !!x && !x.deleted && x.state !== 'done' && x.state !== 'cancelled'
    for (const r of list) {
      if (r.patch?.mark === 'sending' && r.srv.state !== 'sending') continue // the Re-plan is not stored in Knowledge yet
      if ((r.patch?.added || []).some((s) => !r.srv.sessions.some((x) => x.part === s.part && x.id === s.id))) continue
      const p = this.eff(r)
      const items = L.replayItems(p, this.allowTimeBlock)
      const back = {}
      const rp = p.status?.rp
      if (rp && typeof rp === 'object') {
        rows = rows || await this.planner.readBack()
        const at = whole(rp.at, 0, 8.64e15) || this.serverNow()
        const mine = new Map(rows.filter((x) => { const q = L.parseSourceRef(x.source_ref); return q && q.itemKey === p.key && q.plan === p.plan }).map((x) => [partOf(x), x]))
        for (const part of Array.isArray(rp.rm) ? rp.rm : []) {
          const x = mine.get(part)
          if (isOpen(x)) items.push(L.changeItem(x, p.key, { deleted: true }, at))
          else if (x && !x.deleted && x.state === 'done' && p.sessions.some((s) => s.part === part && s.removed)) back[part] = { removed: null } // done in the Planner meanwhile: it stays in the plan
        }
        for (const part of Array.isArray(rp.mv) ? rp.mv : []) { // moved: to the date (and time) now stored for that part
          const x = mine.get(part); const s = p.sessions.find((y) => y.part === part && !y.removed)
          if (!isOpen(x) || !s) continue
          const ch = { due: s.due }
          if (this.allowTimeBlock && s.timeBlockStart) Object.assign(ch, { timeBlockStart: s.timeBlockStart }, s.timeBlockEnd ? { timeBlockEnd: s.timeBlockEnd } : {})
          items.push(L.changeItem(x, p.key, ch, at, this.allowTimeBlock))
        }
      }
      if (items.length) {
        const out = await this.planner.push(items)
        const applied = new Set((out?.results || []).filter((x) => x.outcome === 'applied').map((x) => String(x.client_uuid)))
        const rejected = (out?.results || []).filter((x) => x.outcome === 'rejected').length
        if (rejected) throw new PlanError('planner_refused', 'The Planner refused ' + rejected + ' session' + (rejected === 1 ? '' : 's'))
        if (!items.every((it) => applied.has(it.client_uuid))) continue // try again next time
      }
      marks.push({ key: r.key, back })
    }
    if (marks.length) {
      // the Planner as it is now, before marking: the pages never show a part as missing ("removed") in between
      const now = await this.planner.readBack()
      if (!this.back || JSON.stringify(this.back.rows) !== JSON.stringify(now)) this.backStale = true
      this.back = { at: this.now(), rows: now }; await this.adapter.setMeta('readback', this.back)
      for (const m of marks) await this.patchPlan(m.key, { mark: 'planned', rp: null, parts: m.back })
    }
    await this.pushDirty(run)
  }

  /** Read Knowledge's own tasks back from the Planner (deleted ones too) and save each plan's status. */
  async readBack (run, workerOk = true) {
    const rows = await this.planner.readBack()
    const before = this.back
    this.back = { at: this.now(), rows }
    await this.adapter.setMeta('readback', this.back)
    // the pages are drawn again only when the Planner rows or a status really changed (an open sheet keeps
    // its place, its focus and what the owner is typing); the "as of" time follows the status line
    const changed = this.backStale || !before || !Array.isArray(before.rows) || JSON.stringify(before.rows) !== JSON.stringify(rows)
    this.backStale = false
    const today = localDay(this.now()); const keys = []; const st = new Map()
    for (const r of this.rows.values()) {
      if (!r.srv) continue
      const p = this.eff(r)
      if (p.deleted || p.state === 'sending') continue
      const s = statusOf(p, rows, today)
      if (!sameStatus(s, p.status)) { st.set(r.key, s); keys.push(r.key) }
    }
    let wrote = 0
    if (keys.length) {
      const at = this.serverNow()
      wrote = await this.write(keys, (c, key) => {
        if (!c?.srv) return null
        const s = st.get(key); const p = this.eff(c)
        return { ...c, patch: { ...(c.patch || {}), status: { ...s, opts: p.status?.opts }, state: s.state, checked_at: at }, err: null } // a new status: a refused row is tried again
      })
      if (workerOk) await this.pushDirty(run)
    }
    if (changed && !wrote) this.emit('data')
  }

  // ---------------------------------------------------------------- changes after a tap
  /** The Planner rows of this item's latest plan, read just before a change (contract v2 rule 4). */
  async freshRows (item) {
    const v = this.view(item)
    if (!v.row?.srv) throw new PlanError('none', 'This item has no plan in the Planner')
    const rows = await this.planner.readBack()
    if (!this.back || JSON.stringify(this.back.rows) !== JSON.stringify(rows)) this.backStale = true // the pages follow at the next read
    this.back = { at: this.now(), rows }; await this.adapter.setMeta('readback', this.back)
    const mine = rows.filter((r) => { const p = L.parseSourceRef(r.source_ref); return p && p.itemKey === item && p.plan === v.plan })
    return { v: this.view(item), mine }
  }
  async pushChanges (items) {
    if (!items.length) return 0
    const out = await this.planner.push(items)
    const ok = (out?.results || []).filter((x) => x.outcome === 'applied').length
    if (ok < items.length) throw new PlanError('planner_refused', `The Planner took ${ok} of ${items.length} changes`)
    return ok
  }

  /** Catch up: the open sessions, spread again from `from` over `window` days. Preview only. */
  catchUpPreview (item, { from, window = 7, weekdays = false }) {
    const v = this.view(item)
    const open = v.sessions.filter((s) => s.state === 'o').sort((a, b) => a.part - b.part)
    if (!open.length) throw new PlanError('none', 'No open sessions to move')
    let dates
    try { dates = L.splitDates(from, open.length, window, weekdays) } catch (e) { throw new PlanError('choice', e.message) }
    return open.map((s, i) => ({ part: s.part, id: s.id, title: s.title, from: s.due, to: dates[i], start: s.start }))
  }
  /** Move open sessions to the previewed dates (dates only; the time block moves with its day). */
  async moveSessions (item, moves) {
    const { v, mine } = await this.freshRows(item)
    const byId = new Map(mine.map((r) => [r.id, r]))
    const go = moves.filter((m) => { const r = byId.get(m.id); return r && !r.deleted && r.state !== 'done' && r.state !== 'cancelled' && r.due !== m.to })
    if (!go.length) return 0
    const taken = L.takenFromRows(await this.planner.taken([...new Set(go.map((m) => m.to))]))
    const now = this.serverNow(); const items = []; const parts = {}
    for (const m of go) {
      const r = byId.get(m.id)
      const it = L.redateItem(r, item, m.to, taken, now, this.allowTimeBlock)
      items.push(it)
      taken.add(L.takenKey(r.title, m.to, r.time_block_start ? `${m.to}T${String(r.time_block_start).slice(11, 16)}` : null))
      parts[m.part] = blockOf(m.to, it.payload.timeBlockStart, it.payload.timeBlockEnd) // no time in the Planner: none kept here either
    }
    await this.pushChanges(items)
    await this.patchPlan(v.row.key, { parts })
    return items.length
  }

  /** Close (mark done) or remove the item's open sessions in the Planner. */
  async closeOpen (item, how) {
    const { v, mine } = await this.freshRows(item)
    if (v.stored?.state === 'sending') throw new PlanError('busy', 'The last change to this plan is still on its way to your Planner. Try again when it has arrived.')
    const now = this.serverNow()
    const open = mine.filter((r) => !r.deleted && r.state !== 'done' && r.state !== 'cancelled')
    const items = open.map((r) => L.changeItem(r, item, how === 'remove' ? { deleted: true } : { state: 'done' }, now))
    await this.pushChanges(items)
    if (items.length) await this.patchPlan(v.row.key, {})
    return items.length
  }

  /**
   * Re-plan (spec v2 §1.5): done sessions stay; the open ones get new dates by the same rule; a higher count
   * adds parts (the next part numbers); a lower count removes the highest open parts (to the Planner's
   * Recently deleted). n = the number of open sessions wanted. Returns the preview when dry.
   * expect: the preview the owner saw; if the Planner changed since, nothing changes (PlanError 'changed').
   * Order, so that nothing is ever left half done:
   *   1. a fresh read of the Planner, and every check that can refuse (a same-title task on a new day);
   *   2. stored in Knowledge, marked 'sending' (the same retry marker as Plan it), with the new parts, the
   *      removed ones and the moves (status.rp, with this Re-plan's time). Knowledge out of reach: kept here,
   *      waiting to send; Knowledge refuses it: undone here, nothing changed;
   *   3. sent by resend(), the same code that retries it later from any device. The Planner out of reach:
   *      it waits and sends by itself. Returns the preview, with waiting: true while not all of it arrived.
   */
  async replan (item, { n, from, window, weekdays = false, start = undefined, hours = undefined }, dry = false, expect = null) {
    const run = async (fn) => { const t = await this.getToken(false); if (!t) throw new PlanError('auth', 'Sign in with your Planner account first'); return fn(t) }
    if (!dry) { try { await this.pull(run) } catch {} } // the newest stored plan first (a change from another device still on its way: 'busy')
    const fresh = dry ? null : await this.freshRows(item)
    const v = dry ? this.view(item) : fresh.v
    const p = v.stored
    if (!p) throw new PlanError('none', 'This item has no plan in the Planner')
    if (!(Number.isInteger(n) && n >= 1 && n <= 20)) throw new PlanError('choice', 'Sessions must be 1 to 20')
    const open = v.sessions.filter((s) => s.state === 'o').sort((a, b) => a.part - b.part)
    let dates
    try { dates = L.splitDates(from, n, window, weekdays) } catch (e) { throw new PlanError('choice', e.message) }
    const keep = open.slice(0, n); const drop = open.slice(n)
    const maxPart = Math.max(0, ...p.sessions.map((s) => s.part))
    const add = dates.slice(keep.length).map((due, i) => ({ part: maxPart + 1 + i, due }))
    const preview = { move: keep.map((s, i) => ({ part: s.part, id: s.id, from: s.due, to: dates[i] })), add, remove: drop.map((s) => ({ part: s.part, id: s.id, due: s.due })), total: v.sessions.filter((s) => s.state === 'd').length + n }
    if (dry) return preview
    if (expect && !samePreview(expect, preview)) throw new PlanError('changed', 'Your Planner changed since this preview. Check the new preview, then tap Re-plan again.')
    if (p.state === 'sending') throw new PlanError('busy', 'The last change to this plan is still on its way to your Planner. Try again when it has arrived.')
    // 1. every check that can refuse comes first, so a refusal changes nothing
    const now = this.serverNow()
    const isOpen = (x) => !!x && !x.deleted && x.state !== 'done' && x.state !== 'cancelled'
    const byId = new Map(fresh.mine.map((x) => [x.id, x]))
    const goes = preview.move.map((m) => ({ m, row: byId.get(m.id) })).filter((x) => isOpen(x.row))
    const moving = goes.filter((x) => x.row.due !== x.m.to)
    const taken = moving.length ? L.takenFromRows(await this.planner.taken([...new Set(moving.map((x) => x.m.to))])) : new Set()
    const mv = []; const parts = {}
    for (const { m, row } of goes) {
      if (row.due !== m.to) {
        const it = L.redateItem(row, item, m.to, taken, now, this.allowTimeBlock) // refuses in words: nothing is stored yet
        taken.add(L.takenKey(row.title, m.to, it.payload.timeBlockStart || null))
        mv.push(m.part)
      }
      parts[m.part] = blockOf(m.to, row.time_block_start, row.time_block_end) // every kept part: its new date, its time from the Planner
    }
    let added = []
    if (add.length) {
      const info = this.itemInfo(item)
      if (!info) throw new PlanError('item', 'That item is not in Knowledge')
      const opts = cleanOpts(p.status?.opts)
      const st = start !== undefined ? start : (opts.start || null)
      const hr = hours !== undefined ? hours : (opts.hours ?? null)
      const takenAdd = L.takenFromRows(await this.planner.taken(add.map((a) => a.due)))
      added = await L.buildSessions({ item: info, itemKey: item, plan: p.plan, plannerUserId: p.planner_user, dates: add.map((a) => a.due), firstPart: maxPart + 1, totalParts: maxPart + add.length, start: st, hours: hr, allowTimeBlock: this.allowTimeBlock, taken: takenAdd, now })
    }
    for (const d of drop) parts[d.part] = { removed: true }
    // 2. stored in Knowledge first, with the retry marker (and what to put back if Knowledge refuses it)
    const key = v.row.key
    await this.write([key], (c) => (c?.srv ? { ...c, patch: mergePatch(c.patch, { added, parts, mark: 'sending', rp: { at: now, rm: drop.map((d) => d.part), mv } }), err: null, undo: { patch: c.patch ? structuredClone(c.patch) : null } } : null))
    this.quiet = item
    try { await this.pushDirty(run) } catch {} finally { this.quiet = null }
    const r = this.rows.get(key)
    const stored = r?.srv?.state === 'sending' && added.every((s) => r.srv.sessions.some((x) => x.part === s.part && x.id === s.id))
    if (!stored && r?.patch?.mark !== 'sending') throw new PlanError('worker', 'Knowledge did not accept this Re-plan, so nothing changed')
    if (!stored) return { ...preview, waiting: true, error: 'Knowledge can\'t be reached' }
    // 3. sent: the new parts, the moves and the removals
    try { await this.resend(run) } catch (e) { return { ...preview, waiting: true, error: e?.message || String(e) } }
    return { ...preview, waiting: this.eff(this.rows.get(key)).state === 'sending' }
  }

  /** Put a change to a stored plan on this device (sent with the next sync). A new change also clears a
      refusal, so the row is tried again. ch: { parts, added, deleted, mark, rp }. */
  async patchPlan (key, ch) {
    await this.write([key], (c) => (c?.srv ? { ...c, patch: mergePatch(c.patch, ch), err: null } : null))
  }

  /** Everything this device knows about plans, for the export. */
  exportRows () {
    return [...this.rows.values()].map((r) => ({ key: r.item, plan: r.plan, stored: r.srv ? this.eff(r) : null, waiting: r.req && !r.srv && !r.dropped ? r.req : null, dropped: r.dropped || null, error: r.err || null }))
  }
}
