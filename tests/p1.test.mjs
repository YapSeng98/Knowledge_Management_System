// Knowledge P1 unit and integration tests (no browser, no network): Plan it end to end against the REAL
// Worker (kms-api/worker.js on the D1 stand-in) and the REAL Planner database (schema.sql in PGlite, so
// sync_push is the Planner's own), plus the store fixes (two tabs, the first clock check).
// Run: node tests/p1.test.mjs        KMS_ROOT=<folder> runs the same checks on another build (fail-before).
// Book A (spec v3 §5 P1): pandas documentation, Split 4 x 1 h over 14 days from Thu 24 Dec, any day, 20:00,
// test clock Wed 23 Dec 2026 (Asia/Singapore, the owner's zone).
process.env.TZ = 'Asia/Singapore'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { backend, token, OWNER, OTHER, ORIGIN } from './helpers/backend.mjs'
import { fakePlanner } from './helpers/planner-fake.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = path.resolve(process.env.KMS_ROOT || REPO)
let passes = 0; let fails = 0; const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null
const ok = (name, cond, extra = '') => { if (only && !only.test(name)) return; console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra && !cond ? '  ' + extra : '')); if (cond) passes++; else fails++ }
async function safe (name, fn) { if (only && !only.test(name)) return; try { await fn() } catch (e) { ok(name + ' (threw)', false, String(e?.stack || e).split('\n').slice(0, 3).join(' | ')) } }
const imp = async (p) => import(pathToFileURL(path.join(ROOT, p)).href)
const tryImp = async (p) => { try { return await imp(p) } catch { return null } }
const S = await imp('js/store.js')
const A = await imp('js/api.js')
const PL = await tryImp('js/plans.js')
const LK = await tryImp('js/planner-link.js')
const sha1 = (f) => (fs.existsSync(f) ? crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex') : 'missing')
const T = (iso) => Date.parse(iso)

// ======================= P0 known limits, fixed in P1 =======================
await safe('K1 two tabs', async () => {
  // two tabs (two Store objects) share one device store; both change the same row at the same instant
  const ad = S.memoryAdapter()
  const api = { me: async () => ({}), getItems: async () => ({ items: [] }), putItems: async () => ({ results: [] }) }
  const a = await new S.Store({ adapter: ad, api, now: () => 1_700_000_000_000 }).open()
  const b = await new S.Store({ adapter: ad, api, now: () => 1_700_000_000_000 }).open()
  await Promise.all([a.edit('res:s2-1-1', (d) => { d.done = true }), b.edit('res:s2-1-1', (d) => { d.star = true })])
  const row = await ad.get('res:s2-1-1')
  ok('K1 two tabs change one row at the same instant: both changes are kept (tick from tab A, star from tab B)', row?.data?.done === true && row?.data?.star === true, JSON.stringify(row?.data))
  await Promise.all([a.fillGaps([{ key: 'res:s2-0-0', data: { note: 'from the old copy' } }]), b.edit('res:s2-0-0', (d) => { d.done = true })])
  const r2 = await ad.get('res:s2-0-0')
  ok('K1b the move (fill gaps) and an edit in another tab at the same instant: both kept', r2?.data?.done === true && r2?.data?.note === 'from the old copy', JSON.stringify(r2?.data))
  let n = 0; const many = []
  for (let i = 0; i < 12; i++) many.push((i % 2 ? a : b).edit('res:s3-0-0', (d) => { d['f' + i] = ++n }))
  await Promise.all(many)
  const r3 = await ad.get('res:s3-0-0')
  ok('K1c 12 changes from two tabs at once: 0 lost', Object.keys(r3?.data || {}).filter((k) => /^f\d+$/.test(k)).length === 12, JSON.stringify(Object.keys(r3?.data || {})))
})

await safe('K2 fast clock', async () => {
  // device F's clock runs 10 minutes fast and it has never measured the Worker's clock; it edits a note,
  // then device G (right clock) edits the same note 3 minutes later; F signs in and syncs afterwards
  const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
  const apiFor = () => A.createApi({ base: 'https://lively-cloud-d5df.yapharden13.workers.dev', fetchFn: (u, i) => B.handle(new Request(u, { ...i, headers: { ...i.headers, Origin: ORIGIN } })) })
  const F = await new S.Store({ adapter: S.memoryAdapter(), api: apiFor(), now: () => Date.now() + 600_000 }).open()
  await F.edit('res:s2-1-1', (d) => { d.note = 'from the fast device (older)' })
  const t1 = Date.now(); while (Date.now() < t1 + 3) { /* the next edit is really later: a few ms */ }
  const G = await new S.Store({ adapter: S.memoryAdapter(), api: apiFor(), now: () => Date.now() }).open()
  await G.sync(async () => tok) // G learns the clock first
  await G.edit('res:s2-1-1', (d) => { d.note = 'from the right device (newer)' })
  await G.sync(async () => tok)
  await F.sync(async () => tok)
  const row = B.D.db.prepare("select data from kms_items where item_key = 'res:s2-1-1'").get()
  ok('K2 a fast-clock device\'s edit made before its first clock check does not beat a later edit (stamps moved by the offset)', JSON.parse(row.data).note === 'from the right device (newer)', row?.data)
})

await safe('K3 plain words', async () => {
  ok('K3 an over-long note is refused in plain words (no byte counts)', typeof A.refusedText === 'function' && /^A change was too long for Knowledge to keep \(a very long note\)\. It stays on this device; make the note shorter and it will sync\.$/.test(A.refusedText('data is over 32768 bytes')) && !/32768|bytes/.test(A.refusedText('data is over 32768 bytes')))
})

// ======================= the link file =======================
await safe('L1', async () => {
  const ref = path.join(REPO, '.claude/team/review/kms-link/planner-link.mjs')
  ok('L1 js/planner-link.js is the reviewed planner-link.mjs v2.1, byte for byte (sha1 a7c22772)', sha1(path.join(ROOT, 'js/planner-link.js')) === sha1(ref) && sha1(ref).startsWith('a7c22772'), sha1(path.join(ROOT, 'js/planner-link.js')))
})

// ======================= Plan it, end to end =======================
const PANDAS = 'res:s2-1-1'
const INFO = { [PANDAS]: { title: 'pandas documentation', url: 'https://pandas.pydata.org/docs/' }, 'res:s2-1-2': { title: 'pytest documentation', url: 'https://docs.pytest.org' }, 'res:s2-0-1': { title: 'Official Python tutorial', url: 'https://docs.python.org/3/tutorial/' } }
const BOOK_A = { mode: 'split', n: 4, hours: 1, window: 14, from: '2026-12-24', weekdays: false, start: '20:00' }
let P = null
async function world () {
  const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
  P = P || await fakePlanner([OWNER, OTHER]); await P.reset(); P.down = false; P.downOps.clear(); P.calls.length = 0
  const clock = { t: T('2026-12-23T10:12:00+08:00') }
  let workerDown = false; let refusePlans = false; let loseReply = null; let lostBody = null
  // refusePlans: the Worker answers PUT /v1/plans with a refusal for every plan (as it does for a status over 4 KB)
  const refusal = (i) => new Response(JSON.stringify({ results: (JSON.parse(i.body).plans || []).map(() => ({ ok: false, code: 'invalid', error: 'status is over 4096 bytes' })) }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  const api = A.createApi({ base: 'https://lively-cloud-d5df.yapharden13.workers.dev', fetchFn: (u, i) => { if (workerDown) return Promise.reject(new TypeError('Failed to fetch')); if (refusePlans && i?.method === 'PUT' && /\/v1\/plans/.test(u)) return Promise.resolve(refusal(i)); if (loseReply && i?.method === 'PUT' && /\/v1\/plans/.test(u)) { const cb = loseReply; loseReply = null; lostBody = JSON.parse(i.body); return B.handle(new Request(u, { ...i, headers: { ...i.headers, Origin: ORIGIN } })).then(() => { cb(); throw new TypeError('Failed to fetch') }) } return B.handle(new Request(u, { ...i, headers: { ...i.headers, Origin: ORIGIN } })) } })
  const devices = []
  const device = async (uid = OWNER) => {
    const ps = new PL.PlanStore({ adapter: S.memoryAdapter(), api, planner: P.adapter(uid), getToken: async () => tok, now: () => clock.t, serverNow: () => clock.t, itemInfo: (k) => INFO[k] || null })
    await ps.open(); devices.push(ps); return ps
  }
  // loseNextPlanReply(cb): the next PUT /v1/plans reaches the Worker (stored) but its reply is lost; cb runs in between
  return { B, P, clock, device, setWorker: (down) => { workerDown = down }, setRefuse: (on) => { refusePlans = on }, loseNextPlanReply: (cb) => { loseReply = cb || (() => {}) }, lostBody: () => lostBody, kb: () => P.tasks(OWNER, "source = 'kb'"), plans: () => B.D.db.prepare('select item_key, plan, state, rev, sessions, status from kms_plans order by item_key, plan').all() }
}
const tick = (W, id, payload, t) => W.P.edit(OWNER, id, payload, t)

await safe('P1 book A', async () => {
  if (!PL) throw new Error('js/plans.js is missing')
  const W = await world(); const d = await W.device()
  const pre = PL.previewOf(BOOK_A)
  ok('P1a the preview: Thu 24, Sun 27, Thu 31 Dec and Sun 3 Jan, 20:00-21:00 (before anything is sent)', JSON.stringify(pre.map((x) => [x.due, x.start, x.end])) === JSON.stringify([['2026-12-24', '20:00', '21:00'], ['2026-12-27', '20:00', '21:00'], ['2026-12-31', '20:00', '21:00'], ['2027-01-03', '20:00', '21:00']]) && (await W.kb()).length === 0)
  ok('P1a2 weekdays only instead: Thu 24, Mon 28, Thu 31 Dec, Mon 4 Jan (spec v2 §1.6)', JSON.stringify(PL.previewOf({ ...BOOK_A, weekdays: true }).map((x) => x.due)) === JSON.stringify(['2026-12-24', '2026-12-28', '2026-12-31', '2027-01-04']))
  let err = ''; try { PL.previewOf({ ...BOOK_A, n: 11, window: 14, weekdays: true }) } catch (e) { err = e.message }
  ok('P1a3 too many sessions is refused in words ("Only 10 weekdays in the next 14 days")', err === 'Only 10 weekdays in the next 14 days', err)
  const r = await d.planIt(PANDAS, BOOK_A)
  const tasks = await W.kb()
  ok('P1b Add to Planner: exactly 4 tasks, "4 sessions added"', r.ok && r.count === 4 && tasks.length === 4, JSON.stringify(r))
  ok('P1c each task: Thu 24 Dec, Sun 27 Dec, Thu 31 Dec, Sun 3 Jan 2027, 20:00-21:00 (contract v2 time block)', JSON.stringify(tasks.map((t) => [t.due, String(t.time_block_start).slice(11, 16), String(t.time_block_end).slice(11, 16)])) === JSON.stringify([['2026-12-24', '20:00', '21:00'], ['2026-12-27', '20:00', '21:00'], ['2026-12-31', '20:00', '21:00'], ['2027-01-03', '20:00', '21:00']]), JSON.stringify(tasks.map((t) => [t.due, t.time_block_start])))
  ok('P1d source = kb, sourceRef res:s2-1-1#1.k, titles "Study: pandas documentation · part k"', tasks.every((t, i) => t.source === 'kb' && t.source_ref === `${PANDAS}#1.${i + 1}` && t.title === `Study: pandas documentation · part ${i + 1}` && t.state === 'open'))
  const notes = tasks[0].notes.split('\n')
  ok('P1e notes: the link, the back-link (Open in Knowledge #/item/<key>), the footer last', notes[0] === 'Link: https://pandas.pydata.org/docs/' && notes[1] === 'Open in Knowledge: https://yapseng98.github.io/Knowledge_Management_System/#/item/res%3As2-1-1' && notes.at(-1) === '— Knowledge Base · pandas documentation', JSON.stringify(notes))
  const stored = W.plans()
  ok('P1f the plan is stored in Knowledge (kms_plans), state planned, with each part\'s id and title', stored.length === 1 && stored[0].state === 'planned' && JSON.parse(stored[0].sessions).map((s) => s.id).join() === tasks.map((t) => t.id).join(), JSON.stringify(stored.map((s) => s.state)))
  let v = d.view(PANDAS)
  ok('P1g the row: Planned · 0 of 4 · next Thu 24 Dec', v.state === 'planned' && v.done === 0 && v.parts === 4 && v.next === '2026-12-24' && v.ring === 0, JSON.stringify(v))
  let again = ''; try { await d.planIt(PANDAS, BOOK_A) } catch (e) { again = e.message }
  ok('P1h Plan it twice: "Already planned: 0 of 4", no second set', again === 'Already planned: 0 of 4' && (await W.kb()).length === 4, again)
  // the owner ticks parts 1-2 in the Planner
  W.clock.t = T('2026-12-27T22:00:00+08:00')
  await tick(W, tasks[0].id, { state: 'done', focusLog: [{ id: 'f1', t: W.clock.t, d: '2026-12-24', m: 50 }] }, W.clock.t - 3e5)
  await tick(W, tasks[1].id, { state: 'done', actualHours: 1.5, focusLog: [{ id: 'f2', t: W.clock.t, d: '2026-12-27', m: 60 }] }, W.clock.t - 2e5)
  await d.sync()
  v = d.view(PANDAS)
  ok('P1i parts 1-2 ticked -> "2 of 4", 50 %', v.state === 'partial' && v.done === 2 && v.ring === 50, JSON.stringify([v.state, v.done, v.ring]))
  ok('P1j time spent: 50 min focus + max(1.5 h, 60 min) = 2 h 20 min (the Planner\'s rule)', v.minutes === 140, String(v.minutes))
  // three steps on part 3, one ticked
  await tick(W, tasks[2].id, { checklist: [{ id: 'a', text: 'groupby', done: true }, { id: 'b', text: 'merge', done: false }, { id: 'c', text: 'pivot', done: false }] }, W.clock.t - 1e5)
  await d.sync(); v = d.view(PANDAS)
  ok('P1k 3 steps on part 3 with 1 ticked -> 58 % ((1+1+1/3)/4, rounded down)', v.ring === 58, String(v.ring))
  // the status is saved in Knowledge, so another device shows it while the Planner is out of reach
  const st = JSON.parse(W.plans()[0].status)
  ok('P1l the status is saved in Knowledge (2 of 4, 58 %, 140 min) with its check time', st.done === 2 && st.ring === 58 && st.minutes === 140 && W.plans()[0].state === 'partial', JSON.stringify(st))
  const d2 = await W.device(); W.P.down = true; await d2.sync()
  const v2 = d2.view(PANDAS)
  ok('P1m a second device with the Planner out of reach shows the saved status and its age ("as of")', v2.done === 2 && v2.ring === 58 && v2.live === false && v2.asOf > 0, JSON.stringify([v2.done, v2.ring, v2.live, v2.asOf]))
  W.P.down = false
  // the Planner badge rule: parts done / the highest part number the Planner has (deleted ones count)
  const badge = (rows) => { const mine = rows.filter((x) => x.source_ref?.startsWith(PANDAS + '#1.')); return mine.filter((x) => x.state === 'done' && !x.deleted).length + '/' + Math.max(...mine.map((x) => Number(x.source_ref.split('.').pop()))) }
  // all done
  W.clock.t = T('2027-01-03T21:05:00+08:00')
  await tick(W, tasks[2].id, { state: 'done' }, T('2026-12-31T21:00:00+08:00'))
  await tick(W, tasks[3].id, { state: 'done' }, T('2027-01-03T21:00:00+08:00'))
  await d.sync(); v = d.view(PANDAS)
  ok('P1n all done -> Done, dated the day of the last tick (Sun 3 Jan)', v.state === 'done' && v.ring === 100 && PL.localDay(v.doneAt) === '2027-01-03', JSON.stringify([v.state, v.ring, v.doneAt && PL.localDay(v.doneAt)]))
  ok('P1o the Planner badge k/n equals Knowledge\'s ring count (4/4)', badge(await W.kb()) === `${v.done}/${v.parts}`, badge(await W.kb()))
  // untick one: the ring drops, Done -> Partial
  await tick(W, tasks[3].id, { state: 'open' }, W.clock.t)
  await d.sync(); v = d.view(PANDAS)
  ok('P1p untick a session in the Planner: the ring drops, Done becomes Partial (3 of 4)', v.state === 'partial' && v.done === 3, v.state)
})

await safe('P2 removed', async () => {
  if (!PL) throw new Error('js/plans.js is missing')
  const W = await world(); const d = await W.device()
  await d.planIt(PANDAS, BOOK_A)
  const tasks = await W.kb()
  W.clock.t = T('2026-12-28T09:00:00+08:00')
  await tick(W, tasks[0].id, { state: 'done' }, W.clock.t - 9e3)
  await tick(W, tasks[1].id, { title: 'pandas, my way', notes: 'mine', due: '2026-12-29' }, W.clock.t - 8e3)
  await tick(W, tasks[2].id, { deleted: true }, W.clock.t - 7e3)
  await d.sync(); let v = d.view(PANDAS)
  const p2 = v.sessions.find((s) => s.part === 2)
  ok('P2a rename and reschedule in the Planner: still linked, the new date shows (Tue 29 Dec), Knowledge keeps its title', p2.due === '2026-12-29' && p2.title === 'Study: pandas documentation · part 2', JSON.stringify(p2))
  ok('P2b a session deleted in the Planner: "1 removed in Planner", the ring does not rise (1 of 4, 25 %)', v.removed === 1 && v.done === 1 && v.ring === 25 && v.parts === 4, JSON.stringify([v.removed, v.done, v.ring]))
  await tick(W, tasks[1].id, { state: 'done' }, W.clock.t - 5e3); await tick(W, tasks[3].id, { state: 'done' }, W.clock.t - 4e3)
  await d.sync(); v = d.view(PANDAS)
  ok('P2c the rest done with one removed: stays Partial (Mark done or Plan 1 more), never auto Done', v.state === 'partial' && v.done === 3 && v.removed === 1, v.state)
  // a fresh item: every session deleted, none done -> Not planned; the next plan gets plan 2 titles
  const d3 = d
  await d3.planIt('res:s2-1-2', { mode: 'split', n: 2, hours: 1, window: 7, from: '2026-12-29', weekdays: false, start: '' })
  const py = (await W.kb()).filter((t) => t.source_ref.startsWith('res:s2-1-2#'))
  for (const t of py) await tick(W, t.id, { deleted: true }, W.clock.t - 1e3)
  await d3.sync()
  ok('P2d every session deleted, none done -> back to Not planned', d3.view('res:s2-1-2').state === 'removed' && !d3.active('res:s2-1-2'), d3.view('res:s2-1-2').state)
  await d3.planIt('res:s2-1-2', { mode: 'date', date: '2026-12-30' })
  const py2 = (await W.kb()).filter((t) => t.source_ref.startsWith('res:s2-1-2#2.'))
  ok('P2e Plan it again: plan 2, a new id and the title "Study: pytest documentation · plan 2" (all-day)', py2.length === 1 && py2[0].title === 'Study: pytest documentation · plan 2' && py2[0].time_block_start === null && !py.some((t) => t.id === py2[0].id), JSON.stringify(py2.map((t) => t.title)))
})

await safe('P3 offline and retries', async () => {
  if (!PL) throw new Error('js/plans.js is missing')
  const W = await world(); const d = await W.device()
  W.setWorker(true)
  const r = await d.planIt(PANDAS, BOOK_A)
  ok('P3a Plan it with Knowledge out of reach: kept on this device, "Waiting to send", nothing in the Planner', r.waiting && d.view(PANDAS).state === 'waiting' && (await W.kb()).length === 0, JSON.stringify(r))
  let again = ''; try { await d.planIt(PANDAS, BOOK_A) } catch (e) { again = e.message }
  ok('P3b a second tap while waiting: "Already waiting to send to your Planner"', again === 'Already waiting to send to your Planner', again)
  W.setWorker(false)
  await d.sync(); await d.sync()
  ok('P3c back online: exactly 4 tasks (never 8), Planned', (await W.kb()).length === 4 && d.view(PANDAS).state === 'planned', String((await W.kb()).length))
  // crash after the plan is stored but before the Planner got it; another device finishes it
  const W2 = await world(); const a = await W2.device(); const b = await W2.device()
  W2.P.downOps.add('push') // the Planner goes away between Knowledge storing the plan and sending it
  const ra = await a.planIt(PANDAS, BOOK_A)
  ok('P3d the Planner out of reach after Knowledge stored the plan: Waiting to send (stored, not sent)', ra.waiting && W2.plans().length === 1 && W2.plans()[0].state === 'sending' && (await W2.kb()).length === 0, JSON.stringify(ra))
  W2.P.downOps.clear()
  await b.sync()
  const t2 = await W2.kb()
  ok('P3e another device sends the STORED plan: 4 tasks, the same titles and ids as stored', t2.length === 4 && JSON.stringify(t2.map((t) => t.id)) === JSON.stringify(JSON.parse(W2.plans()[0].sessions).map((s) => s.id)) && t2.every((t, i) => t.title === `Study: pandas documentation · part ${i + 1}`))
  await a.sync(); await b.sync()
  ok('P3f both devices sync again: still 4 tasks, plan state planned', (await W2.kb()).length === 4 && W2.plans()[0].state === 'planned')
  // two devices plan the same item while offline
  const W3 = await world(); const x = await W3.device(); const y = await W3.device()
  W3.setWorker(true)
  await x.planIt(PANDAS, BOOK_A); await y.planIt(PANDAS, { ...BOOK_A, n: 3 })
  W3.setWorker(false)
  await x.sync(); await y.sync(); await x.sync()
  ok('P3g two devices plan the same item offline: one plan only (4 tasks), the second says Already planned', (await W3.kb()).length === 4 && W3.plans().length === 1 && y.notices.some((n) => n.kind === 'already'), String((await W3.kb()).length))
})

await safe('P3h own plan, reply lost', async () => {
  // CR should-fix 4: the Worker stores this device's plan but the reply never arrives; meanwhile another full sync is asked
  // for (a focus read, the 5-minute sync), so the same sync() runs a second round whose pull returns this device's own row
  const W = await world(); const d = await W.device()
  W.loseNextPlanReply(() => { d.sync() })
  const r = await d.planIt(PANDAS, BOOK_A)
  await d.sync()
  const v = d.view(PANDAS); const n = (await W.kb()).length
  ok('P3h this device\'s own plan whose reply was lost, then a second round in the same sync: never "Already planned on another device"; one plan, 4 tasks, Planned', !r?.already && !d.notices.some((x) => x.kind === 'already') && W.plans().length === 1 && n === 4 && v.state === 'planned', JSON.stringify({ r, notices: d.notices, plans: W.plans().length, kb: n, state: v.state }))
  const sentStatus = W.lostBody()?.plans?.[0]?.status || {}
  ok('P3h2 the plan as sent carries this request\'s own mark (status.req) next to its choices', typeof sentStatus.req === 'string' && sentStatus.req.length >= 16 && !!sentStatus.opts, JSON.stringify(sentStatus))
})

await safe('P4 the owner\'s own tasks', async () => {
  if (!PL) throw new Error('js/plans.js is missing')
  const W = await world(); const d = await W.device()
  const own = '11111111-2222-4333-8444-555555555555'
  await W.P.edit(OWNER, own, { title: 'Study: pandas documentation · part 1', due: '2026-12-24', priority: 2, timeBlockStart: '2026-12-24T20:00', timeBlockEnd: '2026-12-24T21:00' }, T('2026-12-22T09:00:00+08:00'))
  await d.planIt(PANDAS, BOOK_A)
  const mine = (await W.P.tasks(OWNER, `id = '${own}'`))[0]
  const kb = await W.kb()
  ok('P4a a Planner-made task with the same title is never touched; part 1 becomes "… part 1 (2)"', mine.title === 'Study: pandas documentation · part 1' && mine.deleted === false && mine.source === null && kb[0].title === 'Study: pandas documentation · part 1 (2)', JSON.stringify([mine.title, kb[0]?.title]))
})

await safe('P5 catch up', async () => {
  if (!PL) throw new Error('js/plans.js is missing')
  const W = await world(); const d = await W.device()
  const own = '22222222-2222-4333-8444-555555555555'
  await W.P.edit(OWNER, own, { title: 'Dentist', due: '2027-01-02', priority: 2 }, T('2026-12-22T09:00:00+08:00'))
  await d.planIt(PANDAS, BOOK_A)
  const tasks = await W.kb()
  W.clock.t = T('2027-01-01T10:12:00+08:00') // book P: parts 1-2 done, part 3 (Thu 31 Dec) missed, part 4 Sun 3 Jan
  await tick(W, tasks[0].id, { state: 'done' }, T('2026-12-24T21:00:00+08:00'))
  await tick(W, tasks[1].id, { state: 'done' }, T('2026-12-27T21:00:00+08:00'))
  await d.sync()
  let v = d.view(PANDAS)
  ok('P5a a missed session: Behind, "1 session overdue"', v.state === 'behind' && v.behind === 1, JSON.stringify([v.state, v.behind]))
  const moves = d.catchUpPreview(PANDAS, { from: '2027-01-02', window: 7, weekdays: false })
  ok('P5b Catch up preview (any day, over 7 days from Sat 2 Jan): part 3 -> Sat 2 Jan, part 4 -> Tue 5 Jan; nothing sent yet', JSON.stringify(moves.map((m) => [m.part, m.from, m.to])) === JSON.stringify([[3, '2026-12-31', '2027-01-02'], [4, '2027-01-03', '2027-01-05']]) && (await W.kb())[2].due === '2026-12-31', JSON.stringify(moves))
  const n = await d.moveSessions(PANDAS, moves)
  const after = await W.kb()
  ok('P5c after the tap the Planner shows those dates, with the time block on the new day (20:00-21:00)', n === 2 && after[2].due === '2027-01-02' && after[3].due === '2027-01-05' && String(after[2].time_block_start).slice(0, 16) === '2027-01-02T20:00' && String(after[3].time_block_end).slice(0, 16) === '2027-01-05T21:00', JSON.stringify(after.map((t) => [t.due, t.time_block_start])))
  ok('P5d done parts and the Planner-made task are untouched', after[0].due === '2026-12-24' && after[0].state === 'done' && after[1].due === '2026-12-27' && (await W.P.tasks(OWNER, `id = '${own}'`))[0].due === '2027-01-02')
  await d.sync(); v = d.view(PANDAS)
  ok('P5e back on track: Partial 2 of 4, next Sat 2 Jan; the stored plan has the new dates', v.state === 'partial' && v.next === '2027-01-02' && JSON.parse(W.plans()[0].sessions)[3].due === '2027-01-05', JSON.stringify([v.state, v.next]))
})

await safe('P6 re-plan and mark done', async () => {
  if (!PL) throw new Error('js/plans.js is missing')
  const W = await world(); const d = await W.device()
  await d.planIt(PANDAS, { ...BOOK_A, start: '' })
  const tasks = await W.kb()
  W.clock.t = T('2027-01-03T09:00:00+08:00')
  await tick(W, tasks[0].id, { state: 'done' }, W.clock.t - 5e3); await tick(W, tasks[1].id, { state: 'done' }, W.clock.t - 4e3)
  await d.sync()
  const pre = await d.replan(PANDAS, { n: 3, from: '2027-01-04', window: 7, weekdays: true }, true)
  ok('P6a Re-plan at 2 of 4 (3 sessions over 7 days from Mon 4 Jan, weekdays): parts 3, 4 -> Mon 4, Tue 5 Jan; part 5 added Thu 7 Jan', JSON.stringify(pre.move.map((m) => [m.part, m.to])) === JSON.stringify([[3, '2027-01-04'], [4, '2027-01-05']]) && JSON.stringify(pre.add) === JSON.stringify([{ part: 5, due: '2027-01-07' }]), JSON.stringify(pre))
  await d.replan(PANDAS, { n: 3, from: '2027-01-04', window: 7, weekdays: true })
  await d.sync()
  const t2 = await W.kb(); const v = d.view(PANDAS)
  ok('P6b the Planner: parts 3, 4 moved, "Study: pandas documentation · part 5" on Thu 7 Jan; 2 of 5 (40 %)', t2.length === 5 && t2[2].due === '2027-01-04' && t2[3].due === '2027-01-05' && t2[4].title === 'Study: pandas documentation · part 5' && t2[4].due === '2027-01-07' && v.done === 2 && v.parts === 5 && v.ring === 40, JSON.stringify([t2.map((t) => t.due), v.done, v.parts, v.ring]))
  await d.replan(PANDAS, { n: 1, from: '2027-01-04', window: 7, weekdays: true }); await d.sync()
  const t3 = await W.kb(); const v3 = d.view(PANDAS)
  ok('P6c a lower count removes the highest open parts (to Recently deleted); total = done + open (2 of 3)', t3.filter((t) => t.deleted).map((t) => t.source_ref.split('.').pop()).join() === '4,5' && v3.parts === 3 && v3.done === 2, JSON.stringify([t3.map((t) => [t.source_ref, t.deleted]), v3.parts]))
  const closed = await d.closeOpen(PANDAS, 'close'); await d.sync()
  const t4 = await W.kb()
  ok('P6d Mark done -> Close them: the open session is marked done in the Planner; deleted ones stay deleted', closed === 1 && t4.filter((t) => !t.deleted).every((t) => t.state === 'done'), String(closed))
})

await safe('P7 export', async () => {
  if (!PL) throw new Error('js/plans.js is missing')
  const W = await world(); const d = await W.device()
  await d.planIt(PANDAS, BOOK_A)
  const e = d.exportRows()
  ok('P7 the export holds every plan with its stored sessions', e.length === 1 && e[0].stored.sessions.length === 4 && e[0].key === PANDAS)
})

// ======================= the Code Reviewer's P1 findings (2026-12-24): M1, M2, S1-S3, N1 =======================
const DV = await tryImp('js/detail.js')
/** Book P6: pandas, 4 parts (all-day), parts 1-2 ticked, clock Sun 3 Jan 2027 09:00. */
async function bookP6 (W, d, choices = { ...BOOK_A, start: '' }) {
  await d.planIt(PANDAS, choices)
  const tasks = await W.kb()
  W.clock.t = T('2027-01-03T09:00:00+08:00')
  await tick(W, tasks[0].id, { state: 'done' }, W.clock.t - 5e3); await tick(W, tasks[1].id, { state: 'done' }, W.clock.t - 4e3)
  await d.sync()
  return tasks
}
const RP3 = { n: 3, from: '2027-01-04', window: 7, weekdays: true }
const planRow = (d) => [...d.rows.values()].find((r) => r.item === PANDAS)

await safe('R1 re-plan, the Planner out of reach', async () => {
  const W = await world(); const d = await W.device()
  await bookP6(W, d)
  W.P.downOps.add('push') // the Planner goes away after Knowledge stored the Re-plan
  let err = ''; let r = null
  try { r = await d.replan(PANDAS, RP3) } catch (e) { err = e.message }
  const st = W.plans()[0]
  ok('R1a Re-plan with the Planner out of reach at the send: no error; stored in Knowledge with the retry marker (5 parts, state sending); "waiting to send"', !err && r?.waiting === true && st.state === 'sending' && JSON.parse(st.sessions).length === 5 && (await W.kb()).length === 4, JSON.stringify({ err, r, state: st.state }))
  const v0 = d.view(PANDAS)
  ok('R1b while it waits: the item says its change is waiting (pending), and it counts as waiting to send', v0.pending === true && d.waiting() === 1, JSON.stringify([v0.pending, d.waiting()]))
  let busy = ''; try { await d.replan(PANDAS, { ...RP3, n: 2 }) } catch (e) { busy = e.code }
  ok('R1c a second Re-plan while the first is still on its way is refused in words (nothing changes)', busy === 'busy', busy)
  W.P.downOps.clear()
  const d2 = await W.device(); await d2.sync() // another device finishes it
  const kb = await W.kb()
  ok('R1d the Planner back: another device sends the stored Re-plan — 5 tasks, parts 3, 4 moved to Mon 4 and Tue 5 Jan, "· part 5" on Thu 7 Jan', kb.length === 5 && kb[2].due === '2027-01-04' && kb[3].due === '2027-01-05' && kb[4].title === 'Study: pandas documentation · part 5' && kb[4].due === '2027-01-07' && kb.every((t) => !t.deleted), JSON.stringify(kb.map((t) => [t.source_ref, t.due, t.deleted])))
  await d.sync()
  const v = d.view(PANDAS); const v2 = d2.view(PANDAS)
  ok('R1e both devices: 2 of 5 (40 %), nothing pending; the stored plan is planned again with no moves left to send', v.done === 2 && v.parts === 5 && v.ring === 40 && !v.pending && v2.parts === 5 && v2.sessions.every((s) => s.state !== 'x') && W.plans()[0].state !== 'sending' && !JSON.parse(W.plans()[0].status).rp, JSON.stringify([v.done, v.parts, v.ring, v.pending, W.plans()[0].state]))
  const kb2 = await W.kb(); await d.sync(); await d2.sync()
  ok('R1f syncing again sends nothing twice (still 5 tasks, the same dates)', JSON.stringify((await W.kb()).map((t) => [t.id, t.due])) === JSON.stringify(kb2.map((t) => [t.id, t.due])))
})

await safe('R1g no flash while sending', async () => {
  const W = await world(); const d = await W.device()
  await d.sync() // this device has read the Planner before (nothing of this item in it yet)
  W.P.downOps.add('push')
  await d.planIt(PANDAS, BOOK_A) // stored in Knowledge, not yet in the Planner
  W.P.downOps.clear()
  const seen = []
  d.on((kind) => { if (kind === 'data') { const v = d.view(PANDAS); seen.push(v.state + ':' + (v.removed || 0)) } })
  await d.sync()
  ok('R1g the Planner back: while the stored parts go out, the item never shows them as removed or "Not planned" in between (no flash)', seen.length > 0 && seen.every((x) => !/^removed|:[1-9]/.test(x)) && d.view(PANDAS).state === 'planned', JSON.stringify(seen))
})

await safe('R2 re-plan, Knowledge out of reach', async () => {
  const W = await world(); const d = await W.device()
  await bookP6(W, d)
  W.setWorker(true)
  let err = ''; let r = null
  try { r = await d.replan(PANDAS, { ...RP3, n: 1 }) } catch (e) { err = e.message }
  const kb0 = await W.kb()
  ok('R2a Re-plan to 1 with Knowledge out of reach at the save step: kept on this device, waiting; nothing sent to the Planner (part 4 still open, part 3 not moved)', !err && r?.waiting === true && kb0.length === 4 && !kb0[3].deleted && kb0[2].due === '2026-12-31' && d.view(PANDAS).pending === true, JSON.stringify({ err, r, kb: kb0.map((t) => [t.due, t.deleted]) }))
  W.setWorker(false)
  await d.sync()
  const kb = await W.kb(); const v = d.view(PANDAS)
  const openInPlanner = kb.filter((t) => !t.deleted && t.state === 'open').length
  ok('R2b Knowledge back: stored, then sent — part 4 to Recently deleted, part 3 moved to Mon 4 Jan; 2 of 3, and Knowledge counts exactly the open tasks the Planner has (1)', kb[3].deleted === true && kb[2].due === '2027-01-04' && v.done === 2 && v.parts === 3 && v.open === 1 && openInPlanner === 1 && !v.pending, JSON.stringify({ kb: kb.map((t) => [t.source_ref, t.due, t.deleted, t.state]), v: [v.done, v.parts, v.open, v.pending] }))
})

await safe('R3 re-plan refused', async () => {
  const W = await world(); const d = await W.device()
  const own = '33333333-2222-4333-8444-555555555555'
  await W.P.edit(OWNER, own, { title: 'Study: pandas documentation · part 3', due: '2027-01-04', priority: 2 }, T('2027-01-02T09:00:00+08:00'))
  const tasks = await bookP6(W, d)
  const before = W.plans()[0]
  let err = ''; try { await d.replan(PANDAS, RP3) } catch (e) { err = e.message }
  const after = W.plans()[0]; const kb = await W.kb()
  ok('R3a Re-plan when a task of the same name is on the new day: refused in words, and NOTHING changes — Knowledge still has 4 parts (none added, none removed), the Planner the same 4 tasks', /already on 2027-01-04/.test(err) && after.rev === before.rev && JSON.parse(after.sessions).length === 4 && !JSON.parse(after.sessions).some((s) => s.removed) && after.state !== 'sending' && kb.length === 4 && kb[2].due === tasks[2].due && !planRow(d).patch && !d.view(PANDAS).pending, JSON.stringify({ err, rev: [before.rev, after.rev], n: JSON.parse(after.sessions).length, patch: planRow(d).patch }))
  // the Worker refuses the Re-plan (as for a status over 4 KB): undone here, nothing sent
  await W.P.edit(OWNER, own, { deleted: true }, T('2027-01-03T08:00:00+08:00'))
  await d.sync()
  W.setRefuse(true)
  let err2 = ''; try { await d.replan(PANDAS, RP3) } catch (e) { err2 = e.message }
  W.setRefuse(false)
  const kb2 = await W.kb(); const v = d.view(PANDAS)
  ok('R3b Knowledge refuses the Re-plan: "Knowledge did not accept this Re-plan, so nothing changed"; undone on this device, nothing sent (4 tasks, 2 of 4)', err2 === 'Knowledge did not accept this Re-plan, so nothing changed' && kb2.length === 4 && !planRow(d).patch && !planRow(d).err && v.parts === 4 && v.done === 2 && !v.pending && !v.refused, JSON.stringify({ err2, patch: planRow(d).patch, v: [v.parts, v.done, v.pending, v.refused] }))
})

await safe('R4 plan it during a poll', async () => {
  const W = await world(); const d = await W.device()
  await d.sync()
  const poll = d.sync({ light: true }) // the 45 s read is running
  const r = await d.planIt(PANDAS, BOOK_A)
  await poll
  ok('R4 Plan it while the 45 s Planner read runs, online: sent at once ("4 sessions added"), not "Waiting to send"', r.ok === true && (await W.kb()).length === 4, JSON.stringify(r))
})

await safe('R5 refusals and time blocks', async () => {
  const W = await world(); const d = await W.device()
  await d.planIt(PANDAS, BOOK_A)
  const tasks = await W.kb()
  await tick(W, tasks[2].id, { timeBlockStart: '', timeBlockEnd: '' }, T('2026-12-23T11:00:00+08:00')) // the owner clears part 3's time in the Planner
  W.clock.t = T('2027-01-01T10:12:00+08:00')
  await tick(W, tasks[0].id, { state: 'done' }, T('2026-12-24T21:00:00+08:00')); await tick(W, tasks[1].id, { state: 'done' }, T('2026-12-27T21:00:00+08:00'))
  await d.sync()
  await d.moveSessions(PANDAS, d.catchUpPreview(PANDAS, { from: '2027-01-02', window: 7, weekdays: false }))
  await d.sync()
  const s3 = JSON.parse(W.plans()[0].sessions).find((s) => s.part === 3)
  ok('R5a Catch up of a part whose time was cleared in the Planner: Knowledge accepts it, and its stored time is cleared too', !planRow(d).err && s3.due === '2027-01-02' && !('timeBlockStart' in s3), JSON.stringify({ err: planRow(d).err, s3 }))
  await tick(W, tasks[3].id, { state: 'done' }, W.clock.t)
  await d.sync()
  ok('R5b …and the plan\'s status is saved again afterwards (3 done)', JSON.parse(W.plans()[0].status).done === 3, W.plans()[0].status.slice(0, 80))
  // a refusal: shown, and tried again with the next change
  const W2 = await world(); const e = await W2.device()
  await e.planIt(PANDAS, BOOK_A)
  const t2 = await W2.kb()
  W2.clock.t = T('2026-12-25T09:00:00+08:00')
  W2.setRefuse(true)
  await tick(W2, t2[0].id, { state: 'done' }, W2.clock.t - 1e3)
  await e.sync()
  ok('R5c Knowledge refuses a plan\'s change: shown on the item (refused) and counted for the banner', e.view(PANDAS).refused === true && e.refused?.() === 1, JSON.stringify([e.view(PANDAS).refused, e.refused?.()]))
  W2.setRefuse(false)
  await tick(W2, t2[1].id, { state: 'done' }, W2.clock.t)
  await e.sync()
  ok('R5d the next change is tried again and saved (2 done in Knowledge); nothing refused any more', JSON.parse(W2.plans()[0].status).done === 2 && !e.view(PANDAS).refused && e.refused?.() === 0, W2.plans()[0].status.slice(0, 60))
  // Re-plan clears the stored time of a part with no time in the Planner
  const W3 = await world(); const f = await W3.device()
  const t3 = await bookP6(W3, f, BOOK_A)
  await tick(W3, t3[2].id, { timeBlockStart: '', timeBlockEnd: '' }, W3.clock.t - 3e3)
  await f.sync()
  let err = ''; let r = null; try { r = await f.replan(PANDAS, { n: 2, from: '2027-01-04', window: 7, weekdays: true }) } catch (x) { err = x.message }
  const ss = JSON.parse(W3.plans()[0].sessions); const k3 = await W3.kb()
  ok('R5e Re-plan: the part with no time in the Planner moves all-day and its stored time is cleared; the other keeps 20:00 on its new day; Knowledge accepts it', !err && !r?.waiting && !planRow(f).err && !('timeBlockStart' in ss[2]) && ss[2].due === '2027-01-04' && ss[3].timeBlockStart === ss[3].due + 'T20:00' && k3[2].time_block_start === null && String(k3[3].time_block_start).slice(11, 16) === '20:00', JSON.stringify({ err, r: r?.waiting, e: planRow(f).err, ss: ss.slice(2).map((s) => [s.due, s.timeBlockStart]) }))
})

await safe('R6 a saved status is checked', async () => {
  const ps = new PL.PlanStore({ adapter: S.memoryAdapter(), api: {}, planner: {}, getToken: async () => null, itemInfo: () => ({ title: 'x' }) })
  const sess = [{ part: 1, ref: 'res:s2-1-1#1.1', id: '11111111-1111-5111-8111-111111111111', due: '2026-12-24', title: 'Study: x', notes: '— Knowledge Base · x', at: 1 }]
  const srv = (status) => ({ key: PANDAS, plan: 1, planner_user: 'u', planned_at: 1, sessions: sess, state: 'partial', status, checked_at: 1, deleted: false, rev: 1 })
  const put = async (status, lv) => { await ps.adapter.putRows([{ key: PANDAS + '#1', item: PANDAS, plan: 1, srv: srv(status), patch: null, lv }]); await ps.reload() }
  await put({ state: 'partial', ring: 10, parts: '<a href=//evil.example>Sign in again</a>', done: '<img src=x>', p: [['<u>1</u>', '2026-12-24', 'o', 0, null, '']] }, 1)
  const v = ps.view(PANDAS)
  const html = DV ? DV.itemRing({ kind: v.state, v }) : ''
  ok('R6a a saved status with markup in its numbers: never reaches the page as markup (numbers only, escaped)', !!DV && !/<img|<a |<u>/.test(html) && /<b>\d+\/\d+<\/b>/.test(html), html)
  let threw = ''
  await put({ state: 'partial', ring: 10, parts: 1, done: 0, p: 'oops' }, 2)
  try { const v2 = ps.view(PANDAS); if (v2.sessions.length !== 1) threw = 'sessions ' + v2.sessions.length } catch (e) { threw = e.message }
  ok('R6b a session list that is not a list: the page shows the stored sessions, no crash', threw === '', threw)
  await put({ state: 'partial', ring: 1e9, parts: 1e9, done: 2, open: -5, minutes: 'lots', next: '<b>', p: [[1, '2026-12-24', 'd', 50, '20:00', '1/2']] }, 3)
  const v3 = ps.view(PANDAS); const h3 = DV ? DV.itemRing({ kind: v3.state, v: v3 }) : ''
  ok('R6c numbers out of range are kept in range (ring 100 at most, parts 60 at most, never negative, next a day or nothing)', v3.ring === 100 && v3.parts === 60 && v3.open === 0 && v3.minutes === 0 && v3.next === null && /data-n="60"/.test(h3), JSON.stringify([v3.ring, v3.parts, v3.open, v3.minutes, v3.next]))
})

await safe('R7 no redraw without a change', async () => {
  const W = await world(); const d = await W.device()
  await d.planIt(PANDAS, BOOK_A); await d.sync()
  let n = 0; d.on((kind) => { if (kind === 'data') n++ })
  await d.sync({ light: true }); await d.sync({ light: true })
  ok('R7a two 45 s Planner reads with nothing new: the pages are not drawn again (0 redraws, so an open sheet keeps its typing and focus)', n === 0, String(n))
  const tasks = await W.kb()
  await tick(W, tasks[0].id, { state: 'done' }, W.clock.t)
  await d.sync({ light: true })
  ok('R7b a tick in the Planner: drawn again (the ring changes)', n >= 1 && d.view(PANDAS).done === 1, String(n))
  // Planner rows that changed, first seen by the fresh read just before a tap (Catch up, Re-plan, Mark done): the
  // pages still follow at the next read, even when no saved status changes (here a task renamed in the Planner)
  await tick(W, tasks[1].id, { title: 'pandas, my way' }, W.clock.t + 1)
  await d.freshRows(PANDAS)
  const n0 = n
  await d.sync({ light: true })
  ok('R7c Planner rows first seen by the read just before a tap are still drawn at the next 45 s read', n > n0, String(n - n0))
})

await safe('R8 waiting and previews', async () => {
  const W = await world(); const d = await W.device()
  W.setWorker(true)
  await d.planIt(PANDAS, BOOK_A)
  await d.cancelWaiting(PANDAS)
  ok('R8a a plan cancelled while waiting is no longer counted as waiting to send (the banner and the sign-out question)', d.waiting() === 0, String(d.waiting()))
  W.setWorker(false)
  const W2 = await world(); const e = await W2.device()
  const tasks = await bookP6(W2, e)
  const shown = await e.replan(PANDAS, RP3, true)
  await tick(W2, tasks[2].id, { state: 'done' }, W2.clock.t) // part 3 ticked in the Planner after the preview was drawn
  let code = ''; try { await e.replan(PANDAS, RP3, false, shown) } catch (x) { code = x.code }
  ok('R8b Re-plan sends only the change the owner saw: the Planner changed since the preview -> "check the new preview", nothing changed', code === 'changed' && (await W2.kb()).length === 4 && JSON.parse(W2.plans()[0].sessions).length === 4, code)
  const out = PL.applyPatch({ key: PANDAS, plan: 1, state: 'sending', status: { rp: { at: 5, rm: [4], mv: [3] } }, checked_at: 5, sessions: [] }, { status: { state: 'partial' }, state: 'partial', checked_at: 9 })
  ok('R8c another device\'s status check of the old plan never drops a Re-plan still on its way (state stays sending, its moves kept)', out.state === 'sending' && out.status?.rp?.mv?.[0] === 3, JSON.stringify(out))
})

if (P) await P.pdb.close().catch(() => {})
console.log(`\n${passes} passed, ${fails} failed`)
process.exit(fails ? 1 : 0)
