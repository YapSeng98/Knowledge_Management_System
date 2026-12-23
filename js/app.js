// What both pages share: the store on this device, the one-time move of the old browser copy, the
// Planner sign-in, sync timing, the live catalog check, and the account dialog and banner.
import BUILTIN from './catalog.js'
import { API_BASE, IDB_NAME, LS, OLD_CLOUD_CFG } from './config.js'
import { createApi, problemText, syncDoneText } from './api.js'
import { Store, openAdapter } from './store.js'
import { validCatalog, versionAtLeast } from './catalog-view.js'
import { session, plannerSession, accessToken, signIn, useExistingSignIn, leaveKnowledgeHere, usernameOf, plannerClient } from './auth.js'
import { OLD_KEY, BACKUP_KEY, DONE_KEY, backupOnce, backupRaw, parseOld, mapV1, verifyMove, moveSentence } from './migrate-v1.js'

const $ = (id) => document.getElementById(id)
const ls = () => { try { return window.localStorage } catch { return null } }
const getJson = (k) => { try { return JSON.parse(ls()?.getItem(k) || 'null') } catch { return null } }
const setJson = (k, v) => { try { ls()?.setItem(k, JSON.stringify(v)); return true } catch { return false } }
const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const day = (t) => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' })
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

export const api = createApi({ base: API_BASE })

export function toast (m) {
  const t = $('toast'); if (!t) return
  t.textContent = m; t.classList.add('show'); clearTimeout(t._x); t._x = setTimeout(() => t.classList.remove('show'), 3200)
}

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

/** Download a JSON file (Backup, the old copy). */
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

/**
 * Start Knowledge on a page. hooks.draw(ctx) draws the page from ctx.catalog and ctx.store;
 * hooks.status(ctx) (optional) updates the page's own status text.
 */
export async function startKnowledge (hooks) {
  // the old email-only sync setting held an email readable by every app on this website: gone
  try { ls()?.removeItem(OLD_CLOUD_CFG) } catch {}

  const first = firstCatalog()
  const adapter = await openAdapter(IDB_NAME)
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('kms-v2') : null
  const store = new Store({ adapter, api, channel })
  await store.open()
  const ctx = { store, catalog: first.catalog, catalogSource: first.source, catalogAt: first.at || null, persistent: adapter.kind !== 'memory', signedIn: false, user: null, sync: () => runSync(true) }
  const keysOf = (c) => new Set(c.resources.map((r) => r.key))

  // 1. the old browser copy -> this device's store, once (the save-once backup first)
  try { await importOldCopy(store, keysOf(BUILTIN)) } catch (e) { console.warn('Old copy not moved yet:', e?.message || e) }

  hooks.draw(ctx)
  store.on((kind) => { if (kind === 'data') { hooks.draw(ctx); if (store.pending()) schedule(700) } paintStatus() })

  // 2. sync timing: after a change, on open, on focus, when back online, every 5 minutes while visible
  let timer = null; let backoff = 0; let lastAuto = 0
  function schedule (ms) { clearTimeout(timer); timer = setTimeout(() => runSync(false), ms) }
  async function runSync (manual) {
    clearTimeout(timer)
    const s = await session()
    ctx.signedIn = !!s; ctx.user = s ? usernameOf(s.user) : null
    if (!s) { store.setStatus({ phase: 'local', error: null }); paintStatus(); return }
    lastAuto = Date.now()
    const res = await store.sync(accessToken)
    if (res.ok) {
      backoff = 0
      try { await finishMove(store, keysOf(BUILTIN)) } catch (e) { console.warn('Move check later:', e?.message || e) }
    } else if (store.status.phase === 'offline' && document.visibilityState === 'visible') {
      backoff = Math.min(backoff ? backoff * 2 : 30_000, 300_000)
      schedule(backoff)
    }
    if (manual && res.ok) { const refused = store.invalid().length; toast(syncDoneText(store.pending() - refused, refused)) }
    paintStatus()
  }
  const auto = () => { if (document.visibilityState === 'visible' && Date.now() - lastAuto > 60_000) schedule(0) }
  window.addEventListener('focus', auto)
  document.addEventListener('visibilitychange', auto)
  window.addEventListener('online', () => schedule(0))
  setInterval(() => { if (document.visibilityState === 'visible') schedule(0) }, 5 * 60_000)

  // 3. the status line, the banner and the account button
  function paintStatus () {
    const st = store.status; const pending = store.pending()
    const btn = $('acctBtn')
    if (btn) { btn.textContent = ctx.signedIn ? (ctx.user || 'Signed in') : 'Sign in'; btn.classList.toggle('on', ctx.signedIn) }
    let text; let warn = false; let banner = null
    if (!ctx.persistent) { text = 'Not saved: this browser blocks storage'; warn = true; banner = 'This browser is blocking storage, so changes last only until you close the page. Use Backup to keep them.' } else if (!ctx.signedIn) text = pending ? 'Saved on this device · sign in to sync' : 'Saved on this device'
    else if (st.phase === 'syncing') text = 'Syncing…'
    else if (st.phase === 'synced' && !st.error) text = pending ? plural(pending, 'change', 'changes') + ' waiting to send' : 'Synced · ' + hhmm(st.lastSync)
    else if (st.phase === 'synced' && st.error) { text = plural(store.invalid().length, 'change', 'changes') + ' not accepted'; warn = true; banner = 'Knowledge did not accept ' + plural(store.invalid().length, 'change', 'changes') + ' (' + (st.error.message || 'not valid') + '). ' + (store.invalid().length === 1 ? 'It is' : 'They are') + ' kept on this device.' } else if (st.phase === 'local') text = 'Saved on this device'
    else { text = pending ? plural(pending, 'change', 'changes') + ' waiting to send' : 'On this device'; warn = true; banner = problemText(st.error) + (pending ? ' ' + plural(pending, 'change', 'changes') + ' waiting to send.' : '') }
    const where = $('whereTxt'); const led = $('led')
    if (where) where.textContent = text
    if (led) { led.classList.toggle('warn', warn); led.classList.toggle('cloud', ctx.signedIn && !warn) }
    const bar = $('syncBanner')
    if (bar) { bar.hidden = !banner; $('syncBannerText').textContent = banner || '' }
    hooks.status?.(ctx)
    if ($('dlgAcct')?.open) paintAccount()
  }
  ctx.paintStatus = paintStatus

  // 4. the account dialog: Planner sign-in, sync now, sign out of Knowledge (never the Planner's)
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
      else if (st.error) lines.push(st.phase === 'synced' ? 'Knowledge did not accept ' + plural(store.invalid().length, 'change', 'changes') + ': ' + (st.error.message || '') + '. Kept on this device.' : problemText(st.error))
    } else {
      lines.push(ps ? 'You signed out of Knowledge on this device. The Planner is still signed in here.' : 'Your ticks, stars and notes are saved on this device. Sign in to keep them in Knowledge and see them on your other devices.')
    }
    $('acctStatus').textContent = lines.join(' ')
    const done = getJson(DONE_KEY)
    $('acctMove').hidden = !done
    if (done) $('acctMove').textContent = 'Moved from this browser on ' + day(done.at) + '. ' + done.text
    $('acctBackup').hidden = !ls()?.getItem(BACKUP_KEY)
  }
  const dlg = $('dlgAcct')
  $('acctBtn')?.addEventListener('click', async () => { $('acctError').textContent = ''; await paintAccount(); dlg.showModal(); if (!$('acctForm').hidden) $('acctUser').focus() })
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
    const pending = store.pending()
    if (pending && !confirm(plural(pending, 'change has', 'changes have') + ' not been sent to Knowledge yet. ' + (pending === 1 ? 'It stays' : 'They stay') + ' on this device and ' + (pending === 1 ? 'sends' : 'send') + ' when you sign in again. Sign out of Knowledge?')) return
    leaveKnowledgeHere() // Knowledge's own flag only: the Planner and the Daily Brief stay signed in
    ctx.signedIn = false; ctx.user = null
    store.setStatus({ phase: 'local', error: null })
    await paintAccount()
    toast('Signed out of Knowledge. Your progress stays on this device; the Planner is still signed in.')
  })
  $('syncRetry')?.addEventListener('click', () => runSync(true))
  $('moveOk')?.addEventListener('click', () => $('dlgMove').close())
  $('moveBackup')?.addEventListener('click', downloadOldBackup)

  // 5. the live catalog (public): the same frozen catalog unless a new D1 paste changed it
  refreshCatalog(ctx, hooks).catch(() => {})

  paintStatus()
  await runSync(false)
  return ctx
}

async function refreshCatalog (ctx, hooks) {
  let r
  try { r = await api.catalog() } catch { return } // offline: the built-in copy is the same catalog
  if (r.notModified) { ctx.catalogAt = Date.now(); return }
  if (!validCatalog(r.json)) return
  setJson(LS.catalog, { at: Date.now(), body: r.json })
  ctx.catalogAt = Date.now()
  if (JSON.stringify(r.json) !== JSON.stringify(ctx.catalog)) { ctx.catalog = r.json; ctx.catalogSource = 'live'; hooks.draw(ctx) } else ctx.catalogSource = 'live'
  hooks.status?.(ctx)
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
    the counts with before. Shown once in words; kept for Settings; recorded as cfg:import.<device>.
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
    const acct = document.getElementById('dlgAcct'); if (acct?.open) acct.close() // one dialog at a time
    document.getElementById('dlgMove').showModal()
  }
}
