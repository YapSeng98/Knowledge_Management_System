// Knowledge -> Planner link: reference functions (System Architect, 2026-12-23; v2 the same day,
// with the Code Reviewer's must-fix 1 and should-fixes). No dependencies; runs in a browser and in
// Node 20+. kms-api/test-kms-api.mjs tests every function here against the real Planner sync_push.
// The Developer copies this file into the KMS app as js/planner-link.js (same behaviour).
// Rules come from Planning System/docs/linking-contract.md (v1) and spec-kms-v2.md §1.
//
// v2 changes (reviewed copy was sha1 7803a486):
//   - A plan is built ONCE (buildPlan / buildSessions) and stored whole in Knowledge (kms_plans:
//     each part's id, sourceRef, date, title, notes and field time). Every send and every retry, on
//     any device, replays exactly that (replayItems). Titles are never worked out again.
//   - "taken" comes from ALL the owner's live tasks on those dates, keyed the Planner's way
//     (takenKey, db.ts:710 at Planner HEAD aaa5830), not only Knowledge tasks.
//   - Titles carry the plan number when plan > 1. A re-date checks the new day (redateItem).
//   - changeItem: time block only when contract v2 allows it; values checked.
//   - planStatus: time on a deleted or cancelled part doesn't count.
// v2.1 (Code Reviewer's second review, 2026-12-23; reviewed copy was sha1 559c2011):
//   - M1: a title is checked against "taken" with the start time only when the task really gets a
//     time block (contract v2 and hours given); an all-day task is checked as all-day.
//   - S6: changeItem and redateItem take the item key and call checkOwnRow themselves.
//   - takenQuery refuses an empty or bad date list (it would read nothing, so nothing looks taken).

export const SOURCE = 'kb' // contract "source / sourceRef": daily-brief, kb, biztrack
export const FOOTER_START = '— Knowledge Base · ' // contract: the footer's start must never change
export const KMS_URL = 'https://yapseng98.github.io/Knowledge_Management_System/'
const KEY_RE = /^(res|top|lvl|trk|own|path):[A-Za-z0-9._:-]{1,80}$/ // same rule as kms_plans.item_key
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/** Contract "Task id": uuidFrom('<src>:<account id>:<ref>'), SHA-256, first 16 bytes, v5 bits. */
export async function uuidFrom (text) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).slice(0, 16)
  h[6] = (h[6] & 0x0f) | 0x50
  h[8] = (h[8] & 0x3f) | 0x80
  const x = [...h].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`
}

/** sourceRef = item + plan number + part, e.g. "res:s2-1-1#1.3". Never reused: a new plan after
    a full removal or after Done gets the next plan number, so its tasks get new ids. */
export function sourceRef (itemKey, plan, part) {
  if (!KEY_RE.test(itemKey)) throw new Error('bad item key')
  if (!(Number.isInteger(plan) && plan >= 1 && plan <= 99 && Number.isInteger(part) && part >= 1 && part <= 60)) throw new Error('bad plan or part')
  return `${itemKey}#${plan}.${part}`
}
export function parseSourceRef (ref) {
  const m = /^((?:res|top|lvl|trk|own|path):[A-Za-z0-9._:-]{1,80})#(\d{1,2})\.(\d{1,2})$/.exec(ref ?? '')
  return m ? { itemKey: m[1], plan: +m[2], part: +m[3] } : null
}
export const kbTaskId = (plannerUserId, ref) => uuidFrom(`${SOURCE}:${plannerUserId}:${ref}`)

// ---- dates (local calendar dates as YYYY-MM-DD; no time zones involved) ----
const d2s = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
const s2d = (s) => new Date(s + 'T00:00:00Z')
export const addDays = (s, n) => { const d = s2d(s); d.setUTCDate(d.getUTCDate() + n); return d2s(d) }
export const isDay = (s) => DAY_RE.test(s ?? '') && d2s(s2d(s)) === s

/** spec §1.2 Split: N sessions over the next X days from start; session k on allowed day
    floor((k-1)*D/N), D = allowed days in the window. Refuses N > D in words. */
export function splitDates (start, n, windowDays, weekdaysOnly) {
  if (!(n >= 1 && n <= 20)) throw new Error('Sessions must be 1 to 20')
  if (!(windowDays >= 1 && windowDays <= 90)) throw new Error('Days must be 1 to 90')
  const allowed = []
  for (let i = 0; i < windowDays; i++) {
    const s = addDays(start, i); const wd = s2d(s).getUTCDay()
    if (!weekdaysOnly || (wd >= 1 && wd <= 5)) allowed.push(s)
  }
  if (n > allowed.length) throw new Error(`Only ${allowed.length} ${weekdaysOnly ? 'weekdays' : 'days'} in the next ${windowDays} days`)
  return Array.from({ length: n }, (_, i) => allowed[Math.floor((i * allowed.length) / n)])
}

/** Time block, written exactly like the Planner's own forms (TaskForm.tsx:222): wall-clock
    "YYYY-MM-DDTHH:MM", no zone. Only once contract v2 lets kb set a time block. */
export function timeBlock (due, startHHMM, hours) {
  if (!HHMM_RE.test(startHHMM ?? '')) throw new Error('bad start time')
  if (!(hours >= 0.25 && hours <= 12)) throw new Error('Length must be 0.25 to 12 hours')
  const [h, m] = startHHMM.split(':').map(Number); const end = h * 60 + m + Math.round(hours * 60)
  if (end > 24 * 60 - 1) throw new Error('The block must end by 23:59')
  return { timeBlockStart: `${due}T${startHHMM}`, timeBlockEnd: `${due}T${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}` }
}

/** The Planner's same-title clean-up key (db.ts:710 at HEAD aaa5830, the last commit, 2026-12-18): `${title}|${due}|${timeBlockStart?.slice(11, 16) ?? ''}`.
    The Planner's hotfix M-A (in its working tree on 2026-12-23, not yet shipped) limits the clean-up
    to a repeat's days (repeatDayKey), which never match kb tasks; the check stays useful until every
    device runs that build, and it keeps same-title twins off one day anyway.
    Works for the Planner's local text ("2026-12-24T20:00") and for the REST read-back
    ("2026-12-24T20:00:00+00:00"): characters 11-16 are HH:MM in both. */
export const takenKey = (title, due, timeBlockStart) => `${title}|${due}|${timeBlockStart ? String(timeBlockStart).slice(11, 16) : ''}`
/** The read for "taken": ALL the owner's live tasks on those dates (any source, not only kb).
    PostgREST path for the Planner project; RLS shows only the owner's rows. */
export const TAKEN_COLUMNS = 'id,title,due,time_block_start,deleted'
export function takenQuery (dates) {
  const list = [...new Set(dates ?? [])]
  if (!list.length || !list.every(isDay)) throw new Error('takenQuery: give one or more dates as YYYY-MM-DD')
  return `tasks?select=${TAKEN_COLUMNS}&deleted=is.false&due=in.(${list.join(',')})`
}
export const takenFromRows = (rows) => new Set((rows ?? []).filter((r) => !r.deleted).map((r) => takenKey(r.title, r.due, r.time_block_start)))

/** spec §1.3 titles: "Study: <title>" or "Study: <title> · part k", plus " · plan N" when plan > 1
    (so parts of an older plan of the same item never share a title). The Planner's clean-up
    (db.ts:703-732 at HEAD aaa5830) removes a second live task with the same title + day + start, so a title that
    is already taken that day (taken: from takenFromRows, plus the ones made in this batch) gets
    " (2)", " (3)" ... Called only while BUILDING a plan, never on a retry. */
export function sessionTitle (baseTitle, part, parts, due, start, taken, plan = 1) {
  const short = String(baseTitle).replace(/\s+/g, ' ').trim().slice(0, 100)
  const base = `Study: ${short}` + (parts > 1 ? ` · part ${part}` : '') + (plan > 1 ? ` · plan ${plan}` : '')
  const tb = start ? `${due}T${start}` : null
  let t = base; let i = 2
  while (taken.has(takenKey(t, due, tb))) t = `${base} (${i++})`
  taken.add(takenKey(t, due, tb))
  return t
}

/** Notes: link, back-link, then the contract footer as the LAST line. Max 1,000 characters. */
export function sessionNotes (item, ref) {
  const url = /^https?:\/\//i.test(item.url ?? '') ? item.url : ''
  const back = `${KMS_URL}#/item/${encodeURIComponent(parseSourceRef(ref).itemKey)}`
  const body = [url && `Link: ${url}`, `Open in Knowledge: ${back}`].filter(Boolean).join('\n')
  const footer = FOOTER_START + String(item.title).replace(/\s+/g, ' ').trim().slice(0, 120)
  return (body.slice(0, 1000 - footer.length - 1) + '\n' + footer)
}

/** Build parts firstPart..firstPart+dates.length-1 of a plan, ONCE. Each part holds everything a
    send needs: id, ref, due, title, notes, optional start/hours/time block, and `at` (its field
    time, stamped now). The result is stored in Knowledge (kms_plans.sessions) BEFORE anything is
    sent, and every send or retry replays it (replayItems). taken: takenFromRows(fresh read of ALL
    live tasks on these dates). totalParts: the plan's part count after this build (for "part k"). */
export async function buildSessions ({ item, itemKey, plan, plannerUserId, dates, firstPart = 1, totalParts, start = null, hours = null, allowTimeBlock = false, taken, now }) {
  if (!(taken instanceof Set)) throw new Error('taken: read the Planner first')
  if (start != null && !HHMM_RE.test(start)) throw new Error('bad start time')
  const out = []
  const total = totalParts ?? firstPart - 1 + dates.length
  for (let i = 0; i < dates.length; i++) {
    const part = firstPart + i; const due = dates[i]
    if (!isDay(due)) throw new Error('bad date ' + due)
    const ref = sourceRef(itemKey, plan, part)
    // the start counts in "taken" only if this task really gets a time block (M1); else it is all-day
    const s = { part, ref, id: await kbTaskId(plannerUserId, ref), due, title: sessionTitle(item.title, part, total, due, allowTimeBlock && hours != null ? start : null, taken, plan), notes: sessionNotes(item, ref), at: now }
    if (start != null) s.start = start
    if (hours != null) s.hours = hours
    if (allowTimeBlock && start != null && hours != null) Object.assign(s, timeBlock(due, start, hours))
    out.push(s)
  }
  return out
}
/** A new plan row, as stored in Knowledge (PUT /v1/plans), state 'sending' until the Planner says applied. */
export async function buildPlan (args) {
  const sessions = await buildSessions({ ...args, firstPart: 1 })
  return { key: args.itemKey, plan: args.plan, planner_user: args.plannerUserId, planned_at: args.now, sessions, state: 'sending', status: {} }
}

/** One sync_push item that CREATES a session. Only contract-v1 fields (rule 3), plus the
    time block once contract v2 allows it. Never 'state' or 'deleted': a retry must never
    re-open or un-delete what the owner changed in the Planner. editedAt is the part's stored
    field time, so every retry (from any device) sends the same values and times and loses to
    any later edit made in the Planner. */
export function createItem (taskId, s, editedAt, allowTimeBlock) {
  const payload = { title: s.title, notes: s.notes, due: s.due, priority: 3, source: SOURCE, sourceRef: s.ref }
  if (allowTimeBlock && s.timeBlockStart) Object.assign(payload, { timeBlockStart: s.timeBlockStart, timeBlockEnd: s.timeBlockEnd })
  const fields = Object.keys(payload)
  return { table: 'task', client_uuid: taskId, payload, edited_at: editedAt, base_rev: null, fields, field_times: Object.fromEntries(fields.map((f) => [f, editedAt])) }
}
/** The sync_push batch for a stored plan: exactly the stored parts, never rebuilt (must-fix 1). */
export function replayItems (planRow, allowTimeBlock) {
  return (planRow.sessions ?? []).filter((s) => !s.removed).map((s) => createItem(s.id, s, s.at ?? planRow.planned_at, allowTimeBlock))
}

/** A change to a task KMS made (re-date, close, remove), only after the owner taps a button
    that says what will change (spec Q2), and only for a row just read back with
    source = 'kb' and this item's sourceRef (checked here: checkOwnRow). Time block only under contract v2. */
export function changeItem (row, itemKey, patch, now, allowTimeBlock = false) {
  checkOwnRow(row, itemKey)
  const fields = Object.keys(patch ?? {})
  const allowed = ['due', 'state', 'deleted', ...(allowTimeBlock ? ['timeBlockStart', 'timeBlockEnd'] : [])]
  const bad = fields.filter((f) => !allowed.includes(f))
  if (!fields.length || bad.length) throw new Error('KMS may not change: ' + (bad.join(', ') || 'nothing'))
  if ('due' in patch && !isDay(patch.due)) throw new Error('due must be YYYY-MM-DD')
  if ('state' in patch && !['open', 'done'].includes(patch.state)) throw new Error('state must be open or done')
  if ('deleted' in patch && patch.deleted !== true) throw new Error('deleted may only be set to true')
  for (const f of ['timeBlockStart', 'timeBlockEnd']) {
    if (f in patch && !/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(patch[f] ?? '')) throw new Error(f + ' must be YYYY-MM-DDTHH:MM')
  }
  return { table: 'task', client_uuid: row.id, payload: patch, edited_at: now, base_rev: row.rev ?? null, fields, field_times: Object.fromEntries(fields.map((f) => [f, now])) }
}
/** Re-date one part. Refuses when a live task with the same title + start is already on the new
    day (the Planner's clean-up would remove one of them). A part with a time block moves only
    under contract v2 (its block moves with it, same times); before that, the owner moves it in
    the Planner. taken: takenFromRows(fresh read of ALL live tasks on newDue). */
export function redateItem (row, itemKey, newDue, taken, now, allowTimeBlock = false) {
  checkOwnRow(row, itemKey)
  if (!isDay(newDue)) throw new Error('due must be YYYY-MM-DD')
  if (row.time_block_start && !allowTimeBlock) throw new Error('This session has a time: move it in the Planner')
  if (taken.has(takenKey(row.title, newDue, row.time_block_start))) throw new Error(`A task named "${row.title}" is already on ${newDue} at that time: rename or move one in the Planner first`)
  const patch = { due: newDue }
  if (row.time_block_start) {
    patch.timeBlockStart = `${newDue}T${String(row.time_block_start).slice(11, 16)}`
    if (row.time_block_end) patch.timeBlockEnd = `${newDue}T${String(row.time_block_end).slice(11, 16)}`
  }
  return changeItem(row, itemKey, patch, now, allowTimeBlock)
}
export function checkOwnRow (row, itemKey) {
  const p = parseSourceRef(row?.source_ref)
  if (!row || row.source !== SOURCE || !p || p.itemKey !== itemKey) throw new Error('not a Knowledge task for this item: refused')
  return row
}

/** The read-back query (contract rule 4, but deleted rows too, so "removed in Planner" shows). */
export const READ_COLUMNS = 'id,title,state,deleted,due,time_block_start,time_block_end,checklist,focus_log,actual_hours,field_times,source,source_ref,rev,updated_at'

/** spec §1.4: ring and status for one plan. rows: the Planner rows (READ_COLUMNS) whose
    source_ref belongs to this item and plan number. parts: how many parts the plan has.
    today: 'YYYY-MM-DD' (local). sent: false while the plan is still waiting to send. */
export function planStatus ({ parts, rows, today, sent }) {
  const live = (l) => (Array.isArray(l) ? l : []).filter((x) => !x.del)
  let sum = 0; let done = 0; let removed = 0; let open = 0; let started = 0; let behind = 0; let next = null; let lastTick = 0; let minutes = 0
  const byPart = new Map(rows.map((r) => [parseSourceRef(r.source_ref)?.part, r]))
  const n = Math.max(parts, ...[...byPart.keys()].filter(Number.isInteger)) // parts made on another device count too
  for (let k = 1; k <= n; k++) {
    const r = byPart.get(k)
    if (!r) { if (sent) removed++; continue } // gone from the Planner after it was sent
    if (r.deleted || r.state === 'cancelled') { removed++; continue } // its time doesn't count either
    const logged = live(r.focus_log).reduce((a, x) => a + (x.m || 0), 0)
    minutes += Math.max(Math.round((Number(r.actual_hours) || 0) * 60), logged) // items.ts:122-125
    if (r.state === 'done') { done++; sum += 1; lastTick = Math.max(lastTick, Number(r.field_times?.state) || 0); continue }
    open++
    const steps = live(r.checklist)
    if (steps.length) sum += steps.filter((x) => x.done).length / steps.length
    if (r.state === 'in_progress' || steps.some((x) => x.done)) started++
    if (r.due && r.due < today) behind++
    if (r.due && (!next || r.due < next)) next = r.due
  }
  const ring = n ? Math.floor((100 * sum) / n + 1e-9) : 0
  let state
  if (!sent && rows.length === 0) state = 'sending'
  else if (done === 0 && open === 0) state = 'removed' // every part deleted, none done: back to Not planned
  else if (done === n) state = 'done'
  else if (behind) state = 'behind'
  else if (sum > 0 || started) state = 'partial'
  else state = 'planned'
  return { state, ring, parts: n, done, open, removed, behind, next, doneAt: state === 'done' ? lastTick : 0, minutes }
}
