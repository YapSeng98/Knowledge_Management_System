// A local stand-in for the live Knowledge backend, for tests and tools only (no network).
// - D1: Node's built-in SQLite with foreign keys on; batch() is one transaction, as D1's is
//   (the same approach as the Architect's kms-api/test-kms-api.mjs).
// - The Worker: the real kms-api/worker.js (the API contract), loaded unchanged.
// - The Planner sign-in check (/auth/v1/user) is faked: tokens are made here, never real ones.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const ROOT = path.resolve(HERE, '../..')
// The Worker and the D1 paste live with the Architect's files (outside git, on this Mac).
export const KMS_API = process.env.KMS_API_DIR || path.join(ROOT, '.claude/team/review/kms-api')
export const PLANNER_URL = 'https://rleqtargnhpsojfpegtf.supabase.co'
export const ORIGIN = 'https://yapseng98.github.io'
// Made-up accounts (never the owner's real id): the owner of this test database, and another Planner account.
export const OWNER = '0a0a0a0a-0000-4000-8000-00000000000a'
export const OTHER = 'bbbbbbbb-0000-4000-8000-00000000000b'

function need (file) {
  const f = path.join(KMS_API, file)
  if (!fs.existsSync(f)) throw new Error(`Missing ${f}: the tests need the Architect's kms-api folder (set KMS_API_DIR)`)
  return f
}

/** A fresh D1 stand-in with the real paste (schema + seed), the owner row swapped for the test owner. */
export function d1 () {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  const lines = fs.readFileSync(need('01-knowledge-database.sql'), 'utf8').split('\n')
  for (const line of lines.slice(0, -1)) db.exec(line) // the last line is the self-check (a select)
  // the paste names the real owner; tests use a made-up one
  db.exec(`update kms_owner set user_id = '${OWNER}'`)
  const norm = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v)
  const runOne = (sql, args) => {
    const st = db.prepare(sql)
    if (/^\s*(select|with)\b/i.test(sql)) return { success: true, results: st.all(...args).map((r) => ({ ...r })), meta: { changes: 0 } }
    const r = st.run(...args)
    return { success: true, results: [], meta: { changes: Number(r.changes) } }
  }
  const stmt = (sql, args = []) => ({
    sql, args,
    bind: (...a) => stmt(sql, a.map(norm)),
    all: async () => runOne(sql, args),
    run: async () => runOne(sql, args),
    first: async (col) => { const r = runOne(sql, args).results[0]; return r === undefined ? null : col ? (r[col] ?? null) : r },
  })
  const self = {
    db,
    hook: null, // runs once just before the next batch: stage another device's write in between
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      if (self.hook) { const h = self.hook; self.hook = null; h() }
      db.exec('BEGIN')
      try { const out = list.map((s) => runOne(s.sql, s.args)); db.exec('COMMIT'); return out } catch (e) { db.exec('ROLLBACK'); throw e }
    },
  }
  return self
}

/** base64url JSON, for made-up JWTs */
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
/** A JWT-shaped token for a made-up user (the signature is fake; only the fake sign-in check reads it). */
export function token (sub, ttlSec = 3600, salt = '') {
  return [b64({ alg: 'HS256', typ: 'JWT' }), b64({ sub, exp: Math.floor(Date.now() / 1000) + ttlSec, role: 'authenticated', s: salt }), 'sig' + Buffer.from(sub + salt).toString('base64url')].join('.')
}
export function subOf (tok) {
  try { return JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString()).sub } catch { return null }
}

let workerModule = null; let copies = 0
/** The real Worker, loaded once per process. fresh: a separate copy (its own 5-minute catalog memo). */
export async function loadWorker (fresh = false) {
  if (!workerModule || fresh) {
    const src = fs.readFileSync(need('worker.js'), 'utf8') + (fresh ? `\n// copy ${++copies}` : '')
    const mod = (await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))).default
    if (fresh) return mod
    workerModule = mod
  }
  return workerModule
}

/**
 * The backend: the Worker + D1 + a fake Planner sign-in check.
 * opts.authDown: the Planner sign-in check answers 503.
 * Returns { D, env, handle(Request) => Response, valid: Set of tokens the fake Planner accepts, calls: [] }.
 */
export async function backend (opts = {}) {
  const W = await loadWorker(!!opts.freshWorker)
  const D = opts.D || d1()
  const env = { KMS_DB: D, SUPABASE_URL: PLANNER_URL, SUPABASE_KEY: 'sb_publishable_testkey000000', ALLOW_USERS: OWNER }
  const state = { D, env, valid: new Set(), calls: [], mode: 'up', authDown: false }
  installFakeFetch(state)
  state.handle = async (req) => {
    state.calls.push({ method: req.method, url: req.url })
    if (state.mode === 'down') throw new TypeError('Failed to fetch') // the Worker unreachable
    if (state.mode === '503') return new Response(JSON.stringify({ error: 'The Knowledge database had a problem. Your changes stay on this device.', code: 'db' }), { status: 503, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': ORIGIN } })
    return W.fetch(req, env)
  }
  return state
}

// The Worker's only outside call is the Planner's /auth/v1/user. Every backend made in this process
// shares one fake; any other outside call from Node is a test failure.
const backends = []
function installFakeFetch (state) {
  backends.push(state)
  if (globalThis.__kmsFakeFetch) return
  globalThis.__kmsFakeFetch = true
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    if (u === PLANNER_URL + '/auth/v1/user') {
      const st = backends[backends.length - 1]
      if (st.authDown) return new Response('{}', { status: 503 })
      const auth = (init.headers?.Authorization || init.headers?.authorization || '')
      const tok = auth.replace(/^Bearer /, '')
      if (!backends.some((b) => b.valid.has(tok))) return new Response(JSON.stringify({ msg: 'invalid JWT' }), { status: 401 })
      return new Response(JSON.stringify({ id: subOf(tok), email: 'x@planner-account.com' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    throw new Error('Outside call from a test: ' + u)
  }
}

/** Call the Worker like the page does. */
export async function call (B, pathq, { method = 'GET', body, tok, origin = ORIGIN, headers = {} } = {}) {
  const h = { ...(origin ? { Origin: origin } : {}), ...(tok ? { Authorization: 'Bearer ' + tok } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }
  const r = await B.handle(new Request('https://lively-cloud-d5df.yapharden13.workers.dev' + pathq, { method, headers: h, ...(body ? { body: JSON.stringify(body) } : {}) }))
  const text = await r.text()
  let json = null; try { json = text ? JSON.parse(text) : null } catch {}
  return { status: r.status, body: json, text, headers: r.headers }
}
