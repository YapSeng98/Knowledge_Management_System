// Browser harness for the real pages (no fake flag): every request the page makes is answered inside
// the test. The page runs at its real address (https://yapseng98.github.io/Knowledge_Management_System/),
// served from a local folder; the Worker host is answered by the real worker.js + the D1 stand-in;
// the Planner sign-in is a fake with made-up accounts. Anything else is blocked and recorded.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { backend, token, subOf, OWNER, OTHER, ROOT } from './backend.mjs'
import { fakePlanner } from './planner-fake.mjs'

export const SITE = 'https://yapseng98.github.io/Knowledge_Management_System/'
export const WORKER = 'https://lively-cloud-d5df.yapharden13.workers.dev'
export const PLANNER = 'https://rleqtargnhpsojfpegtf.supabase.co'
export const SESSION_KEY = 'sb-rleqtargnhpsojfpegtf-auth-token'
// made-up Planner accounts for the fake sign-in (never real ones)
export const ACCOUNTS = { owner: { id: OWNER, password: 'pw-owner-1' }, other: { id: OTHER, password: 'pw-other-1' } }

export function playwright () {
  const dirs = [process.env.KMS_PLAYWRIGHT, '/tmp/kms-v3-kit/node_modules/playwright'].filter(Boolean)
  const req = createRequire(import.meta.url)
  for (const d of dirs) { try { return req(d) } catch {} }
  try { return req('playwright') } catch {}
  throw new Error('Playwright not found: set KMS_PLAYWRIGHT to a playwright package folder')
}

/** The browser builds on this Mac: Playwright's own if present, else the Chrome for Testing build already in its cache. */
export function launchOptions (browserName) {
  if (browserName !== 'chromium') return {}
  const exe = process.env.KMS_CHROMIUM || path.join(process.env.HOME || '', 'Library/Caches/ms-playwright/chromium-1228/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')
  return fs.existsSync(exe) ? { executablePath: exe } : {}
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.txt': 'text/plain' }

/** A made-up Planner session as supabase-js 2.x saves it. */
export function fakeSession (who, B, ttlSec = 3600) {
  const acct = ACCOUNTS[who]
  const tok = token(acct.id, ttlSec, String(Math.random()))
  B.valid.add(tok)
  const now = Math.floor(Date.now() / 1000)
  return {
    access_token: tok, token_type: 'bearer', expires_in: ttlSec, expires_at: now + ttlSec, refresh_token: 'rt-' + who + '-' + Math.random().toString(36).slice(2),
    user: { id: acct.id, aud: 'authenticated', role: 'authenticated', email: who + '@planner-account.com', app_metadata: { provider: 'email' }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
  }
}

/**
 * h = await harness({ root, browserName })
 * h.B: the backend (Worker + D1); h.device(opts) -> { context, page, log }; h.close()
 */
export async function harness ({ root = ROOT, browserName = 'chromium', B = null } = {}) {
  const pw = playwright()
  const browser = await pw[browserName].launch(launchOptions(browserName))
  B = B || await backend()
  const h = { B, browser, root, plannerCalls: [], outside: [], devices: [] }
  // the Planner's database (the real schema.sql in PGlite): Knowledge's tasks land here
  h.P = await fakePlanner([OWNER, OTHER]); await h.P.reset(); h.P.down = false; h.P.downOps.clear(); h.P.calls.length = 0

  h.device = async ({ viewport = { width: 1366, height: 900 }, isMobile = false, hasTouch = false, storage = null, planner = 'up', clock = null, reducedMotion = null } = {}) => {
    // the owner's time zone; clock: a fixed start time for the page (it then runs on), as the books in the spec
    const context = await browser.newContext({ viewport, isMobile, hasTouch, deviceScaleFactor: isMobile ? 2 : 1, serviceWorkers: 'block', storageState: storage || undefined, timezoneId: 'Asia/Singapore', acceptDownloads: true, ...(reducedMotion ? { reducedMotion } : {}) })
    const log = { requests: [], pageErrors: [], consoleErrors: [], csp: [], planner: [], worker: [], outside: [], signOut: 0 }
    const dev = { context, log, planner, workerMode: 'up' }
    // every signOut call on any page of this device is counted here too (a reload resets window.__signOutCalls)
    await context.exposeBinding('__kmsSignOutHit', () => { log.signOut++ })
    await context.addInitScript(() => {
      window.__csp = []
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI))
      // count any call to the Planner client's sign-out (must stay 0: guard D3)
      window.__signOutCalls = 0
      let lib
      Object.defineProperty(window, 'supabase', {
        configurable: true,
        get () { return lib },
        set (v) {
          lib = v
          if (v && typeof v.createClient === 'function' && !v.__wrapped) {
            const orig = v.createClient
            v.createClient = (...a) => { const c = orig(...a); const so = c.auth.signOut.bind(c.auth); c.auth.signOut = (...x) => { window.__signOutCalls++; try { window.__kmsSignOutHit() } catch {} return so(...x) }; return c }
            v.__wrapped = true
          }
        },
      })
    })
    await context.route('**/*', async (route) => {
      const req = route.request(); const url = req.url()
      log.requests.push({ method: req.method(), url })
      try {
        if (url.startsWith(SITE)) {
          const rel = decodeURIComponent(new URL(url).pathname.slice('/Knowledge_Management_System/'.length)) || 'index.html'
          const file = path.join(h.root, rel)
          if (!file.startsWith(h.root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: 'not found' })
          return route.fulfill({ status: 200, headers: { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }, body: fs.readFileSync(file) })
        }
        if (url.startsWith(WORKER)) {
          log.worker.push(req.method() + ' ' + url.slice(WORKER.length))
          if (dev.workerMode === 'down') return route.abort('internetdisconnected')
          const B2 = h.B
          const prev = B2.mode; if (dev.workerMode === '503') B2.mode = '503'
          try {
            const headers = { ...req.headers() }
            const body = req.postDataBuffer()
            const r = await B2.handle(new Request(url, { method: req.method(), headers, ...(body && req.method() !== 'GET' && req.method() !== 'HEAD' ? { body } : {}) }))
            const outHeaders = {}; r.headers.forEach((v, k) => { outHeaders[k] = v })
            return route.fulfill({ status: r.status, headers: outHeaders, body: Buffer.from(await r.arrayBuffer()) })
          } finally { B2.mode = prev }
        }
        if (url.startsWith(PLANNER)) return plannerFake(route, req, url, dev, h, log)
        if (/^https:\/\/fonts\.googleapis\.com\//.test(url)) return route.fulfill({ status: 200, headers: { 'Content-Type': 'text/css' }, body: '/* font stand-in */' })
        if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue()
        log.outside.push(url); h.outside.push(url)
        return route.abort('blockedbyclient')
      } catch (e) {
        log.pageErrors.push('harness: ' + (e?.message || e))
        return route.abort('failed')
      }
    })
    const page = await context.newPage()
    if (clock) await page.clock.install({ time: new Date(clock) })
    page.on('pageerror', (e) => log.pageErrors.push(String(e?.message || e)))
    page.on('console', (m) => { if (m.type() === 'error') log.consoleErrors.push(m.text()) })
    dev.page = page
    h.devices.push(dev)
    return dev
  }
  h.close = async () => { for (const d of h.devices) { try { await d.context.close() } catch {} } await browser.close() }
  return h
}

async function plannerFake (route, req, url, dev, h, log) {
  const u = new URL(url)
  const cors = { 'Access-Control-Allow-Origin': 'https://yapseng98.github.io', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS', 'Content-Type': 'application/json' }
  log.planner.push(req.method() + ' ' + u.pathname + u.search)
  h.plannerCalls.push(req.method() + ' ' + u.pathname + u.search)
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
  if (dev.planner === 'down') return route.abort('internetdisconnected')
  const json = (status, obj) => route.fulfill({ status, headers: cors, body: JSON.stringify(obj) })
  if (u.pathname === '/auth/v1/token') {
    const body = JSON.parse(req.postData() || '{}')
    if (u.searchParams.get('grant_type') === 'password') {
      const who = Object.keys(ACCOUNTS).find((k) => body.email === k + '@planner-account.com')
      if (!who || ACCOUNTS[who].password !== body.password) return json(400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' })
      return json(200, fakeSession(who, h.B))
    }
    if (u.searchParams.get('grant_type') === 'refresh_token') {
      const who = String(body.refresh_token || '').split('-')[1]
      if (!ACCOUNTS[who]) return json(400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' })
      return json(200, fakeSession(who, h.B))
    }
  }
  if (u.pathname === '/auth/v1/user') {
    const tok = (req.headers().authorization || '').replace(/^Bearer /, '')
    const id = subOf(tok)
    const who = Object.keys(ACCOUNTS).find((k) => ACCOUNTS[k].id === id)
    return who ? json(200, fakeSession(who, h.B).user) : json(401, { msg: 'invalid JWT' })
  }
  if (u.pathname === '/auth/v1/logout') return json(204, {})
  if (u.pathname.startsWith('/rest/v1/')) {
    // the Planner's data API (PostgREST) on the real schema in PGlite: only Knowledge's three calls
    if (h.P.down || dev.plannerRest === 'down') return route.abort('internetdisconnected')
    if (dev.plannerPush === 'down' && u.pathname === '/rest/v1/rpc/sync_push') return route.abort('internetdisconnected') // reads work, sends fail
    const tok = (req.headers().authorization || '').replace(/^Bearer /, '')
    const uid = h.B.valid.has(tok) ? subOf(tok) : null
    const r = await h.P.rest(uid, req.method(), url, req.postData())
    return json(r.status, r.body)
  }
  return json(404, { msg: 'not in the fake' })
}

/** Wait for a condition in the page (no fixed waits). */
export async function until (page, fn, arg, timeout = 15000) {
  return page.waitForFunction(fn, arg, { timeout, polling: 50 })
}
