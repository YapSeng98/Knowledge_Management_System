// Knowledge P1 browser tests on the REAL pages (no fake or practice flag), at the real address, with the
// backend answered inside the test: the real worker.js on the D1 stand-in, the Planner's real schema.sql in
// PGlite (sync_push, RLS and field times are the Planner's own), and a fake Planner sign-in with made-up
// accounts. Nothing leaves this Mac. Book A (spec v3 §5 P1): pandas documentation, Split 4 x 1 h over 14 days
// from Thu 24 Dec, any day, 20:00, page clock Wed 23 Dec 2026 10:12 (Asia/Singapore).
// Run: node tests/e2e-p1.mjs     KMS_E2E_ROOT=<folder> runs it on another build (fail-before).
//      KMS_SHOTS=<folder> saves screenshots.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { harness, fakeSession, SITE, SESSION_KEY, until } from './helpers/harness.mjs'
import { ROOT, token, OWNER, ORIGIN } from './helpers/backend.mjs'

const BUILD = path.resolve(process.env.KMS_E2E_ROOT || ROOT)
const SHOTS = process.env.KMS_SHOTS ? path.resolve(process.env.KMS_SHOTS) : null
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
const PHONE = (w) => ({ viewport: { width: w, height: 800 }, isMobile: true, hasTouch: true })
const BOOK_A_CLOCK = '2026-12-23T10:12:00+08:00'
const PLANNER_TASK = 'https://yapseng98.github.io/Personal-Planning/#/task/'
const PLANNER_TASK_ID = (id) => PLANNER_TASK + id
let passes = 0; let fails = 0; const allLogs = []
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null
const ok = (name, cond, extra = '') => { if (only && !only.test(name)) return; console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra && !cond ? '  ' + extra : '')); if (cond) passes++; else fails++ }
const H = []
async function step (name, fn) {
  if (only && !only.test(name)) return
  try { await fn() } catch (e) { ok(name + ' (did not finish)', false, String(e?.message || e).split('\n')[0].slice(0, 260) + ' @' + ((String(e?.stack || '').match(/e2e-p1\.mjs:(\d+)/) || [])[1] || '?')) }
  while (H.length) { try { await H.pop().close() } catch {} }
}
const newHarness = async (opts = {}) => { const h = await harness({ root: BUILD, ...opts }); H.push(h); return h }
const seedStorage = (entries) => ({ cookies: [], origins: [{ origin: 'https://yapseng98.github.io', localStorage: Object.entries(entries).map(([name, value]) => ({ name, value: typeof value === 'string' ? value : JSON.stringify(value) })) }] })
const signedIn = (h) => seedStorage({ [SESSION_KEY]: fakeSession('owner', h.B) })
const shot = async (dev, name) => { if (!SHOTS) return; const n = dev.log.consoleErrors.length; await dev.page.screenshot({ path: path.join(SHOTS, name + '.png'), caret: 'initial' }); dev.log.shotNoise = (dev.log.shotNoise || 0) + dev.log.consoleErrors.splice(n).length } // WebKit's screenshot adds a style the page's CSP refuses (test noise, never the page)
async function open (dev, pageName) {
  dev.page.setDefaultTimeout(12000)
  dev.dialogs = []
  dev.page.on('dialog', async (d) => { dev.dialogs.push(d.message()); await d.accept() })
  await dev.page.goto(SITE + pageName)
  await until(dev.page, () => document.body.dataset.ready === '1')
}
async function track (page, id) {
  await page.evaluate((t) => { const s = document.getElementById('trackPick'); s.value = String(t); s.dispatchEvent(new Event('change', { bubbles: true })) }, id)
  await until(page, (t) => document.getElementById('trackPick').value === String(t) && !!document.querySelector('#lib .row.item'), id)
}
const setField = (page, id, v) => page.evaluate(([i, val]) => { const el = document.getElementById(i); el.value = val; el.dispatchEvent(new Event('change', { bubbles: true })) }, [id, v])
const rowStatus = (page, key) => page.evaluate((k) => document.querySelector(`#lib [data-key="${k}"] .r-st`)?.textContent ?? null, key)
const ringText = (page, key) => page.evaluate((k) => document.querySelector(`#lib [data-key="${k}"] .ringbtn b`)?.textContent ?? null, key)
async function pollNode (fn, timeout = 12000) {
  const end = Date.now() + timeout
  while (!(await fn())) { if (Date.now() > end) throw new Error('timed out'); await new Promise((resolve) => setTimeout(resolve, 30)) }
}
const kb = (h) => h.P.tasks(OWNER, "source = 'kb'")
const plansIn = (h) => h.B.D.db.prepare('select item_key, plan, state, rev, sessions, status from kms_plans order by item_key, plan').all()
const rowsIn = (h) => h.B.D.db.prepare('select item_key, data, deleted, rev from kms_items order by item_key').all().map((r) => ({ key: r.item_key, data: JSON.parse(r.data), deleted: !!r.deleted }))
/** Read the Planner back now: the page polls every 45 s while visible; jump the page clock past it. */
async function poll (dev) { await dev.page.clock.fastForward(46_000) }

/** Plan book A on the open Library page through the real Plan it sheet. */
async function planBookA (dev, { n = 4 } = {}) {
  await track(dev.page, 2)
  await dev.page.click('[data-plan="res:s2-1-1"]')
  await until(dev.page, () => document.getElementById('dlgItem').open && !!document.getElementById('planAdd'))
  await dev.page.click('[data-mode="split"]')
  await until(dev.page, () => !!document.getElementById('pN'))
  for (let i = 0; i < 20; i++) { const cur = Number(await dev.page.textContent('#pN')); if (cur === n) break; await dev.page.click(cur < n ? '[data-step="1"]' : '[data-step="-1"]') }
  await dev.page.click('[data-hours="1"]')
  await setField(dev.page, 'pWindow', '14')
  await setField(dev.page, 'pFrom', '2026-12-24')
  await setField(dev.page, 'pStart', '20:00')
  if (await dev.page.getAttribute('[data-wd="0"]', 'aria-pressed') !== 'true') await dev.page.click('[data-wd="0"]')
}

try {
  // ------------------------------------------------------------------ F1-F6 book A on a laptop, then a phone
  await step('F1 plan it', async () => {
    const h = await newHarness()
    const lap = await h.device({ storage: signedIn(h), clock: BOOK_A_CLOCK })
    await open(lap, 'library.html')
    await until(lap.page, () => document.getElementById('acctBtn').textContent === 'owner')
    await planBookA(lap)
    const pre = await lap.page.evaluate(() => [...document.querySelectorAll('#planPreview .pv')].map((p) => p.querySelector('.pv-d').textContent + ' | ' + p.querySelector('.meta').textContent))
    ok('F1 the preview before anything is sent: Thu 24 Dec, Sun 27 Dec, Thu 31 Dec, Sun 3 Jan 2027, 20:00–21:00, "Study: … · part k"', JSON.stringify(pre) === JSON.stringify(['Thu 24 Dec | 20:00–21:00 · Study: pandas documentation · part 1', 'Sun 27 Dec | 20:00–21:00 · Study: pandas documentation · part 2', 'Thu 31 Dec | 20:00–21:00 · Study: pandas documentation · part 3', 'Sun 3 Jan 2027 | 20:00–21:00 · Study: pandas documentation · part 4']) && (await kb(h)).length === 0, JSON.stringify(pre))
    ok('F1b the sheet says what is sent ("the title, dates and link only")', /Sends the title, dates and link only\. Your notes stay in Knowledge\./.test(await lap.page.textContent('#dlgItem')))
    await shot(lap, 'p1-1366-plan-it-dark')
    await lap.page.click('#planAdd')
    await until(lap.page, () => /4 sessions added to your Planner/.test(document.getElementById('toast').textContent))
    const tasks = await kb(h)
    const toastHref = await lap.page.getAttribute('#toastAct', 'href')
    ok('F1c "4 sessions added to your Planner" with Open Planner (that task\'s link)', await lap.page.textContent('#toastAct') === 'Open Planner' && toastHref === PLANNER_TASK + tasks[0]?.id, toastHref)
    ok('F1d the Planner (real sync_push): exactly 4 tasks, Thu 24 / Sun 27 / Thu 31 Dec / Sun 3 Jan, 20:00-21:00, source kb, the link, the back-link, the footer last', tasks.length === 4 && JSON.stringify(tasks.map((t) => [t.due, String(t.time_block_start).slice(11, 16), String(t.time_block_end).slice(11, 16), t.source])) === JSON.stringify([['2026-12-24', '20:00', '21:00', 'kb'], ['2026-12-27', '20:00', '21:00', 'kb'], ['2026-12-31', '20:00', '21:00', 'kb'], ['2027-01-03', '20:00', '21:00', 'kb']]) && tasks.every((t) => t.notes.startsWith('Link: https://pandas.pydata.org/docs/\nOpen in Knowledge: https://yapseng98.github.io/Knowledge_Management_System/#/item/res%3As2-1-1\n') && t.notes.split('\n').at(-1) === '— Knowledge Base · pandas documentation'), JSON.stringify(tasks.map((t) => [t.due, t.time_block_start])))
    await shot(lap, 'p1-1366-added-dark')
    await until(lap.page, () => /Planned · 0 of 4 · next Thu 24 Dec/.test(document.querySelector('#lib [data-key="res:s2-1-1"] .r-st')?.textContent || ''))
    const href = await lap.page.getAttribute('#lib [data-key="res:s2-1-1"] [data-open-planner]', 'href')
    ok('F1e the row: "◔ Planned · 0 of 4 · next Thu 24 Dec" and Open in Planner opens that task (#/task/<id>, not a list)', await rowStatus(lap.page, 'res:s2-1-1') === '◔ Planned · 0 of 4 · next Thu 24 Dec' && href === PLANNER_TASK + tasks[0].id, href)
    ok('F1f the plan is stored in Knowledge (kms_plans: planned, the same 4 ids)', plansIn(h).length === 1 && plansIn(h)[0].state === 'planned' && JSON.parse(plansIn(h)[0].sessions).map((s) => s.id).join() === tasks.map((t) => t.id).join())
    // Plan it again on the same item: never a second plan
    await lap.page.click('#lib [data-key="res:s2-1-1"] .r-title')
    await until(lap.page, () => document.getElementById('dlgItem').open)
    const sheet = await lap.page.textContent('#dlgItem')
    ok('F1g a planned item: no Plan it (Re-plan, Mark done, Open in Planner), so no second set', !(await lap.page.$('#planAdd')) && /Re-plan/.test(sheet) && /Open in Planner/.test(sheet) && (await kb(h)).length === 4)
    const focus = await lap.page.evaluate(() => [...document.querySelectorAll('#dlgItem .tl-acts a')].map((a) => a.getAttribute('href')))
    ok('F1h each session opens its own task; a session that is due has Start focus (#/task/<id>?focus=1)', focus.includes(PLANNER_TASK + tasks[1].id) && focus.every((u) => u.startsWith(PLANNER_TASK)), JSON.stringify(focus))
    await lap.page.keyboard.press('Escape')

    // ---- ticks in the Planner come back within 60 s while the page is open
    const t0 = Date.now()
    await h.P.edit(OWNER, tasks[0].id, { state: 'done', focusLog: [{ id: 'f1', t: t0, d: '2026-12-24', m: 50 }] }, t0)
    await h.P.edit(OWNER, tasks[1].id, { state: 'done', actualHours: 1.5, focusLog: [{ id: 'f2', t: t0, d: '2026-12-27', m: 60 }] }, t0 + 1)
    await poll(lap)
    await until(lap.page, () => /Partial · 2 of 4 sessions/.test(document.querySelector('#lib [data-key="res:s2-1-1"] .r-st')?.textContent || ''))
    ok('F2 parts 1-2 ticked in the Planner: within the 45 s read (under 60 s) the row says "◑ Partial · 2 of 4 sessions", ring 2/4', await rowStatus(lap.page, 'res:s2-1-1') === '◑ Partial · 2 of 4 sessions' && await ringText(lap.page, 'res:s2-1-1') === '2/4')
    await h.P.edit(OWNER, tasks[2].id, { checklist: [{ id: 'a', text: 'groupby', done: true }, { id: 'b', text: 'merge', done: false }, { id: 'c', text: 'pivot', done: false }] }, t0 + 2)
    await poll(lap)
    await lap.page.click('#lib [data-key="res:s2-1-1"] .r-title')
    await until(lap.page, () => /58/.test(document.querySelector('#dlgItem .ph-hero b')?.textContent || ''))
    const det = await lap.page.textContent('#dlgItem')
    ok('F2b 3 steps on part 3 with 1 ticked: 58 %; time spent 2 h 20 min (50 min focus + max(1.5 h, 60 min)), "From your Planner · as of"', /Time spent 2 h 20 min/.test(det) && /From your Planner · as of \d\d:\d\d/.test(det) && /steps 1\/3/.test(det), det.slice(0, 300))
    await shot(lap, 'p1-1366-partial-dark')
    // the badge the Planner shows: parts done / the highest part number it has (deleted ones count)
    const rows = await kb(h); const badge = rows.filter((x) => x.state === 'done').length + '/' + Math.max(...rows.map((x) => Number(x.source_ref.split('.').pop())))
    ok('F2c the Planner badge "Knowledge · k/n" equals Knowledge\'s ring count (2/4)', badge === await ringText(lap.page, 'res:s2-1-1'), badge)
    await lap.page.keyboard.press('Escape')

    // ---- a second device (phone 390): sees the plan, and adds one of its own
    const phone = await h.device({ ...PHONE(390), storage: signedIn(h), clock: BOOK_A_CLOCK })
    await open(phone, 'library.html')
    await track(phone.page, 2)
    await until(phone.page, () => /Partial · 2 of 4 sessions/.test(document.querySelector('#lib [data-key="res:s2-1-1"] .r-st')?.textContent || ''))
    ok('F3 phone B shows the same plan and ring (2 of 4) with Open in Planner, never Plan it', !(await phone.page.$('#lib [data-key="res:s2-1-1"] [data-plan]')) && !!(await phone.page.$('#lib [data-key="res:s2-1-1"] [data-open-planner]')))
    await shot(phone, 'p1-390-partial-dark')
    await phone.page.click('[data-plan="res:s2-1-2"]')
    await until(phone.page, () => !!document.getElementById('planAdd'))
    await setField(phone.page, 'pDate', '2026-12-26')
    await phone.page.click('#planAdd')
    await until(phone.page, () => /1 session added to your Planner/.test(document.getElementById('toast').textContent))
    await shot(phone, 'p1-390-added-dark')
    await poll(lap)
    await until(lap.page, () => /Planned · 0 of 1/.test(document.querySelector('#lib [data-key="res:s2-1-2"] .r-st')?.textContent || ''))
    const py = (await kb(h)).filter((t) => t.source_ref.startsWith('res:s2-1-2#'))
    ok('F3b phone B plans pytest (A date: Sat 26 Dec, all-day); laptop A shows it after its next read', py.length === 1 && py[0].due === '2026-12-26' && py[0].time_block_start === null && py[0].title === 'Study: pytest documentation')

    // ---- all done -> Done, dated the day of the last tick
    await h.P.edit(OWNER, tasks[2].id, { state: 'done' }, Date.parse('2026-12-31T21:00:00+08:00'))
    await h.P.edit(OWNER, tasks[3].id, { state: 'done' }, Date.parse('2027-01-03T21:00:00+08:00'))
    await poll(lap)
    await until(lap.page, () => /Done · Sun 3 Jan/.test(document.querySelector('#lib [data-key="res:s2-1-1"] .r-st')?.textContent || ''))
    ok('F4 every session done in the Planner: "✓ Done · Sun 3 Jan 2027" by itself (auto done); Done count 1', /^✓ Done · Sun 3 Jan( 2027)?$/.test(await rowStatus(lap.page, 'res:s2-1-1')) && await lap.page.textContent('#sDone') === '1')
    allLogs.push(lap.log, phone.log)
  })

  // ------------------------------------------------------------------ one-tap jumps: Planner -> Knowledge
  await step('F5 open in knowledge', async () => {
    const h = await newHarness()
    const dev = await h.device({ ...PHONE(390), storage: signedIn(h), clock: BOOK_A_CLOCK })
    dev.dialogs = []
    dev.page.setDefaultTimeout(12000)
    await dev.page.goto(SITE + '#/item/' + encodeURIComponent('res:s2-1-1'))
    await until(dev.page, () => document.getElementById('dlgItem').open)
    ok('F5 the Planner\'s "Open in Knowledge" link (…/#/item/<key>) opens that item on the Roadmap page', /pandas documentation/.test(await dev.page.textContent('#dlgItem')))
    await shot(dev, 'p1-390-open-in-knowledge-dark')
    await dev.page.keyboard.press('Escape')
    await dev.page.goto(SITE + 'library.html#/item/' + encodeURIComponent('<img src=x onerror=alert(1)>'))
    await until(dev.page, () => /isn't in Knowledge/.test(document.getElementById('toast').textContent))
    ok('F5b a key that is not in Knowledge: looked up, never put in the page ("That item isn\'t in Knowledge"; no image made; 0 CSP)', await dev.page.evaluate(() => !document.querySelector('img') && !document.getElementById('dlgItem').open && window.__csp.length === 0))
    allLogs.push(dev.log)
  })

  // ------------------------------------------------------------------ undo on both devices, and the export
  await step('F6 undo and export', async () => {
    const h = await newHarness()
    const a = await h.device({ storage: signedIn(h) })
    await open(a, 'library.html')
    await until(a.page, () => document.getElementById('acctBtn').textContent === 'owner')
    await a.page.click('[data-star="s0-0-1"]')
    await pollNode(() => rowsIn(h).some((r) => r.key === 'res:s0-0-1' && r.data.star === true))
    const before = rowsIn(h).find((r) => r.key === 'res:s0-0-1').data
    await a.page.click('[data-done="s0-0-1"]')
    await until(a.page, () => document.getElementById('toastAct')?.textContent === 'Undo')
    await pollNode(() => rowsIn(h).some((r) => r.key === 'res:s0-0-1' && r.data.done === true))
    await shot(a, 'p1-1366-undo-dark')
    await a.page.click('#toastAct')
    await pollNode(() => { const r = rowsIn(h).find((x) => x.key === 'res:s0-0-1'); return r && !r.data.done })
    const after = rowsIn(h).find((r) => r.key === 'res:s0-0-1').data
    const strip = (d) => JSON.stringify(Object.fromEntries(Object.entries(d).filter(([k]) => k !== 'ft').sort()))
    ok('F6 Undo within 10 s restores the exact previous value in Knowledge (starred, not done)', strip(after) === strip(before), strip(after) + ' vs ' + strip(before))
    const b = await h.device({ ...PHONE(360), storage: signedIn(h) })
    await open(b, 'library.html')
    await until(b.page, () => document.querySelector('[data-star="s0-0-1"]')?.classList.contains('on'))
    ok('F6b …and on the other device (phone): starred, not done', await b.page.evaluate(() => !document.querySelector('[data-done="s0-0-1"]').classList.contains('on')))
    // the export: every item and plan, with the page's own counts
    const p = await h.P.adapter(OWNER)
    const api = (await import(pathToFileURL(path.join(BUILD, 'js/api.js')).href)).createApi({ base: 'https://lively-cloud-d5df.yapharden13.workers.dev', fetchFn: (u, i) => h.B.handle(new Request(u, { ...i, headers: { ...i.headers, Origin: ORIGIN } })) })
    const { PlanStore } = await import(pathToFileURL(path.join(BUILD, 'js/plans.js')).href)
    const { memoryAdapter } = await import(pathToFileURL(path.join(BUILD, 'js/store.js')).href)
    const tok = token(OWNER); h.B.valid.add(tok)
    const ps = await new PlanStore({ adapter: memoryAdapter(), api, planner: p, getToken: async () => tok, itemInfo: () => ({ title: 'Official Python tutorial', url: 'https://docs.python.org/3/tutorial/' }) }).open()
    await ps.planIt('res:s2-0-1', { mode: 'split', n: 3, hours: 1, window: 7, from: '2030-01-07', weekdays: true, start: '' })
    await a.page.reload(); await until(a.page, () => document.body.dataset.ready === '1')
    await until(a.page, () => document.getElementById('sPlan').textContent === '1')
    await a.page.click('#btnMore'); await until(a.page, () => document.getElementById('dlgMore').open)
    const [dl] = await Promise.all([a.page.waitForEvent('download'), a.page.click('#btnExport')])
    const file = await dl.path()
    const e = JSON.parse(fs.readFileSync(file, 'utf8'))
    const page = await a.page.evaluate(() => ({ done: document.getElementById('sDone').textContent, star: document.getElementById('sStar').textContent, plan: document.getElementById('sPlan').textContent, total: document.getElementById('sTotal').textContent }))
    ok('F6c the export holds every item and plan; its counts equal the page\'s (done, starred, in Planner, 132 resources)', e.app === 'Knowledge' && e.items.some((x) => x.key === 'res:s0-0-1') && e.plans.length === 1 && e.plans[0].stored.sessions.length === 3 && String(e.counts.done) === page.done && String(e.counts.starred) === page.star && String(e.counts.inPlanner) === page.plan && String(e.counts.resources) === page.total, JSON.stringify({ counts: e.counts, page }))
    allLogs.push(a.log, b.log)
  })

  // ------------------------------------------------------------------ offline plan -> online -> 4 tasks, never 8
  await step('F7 offline', async () => {
    const h = await newHarness()
    const dev = await h.device({ storage: signedIn(h), clock: BOOK_A_CLOCK })
    await open(dev, 'library.html')
    await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
    dev.workerMode = 'down'
    await planBookA(dev)
    await dev.page.click('#planAdd')
    await until(dev.page, () => /waiting to send to your Planner/.test(document.getElementById('toast').textContent))
    await until(dev.page, () => /Waiting to send to Planner/.test(document.querySelector('#lib [data-key="res:s2-1-1"] .r-st')?.textContent || ''))
    ok('F7 Plan it with Knowledge out of reach: "◷ Waiting to send to Planner", nothing in the Planner', (await kb(h)).length === 0 && /^◷ Waiting to send to Planner/.test(await rowStatus(dev.page, 'res:s2-1-1')))
    await shot(dev, 'p1-1366-waiting-dark')
    await dev.page.reload(); await until(dev.page, () => document.body.dataset.ready === '1'); await track(dev.page, 2)
    await until(dev.page, () => !document.getElementById('syncBanner').hidden)
    // the banner's words for Knowledge down with a plan waiting: the PM's E-3 (fix round, 2026-12-26)
    ok('F7b after a reload (still offline) it is still waiting, and the banner says why ("Knowledge can\'t be reached. 1 plan is waiting…")', /^◷ Waiting to send to Planner/.test(await rowStatus(dev.page, 'res:s2-1-1')) && await dev.page.textContent('#syncBannerText') === "Knowledge can't be reached. 1 plan is waiting to send to your Planner; it sends by itself when Knowledge is back.", await dev.page.textContent('#syncBannerText'))
    dev.workerMode = 'up'
    await dev.page.click('#syncRetry')
    await pollNode(async () => (await kb(h)).length >= 4)
    await until(dev.page, () => /Planned · 0 of 4/.test(document.querySelector('#lib [data-key="res:s2-1-1"] .r-st')?.textContent || '')).catch(async (e) => { console.log('DEBUG row', await rowStatus(dev.page, 'res:s2-1-1'), (await kb(h)).length, JSON.stringify(plansIn(h).map((p) => [p.state, p.rev])), dev.log.planner.slice(-6), dev.log.worker.slice(-6)); throw e })
    await dev.page.reload(); await until(dev.page, () => document.body.dataset.ready === '1').catch(async (e) => { console.log('DEBUG3', JSON.stringify(dev.log.pageErrors), JSON.stringify(dev.log.consoleErrors.slice(-5)), await dev.page.evaluate(() => document.getElementById('toast').textContent)); throw e }); await poll(dev)
    const second = await h.device({ ...PHONE(320), storage: signedIn(h), clock: BOOK_A_CLOCK })
    await open(second, 'library.html'); await track(second.page, 2)
    await until(second.page, () => /Planned · 0 of 4/.test(document.querySelector('#lib [data-key="res:s2-1-1"] .r-st')?.textContent || '')).catch(async (e) => { console.log('DEBUG2', await rowStatus(second.page, 'res:s2-1-1'), await second.page.textContent('#whereTxt'), second.log.planner.slice(-4), second.log.worker.slice(-4), second.log.pageErrors); throw e })
    const refs = new Set((await kb(h)).map((t) => t.source_ref))
    ok('F7c back online: sent once — exactly 4 tasks (4 distinct sourceRefs), after a reload and a second device too', (await kb(h)).length === 4 && refs.size === 4 && plansIn(h).length === 1)
    allLogs.push(dev.log, second.log)
  })

  // ------------------------------------------------------------------ book P: behind -> Catch up; Mark done -> Close them
  await step('F8 catch up', async () => {
    const h = await newHarness()
    const own = '22222222-2222-4333-8444-555555555555'
    await h.P.edit(OWNER, own, { title: 'Dentist', due: '2027-01-02', priority: 2 }, Date.now() - 5000)
    const planner = await h.device({ storage: signedIn(h), clock: BOOK_A_CLOCK })
    await open(planner, 'library.html')
    await until(planner.page, () => document.getElementById('acctBtn').textContent === 'owner')
    await planBookA(planner)
    await planner.page.click('#planAdd')
    await pollNode(async () => (await kb(h)).length === 4)
    const tasks = await kb(h)
    await h.P.edit(OWNER, tasks[0].id, { state: 'done' }, Date.now()); await h.P.edit(OWNER, tasks[1].id, { state: 'done' }, Date.now() + 1)
    // Fri 1 Jan 2027: part 3 (Thu 31 Dec) was missed
    const dev = await h.device({ ...PHONE(390), storage: signedIn(h), clock: '2027-01-01T10:12:00+08:00' })
    await open(dev, 'library.html'); await track(dev.page, 2)
    await until(dev.page, () => /1 session overdue/.test(document.querySelector('#lib [data-key="res:s2-1-1"] .r-st')?.textContent || ''))
    ok('F8 a missed session: "▲ 1 session overdue" (shape and words, not colour only)', await rowStatus(dev.page, 'res:s2-1-1') === '▲ 1 session overdue')
    await dev.page.click('#lib [data-key="res:s2-1-1"] .r-title')
    await until(dev.page, () => !!document.querySelector('[data-view="catchup"]'))
    const fl = await dev.page.evaluate(() => [...document.querySelectorAll('#dlgItem .tl-acts a')].map((a) => a.getAttribute('href')).filter((u) => /focus=1/.test(u)))
    ok('F8a the overdue session has Start focus: the Planner link with focus=1 for that task', fl.length === 1 && fl[0] === PLANNER_TASK_ID(tasks[2].id) + '?focus=1', JSON.stringify(fl))
    await dev.page.click('[data-view="catchup"]')
    await until(dev.page, () => !!document.getElementById('cuPreview'))
    await setField(dev.page, 'cuWin', '7')
    const pv = await dev.page.evaluate(() => [...document.querySelectorAll('#cuPreview .pv-d')].map((x) => x.textContent))
    ok('F8b Catch up shows the change first (any day, 7 days from Sat 2 Jan): part 3 Thu 31 Dec -> Sat 2 Jan, part 4 Sun 3 Jan -> Tue 5 Jan; nothing sent yet', JSON.stringify(pv) === JSON.stringify(['Thu 31 Dec 2026 → Sat 2 Jan', 'Sun 3 Jan → Tue 5 Jan']) && (await kb(h))[2].due === '2026-12-31', JSON.stringify(pv))
    ok('F8c the button names the exact change ("Move 2 sessions")', await dev.page.textContent('#cuGo') === 'Move 2 sessions')
    await shot(dev, 'p1-390-catchup-dark')
    await dev.page.click('#cuGo')
    await until(dev.page, () => /2 sessions moved in your Planner/.test(document.getElementById('toast').textContent))
    const after = await kb(h)
    ok('F8d after the tap the Planner shows Sat 2 Jan and Tue 5 Jan (20:00 kept); done parts and the Planner\'s own task untouched', after[2].due === '2027-01-02' && after[3].due === '2027-01-05' && String(after[3].time_block_start).slice(11, 16) === '20:00' && after[0].due === '2026-12-24' && (await h.P.tasks(OWNER, `id = '${own}'`))[0].due === '2027-01-02')
    await until(dev.page, () => /Partial · 2 of 4/.test(document.querySelector('#lib [data-key="res:s2-1-1"] .r-st')?.textContent || ''))
    // Mark done with 2 sessions still open -> Close them (the sheet is still open, back on the item)
    await until(dev.page, () => !!document.querySelector('.kfoot [data-act="markdone"]'))
    await dev.page.click('.kfoot [data-act="markdone"]')
    await until(dev.page, () => !!document.querySelector('[data-act="closeopen"]'))
    ok('F8e Mark done: done at once (manual wins); asks about the 2 open sessions with Close them / Remove them / Keep them', /2 sessions are still open in your Planner/.test(await dev.page.textContent('#dlgItem')) && await dev.page.textContent('#sDone') === '1')
    await dev.page.click('[data-act="closeopen"]')
    await pollNode(async () => (await kb(h)).every((t) => t.state === 'done'))
    ok('F8f Close them: the open sessions are marked done in the Planner (only Knowledge\'s own tasks)', (await h.P.tasks(OWNER, `id = '${own}'`))[0].state === 'open')
    allLogs.push(planner.log, dev.log)
  })

  // ------------------------------------------------------------------ QA should-fixes from P0
  await step('F9 notes and refusals', async () => {
    const h = await newHarness()
    const dev = await h.device({ storage: signedIn(h) })
    await open(dev, 'library.html')
    await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
    await dev.page.click('#lib [data-key="res:s0-0-0"] .r-title')
    await until(dev.page, () => !!document.getElementById('noteIn'))
    await dev.page.fill('#noteIn', 'a'.repeat(20050))
    await dev.page.click('[data-act="savenote"]')
    await until(dev.page, () => /cut to 20,000 characters/.test(document.getElementById('toast').textContent))
    await pollNode(() => rowsIn(h).some((r) => r.key === 'res:s0-0-0' && r.data.note?.length === 20000))
    ok('F9 a note over 20,000 characters is cut on Save, and the toast says so ("cut to 20,000 characters"); the toast shows above the open sheet', await dev.page.evaluate(() => document.getElementById('toast').parentElement.id === 'dlgItem'))
    await dev.page.keyboard.press('Escape')
    await until(dev.page, () => !document.getElementById('dlgItem').open)
    await dev.page.click('#lib [data-key="res:s0-0-1"] .r-title')
    await until(dev.page, () => document.getElementById('dlgItem').open && !!document.getElementById('noteIn'))
    await dev.page.fill('#noteIn', '学'.repeat(12000)) // 36,000 bytes: more than Knowledge keeps in one row
    await dev.page.click('[data-act="savenote"]')
    await until(dev.page, () => !document.getElementById('syncBanner').hidden && /too long/.test(document.getElementById('syncBannerText').textContent))
    const b = await dev.page.textContent('#syncBannerText')
    ok('F9b an over-long note refused by Knowledge: the banner says so in plain words (no byte counts), and it stays on this device', b === 'A change was too long for Knowledge to keep (a very long note). It stays on this device; make the note shorter and it will sync.' && !/\d{4,}|bytes/.test(b), b)
    await shot(dev, 'p1-1366-long-note-banner-dark')
    allLogs.push(dev.log)
  })

  // ------------------------------------------------------------------ the Code Reviewer's P1 findings: M1 (note), N6, M2 (Re-plan), N10
  await step('F13 unsaved note', async () => {
    for (const [engine, opts] of [['chromium', {}], ['webkit', PHONE(390)]]) {
      const h = await newHarness({ browserName: engine })
      const dev = await h.device({ ...opts, storage: signedIn(h), clock: BOOK_A_CLOCK })
      await open(dev, 'library.html')
      await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
      await planBookA(dev)
      await dev.page.click('#planAdd')
      await pollNode(async () => (await kb(h)).length === 4)
      await until(dev.page, () => /Planned · 0 of 4/.test(document.querySelector('#lib [data-key="res:s2-1-1"] .r-st')?.textContent || ''))
      await dev.page.click('#lib [data-key="res:s2-1-1"] .r-title')
      await until(dev.page, () => document.getElementById('dlgItem').open && !!document.getElementById('noteIn'))
      const typed = 'Stopped at chapter 3: groupby. Next: merge.'
      await dev.page.fill('#noteIn', typed)
      await dev.page.click('#itemTitle') // focus leaves the box, as when the owner looks at something else
      await dev.page.evaluate(() => { document.getElementById('noteIn').__kept = 1; document.querySelector('#lib .row.item').__kept = 1 })
      // (a) the 45 s Planner read with nothing new: nothing is drawn again (the "as of" time still moves on)
      const asOf0 = await dev.page.evaluate(() => document.querySelector('#dlgItem [data-asof-live]')?.textContent ?? 'none')
      await dev.page.clock.fastForward('01:00')
      // done when the read has been handled: the "as of" time moved on, or the box was drawn again (the old fault)
      await until(dev.page, (a) => { const t = document.querySelector('#dlgItem [data-asof-live]')?.textContent; const box = document.getElementById('noteIn'); return !box || box.__kept !== 1 || (!!t && t !== a) }, asOf0)
      const a = await dev.page.evaluate(() => ({ v: document.getElementById('noteIn').value, box: document.getElementById('noteIn').__kept === 1, list: document.querySelector('#lib .row.item').__kept === 1 }))
      ok(`F13 ${engine}: a 45 s Planner read with nothing new keeps a typed, unsaved note (the sheet and the list are not drawn again; "as of" moves on)`, a.v === typed && a.box && a.list, JSON.stringify(a))
      // (b) a real change in the Planner draws the sheet again: the draft comes back, marked "Not saved yet"
      const tasks = await kb(h)
      await h.P.edit(OWNER, tasks[0].id, { state: 'done' }, Date.now())
      await dev.page.clock.fastForward('01:00')
      await until(dev.page, () => /1 of 4/.test(document.getElementById('dlgItem').textContent))
      const b = await dev.page.evaluate(() => ({ v: document.getElementById('noteIn').value, st: document.getElementById('noteState')?.textContent }))
      ok(`F13b ${engine}: a session ticked in the Planner redraws the sheet ("1 of 4"), and the unsaved note is still there, marked "Not saved yet"`, b.v === typed && /^Not saved yet/.test(b.st || ''), JSON.stringify(b))
      // (c) a tap in the same sheet (Star), then close and open again
      await dev.page.click('#dlgItem [data-act="star"]')
      await until(dev.page, () => document.querySelector('#dlgItem [data-act="star"]')?.getAttribute('aria-pressed') === 'true')
      const c1 = await dev.page.inputValue('#noteIn')
      await dev.page.keyboard.press('Escape'); await until(dev.page, () => !document.getElementById('dlgItem').open)
      await dev.page.click('#lib [data-key="res:s2-1-1"] .r-title'); await until(dev.page, () => document.getElementById('dlgItem').open && !!document.getElementById('noteIn'))
      const c2 = await dev.page.inputValue('#noteIn')
      ok(`F13c ${engine}: Star in the same sheet, then closing and opening it again: the unsaved note is kept`, c1 === typed && c2 === typed, JSON.stringify([c1, c2]))
      await dev.page.click('#dlgItem [data-act="savenote"]')
      await pollNode(() => rowsIn(h).some((r) => r.key === 'res:s2-1-1' && r.data.note === typed))
      await until(dev.page, () => !/^Not saved yet/.test(document.getElementById('noteState')?.textContent || 'x'))
      ok(`F13d ${engine}: Save note keeps it in Knowledge and "Not saved yet" goes`, true)
      // (d) N6: Mark done -> Undo: Close them / Remove them go away (the item is not done any more)
      await until(dev.page, () => !!document.querySelector('#dlgItem .sheet-foot [data-act="markdone"]'))
      await dev.page.click('#dlgItem .sheet-foot [data-act="markdone"]')
      await until(dev.page, () => !!document.querySelector('[data-act="closeopen"]') && document.getElementById('toastAct')?.textContent === 'Undo')
      await dev.page.click('#toastAct')
      await until(dev.page, () => !document.querySelector('[data-act="closeopen"]') && !document.querySelector('[data-act="removeopen"]'))
      ok(`F13e ${engine}: Mark done, then Undo: "Close them / Remove them" are gone and the item is back as it was (open sessions untouched)`, (await kb(h)).filter((t) => t.state === 'open').length === 3 && await dev.page.evaluate(() => !!document.querySelector('#dlgItem [data-view="replan"]')))
      allLogs.push(dev.log)
    }
  })

  await step('F14 re-plan waits for the Planner', async () => {
    const h = await newHarness()
    const dev = await h.device({ storage: signedIn(h), clock: BOOK_A_CLOCK })
    await open(dev, 'library.html')
    await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
    await planBookA(dev)
    await dev.page.click('#planAdd')
    await pollNode(async () => (await kb(h)).length === 4)
    await until(dev.page, () => /Planned · 0 of 4/.test(document.querySelector('#lib [data-key="res:s2-1-1"] .r-st')?.textContent || ''))
    await dev.page.click('#lib [data-key="res:s2-1-1"] .r-title')
    await until(dev.page, () => !!document.querySelector('#dlgItem [data-view="replan"]'))
    await dev.page.click('#dlgItem [data-view="replan"]')
    await until(dev.page, () => !!document.getElementById('rpGo'))
    await dev.page.click('[data-rstep="1"]') // 5 open sessions: adds part 5
    await until(dev.page, () => /add 1/.test(document.getElementById('rpGo').textContent))
    dev.plannerPush = 'down' // the Planner answers reads, but the send fails
    await dev.page.click('#rpGo')
    await until(dev.page, () => /Re-plan saved: waiting to send/.test(document.getElementById('toast').textContent))
    await until(dev.page, () => /waiting to send to your Planner/.test(document.getElementById('dlgItem').textContent))
    const stored = plansIn(h)[0]
    ok('F14 Re-plan while the Planner can\'t take it: "Re-plan saved: waiting to send"; stored in Knowledge (5 parts); the sheet says the change is waiting', JSON.parse(stored.sessions).length === 5 && stored.state === 'sending' && (await kb(h)).length === 4)
    await shot(dev, 'p1-1366-replan-waiting-dark')
    dev.plannerPush = 'up'
    await poll(dev)
    await pollNode(async () => (await kb(h)).length === 5)
    await until(dev.page, () => /0 of 5/.test(document.getElementById('dlgItem').textContent) && !/waiting to send to your Planner/.test(document.getElementById('dlgItem').textContent))
    await pollNode(() => plansIn(h)[0].state !== 'sending') // Knowledge hears "planned" right after the Planner
    const k = await kb(h)
    ok('F14b the Planner back: the next 45 s read sends it by itself — 5 tasks ("· part 5"), "0 of 5", nothing waiting, nothing shown as removed', k.length === 5 && k[4].title === 'Study: pandas documentation · part 5' && plansIn(h)[0].state !== 'sending' && !/removed in (the )?Planner/i.test(await dev.page.textContent('#dlgItem')))
    allLogs.push(dev.log)
  })

  await step('F15 open in knowledge on a new device', async () => {
    const h = await newHarness()
    const { Store, memoryAdapter } = await import(pathToFileURL(path.join(BUILD, 'js/store.js')).href)
    const api = (await import(pathToFileURL(path.join(BUILD, 'js/api.js')).href)).createApi({ base: 'https://lively-cloud-d5df.yapharden13.workers.dev', fetchFn: (u, i) => h.B.handle(new Request(u, { ...i, headers: { ...i.headers, Origin: ORIGIN } })) })
    const tok = token(OWNER); h.B.valid.add(tok)
    const other = await new Store({ adapter: memoryAdapter(), api }).open() // another device added its own resource
    await other.edit('own:u1700000000000', (d) => Object.assign(d, { title: 'My pandas cheat sheet', url: 'https://example.org/pandas', skill: 'Python', level: 0, type: 'doc' }))
    await other.sync(async () => tok)
    await pollNode(() => rowsIn(h).some((r) => r.key === 'own:u1700000000000'))
    const dev = await h.device({ ...PHONE(360), storage: signedIn(h), clock: BOOK_A_CLOCK }) // a device that has never synced
    dev.page.setDefaultTimeout(12000)
    await dev.page.goto(SITE + 'library.html#/item/' + encodeURIComponent('own:u1700000000000'))
    await until(dev.page, () => document.getElementById('dlgItem').open && /My pandas cheat sheet/.test(document.getElementById('dlgItem').textContent))
    ok('F15 the Planner\'s "Open in Knowledge" for one of the owner\'s own items, on a device that has never synced: opens it after the first sync (no "isn\'t in Knowledge")', !/isn't in Knowledge/.test(await dev.page.textContent('#toast').catch(() => '')))
    allLogs.push(dev.log)
  })

  // ------------------------------------------------------------------ touch targets, text size, motion, sizes
  await step('F10 a11y', async () => {
    for (const engine of ['chromium', 'webkit']) {
      const h = await newHarness({ browserName: engine })
      for (const w of [320, 360, 390]) {
        const dev = await h.device({ ...PHONE(w), storage: signedIn(h), clock: BOOK_A_CLOCK, reducedMotion: 'reduce' })
        await open(dev, 'library.html')
        await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
        dev.workerMode = 'down'
        await dev.page.click('[data-star="s0-0-0"]')
        await until(dev.page, () => !document.getElementById('syncBanner').hidden)
        const measure = () => dev.page.evaluate(() => {
          const out = []
          for (const el of document.querySelectorAll('button, a[href], select, input, textarea, summary')) {
            const r = el.getBoundingClientRect()
            if (!r.width || !r.height || r.right <= 0 || el.closest('[hidden]') || getComputedStyle(el).visibility === 'hidden') continue
            if (el.closest('dialog') && !el.closest('dialog').open) continue
            if (el.matches('input[type=file]')) continue
            const a = getComputedStyle(el, '::after')
            const ext = a.content !== 'none' && a.position === 'absolute' ? Math.max(0, -parseFloat(a.top) || 0) + Math.max(0, -parseFloat(a.bottom) || 0) : 0
            const h = r.height + ext
            if (h < 44 || r.width < 24) out.push((el.id || el.className || el.tagName) + ' ' + Math.round(r.width) + 'x' + Math.round(h))
          }
          return out
        })
        const small = []
        small.push(...await measure())
        await dev.page.click('#acctBtn'); await until(dev.page, () => document.getElementById('dlgAcct').open)
        small.push(...await measure()); await dev.page.click('#acctClose')
        await dev.page.click('[data-plan="res:s0-0-0"]'); await until(dev.page, () => !!document.getElementById('planAdd'))
        await dev.page.click('[data-mode="split"]'); await until(dev.page, () => !!document.getElementById('pN'))
        small.push(...await measure())
        const fonts = await dev.page.evaluate(() => { const bad = []; const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n; while ((n = walk.nextNode())) { const el = n.parentElement; if (!n.textContent.trim() || !el || !el.getClientRects().length) continue; const fs = parseFloat(getComputedStyle(el).fontSize); if (fs < 12) bad.push(el.tagName + '.' + el.className + ' ' + fs) } return bad })
        const motion = await dev.page.evaluate(() => [...document.querySelectorAll('.ring, .live, dialog.sheet[open]')].map((e) => getComputedStyle(e).animationName).filter((x) => x !== 'none').length)
        const sw = await dev.page.evaluate(() => document.scrollingElement.scrollWidth - innerWidth)
        ok(`F10 ${engine} ${w}px: every control (account, Try again, Sync now, Sign out, rows, the Plan it sheet) is 44 px or more to touch`, small.length === 0, JSON.stringify([...new Set(small)].slice(0, 8)))
        ok(`F10b ${engine} ${w}px: no text under 12 px; no motion with reduced motion; no sideways scroll (sheet open)`, fonts.length === 0 && motion === 0 && sw <= 0, JSON.stringify({ fonts: fonts.slice(0, 4), motion, sw }))
        if (w === 390) await shot(dev, `p1-${engine}-390-plan-split`)
        allLogs.push(dev.log)
      }
    }
  })

  await step('F11 sizes and themes', async () => {
    for (const engine of ['chromium', 'webkit']) {
      const h = await newHarness({ browserName: engine })
      for (const [w, theme] of [[1366, 'dark'], [1366, 'light'], [390, 'dark'], [390, 'light'], [360, 'light'], [320, 'dark']]) {
        const opts = w === 1366 ? {} : PHONE(w)
        for (const pageName of ['index.html', 'library.html']) {
          const dev = await h.device({ ...opts, storage: seedStorage({ [SESSION_KEY]: fakeSession('owner', h.B), 'kms2:theme': theme }), clock: BOOK_A_CLOCK, reducedMotion: 'reduce' })
          await open(dev, pageName)
          await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
          const m = await dev.page.evaluate(() => ({ theme: document.documentElement.dataset.theme, sw: document.scrollingElement.scrollWidth, w: innerWidth, csp: window.__csp }))
          await shot(dev, `p1-${engine}-${w}-${pageName.replace('.html', '')}-${theme}`)
          ok(`F11 ${engine} ${w}px ${theme} ${pageName}: the theme applies, 0 page errors, 0 CSP violations, no sideways scroll`, m.theme === theme && dev.log.pageErrors.length === 0 && m.csp.length === 0 && m.sw <= m.w, JSON.stringify({ e: dev.log.pageErrors, m }))
          allLogs.push(dev.log)
        }
      }
    }
  })

  // ------------------------------------------------------------------ FX the P1 fix round (QA M-1, M-2, S-1, S-2, S-3, T-1..T-3; PM W-1, W-2)
  const toastBox = (page) => page.evaluate(() => {
    const t = document.getElementById('toast'); const r = t.getBoundingClientRect(); const a = document.getElementById('toastAct'); const ar = a?.getBoundingClientRect()
    const host = t.parentElement; const hit = ar && document.elementFromPoint(ar.left + ar.width / 2, ar.top + ar.height / 2)
    return { w: Math.round(r.width), h: Math.round(r.height), hidden: t.hidden, host: host.tagName === 'DIALOG' ? (host.open ? 'open dialog' : 'CLOSED dialog') : host.tagName, act: a?.textContent || null, tap: !!hit && (hit === a || a.contains(hit)), text: t.querySelector('.t-main')?.textContent || '' }
  })
  await step('FX1 M-1 the Undo toast after Edit and Add resource', async () => {
    for (const engine of ['chromium', 'webkit']) {
      for (const w of [1366, 390]) {
        const h = await newHarness({ browserName: engine })
        const dev = await h.device({ ...(w === 1366 ? {} : PHONE(w)), storage: signedIn(h), clock: BOOK_A_CLOCK })
        await open(dev, 'library.html')
        await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
        // Add resource
        await dev.page.click('#btnAdd'); await until(dev.page, () => document.getElementById('dlgEdit').open)
        await dev.page.fill('#eTitle', 'My pandas cheat sheet'); await dev.page.fill('#eSkill', 'Python')
        await dev.page.click('#editSave')
        await until(dev.page, () => !document.getElementById('dlgEdit').open && /Added to/.test(document.getElementById('toast').textContent))
        const a = await toastBox(dev.page)
        ok(`FX1 ${engine} ${w}: after Add resource the "Added to …" toast is on screen with a tappable Undo (M-1)`, !a.hidden && a.w > 0 && a.h > 0 && a.host !== 'CLOSED dialog' && a.act === 'Undo' && a.tap, JSON.stringify(a))
        const own = () => rowsIn(h).filter((r) => r.key.startsWith('own:') && !r.deleted).length
        await dev.page.click('#toastAct')
        await until(dev.page, () => /Undone: back as it was/.test(document.getElementById('toast').textContent))
        await until(dev.page, () => !document.querySelector('#lib .row.item [data-key^="own:"], #lib [data-key^="own:"]'))
        // Edit a resource from its sheet
        await track(dev.page, 2)
        await dev.page.click('#lib [data-key="res:s2-1-1"] .r-title'); await until(dev.page, () => document.getElementById('dlgItem').open)
        await dev.page.click('#dlgItem [data-act="edit"]'); await until(dev.page, () => document.getElementById('dlgEdit').open)
        const before = await dev.page.inputValue('#eTitle')
        await dev.page.fill('#eTitle', before + ' (my edit)')
        await dev.page.click('#editSave')
        await until(dev.page, () => !document.getElementById('dlgEdit').open && /Updated/.test(document.getElementById('toast').textContent))
        const e = await toastBox(dev.page)
        ok(`FX1b ${engine} ${w}: after Edit the "Updated" toast is on screen with a tappable Undo (M-1)`, !e.hidden && e.w > 0 && e.h > 0 && e.host !== 'CLOSED dialog' && e.act === 'Undo' && e.tap, JSON.stringify(e))
        await dev.page.click('#toastAct')
        await until(dev.page, () => /Undone: back as it was/.test(document.getElementById('toast').textContent))
        const title = await dev.page.evaluate(() => document.querySelector('#lib [data-key="res:s2-1-1"] .r-title')?.textContent || '')
        ok(`FX1c ${engine} ${w}: Undo puts the exact title back ("${before}")`, title === before && own() === 0, JSON.stringify({ title, before }))
        allLogs.push(dev.log)
      }
    }
  })

  await step('FX2 M-2 a Planner tick shows within 60 s, also right after another Planner read', async () => {
    const h = await newHarness()
    const dev = await h.device({ storage: signedIn(h), clock: BOOK_A_CLOCK })
    // every Planner read-back the page makes, at its own (page) time
    await dev.page.addInitScript(() => { window.__reads = []; const f = window.fetch; window.fetch = function (u) { const s = String((u && u.url) || u); if (/\/rest\/v1\/tasks\?/.test(s) && /source=eq\.kb/.test(s)) window.__reads.push(Date.now()); return f.apply(this, arguments) } })
    await open(dev, 'library.html')
    await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner' && window.__reads.length >= 1)
    const reads = () => dev.page.evaluate(() => window.__reads.slice())
    const nextRead = async (from, maxSec) => { for (let i = 0; i < maxSec; i++) { const r = (await reads()).filter((t) => t > from); if (r.length) return r[0]; await dev.page.clock.runFor(1000) } return null }
    const r0 = (await reads()).at(-1)
    const p = await nextRead(r0, 70)                                  // the regular read
    await dev.page.clock.runFor(10_500)
    await dev.page.evaluate(() => window.dispatchEvent(new Event('focus'))) // coming back to the page: a read now
    await until(dev.page, (t) => window.__reads.some((x) => x > t), p)
    const f = (await reads()).filter((t) => t > p).at(-1)
    const n = await nextRead(f, 100)
    const gap = n == null ? null : Math.round((n - f) / 1000)
    ok('FX2 after a read on focus, the next Planner read comes within 60 s (QA measured up to 89 s before: the 45 s poll skipped its turn)', gap != null && gap <= 60, JSON.stringify({ regular: p && Math.round((p - r0) / 1000), focusThenNext: gap }))
    allLogs.push(dev.log)
  })

  const bannerText = (page) => page.evaluate(() => { const b = document.getElementById('syncBanner'); return b && !b.hidden ? document.getElementById('syncBannerText').textContent : null })
  const planOneDay = async (dev, trackId, key) => {
    await track(dev.page, trackId)
    await dev.page.click(`[data-plan="${key}"]`); await until(dev.page, () => !!document.getElementById('planAdd'))
    await dev.page.click('#planAdd')
    await until(dev.page, () => /Saved on this device|added to your Planner/.test(document.getElementById('toast').textContent))
  }
  await step('FX3 S-1 the banner names the side that is down', async () => {
    const KMS1 = "Knowledge can't be reached. 1 plan is waiting to send to your Planner; it sends by itself when Knowledge is back."
    const KMS2 = "Knowledge can't be reached. 2 plans are waiting to send to your Planner; they send by themselves when Knowledge is back."
    const PL1 = "The Planner can't be reached. 1 plan is waiting to send to your Planner; it sends by itself when the Planner answers."
    for (const mode of ['down', '503']) {
      const h = await newHarness()
      const dev = await h.device({ storage: signedIn(h), clock: BOOK_A_CLOCK })
      await open(dev, 'library.html')
      await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
      dev.workerMode = mode
      await planBookA(dev); await dev.page.click('#planAdd')
      await until(dev.page, () => /Saved on this device/.test(document.getElementById('toast').textContent))
      await until(dev.page, () => !document.getElementById('syncBanner').hidden)
      const b1 = await bannerText(dev.page)
      await poll(dev) // the 45 s read asks only the Planner (which answers): it can't tell Knowledge is back
      await until(dev.page, () => !document.getElementById('syncBanner').hidden)
      const b1b = await bannerText(dev.page)
      // a full sync with Knowledge down (Try again): Knowledge's own banner must still name the waiting plan
      await dev.page.click('#syncRetry')
      await until(dev.page, () => document.getElementById('whereTxt').textContent !== 'Syncing…' && !document.getElementById('syncBanner').hidden)
      const b1c = await bannerText(dev.page)
      ok(`FX3c Knowledge ${mode}, after Try again (a full sync): the banner still says "Knowledge can't be reached" with the waiting plan`, b1c === KMS1, JSON.stringify(b1c))
      await planOneDay(dev, 0, 'res:s0-0-0')
      await until(dev.page, (t) => document.getElementById('syncBannerText').textContent === t, KMS2)
      const b2 = await bannerText(dev.page)
      ok(`FX3 Knowledge ${mode}: the banner says "Knowledge can't be reached" in the PM's words (1 plan; still after a Planner read; 2 plans)`, b1 === KMS1 && b1b === KMS1 && b2 === KMS2, JSON.stringify([b1, b1b, b2]))
      allLogs.push(dev.log)
    }
    const h = await newHarness()
    const dev = await h.device({ storage: signedIn(h), clock: BOOK_A_CLOCK })
    await open(dev, 'library.html')
    await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
    dev.plannerPush = 'down' // the Planner answers reads, but the send fails
    await planBookA(dev); await dev.page.click('#planAdd')
    await until(dev.page, () => /Saved on this device/.test(document.getElementById('toast').textContent))
    await until(dev.page, () => !document.getElementById('syncBanner').hidden)
    const b = await bannerText(dev.page)
    ok('FX3b the Planner down: the banner says "The Planner can\'t be reached" in the PM\'s words', b === PL1, JSON.stringify(b))
    allLogs.push(dev.log)
  })

  await step('FX4 S-2 the device that loses a same-moment Plan it is told so', async () => {
    let wrong = 0; const seen = []
    for (let round = 1; round <= 3; round++) {
      const h = await newHarness()
      const a = await h.device({ storage: signedIn(h), clock: BOOK_A_CLOCK })
      const b = await h.device({ ...PHONE(390), storage: signedIn(h), clock: BOOK_A_CLOCK })
      for (const d of [a, b]) { await open(d, 'library.html'); await until(d.page, () => document.getElementById('acctBtn').textContent === 'owner') }
      await planBookA(a); await planBookA(b, { n: 2 })
      await Promise.all([a.page.click('#planAdd'), b.page.click('#planAdd')])
      await until(a.page, () => document.getElementById('toast').textContent.length > 0)
      await until(b.page, () => document.getElementById('toast').textContent.length > 0)
      await pollNode(async () => (await kb(h)).length >= 2)
      const n = (await kb(h)).length
      const loser = n === 4 ? b : a
      await until(loser.page, () => /Already planned on another device/.test(document.getElementById('toast').textContent))
      const t = await toastBox(loser.page); const sub = await loser.page.evaluate(() => document.querySelector('#toast .meta')?.textContent || '')
      const winnerText = await (n === 4 ? a : b).page.evaluate(() => document.getElementById('toast').textContent)
      seen.push({ n, loser: t.text, sub, winner: winnerText.slice(0, 40) })
      if (t.text !== 'Already planned on another device: Knowledge kept that plan' || sub !== 'pandas documentation' || t.hidden || !t.w || !new RegExp(`^${n} sessions added`).test(winnerText)) wrong++
      allLogs.push(a.log, b.log)
    }
    ok('FX4 two devices, same item, same moment (3 rounds): the loser shows "Already planned on another device: Knowledge kept that plan" with the title, never "N sessions added"; the winner its own count', wrong === 0, JSON.stringify(seen))
  })

  await step('FX5 S-3 44 px to touch: Roadmap track names on phones; track rows and rail links on a touch laptop', async () => {
    for (const engine of ['chromium', 'webkit']) {
      const h = await newHarness({ browserName: engine })
      for (const w of [390, 360, 320]) {
        const dev = await h.device({ ...PHONE(w), storage: signedIn(h), clock: BOOK_A_CLOCK })
        await open(dev, 'index.html')
        const small = await dev.page.evaluate(() => [...document.querySelectorAll('a.ln-t')].filter((a) => a.getClientRects().length).map((a) => Math.round(a.getBoundingClientRect().height)).filter((x) => x < 44))
        const n = await dev.page.evaluate(() => document.querySelectorAll('a.ln-t').length)
        ok(`FX5 ${engine} ${w}px: every Roadmap track name (a.ln-t) is 44 px tall or more`, n > 0 && small.length === 0, JSON.stringify({ n, small: small.slice(0, 5) }))
        allLogs.push(dev.log)
      }
      const tab = await h.device({ viewport: { width: 1366, height: 1024 }, isMobile: true, hasTouch: true, storage: signedIn(h), clock: BOOK_A_CLOCK })
      await open(tab, 'library.html')
      const m = await tab.page.evaluate(() => ({ coarse: matchMedia('(pointer: coarse)').matches, trow: [...document.querySelectorAll('.trow')].filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect().height)), rail: [...document.querySelectorAll('.rail a')].filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect().height)) }))
      ok(`FX5b ${engine} 1366 touch (iPad landscape): the track rows and the rail links are 44 px or more`, m.coarse && m.trow.length > 0 && m.rail.length > 0 && m.trow.concat(m.rail).every((x) => x >= 44), JSON.stringify({ coarse: m.coarse, trow: [...new Set(m.trow)], rail: [...new Set(m.rail)] }))
      allLogs.push(tab.log)
    }
  })

  await step('FX6 W-1 W-2 "Your plan" and a one-session plan', async () => {
    const h = await newHarness()
    const dev = await h.device({ storage: signedIn(h), clock: BOOK_A_CLOCK })
    await open(dev, 'library.html')
    await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
    await track(dev.page, 0)
    await dev.page.click('[data-plan="res:s0-0-0"]'); await until(dev.page, () => !!document.getElementById('planAdd'))
    await setField(dev.page, 'pDate', '2026-12-23') // A date: today, one session
    await dev.page.click('#planAdd')
    await until(dev.page, () => /1 session added to your Planner/.test(document.getElementById('toast').textContent))
    await open(dev, 'index.html')
    await until(dev.page, () => !document.getElementById('homeLite').hidden && /Your plan/.test(document.getElementById('homeLite').textContent))
    const r = await dev.page.evaluate(() => { const b = document.getElementById('homeLite'); return { h2: b.querySelector('h2')?.textContent, row: [...b.querySelectorAll('.hl-row .r-sub')].map((x) => x.textContent).join(' | ') } })
    ok('FX6 W-1 the heading is just "Your plan" (no "from your Planner" label; the source line stays)', r.h2 === 'Your plan', JSON.stringify(r))
    ok('FX6b W-2 a one-session plan never says "part 1 of 1" ("◷ Today")', /◷ Today/.test(r.row) && !/part 1 of 1/.test(r.row), JSON.stringify(r))
    allLogs.push(dev.log)
  })

  await step('FX7 T-1 T-3 typing in the note box while the Planner read lands', async () => {
    for (const [engine, opts] of [['chromium', {}], ['webkit', PHONE(390)]]) {
      const h = await newHarness({ browserName: engine })
      const dev = await h.device({ ...opts, storage: signedIn(h), clock: BOOK_A_CLOCK })
      await open(dev, 'library.html')
      await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
      await planBookA(dev); await dev.page.click('#planAdd')
      await until(dev.page, () => /4 sessions added/.test(document.getElementById('toast').textContent))
      await dev.page.click('#lib [data-key="res:s2-1-1"] .r-title'); await until(dev.page, () => document.getElementById('dlgItem').open && !!document.getElementById('noteIn'))
      await dev.page.click('#noteIn'); await dev.page.keyboard.type('groupby notes')
      await dev.page.evaluate(() => { const n = document.getElementById('noteIn'); n.setSelectionRange(7, 7); window.__noteBox = n }) // the cursor after "groupby"
      const tasks = await kb(h)
      await h.P.edit(OWNER, tasks[0].id, { state: 'done' }, Date.now())
      await poll(dev)
      await until(dev.page, () => /Partial · 1 of 4/.test(document.querySelector('#lib [data-key="res:s2-1-1"] .r-st')?.textContent || ''))
      await until(dev.page, () => /1 of 4/.test(document.getElementById('dlgItem').textContent))
      const t = await dev.page.evaluate(() => { const n = document.getElementById('noteIn'); return { focus: document.activeElement === n, value: n.value, s: n.selectionStart, e: n.selectionEnd } })
      ok(`FX7 ${engine}: while typing, the open sheet takes the Planner's tick (1 of 4) and the note keeps its text, focus and cursor (T-1, T-3)`, t.focus && t.value === 'groupby notes' && t.s === 7 && t.e === 7, JSON.stringify(t))
      const same = await dev.page.evaluate(() => ({ same: document.getElementById('noteIn') === window.__noteBox, inPage: document.contains(window.__noteBox), boxes: document.querySelectorAll('#dlgItem #noteIn').length }))
      ok(`FX7d ${engine}: the note box is the same element after the redraw (never taken out of the page), so a phone keyboard stays open and its undo history stays (CR should-fix 2)`, same.same && same.inPage && same.boxes === 1, JSON.stringify(same))
      await dev.page.keyboard.type('!')
      const v = await dev.page.inputValue('#noteIn')
      ok(`FX7b ${engine}: the next key goes where the cursor was ("groupby! notes")`, v === 'groupby! notes', v)
      // T-2: Save note with Knowledge down: the note stays (saved on this device), never lost
      dev.workerMode = 'down'
      await dev.page.click('#dlgItem [data-act="savenote"]')
      await until(dev.page, () => /Note saved/.test(document.getElementById('toast').textContent))
      const after = await dev.page.evaluate(() => document.getElementById('noteIn')?.value)
      ok(`FX7c ${engine}: Save note with Knowledge down keeps the note in the box (T-2)`, after === 'groupby! notes', after)
      allLogs.push(dev.log)
    }
  })

  await step('FX8 CR-a a mouse click on Add right after a stale date-field redraw', async () => {
    // the Code Reviewer's sequence a (QA's recheck-cr.mjs CR-a): the "from" date field has focus, a Planner read lands and
    // marks the sheet stale; a MOUSE press on "Add to Planner" moves focus on mousedown, and the catch-up redraw must not
    // replace the button before mouseup (it did: Chromium 2 of 3, WebKit 3 of 3)
    for (const engine of ['chromium', 'webkit']) {
      for (const delay of [100, 0]) {
        const h = await newHarness({ browserName: engine })
        const dev = await h.device({ storage: signedIn(h), clock: BOOK_A_CLOCK }) // a laptop with a mouse (no touch)
        await open(dev, 'library.html')
        await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
        await track(dev.page, 2)
        // a one-session plan first, so a change in the Planner can arrive while the next sheet is open
        await dev.page.click('[data-plan="res:s2-1-2"]'); await until(dev.page, () => !!document.getElementById('planAdd'))
        await dev.page.click('#planAdd'); await pollNode(async () => (await kb(h)).length === 1)
        await until(dev.page, () => /Planned · 0 of 1/.test(document.querySelector('#lib [data-key="res:s2-1-2"] .r-st')?.textContent || ''))
        await planBookA(dev)
        await dev.page.click('#pFrom')
        const one = (await kb(h))[0]
        await h.P.edit(OWNER, one.id, { state: 'done' }, Date.now())
        await poll(dev)
        await until(dev.page, () => /Done/.test(document.querySelector('#lib [data-key="res:s2-1-2"] .r-st')?.textContent || ''))
        const focus = await dev.page.evaluate(() => document.activeElement?.id)
        await dev.page.click('#planAdd', { delay })
        let n = 0; let total = 0
        await pollNode(async () => { const t = await kb(h); total = t.length; n = t.filter((x) => String(x.source_ref).startsWith('res:s2-1-1#')).length; return n === 4 }, 8000).catch(() => {})
        if (n === 4) await until(dev.page, () => /4 sessions added/.test(document.getElementById('toast').textContent), null, 8000).catch(() => {})
        const toast = await dev.page.evaluate(() => document.getElementById('toast').textContent)
        ok(`FX8 ${engine} (${delay} ms press): with the "from" field focused and the sheet waiting on a Planner read, ONE mouse click on "Add to Planner" sends the 4 sessions`, focus === 'pFrom' && n === 4 && total === 5 && /4 sessions added/.test(toast), JSON.stringify({ focus, n, total, toast: toast.slice(0, 60) }))
        allLogs.push(dev.log)
        H.splice(H.indexOf(h), 1); await h.close().catch(() => {})
      }
    }
  })
} finally {
  for (const h of H) { try { await h.close() } catch {} }
  try { const { fakePlanner } = await import('./helpers/planner-fake.mjs'); await (await fakePlanner()).pdb.close() } catch {}
}

const pageErrors = allLogs.flatMap((l) => l.pageErrors)
const csp = allLogs.flatMap((l) => l.csp)
const consoleErrors = allLogs.flatMap((l) => l.consoleErrors).filter((t) => !/Failed to load resource: net::ERR_INTERNET_DISCONNECTED|status of 503|status of 403|status of 400|status of 413/.test(t)).filter((t) => !(SHOTS && /^Refused to apply a stylesheet because its hash/.test(t))) // with KMS_SHOTS only: WebKit screenshot noise
const outside = allLogs.flatMap((l) => l.outside)
ok('F12 across all P1 runs: 0 page errors', pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 5)))
ok('F12b across all P1 runs: 0 console errors (other than the planned offline/refused answers)', consoleErrors.length === 0, JSON.stringify(consoleErrors.slice(0, 5)))
ok('F12c across all P1 runs: 0 requests outside this test (nothing reached the internet)', outside.length === 0 && csp.length === 0, JSON.stringify(outside.slice(0, 5)))
const signOuts = allLogs.reduce((n, l) => n + (l.signOut || 0), 0)
ok(`F12d across all P1 runs (${allLogs.length} pages): the Planner's signOut called 0 times`, allLogs.length >= 20 && signOuts === 0)
console.log(`\n${passes} passed, ${fails} failed`)
process.exit(fails ? 1 : 0)
