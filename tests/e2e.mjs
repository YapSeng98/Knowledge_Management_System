// Knowledge P0 browser tests (kept through P1, on the Lumen pages) on the REAL pages (no fake or practice flag), at the real address, with the
// backend answered inside the test (the real worker.js + D1 stand-in; a fake Planner sign-in with
// made-up accounts). Nothing leaves this Mac: any other request is blocked and fails the run.
// Run: node tests/e2e.mjs            (needs Playwright: KMS_PLAYWRIGHT=<playwright package folder>)
//      KMS_E2E_ROOT=<folder> runs the same checks on another build (fail-before on the old pages).
//      KMS_SHOTS=<folder> saves screenshots (phone 320/360/390, laptop 1366).
import fs from 'node:fs'
import path from 'node:path'
import { harness, fakeSession, SITE, SESSION_KEY, until } from './helpers/harness.mjs'
import { backend, ROOT, call, token, OWNER } from './helpers/backend.mjs'

const BUILD = path.resolve(process.env.KMS_E2E_ROOT || ROOT)
const SHOTS = process.env.KMS_SHOTS ? path.resolve(process.env.KMS_SHOTS) : null
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
const FIX = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/old-library-v1.json'), 'utf8'))
const PHONE = (w) => ({ viewport: { width: w, height: 800 }, isMobile: true, hasTouch: true })
let passes = 0; let fails = 0; const allLogs = []
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null
const ok = (name, cond, extra = '') => { if (only && !only.test(name)) return; console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra && !cond ? '  ' + extra : '')); if (cond) passes++; else fails++ }
async function step (name, fn) {
  if (only && !only.test(name)) return
  try { await fn() } catch (e) { ok(name + ' (did not finish)', false, String(e?.message || e).split('\n')[0].slice(0, 220)) }
  while (H.length) { try { await H.pop().close() } catch {} } // one browser at a time: close this step's before the next
}
const rowsIn = (B) => B.D.db.prepare('select item_key, data, deleted, rev from kms_items order by item_key').all().map((r) => ({ key: r.item_key, data: JSON.parse(r.data), deleted: !!r.deleted, rev: r.rev }))
const seedStorage = (entries) => ({ cookies: [], origins: [{ origin: 'https://yapseng98.github.io', localStorage: Object.entries(entries).map(([name, value]) => ({ name, value: typeof value === 'string' ? value : JSON.stringify(value) })) }] })
async function open (dev, pageName) {
  dev.page.setDefaultTimeout(10000)
  dev.dialogs = []
  dev.page.on('dialog', async (d) => { dev.dialogs.push(d.message()); await d.accept() })
  await dev.page.goto(SITE + pageName)
  await until(dev.page, () => document.body.dataset.ready === '1')
}
/** Library: show one track (the page shows a track at a time; the phone picker and the laptop list do the same). */
async function track (page, id) {
  await page.evaluate((t) => { const s = document.getElementById('trackPick'); s.value = String(t); s.dispatchEvent(new Event('change', { bubbles: true })) }, id)
  await until(page, (t) => document.getElementById('trackPick').value === String(t) && !!document.querySelector('#lib .row.item'), id)
}
const ready = (page) => until(page, () => document.body.dataset.ready === '1')
const shot = async (dev, name) => { if (SHOTS) await dev.page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: false, caret: 'initial' }) } // caret 'hide' would inject a style the CSP refuses
const doneOn = (page, key) => page.evaluate((k) => document.querySelector(`[data-done="${k}"]`)?.classList.contains('on') ?? null, key)
const noteOf = (page, key) => page.evaluate((k) => document.querySelector(`[data-done="${k}"]`)?.closest('.row')?.querySelector('.r-note')?.textContent ?? null, key)
async function signInForm (page, user, pass) {
  await page.click('#acctBtn')
  await page.fill('#acctUser', user); await page.fill('#acctPass', pass)
  await page.click('#acctSignIn')
}

/** Wait until a condition in the test (Node side) holds: polls, with a deadline (no fixed wait). */
async function pollNode (fn, timeout = 10000) {
  const end = Date.now() + timeout
  while (!fn()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((resolve) => setTimeout(resolve, 25)) }
}

const H = []
const newHarness = async (opts = {}) => { const h = await harness({ root: BUILD, ...opts }); H.push(h); return h }
try {
  // ---------------------------------------------------------------- signed out
  await step('E1 signed out', async () => {
    const h = await newHarness()
    const lib = await h.device(); await open(lib, 'library.html')
    await lib.page.click('[data-s="np"]')
    await until(lib.page, () => document.querySelectorAll('#lib .row.item').length > 20)
    const s = await lib.page.evaluate(() => ({ items: document.querySelectorAll('#lib .row.item').length, total: document.getElementById('sTotal').textContent, done: document.getElementById('sDone').textContent, where: document.getElementById('whereTxt').textContent }))
    ok('E1 Library signed out: all 132 resources show (Not planned, across all tracks), 0 of 132 done, "Saved on this device"', s.items === 132 && s.total === '132' && s.done === '0' && s.where === 'Saved on this device', JSON.stringify(s))
    const n0 = lib.log.consoleErrors.length
    const r = await lib.page.evaluate(async () => { const x = await fetch('https://lively-cloud-d5df.yapharden13.workers.dev/v1/items?since=0'); return x.status })
    lib.log.consoleErrors.splice(n0) // this 401 was asked for on purpose
    ok('E1b signed out: /v1/items answers 401 (no progress can be read)', r === 401)
    ok('E1c signed out: the page asked the Worker only for the public catalog', lib.log.worker.filter((w) => !/^GET \/v1\/items\?since=0$/.test(w)).every((w) => w === 'GET /v1/catalog'), JSON.stringify(lib.log.worker))
    const road = await h.device(); await open(road, 'index.html')
    const t = await road.page.evaluate(() => ({ topics: document.querySelectorAll('#lanes li').length, sources: document.querySelectorAll('#lanes .src a, #lanes .src span').length, links: document.querySelectorAll('#lanes .src a').length, lanes: document.querySelectorAll('#lanes .lane').length, rings: document.querySelectorAll('#lanes .ln-path .ring').length, status: document.getElementById('statusText').textContent }))
    ok('E1d Roadmap signed out: 14 lanes x 3 level rings, 126 topics and 132 sources (130 links), "14 tracks · beginner to expert · 132 free sources"', t.lanes === 14 && t.rings === 42 && t.topics === 126 && t.sources === 132 && t.links === 130 && t.status === '14 tracks · beginner to expert · 132 free sources', JSON.stringify(t))
    const hosts = new Set([...lib.log.requests, ...road.log.requests].map((q) => new URL(q.url).host))
    ok('E2 network: 0 requests to esm.sh or any font host; only github.io, the Worker and the Planner\'s Supabase (fonts are local)', [...hosts].every((x) => ['yapseng98.github.io', 'lively-cloud-d5df.yapharden13.workers.dev', 'rleqtargnhpsojfpegtf.supabase.co'].includes(x)) && ![...lib.log.requests, ...road.log.requests].some((q) => /esm\.sh/.test(q.url)), [...hosts].join(','))
    allLogs.push(lib.log, road.log)
  })

  // ---------------------------------------------------------------- sign in, laptop A -> phone B
  await step('E3 two devices', async () => {
    const h = await newHarness()
    const lap = await h.device(); await open(lap, 'library.html')
    await signInForm(lap.page, 'owner', 'wrong-password')
    await until(lap.page, () => /Wrong username or password/.test(document.getElementById('acctError').textContent))
    ok('E3 a wrong password says so in plain words', true)
    await lap.page.fill('#acctPass', 'pw-owner-1'); await lap.page.click('#acctSignIn')
    await until(lap.page, () => document.getElementById('acctBtn').textContent === 'owner')
    ok('E3b the Planner username + password sign in (one sign-in; the button shows the username)', /Signed in as owner, with your Planner account/.test(await lap.page.textContent('#acctStatus')))
    await lap.page.click('#acctClose')
    await track(lap.page, 2)
    await lap.page.click('[data-done="s2-1-1"]')
    await pollNode(() => rowsIn(h.B).some((r) => r.key === 'res:s2-1-1'))
    await until(lap.page, () => /^Synced/.test(document.getElementById('whereTxt').textContent))
    ok('E3c a tick on laptop A is saved in Knowledge (D1 row res:s2-1-1 done, rev 1)', rowsIn(h.B).some((r) => r.key === 'res:s2-1-1' && r.data.done === true && r.rev === 1))
    await shot(lap, 'p0-laptop-1366-library-signed-in')
    // phone B: the Planner is already signed in on that browser (its saved sign-in), nothing more is asked
    const phone = await h.device({ ...PHONE(390), storage: seedStorage({ [SESSION_KEY]: fakeSession('owner', h.B) }) })
    await open(phone, 'library.html')
    await track(phone.page, 2)
    await until(phone.page, () => document.querySelector('[data-done="s2-1-1"]').classList.contains('on'))
    ok('E3d phone B shows the tick after loading, with no second sign-in', await phone.page.textContent('#acctBtn') === 'owner' && phone.log.planner.filter((p) => /token\?grant_type=password/.test(p)).length === 0)
    await phone.page.reload(); await ready(phone.page); await track(phone.page, 2)
    ok('E3e …and after a reload', await doneOn(phone.page, 's2-1-1') === true)
    await shot(phone, 'p0-phone-390-library-signed-in')
    allLogs.push(lap.log, phone.log)
  })

  // ---------------------------------------------------------------- the move, first device
  await step('E4 move', async () => {
    const h = await newHarness()
    const raw = JSON.stringify(FIX.typical)
    const dev = await h.device({ storage: seedStorage({ 'kms-library-v1': raw, 'kms-cloud-cfg': { url: 'https://example.supabase.co', key: 'k', email: 'someone@example.com' } }) })
    await open(dev, 'library.html')
    const s0 = await dev.page.evaluate(() => ({ done: document.getElementById('sDone').textContent, star: document.getElementById('sStar').textContent, mine: document.getElementById('sMine').textContent, backup: localStorage.getItem('kms2:backup-v1'), cfg: localStorage.getItem('kms-cloud-cfg') }))
    ok('E4 before sign-in the old progress shows at once (3 done, 2 starred, 1 yours)', s0.done === '3' && s0.star === '2' && s0.mine === '1', JSON.stringify(s0))
    ok('E4b the backup is saved once, byte for byte; the old email-sync setting is gone', s0.backup && JSON.parse(s0.backup).raw === raw && s0.cfg === null)
    await signInForm(dev.page, 'owner', 'pw-owner-1')
    await until(dev.page, () => document.getElementById('dlgMove').open)
    const text = await dev.page.textContent('#moveText')
    ok('E4c the move says the counts in words, before = after', /^Moved: 3 done, 2 starred, 2 notes, 1 edit, 1 own resource: the same as before\./.test(text), text)
    const rows = rowsIn(h.B)
    const c = { done: 0, star: 0, notes: 0, edits: 0, own: 0 }
    for (const r of rows) { if (r.key.startsWith('cfg:')) continue; if (r.data.done) c.done++; if (r.data.star) c.star++; if (r.data.note) c.notes++; if (r.data.edit) c.edits++; if (r.key.startsWith('own:')) c.own++ }
    ok('E4d Knowledge (D1) holds exactly those counts', JSON.stringify(c) === JSON.stringify({ done: 3, star: 2, notes: 2, edits: 1, own: 1 }), JSON.stringify(c))
    await until(dev.page, () => /^Synced/.test(document.getElementById('whereTxt').textContent))
    const after = await dev.page.evaluate(() => ({ old: localStorage.getItem('kms-library-v1'), done: JSON.parse(localStorage.getItem('kms2:imported-v1') || 'null') }))
    ok('E4e the old key is kept; kms2:imported-v1 records the result', after.old === raw && after.done?.same === true)
    await pollNode(() => rowsIn(h.B).some((r) => r.key.startsWith('cfg:import.')))
    ok('E4f cfg:import.<device> is written to Knowledge with the counts', rowsIn(h.B).some((r) => r.key.startsWith('cfg:import.') && r.data.same === true && r.data.after.done === 3))
    await shot(dev, 'p0-laptop-1366-move-dialog')
    await dev.page.click('#moveOk')
    // the Roadmap folds in the own resource and the edit, found by key
    await open(dev, 'index.html')
    const t = await dev.page.evaluate(() => ({ yours: [...document.querySelectorAll('#lanes .src b.mine')].filter((b) => b.textContent === 'yours').length, edited: [...document.querySelectorAll('#lanes .src b.mine')].filter((b) => b.textContent === 'edited').length, editedLabel: [...document.querySelectorAll('#lanes .src a')].some((a) => a.textContent.startsWith('ServiceNow docs (Washington)')) }))
    ok('E12 the Roadmap shows the own resource and the edit (by key)', t.yours === 1 && t.edited === 1 && t.editedLabel, JSON.stringify(t))
    allLogs.push(dev.log)
    // ---------------- second device (S9): merge into Knowledge, never overwrite
    const devB = await h.device({ ...PHONE(390), storage: seedStorage({ 'kms-library-v1': JSON.stringify({ added: [], marks: { 's2-0-0': { note: 'from the phone' }, 's2-0-1': { note: 'phone note' }, 's7-0-0': { done: true } } }), [SESSION_KEY]: fakeSession('owner', h.B) }) })
    await open(devB, 'library.html')
    await until(devB.page, () => document.getElementById('dlgMove').open)
    const tb = await devB.page.textContent('#moveText')
    const r = (k) => rowsIn(h.B).find((x) => x.key === k)?.data || {}
    ok('E5 second device: its note joins the first device\'s tick and star on s2-0-0 (merge)', r('res:s2-0-0').done && r('res:s2-0-0').star && r('res:s2-0-0').note === 'from the phone', JSON.stringify(r('res:s2-0-0')))
    ok('E5b a clash keeps Knowledge\'s copy and says so; its new tick arrives', r('res:s2-0-1').note === 'Chapters 1-4 done' && r('res:s7-0-0').done === true && /1 done, 2 notes: the same as before\. 1 value was already in Knowledge from another device, so that copy was kept/.test(tb), tb)
    await shot(devB, 'p0-phone-390-move-second-device')
    allLogs.push(devB.log)
  })

  // ---------------------------------------------------------------- sign-out keeps everything
  await step('E6 sign-out', async () => {
    const h = await newHarness()
    const dev = await h.device({ storage: seedStorage({ [SESSION_KEY]: fakeSession('owner', h.B) }) })
    await open(dev, 'library.html')
    await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
    await dev.page.click('[data-done="s0-1-1"]')
    await until(dev.page, () => /^Synced/.test(document.getElementById('whereTxt').textContent))
    dev.workerMode = 'down' // one change waiting to send
    await dev.page.click('[data-star="s0-1-1"]')
    await until(dev.page, () => /1 change waiting to send/.test(document.getElementById('whereTxt').textContent))
    await dev.page.click('#acctBtn'); await dev.page.click('#acctOut')
    await until(dev.page, () => document.getElementById('acctBtn').textContent === 'Sign in')
    ok('E6 sign-out warns with the unsynced count', dev.dialogs.some((m) => /^1 change has not been sent to Knowledge yet\. It stays on this device and sends when you sign in again\. Sign out of Knowledge\?$/.test(m)), JSON.stringify(dev.dialogs))
    const st = await dev.page.evaluate((k) => ({ session: !!localStorage.getItem(k), calls: window.__signOutCalls }), SESSION_KEY)
    ok('E6b the Planner stays signed in on this browser (its saved sign-in untouched; signOut called 0 times; no logout request)', st.session && st.calls === 0 && !dev.log.planner.some((p) => /logout/.test(p)), JSON.stringify(st))
    const w0 = dev.log.worker.length
    await dev.page.reload(); await ready(dev.page)
    ok('E6c after sign-out and a reload, the tick and the star are still on this device', await doneOn(dev.page, 's0-1-1') === true && await dev.page.evaluate(() => document.querySelector('[data-star="s0-1-1"]').classList.contains('on')))
    ok('E6d signed out of Knowledge: no owner call to the Worker after the reload', !dev.log.worker.slice(w0).some((w) => /\/v1\/(me|items)/.test(w)) && await dev.page.textContent('#acctBtn') === 'Sign in')
    // the Roadmap: the same sign-out, the same result
    const road = await h.device({ storage: seedStorage({ [SESSION_KEY]: fakeSession('owner', h.B) }) })
    await open(road, 'index.html')
    await until(road.page, () => document.getElementById('acctBtn').textContent === 'owner')
    await road.page.click('#acctBtn'); await road.page.click('#acctOut')
    await until(road.page, () => document.getElementById('acctBtn').textContent === 'Sign in')
    const st2 = await road.page.evaluate((k) => ({ session: !!localStorage.getItem(k), calls: window.__signOutCalls }), SESSION_KEY)
    ok('E6e Roadmap sign-out: the Planner stays signed in, signOut 0 calls', st2.session && st2.calls === 0)
    // back in with one tap (the Planner sign-in is still here)
    await until(road.page, () => !document.getElementById('acctUseExisting').hidden) // the dialog stays open after sign-out
    await road.page.click('#acctUseExisting')
    await until(road.page, () => document.getElementById('acctBtn').textContent === 'owner')
    ok('E6f "Use the Planner sign-in" signs back in to Knowledge without a password', true)
    allLogs.push(dev.log, road.log)
  })

  // ---------------------------------------------------------------- offline, then online
  await step('E7 offline', async () => {
    const h = await newHarness()
    const dev = await h.device({ storage: seedStorage({ [SESSION_KEY]: fakeSession('owner', h.B) }) })
    dev.workerMode = 'down'
    await open(dev, 'library.html')
    await track(dev.page, 8)
    await dev.page.click('[data-done="s8-0-1"]')
    await until(dev.page, () => !document.getElementById('syncBanner').hidden && /waiting to send/.test(document.getElementById('syncBannerText').textContent))
    const b = await dev.page.textContent('#syncBannerText')
    ok('E7 Worker unreachable: "Saved on this device; syncs when Knowledge is back." with the waiting count', /^Saved on this device; syncs when Knowledge is back\. 1 change waiting to send\.$/.test(b), b)
    await shot(dev, 'p0-laptop-1366-offline-banner')
    await dev.page.reload(); await ready(dev.page); await track(dev.page, 8)
    await until(dev.page, () => !document.getElementById('syncBanner').hidden)
    ok('E7b after a reload (still offline) the tick is still there and still waiting', await doneOn(dev.page, 's8-0-1') === true && rowsIn(h.B).length === 0)
    dev.workerMode = 'up'
    await dev.page.click('#syncRetry')
    await until(dev.page, () => document.getElementById('syncBanner').hidden && /^Synced/.test(document.getElementById('whereTxt').textContent))
    ok('E7c back online: it syncs, the banner goes, Knowledge has the tick', rowsIn(h.B).some((r) => r.key === 'res:s8-0-1' && r.data.done === true))
    dev.workerMode = '503'
    await dev.page.click('[data-star="s8-0-1"]')
    await until(dev.page, () => !document.getElementById('syncBanner').hidden && /waiting to send/.test(document.getElementById('syncBannerText').textContent))
    ok('E8 the Worker answering 503: the same banner, nothing silent', /^Saved on this device; syncs when Knowledge is back\. 1 change waiting to send\.$/.test(await dev.page.textContent('#syncBannerText')))
    allLogs.push(dev.log)
  })

  // ---------------------------------------------------------------- another Planner account
  await step('E9 other account', async () => {
    const h = await newHarness()
    const dev = await h.device({ ...PHONE(360), storage: seedStorage({ [SESSION_KEY]: fakeSession('other', h.B) }) })
    await open(dev, 'library.html')
    await until(dev.page, () => !document.getElementById('syncBanner').hidden)
    await dev.page.click('[data-done="s0-0-0"]')
    await until(dev.page, () => /can't open this Knowledge/.test(document.getElementById('syncBannerText').textContent))
    ok('E9 another Planner account (like qa_keep_a): "This Planner account can\'t open this Knowledge", nothing stored', /^This Planner account can't open this Knowledge\. Your changes are saved on this device only\./.test(await dev.page.textContent('#syncBannerText')) && rowsIn(h.B).length === 0)
    await shot(dev, 'p0-phone-360-other-account')
    allLogs.push(dev.log)
  })

  // ---------------------------------------------------------------- sign-in problems
  await step('E13 planner down', async () => {
    const h = await newHarness()
    const dev = await h.device({ planner: 'down' })
    await open(dev, 'library.html')
    await signInForm(dev.page, 'owner', 'pw-owner-1')
    await until(dev.page, () => /Can't reach the Planner sign-in/.test(document.getElementById('acctError').textContent))
    ok('E13 the Planner sign-in unreachable: a plain error, the page keeps working', await dev.page.evaluate(() => document.querySelectorAll('#lib .row.item').length) > 0 && await dev.page.textContent('#sTotal') === '132')
    allLogs.push(dev.log)
  })

  // ---------------------------------------------------------------- a retired middle resource
  await step('E10 retire', async () => {
    const B = await backend({ freshWorker: true })
    const h = await newHarness({ B })
    const tok = token(OWNER); B.valid.add(tok)
    const now = Date.now()
    await call(B, '/v1/items', { method: 'PUT', tok, body: { items: [
      { key: 'res:s2-1-1', data: { done: true }, base_rev: 0, edited_at: now },
      { key: 'res:s2-1-2', data: { done: true, note: 'note on pytest' }, base_rev: 0, edited_at: now },
      { key: 'res:s2-1-0', data: { star: true }, base_rev: 0, edited_at: now },
    ] } })
    B.D.db.exec("update resources set retired = 1 where key = 's2-1-1'")
    const dev = await h.device({ storage: seedStorage({ [SESSION_KEY]: fakeSession('owner', h.B) }) })
    await open(dev, 'library.html')
    await track(dev.page, 2)
    await until(dev.page, () => document.getElementById('sTotal').textContent === '131' && !!document.querySelector('.removed [data-done="s2-1-1"]'))
    const titleOf = (k) => dev.page.evaluate((key) => document.querySelector(`[data-key="res:${key}"]:not(.removed) .r-title`)?.textContent, k)
    ok('E10 retiring s2-1-1: 131 resources counted; it is listed under "Removed from the catalog" with its tick', await dev.page.evaluate(() => document.querySelector('.removed [data-done="s2-1-1"]')?.classList.contains('on')))
    ok('E10b every other tick and note stays on its own resource (s2-1-2 keeps its note, s2-1-0 its star)', await doneOn(dev.page, 's2-1-2') === true && await noteOf(dev.page, 's2-1-2') === 'note on pytest' && await titleOf('s2-1-2') === 'pytest documentation' && await dev.page.evaluate(() => document.querySelector('.row:not(.removed) [data-star="s2-1-0"]')?.classList.contains('on') === true), String(await titleOf('s2-1-2')))
    allLogs.push(dev.log)
  })

  // ---------------------------------------------------------------- the same, on the built-in copy (any build)
  await step('E10c built-in copy', async () => {
    // A test copy of this build with the middle resource s2-1-1 (pandas) deleted from its built-in catalog,
    // the Worker unreachable, and old progress with a note on s2-1-2 (pytest). Keys keep the note on pytest;
    // positions would slide it onto the resource after.
    const tmp = fs.mkdtempSync('/tmp/kms-e10c-')
    for (const f of ['index.html', 'library.html', 'favicon.svg', 'js', 'vendor', 'css', 'assets']) if (fs.existsSync(path.join(BUILD, f))) fs.cpSync(path.join(BUILD, f), path.join(tmp, f), { recursive: true })
    const cat = path.join(tmp, 'js/catalog.js')
    if (fs.existsSync(cat)) fs.writeFileSync(cat, fs.readFileSync(cat, 'utf8').split('\n').filter((l) => !l.includes('"key":"s2-1-1"')).join('\n'))
    else { const lib = path.join(tmp, 'library.html'); fs.writeFileSync(lib, fs.readFileSync(lib, 'utf8').split('\n').filter((l) => !l.includes('["pandas documentation","https://pandas.pydata.org/docs/","doc"]')).join('\n')) }
    try {
      const h = await newHarness({ root: tmp })
      const dev = await h.device({ storage: seedStorage({ 'kms-library-v1': JSON.stringify({ added: [], marks: { 's2-1-2': { note: 'note on pytest', done: true } } }) }) })
      dev.workerMode = 'down'
      await open(dev, 'library.html')
      await track(dev.page, 2)
      const r = await dev.page.evaluate(() => {
        const items = [...document.querySelectorAll('#lib .row.item')]
        const find = (t) => items.find((i) => i.querySelector('.r-title')?.textContent === t)
        return { count: items.length, pandas: !!find('pandas documentation'), pytestNote: find('pytest documentation')?.querySelector('.r-note')?.textContent ?? null, notes: items.filter((i) => i.querySelector('.r-note')).map((i) => i.querySelector('.r-title').textContent) }
      })
      ok('E10c a middle resource gone from the built-in catalog: the note stays on pytest, on no other resource', !r.pandas && r.pytestNote === 'note on pytest' && r.notes.length === 1, JSON.stringify(r))
      allLogs.push(dev.log)
    } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  })

  // ---------------------------------------------------------------- sizes and engines
  await step('E11 sizes', async () => {
    for (const [engine, size] of [['chromium', 1366], ['chromium', 390], ['chromium', 360], ['chromium', 320], ['webkit', 1366], ['webkit', 390], ['webkit', 360], ['webkit', 320]]) {
      const h = await newHarness({ browserName: engine })
      const opts = size === 1366 ? {} : PHONE(size)
      for (const pageName of ['index.html', 'library.html']) {
        const dev = await h.device({ ...opts, storage: seedStorage({ [SESSION_KEY]: fakeSession('owner', h.B), 'kms-library-v1': JSON.stringify(FIX.heavy) }) })
        await open(dev, pageName)
        await until(dev.page, () => document.getElementById('acctBtn').textContent === 'owner')
        await until(dev.page, () => document.getElementById('dlgMove').open).then(() => dev.page.click('#moveOk'))
        const m = await dev.page.evaluate(() => ({ sw: document.scrollingElement.scrollWidth, w: window.innerWidth, csp: window.__csp }))
        await shot(dev, `p0-${engine}-${size}-${pageName.replace('.html', '')}`)
        if (pageName === 'library.html') { await dev.page.click('#acctBtn'); await shot(dev, `p0-${engine}-${size}-account`); await dev.page.click('#acctClose') }
        ok(`E11 ${engine} ${size}px ${pageName}: 0 page errors, 0 CSP violations, no sideways scroll`, dev.log.pageErrors.length === 0 && m.csp.length === 0 && m.sw <= m.w, JSON.stringify({ errors: dev.log.pageErrors, csp: m.csp, sw: m.sw, w: m.w }))
        allLogs.push(dev.log)
      }
    }
  })
  // ---------------------------------------------------------------- two tabs: the real IndexedDB store
  await step('E15 two tabs', async () => {
    for (const engine of ['chromium', 'webkit']) {
      const h = await newHarness({ browserName: engine })
      const dev = await h.device(); await open(dev, 'library.html')
      const r = await dev.page.evaluate(async (src) => {
        const S = await import(src)
        const a = S.idbAdapter('kms-e2e-two-tabs')
        await a.putRows([{ key: 'res:s0-0-0', data: { note: 'saved later by tab A' }, lv: 5, dirty: true }])
        const back = await a.putRows([{ key: 'res:s0-0-0', data: {}, lv: 3, dirty: false }, { key: 'res:s0-0-1', data: { done: true }, lv: 1 }])
        return { kept: (await a.get('res:s0-0-0')).data.note, back: Array.isArray(back) ? back.map((x) => x.lv) : null, other: (await a.get('res:s0-0-1'))?.data.done }
      }, SITE + 'js/store.js')
      ok(`E15 ${engine}: IndexedDB keeps a row another tab saved later (one readwrite transaction) and hands it back`, r.kept === 'saved later by tab A' && JSON.stringify(r.back) === '[5]' && r.other === true, JSON.stringify(r))
      allLogs.push(dev.log)
    }
  })
} finally {
  for (const h of H) { try { await h.close() } catch {} }
  try { const { fakePlanner } = await import('./helpers/planner-fake.mjs'); await (await fakePlanner()).pdb.close() } catch {}
}

// ---------------------------------------------------------------- across every run
const pageErrors = allLogs.flatMap((l) => l.pageErrors)
const consoleErrors = allLogs.flatMap((l) => l.consoleErrors).filter((t) => !/Failed to load resource: net::ERR_INTERNET_DISCONNECTED|status of 503|status of 403|status of 400/.test(t))
const outside = allLogs.flatMap((l) => l.outside)
ok('E14 across all runs: 0 page errors', pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 5)))
ok('E14b across all runs: 0 console errors (other than the planned offline/503/403/400 answers)', consoleErrors.length === 0, JSON.stringify(consoleErrors.slice(0, 5)))
ok('E14c across all runs: 0 requests outside this test (nothing reached the internet)', outside.length === 0, JSON.stringify(outside.slice(0, 5)))
const signOuts = allLogs.reduce((n, l) => n + (l.signOut || 0), 0)
const logouts = allLogs.flatMap((l) => l.planner).filter((p) => /\/auth\/v1\/logout/.test(p))
ok(`E14d across all runs (${allLogs.length} pages): the Planner's signOut called 0 times, 0 logout requests`, allLogs.length >= 20 && signOuts === 0 && logouts.length === 0, JSON.stringify({ signOuts, logouts }))
const loaded = [...new Set(allLogs.flatMap((l) => l.requests).filter((q) => q.url.startsWith(SITE)).map((q) => decodeURIComponent(new URL(q.url).pathname.slice('/Knowledge_Management_System/'.length)) || 'index.html'))].sort()
console.log('\nFiles the pages loaded from the site: ' + loaded.join(', '))
console.log(`\n${passes} passed, ${fails} failed`)
process.exit(fails ? 1 : 0)
