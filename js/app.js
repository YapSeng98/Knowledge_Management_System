// What both pages share: the store on this device, the plans and the Planner read-back, the one-time move
// of the old browser copy, the Planner sign-in, sync timing, the live catalog check, the account sheet, the
// status line and banner, Undo, the export and the #/item/<key> route.
import BUILTIN from './catalog.js'
import { API_BASE, IDB_NAME, LS, OLD_CLOUD_CFG, PLANS_IDB, CONTRACT_V2 } from './config.js'
import { createApi, problemText, syncDoneText, refusedText } from './api.js'
import { Store, openAdapter, memoryAdapter } from './store.js'
import { PlanStore, POLL_MS, taskUrl, PLANNER_SITE } from './plans.js'
import { plannerApi } from './planner-api.js'
import { validCatalog, versionAtLeast, toLibrary, safeHref } from './catalog-view.js'
import { session, plannerSession, accessToken, signIn, useExistingSignIn, leaveKnowledgeHere, usernameOf, plannerClient } from './auth.js'
import { OLD_KEY, BACKUP_KEY, DONE_KEY, backupOnce, backupRaw, parseOld, mapV1, verifyMove, moveSentence } from './migrate-v1.js'
import { toast, plural, hhmm, dayWords, dayOfTime, wireTheme, closeOnBackdrop, openSheet, esc, asOfWords } from './ui.js'

const $ = (id) => document.getElementById(id)
const ls = () => { try { return window.localStorage } catch { return null } }
const getJson = (k) => { try { return JSON.parse(ls()?.getItem(k) || 'null') } catch { return null } }
const setJson = (k, v) => { try { ls()?.setItem(k, JSON.stringify(v)); return true } catch { return false } }

export const api = createApi({ base: API_BASE })
export { toast }

function deviceId () {
  let id = ls()?.getItem(LS.device)
  if (!id || !/^[a-z0-9]{8,24}$/.test(id)) {
    const b = new Uint8Array(8); crypto.getRandomValues(b)
    id = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
    try { ls()?.setItem(LS.device, id) } catch {}
  }
  return id
}

/** The catalog to draw first: the newest valid copy on this device (built-in, or the last live answer). */
function firstCatalog () {
  const cached = getJson(LS.catalog)
  if (cached && validCatalog(cached.body) && versionAtLeast(cached.body.version, BUILTIN.version)) return { catalog: cached.body, source: 'live-cached', at: cached.at }
  return { catalog: BUILTIN, source: 'built-in' }
}

/** Download a JSON file (the export, the old copy). */
export function download (name, obj) {
  const blob = new Blob([typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob); a.download = name
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
function downloadOldBackup () {
  const raw = backupRaw(ls())
  if (!raw) { toast('There is no old copy on this device'); return }
  let pretty = raw; try { pretty = JSON.stringify(JSON.parse(raw), null, 2) } catch {}
  download('kms-library-v1-backup-' + new Date().toISOString().slice(0, 10) + '.json', pretty)
  toast('Old copy downloaded')
}

// ---------------------------------------------------------------- items: catalog + the owner's own
/** Every item the pages know, by item key: catalog resources (with the owner's edits), own resources,
    and resources retired from the catalog that still carry progress. */
export function indexItems (catalog, store) {
  const C = toLibrary(catalog)
  const map = new Map()
  const trackOf = new Map(C.tracks.map((t) => [t.id, t]))
  const catOf = new Map(C.cats.map((c) => [c.id, c]))
  for (const t of C.tracks) {
    t.L.forEach((lv, li) => lv.forEach((r, pos) => {
      const key = 'res:' + r.key
      map.set(key, { key, id: r.key, title: r.title, url: safeHref(r.url), type: r.type, track: t.id, level: li, pos, mine: false, edited: false, retired: false })
    }))
  }
  for (const r of C.retired.values()) {
    const key = 'res:' + r.key
    const d = store.get(key)
    if (d && (d.done || d.star || d.note || d.edit)) map.set(key, { key, id: r.key, title: r.title, url: safeHref(r.url), type: r.type, track: r.track, level: r.level, pos: 999, mine: false, edited: false, retired: true })
  }
  for (const { key, data: d } of store.list()) {
    if (key.startsWith('res:') && d.edit && map.has(key)) {
      const it = map.get(key); const e = d.edit
      if (e.title) it.title = e.title
      if ('url' in e) it.url = safeHref(e.url)
      if (e.type) it.type = e.type
      if (Number.isInteger(e.level) && e.level >= 0 && e.level <= 2) it.level = e.level
      if (typeof e.skill === 'string' && e.skill) { const t = C.tracks.find((x) => x.name === e.skill); if (t) it.track = t.id; else { it.track = null; it.skill = e.skill } }
      it.edited = true
    }
    if (key.startsWith('own:')) {
      const t = C.tracks.find((x) => x.name === d.skill)
      map.set(key, { key, id: key.slice(4), title: d.title || 'Untitled', url: safeHref(d.url), type: d.type || 'site', track: t ? t.id : null, skill: t ? t.name : (d.skill || 'Your own track'), cat: Number.isInteger(d.cat) ? d.cat : (t ? t.cat : 0), level: Number.isInteger(d.level) ? d.level : 0, pos: 1000 + Number(key.slice(5)) / 1e13, mine: true, edited: false, retired: false })
    }
  }
  for (const it of map.values()) {
    const t = it.track != null ? trackOf.get(it.track) : null
    it.trackName = t ? t.name : (it.skill || 'Your own track')
    it.cat = t ? t.cat : (it.cat ?? 0)
    it.catInfo = catOf.get(it.cat) || C.cats[0]
  }
  return { C, map }
}

/** One item's state for the pages: manual Done wins; otherwise its Planner plan decides (spec v2 §1.4). */
export function itemState (ctx, key) {
  const d = ctx.store.get(key) || {}
  const v = ctx.plans.view(key)
  if (d.done) return { kind: 'done', manual: true, doneAt: d.doneAt || null, v, d }
  if (v.state === 'done') return { kind: 'done', manual: false, doneAt: v.doneAt || null, v, d }
  if (v.state === 'waiting') return { kind: 'waiting', v, d }
  if (['planned', 'partial', 'behind'].includes(v.state)) return { kind: v.state, v, d }
  return { kind: 'none', v, d }
}
/** Progress of one item, 0-100: done 100; planned = its ring (a partial item counts its fraction). */
export const progressOf = (s) => (s.kind === 'done' ? 100 : ['planned', 'partial', 'behind'].includes(s.kind) ? s.v.ring : 0)

/** Counts the pages show and the export repeats (one function, so they always agree). */
export function countsFor (ctx) {
  const c = { resources: 0, done: 0, starred: 0, notes: 0, own: 0, edited: 0, inPlanner: 0, waiting: 0, plans: 0 }
  for (const it of ctx.items.map.values()) {
    if (it.retired) continue
    c.resources++
    const s = itemState(ctx, it.key)
    if (s.kind === 'done') c.done++
    if (['planned', 'partial', 'behind', 'waiting'].includes(s.kind)) c.inPlanner++
    if (s.kind === 'waiting') c.waiting++
    if (s.d.star) c.starred++
    if (s.d.note) c.notes++
    if (it.mine) c.own++
    if (it.edited) c.edited++
  }
  c.plans = ctx.plans.exportRows().filter((p) => p.stored && !p.stored.deleted).length
  return c
}

/** The full export: every progress row and every plan, with the same counts the page shows. */
export function buildExport (ctx) {
  const items = [...ctx.store.rows.values()].map((r) => ({ key: r.key, data: r.data, deleted: !!r.deleted, rev: r.rev || 0, waiting: !!r.dirty }))
  return { app: 'Knowledge', v: 3, exported_at: new Date().toISOString(), catalog: ctx.catalog.version, counts: countsFor(ctx), items, plans: ctx.plans.exportRows() }
}

/**
 * Start Knowledge on a page. hooks.draw(ctx) draws the page; hooks.status(ctx) (optional) after the
 * status changes; hooks.route(key) (optional) opens one item (#/item/<key>).
 */
export async function startKnowledge (hooks) {
  // the old email-only sync setting held an email readable by every app on this website: gone
  try { ls()?.removeItem(OLD_CLOUD_CFG) } catch {}
  wireTheme()

  const first = firstCatalog()
  const adapter = await openAdapter(IDB_NAME)
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('kms-v2') : null
  const store = new Store({ adapter, api, channel })
  await store.open()
  const pAdapter = adapter.kind === 'memory' ? memoryAdapter() : await openAdapter(PLANS_IDB)
  const pChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('kms-v2-plans') : null
  const ctx = { store, catalog: first.catalog, catalogSource: first.source, catalogAt: first.at || null, persistent: adapter.kind !== 'memory', signedIn: false, user: null, taskUrl, plannerSite: PLANNER_SITE }
  const plans = new PlanStore({ adapter: pAdapter, api, planner: plannerApi(), getToken: accessToken, serverNow: () => store.serverNow(), itemInfo: (k) => { const it = ctx.items?.map.get(k); return it && !it.retired ? { title: it.title, url: it.url } : null }, allowTimeBlock: CONTRACT_V2, channel: pChannel })
  await plans.open()
  ctx.plans = plans
  ctx.items = indexItems(ctx.catalog, store)
  const keysOf = (c) => new Set(c.resources.map((r) => r.key))

  // 1. the old browser copy -> this device's store, once (the save-once backup first)
  try { await importOldCopy(store, keysOf(BUILTIN)) } catch (e) { console.warn('Old copy not moved yet:', e?.message || e) }

  let drawQueued = false
  const redraw = () => {
    if (drawQueued) return
    drawQueued = true
    queueMicrotask(() => { drawQueued = false; ctx.items = indexItems(ctx.catalog, store); hooks.draw(ctx); paintStatus() })
  }
  ctx.items = indexItems(ctx.catalog, store)
  hooks.draw(ctx)
  store.on((kind) => { if (kind === 'data') { redraw(); if (store.pending()) schedule(700) } else paintStatus() })
  plans.on((kind) => {
    if (kind === 'data') redraw()
    else if (kind === 'notice') {
      const n = plans.notices.shift()
      if (n?.kind === 'already') toast('Already planned on another device: Knowledge kept that plan', { sub: ctx.items.map.get(n.item)?.title || '' })
      else if (n?.kind === 'replan-refused') toast('Knowledge did not accept your Re-plan, so nothing changed', { sub: ctx.items.map.get(n.item)?.title || '', warn: true })
    }
    paintStatus()
  })

  // 2. sync timing: after a change, on open, on focus, when back online; Knowledge every 5 minutes and the
  //    Planner every 45 seconds while the page is visible
  let timer = null; let backoff = 0; let lastAuto = 0; let lastPlanner = 0
  function schedule (ms) { clearTimeout(timer); timer = setTimeout(() => runSync(false), ms) }
  async function runSync (manual) {
    clearTimeout(timer)
    const s = await session()
    ctx.signedIn = !!s; ctx.user = s ? usernameOf(s.user) : null
    if (!s) { store.setStatus({ phase: 'local', error: null }); plans.setStatus({ phase: 'local', error: null }); paintStatus(); return }
    lastAuto = Date.now()
    const res = await store.sync(accessToken)
    if (res.ok) {
      backoff = 0
      try { await finishMove(store, keysOf(BUILTIN)) } catch (e) { console.warn('Move check later:', e?.message || e) }
    } else if (store.status.phase === 'offline' && document.visibilityState === 'visible') {
      backoff = Math.min(backoff ? backoff * 2 : 30_000, 300_000)
      schedule(backoff)
    }
    if (res.ok || store.status.phase === 'offline') { lastPlanner = Date.now(); await plans.sync() }
    if (manual && res.ok) { const refused = store.invalid().length; toast(syncDoneText(store.pending() - refused, refused)) }
    paintStatus()
  }
  ctx.sync = () => runSync(true)
  ctx.syncPlanner = async () => { lastPlanner = Date.now(); await plans.sync(); paintStatus() }
  const auto = () => {
    if (document.visibilityState !== 'visible') return
    if (Date.now() - lastAuto > 60_000) schedule(0)
    else if (Date.now() - lastPlanner > 10_000 && ctx.signedIn) ctx.syncPlanner()
  }
  window.addEventListener('focus', auto)
  document.addEventListener('visibilitychange', auto)
  window.addEventListener('online', () => schedule(0))
  setInterval(() => { if (document.visibilityState === 'visible') schedule(0) }, 5 * 60_000)
  // the Planner read: looked at every 5 s, done once 45 s have passed since the last Planner read of any kind (a
  // focus, a sync, this one), so a tick in the Planner shows within about 50 s however the reads fell (QA M-2)
  setInterval(() => { if (document.visibilityState === 'visible' && ctx.signedIn && Date.now() - lastPlanner >= POLL_MS) { lastPlanner = Date.now(); plans.sync({ light: true }).then(paintStatus) } }, 5_000)

  // 3. the status line, the banner and the account button
  // plans waiting while one side is down: the side that failed is named (plans.status.side), in the PM's words (E-3)
  function waitingPlansText (st, n) {
    const kms = st.side === 'knowledge'
    const head = st.phase === 'offline' ? (kms ? 'Knowledge can\'t be reached. ' : 'The Planner can\'t be reached. ') : String(st.error.message || '').replace(/\.$/, '') + '. '
    return head + plural(n, 'plan is', 'plans are') + ' waiting to send to your Planner; ' + (n === 1 ? 'it sends by itself' : 'they send by themselves') + (kms ? ' when Knowledge is back.' : ' when the Planner answers.')
  }
  function paintStatus () {
    const st = store.status; const pending = store.pending(); const waitingPlans = plans.waiting()
    const btn = $('acctBtn')
    if (btn) { btn.querySelector('.who').textContent = ctx.signedIn ? (ctx.user || 'Signed in') : 'Sign in'; btn.classList.toggle('on', ctx.signedIn); btn.setAttribute('aria-label', ctx.signedIn ? 'Account: ' + (ctx.user || 'signed in') : 'Sign in') }
    let text; let warn = false; let banner = null
    const refused = store.invalid()
    if (!ctx.persistent) { text = 'Not saved: this browser blocks storage'; warn = true; banner = 'This browser is blocking storage, so changes last only until you close the page. Use Export to keep them.' } else if (!ctx.signedIn) text = pending || waitingPlans ? 'Saved on this device · sign in to sync' : 'Saved on this device'
    else if (st.phase === 'syncing') text = 'Syncing…'
    else if (st.phase === 'synced' && !st.error) text = pending ? plural(pending, 'change', 'changes') + ' waiting to send' : 'Synced ' + hhmm(st.lastSync)
    else if (st.phase === 'synced' && st.error) { text = plural(refused.length, 'change', 'changes') + ' not accepted'; warn = true; banner = refusedText(refused[0]?.error || st.error.message, refused.length || 1) } else if (st.phase === 'local') text = 'Saved on this device'
    else {
      text = pending ? plural(pending, 'change', 'changes') + ' waiting to send' : 'On this device'; warn = true
      const more = pending ? ' ' + plural(pending, 'change', 'changes') + ' waiting to send.' : ''
      // Knowledge itself can't be reached and plans are waiting: one banner names Knowledge and the plans (E-3), not only the changes
      banner = st.phase === 'offline' && ctx.signedIn && waitingPlans ? waitingPlansText({ phase: 'offline', side: 'knowledge' }, waitingPlans) + more : problemText(st.error) + more
    }
    if (!banner && ctx.signedIn && waitingPlans && plans.status.error) {
      warn = true
      banner = waitingPlansText(plans.status, waitingPlans)
    } else if (!banner && !ctx.signedIn && waitingPlans) banner = plural(waitingPlans, 'plan is', 'plans are') + ' waiting to send to your Planner. Sign in with your Planner account to send ' + (waitingPlans === 1 ? 'it' : 'them') + '.'
    const refusedPlans = plans.refused()
    if (!banner && ctx.signedIn && refusedPlans) { warn = true; banner = 'Knowledge did not accept the last change to ' + plural(refusedPlans, 'plan', 'plans') + '. ' + (refusedPlans === 1 ? 'It stays' : 'They stay') + ' on this device and ' + (refusedPlans === 1 ? 'is' : 'are') + ' tried again when the plan next changes.' }
    // a Planner read with nothing new draws nothing again; only the "as of" time moves on
    if (plans.back?.at) { const t = ' · ' + asOfWords(plans.back.at); for (const el of document.querySelectorAll('[data-asof-live]')) if (el.textContent !== t) el.textContent = t }
    const where = $('whereTxt'); const led = $('led')
    if (where) where.textContent = text
    if (led) { led.classList.toggle('warn', warn); led.classList.toggle('off', !ctx.signedIn && !warn) }
    const bar = $('syncBanner')
    if (bar) { bar.hidden = !banner; $('syncBannerText').textContent = banner || ''; $('syncSignIn').hidden = ctx.signedIn; $('syncRetry').hidden = !ctx.signedIn }
    hooks.status?.(ctx)
    if ($('dlgAcct')?.open) paintAccount()
  }
  ctx.paintStatus = paintStatus

  // 4. the account sheet: Planner sign-in, sync now, sign out of Knowledge (never the Planner's)
  async function paintAccount () {
    const s = await session(); const ps = s || await plannerSession()
    const signed = !!s
    $('acctTitle').textContent = signed ? 'Knowledge account' : 'Sign in'
    $('acctForm').hidden = signed
    $('acctIn').hidden = !signed
    const useBtn = $('acctUseExisting')
    useBtn.hidden = signed || !ps
    if (ps && !signed) useBtn.textContent = 'Use the Planner sign-in (' + (usernameOf(ps.user) || 'this browser') + ')'
    const lines = []
    if (!plannerClient()) lines.push('The sign-in could not load. Reload the page and try again.')
    else if (signed) {
      lines.push('Signed in as ' + (usernameOf(s.user) || 'you') + ', with your Planner account.')
      const st = store.status; const pending = store.pending()
      if (st.phase === 'synced' && !st.error) lines.push(pending ? plural(pending, 'change', 'changes') + ' waiting to send.' : 'Everything is synced (' + hhmm(st.lastSync) + ').')
      else if (st.phase === 'syncing') lines.push('Syncing…')
      else if (st.error) lines.push(st.phase === 'synced' ? refusedText(store.invalid()[0]?.error || st.error.message, store.invalid().length || 1) : problemText(st.error))
      if (plans.status.lastSync) lines.push('Planner read ' + hhmm(plans.status.lastSync) + '.')
    } else {
      lines.push(ps ? 'You signed out of Knowledge on this device. The Planner is still signed in here.' : 'Your ticks, stars and notes are saved on this device. Sign in to keep them in Knowledge, see them on your other devices, and send plans to your Planner.')
    }
    $('acctStatus').textContent = lines.join(' ')
    const done = getJson(DONE_KEY)
    $('acctMove').hidden = !done
    if (done) $('acctMove').textContent = 'Moved from this browser on ' + dayWords(dayOfTime(done.at)) + '. ' + done.text
    $('acctBackup').hidden = !ls()?.getItem(BACKUP_KEY)
  }
  const dlg = $('dlgAcct'); closeOnBackdrop(dlg)
  ctx.openAccount = async () => { $('acctError').textContent = ''; await paintAccount(); openSheet(dlg); if (!$('acctForm').hidden) $('acctUser').focus() }
  $('acctBtn')?.addEventListener('click', ctx.openAccount)
  $('syncSignIn')?.addEventListener('click', ctx.openAccount)
  for (const el of document.querySelectorAll('[data-open-account]')) el.addEventListener('click', ctx.openAccount)
  $('acctClose')?.addEventListener('click', () => dlg.close())
  $('acctForm')?.addEventListener('submit', async (e) => {
    e.preventDefault()
    const user = $('acctUser').value; const pass = $('acctPass').value
    const ps = await plannerSession(); const was = ps ? usernameOf(ps.user) : null
    if (was && user.trim() && was.toLowerCase() !== user.trim().toLowerCase() &&
      !confirm('The Planner on this browser is signed in as ' + was + '. Signing in as ' + user.trim() + ' switches the Planner here too. Continue?')) return
    $('acctSignIn').disabled = true; $('acctError').textContent = 'Signing in…'
    const r = await signIn(user, pass)
    $('acctSignIn').disabled = false
    if (r.error) { $('acctError').textContent = r.error; return }
    $('acctPass').value = ''; $('acctError').textContent = ''
    store.checked = false
    await runSync(false)
    await paintAccount()
    toast(store.status.phase === 'synced' ? 'Signed in' : 'Signed in: ' + problemText(store.status.error))
  })
  $('acctUseExisting')?.addEventListener('click', async () => { useExistingSignIn(); store.checked = false; await runSync(false); await paintAccount() })
  $('acctSync')?.addEventListener('click', () => runSync(true))
  $('acctBackup')?.addEventListener('click', downloadOldBackup)
  $('acctOut')?.addEventListener('click', async () => {
    const pending = store.pending() + plans.waiting()
    if (pending && !confirm(plural(pending, 'change has', 'changes have') + ' not been sent to Knowledge yet. ' + (pending === 1 ? 'It stays' : 'They stay') + ' on this device and ' + (pending === 1 ? 'sends' : 'send') + ' when you sign in again. Sign out of Knowledge?')) return
    leaveKnowledgeHere() // Knowledge's own flag only: the Planner and the Daily Brief stay signed in
    ctx.signedIn = false; ctx.user = null
    store.setStatus({ phase: 'local', error: null }); plans.setStatus({ phase: 'local', error: null })
    await paintAccount()
    toast('Signed out of Knowledge. Your progress stays on this device; the Planner is still signed in.')
  })
  $('syncRetry')?.addEventListener('click', () => runSync(true))
  $('moveOk')?.addEventListener('click', () => $('dlgMove').close())
  $('moveBackup')?.addEventListener('click', downloadOldBackup)

  // 5. Undo: every change to progress can be undone for 10 seconds (it writes the old value back as a
  //    new change, so it reaches every device)
  ctx.change = async (list, label, opts = {}) => {
    const before = list.map(({ key }) => { const r = store.rows.get(key); return { key, data: r ? JSON.parse(JSON.stringify(r.data || {})) : {}, deleted: r ? !!r.deleted : false, existed: !!r } })
    const n = await store.editMany(list)
    if (!n) return 0
    toast(label, {
      sub: opts.sub,
      action: {
        label: 'Undo',
        icon: 'undo',
        run: async () => {
          await store.editMany(before.map((b) => ({ key: b.key, deleted: b.existed ? b.deleted : (b.key.startsWith('own:') ? true : undefined), mutate: (d) => { for (const k of Object.keys(d)) delete d[k]; const { ft, ...rest } = b.data; Object.assign(d, rest) } })))
          toast('Undone: back as it was')
        },
      },
    })
    return n
  }
  ctx.exportNow = () => {
    const e = buildExport(ctx)
    download('knowledge-export-' + new Date().toISOString().slice(0, 10) + '.json', e)
    toast('Exported ' + plural(e.items.length, 'item', 'items') + ' and ' + plural(e.plans.length, 'plan', 'plans'))
    return e
  }

  // 6. one item by its key (from the Planner's "Open in Knowledge"): looked up, never put in the page. On a
  //    device that has not synced yet, the owner's own items (and a newer catalog) arrive with the first
  //    sync, so a key not found yet is looked up again once that has finished.
  let firstDone = false; let lookAgain = false
  const route = () => {
    const m = /^#\/item\/([^/?#]{1,200})$/.exec(location.hash)
    if (!m) return
    let key = ''
    try { key = decodeURIComponent(m[1]) } catch { key = '' }
    const valid = /^(res|own):[A-Za-z0-9._:-]{1,80}$/.test(key)
    if (valid && ctx.items.map.has(key)) hooks.route?.(key)
    else if (valid && !firstDone) lookAgain = true
    else toast('That item isn\'t in Knowledge (it may have been removed from the catalog)', { warn: true })
  }
  window.addEventListener('hashchange', route)

  // 7. the live catalog (public): the same frozen catalog unless a new D1 paste changed it
  const catalogCheck = refreshCatalog(ctx, () => redraw()).catch(() => {})

  paintStatus()
  route()
  await Promise.allSettled([runSync(false), catalogCheck])
  firstDone = true
  if (lookAgain) { lookAgain = false; ctx.items = indexItems(ctx.catalog, store); route() }
  return ctx
}

async function refreshCatalog (ctx, redraw) {
  let r
  try { r = await api.catalog() } catch { return } // offline: the built-in copy is the same catalog
  if (r.notModified) { ctx.catalogAt = Date.now(); return }
  if (!validCatalog(r.json)) return
  setJson(LS.catalog, { at: Date.now(), body: r.json })
  ctx.catalogAt = Date.now()
  if (JSON.stringify(r.json) !== JSON.stringify(ctx.catalog)) { ctx.catalog = r.json; ctx.catalogSource = 'live'; redraw() } else ctx.catalogSource = 'live'
}

/** Step 1 of the move (design §10, S9): save-once backup, then the old marks fill gaps in this device's
    store (values with no edit time: they never replace anything). Runs once per device. */
export async function importOldCopy (store, catalogKeys) {
  const s = ls(); if (!s) return
  if (s.getItem(LS.v1Local)) return
  const raw = s.getItem(OLD_KEY)
  if (raw === null) { setJson(LS.v1Local, { at: Date.now(), none: true }); return }
  const b = backupOnce(s)
  if (!b.saved && b.why === 'storage') return // no backup, no move: try again next time (the old copy stays)
  const old = parseOld(backupRaw(s))
  if (!old) { setJson(LS.v1Local, { at: Date.now(), broken: true }); return } // unreadable: nothing moves; it stays in the backup
  const m = mapV1(old, catalogKeys)
  await store.fillGaps(m.items)
  setJson(LS.v1Local, { at: Date.now(), before: m.before, items: m.items.length, skipped: m.skipped.length, cleaned: m.cleaned.length })
}

/** Step 2 of the move, after a sync with nothing of it left to send: read Knowledge back and compare
    the counts with before. Shown once in words; kept for the account sheet; recorded as cfg:import.<device>.
    One run at a time: two syncs ending together share the same run (one read-back, one record, one dialog). */
let moveRun = null
export function finishMove (store, catalogKeys) {
  if (!moveRun) moveRun = finishMoveNow(store, catalogKeys).finally(() => { moveRun = null })
  return moveRun
}
async function finishMoveNow (store, catalogKeys) {
  const s = ls(); if (!s) return
  const local = getJson(LS.v1Local)
  if (!local || !local.before || s.getItem(DONE_KEY)) return
  const old = parseOld(backupRaw(s)); if (!old) return
  const m = mapV1(old, catalogKeys)
  if (m.items.some((it) => store.rows.get(it.key)?.dirty)) return // not all sent yet
  const token = await accessToken(); if (!token) return
  const rows = []; let since = 0
  for (let i = 0; i < 200; i++) { const out = await api.getItems(since, token); rows.push(...out.items); since = out.cursor; if (!out.more) break }
  const v = verifyMove(m.items, rows)
  const said = moveSentence(m.before, v)
  const result = { at: Date.now(), before: m.before, after: v.after, kept: v.kept.length, changed: v.changed.length, missing: v.missing.length, skipped: m.skipped.length, cleaned: m.cleaned.length, same: said.same, text: said.text }
  setJson(DONE_KEY, result)
  await store.edit('cfg:import.' + deviceId(), (d) => { Object.assign(d, { at: result.at, before: result.before, after: result.after, same: result.same, kept: result.kept, changed: result.changed, missing: result.missing, skipped: result.skipped, cleaned: result.cleaned }) })
  if (m.items.length && document.getElementById('dlgMove')) {
    let text = said.text
    if (result.cleaned) text += ` ${plural(result.cleaned, 'value was', 'values were')} tidied to fit (for example a link with a space); the originals are in the backup.`
    if (result.skipped) text += ` ${plural(result.skipped, 'old mark was', 'old marks were')} for something no longer on the page and stayed in the backup.`
    document.getElementById('moveText').textContent = text
    const acct = document.getElementById('dlgAcct'); if (acct?.open) acct.close() // one sheet at a time
    for (const d of document.querySelectorAll('dialog[open]')) d.close()
    openSheet(document.getElementById('dlgMove'))
  }
}

export { esc }
