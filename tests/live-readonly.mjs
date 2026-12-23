// Read-only checks against the LIVE Knowledge Worker: GET /v1/health and GET /v1/catalog only.
// No token, no write, no sign-in. Run: node tests/live-readonly.mjs

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASE = 'https://lively-cloud-d5df.yapharden13.workers.dev'
const BUILTIN = (await import(pathToFileURL(path.join(ROOT, 'js/catalog.js')).href)).default
let passes = 0; let fails = 0
const ok = (name, cond, extra = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra && !cond ? '  ' + extra : '')); if (cond) passes++; else fails++ }

const get = async (p, headers = {}) => {
  const r = await fetch(BASE + p, { headers: { 'User-Agent': 'kms-readonly-check', ...headers } })
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) }
}
const h = await get('/v1/health')
ok('L1 GET /v1/health: ok true, db ok, schema 1, auth owner, owner_row true (no ids in it)', h.status === 200 && h.body?.ok === true && h.body.db === 'ok' && String(h.body.schema) === '1' && h.body.auth === 'owner' && h.body.owner_row === true && !/[0-9a-f]{8}-[0-9a-f]{4}-/.test(JSON.stringify(h.body)), JSON.stringify(h.body))
const c = await get('/v1/catalog', { Origin: 'https://yapseng98.github.io' })
ok('L2 GET /v1/catalog: version 2026-12-23.1, 5/14/132/126', c.status === 200 && c.body?.version === '2026-12-23.1' && c.body.categories.length === 5 && c.body.tracks.length === 14 && c.body.resources.length === 132 && c.body.topics.length === 126)
ok('L3 the live catalog = js/catalog.js, field for field', JSON.stringify(c.body) === JSON.stringify(BUILTIN))
ok('L4 CORS allows exactly https://yapseng98.github.io; cached 5 min with an ETag (Cloudflare marks it weak when it compresses)', c.headers.get('access-control-allow-origin') === 'https://yapseng98.github.io' && c.headers.get('cache-control') === 'public, max-age=300' && /^(W\/)?"[0-9a-f]{32}"$/.test(c.headers.get('etag') || ''))
const e = await get('/v1/catalog', { Origin: 'https://yapseng98.github.io', 'If-None-Match': c.headers.get('etag') })
ok('L5 the same ETag answers 304 (the page re-checks cheaply)', e.status === 304)
console.log(`\n${passes} passed, ${fails} failed (${new Date().toISOString()})`)
process.exit(fails ? 1 : 0)
