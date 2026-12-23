// Knowledge P0 guard tests: rules read straight from the shipped files (no browser, no network).
// Run: node tests/guards.test.mjs     KMS_ROOT=<folder> checks another build (fail-before on the old pages).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = path.resolve(process.env.KMS_ROOT || REPO)
const KMS_API = process.env.KMS_API_DIR || path.join(REPO, '.claude/team/review/kms-api')
const J = (p) => path.join(ROOT, p)
const rd = (p) => (fs.existsSync(J(p)) ? fs.readFileSync(J(p), 'utf8') : '')
let passes = 0; let fails = 0
const ok = (name, cond, extra = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra && !cond ? '  ' + extra : '')); if (cond) passes++; else fails++ }
async function safe (name, fn) { try { await fn() } catch (e) { ok(name + ' (threw)', false, e?.stack?.split('\n').slice(0, 3).join(' | ')) } }

// ======================= guards =======================
await safe('guards', async () => {
  const shipped = ['index.html', 'library.html', ...(fs.existsSync(J('js')) ? fs.readdirSync(J('js')).map((f) => 'js/' + f) : [])]
  const text = Object.fromEntries(shipped.map((f) => [f, rd(f)]))
  const hits = (re) => shipped.filter((f) => re.test(text[f]))
  ok('G1 (D3) no code calls the Planner client\'s signOut, in any form', hits(/signOut/).length === 0, hits(/signOut/).join(','))
  ok('G1b sign-out of Knowledge only sets kms2:signed-out (auth.js)', /export function leaveKnowledgeHere \(\) \{ try \{ ls\(\)\?\.setItem\(LS\.signedOut, '1'\) \} catch \{\} \}/.test(text['js/auth.js']))
  ok('G2 no esm.sh or any outside script', hits(/esm\.sh|unpkg|jsdelivr|cdnjs/).length === 0 && ['index.html', 'library.html'].every((f) => [...text[f].matchAll(/<script[^>]*src="([^"]+)"/g)].every((m) => !/^(https?:)?\/\//.test(m[1]))))
  const vend = fs.existsSync(J('vendor/supabase-2.116.0.js')) ? fs.readFileSync(J('vendor/supabase-2.116.0.js')) : Buffer.from('')
  ok('G2b the vendored supabase-js is 2.116.0, byte for byte (sha256 84ee9bf4…)', crypto.createHash('sha256').update(vend).digest('hex') === '84ee9bf45695c1dd3ba1595b6bcfb0f09672434631351ffc8ebe9140545d5ff6')
  const sri = 'sha384-' + crypto.createHash('sha384').update(vend).digest('base64')
  ok('G2c both pages pin it with that exact hash (integrity)', ['index.html', 'library.html'].every((f) => text[f].includes('src="vendor/supabase-2.116.0.js" integrity="' + sri + '"')))
  ok('G3 the old email-only sync and access_grants code is gone', hits(/access_grants|library_state|jhhzdnyjusufyhevczcr|Cloud sync|allowedTrackIds/).length === 0, hits(/access_grants|library_state|jhhzdnyjusufyhevczcr|Cloud sync|allowedTrackIds/).join(','))
  ok('G3b kms-cloud-cfg is only ever removed', !/setItem\([^)]*OLD_CLOUD_CFG|kms-cloud-cfg['"]?\s*,/.test(Object.values(text).join('\n')) && /removeItem\(OLD_CLOUD_CFG\)/.test(text['js/app.js']))
  for (const f of ['index.html', 'library.html']) {
    const csp = (text[f].match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || ''
    const scriptSrc = (csp.match(/script-src ([^;]+)/) || [])[1] || ''
    ok(`G4 ${f}: CSP with script-src 'self' only, connect-src = the Worker + the Planner's Supabase`, scriptSrc.trim() === "'self'" && /connect-src https:\/\/lively-cloud-d5df\.yapharden13\.workers\.dev https:\/\/rleqtargnhpsojfpegtf\.supabase\.co wss:\/\/rleqtargnhpsojfpegtf\.supabase\.co;/.test(csp) && /default-src 'none'/.test(csp) && /object-src 'none'/.test(csp) && /base-uri 'none'/.test(csp))
    ok(`G4b ${f}: no inline script and no inline event handler`, ![...text[f].matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].some((m) => m[2].trim() !== '' || !/\bsrc=/.test(m[1])) && !/\son[a-z]+\s*=/i.test(text[f]))
  }
  const visible = shipped.map((f) => text[f]).join('\n')
  ok('G5 no "sample", "demo", "lorem" or 示例 text on the real pages', !/\b(sample|demo|lorem)\b|示例/i.test(visible))
  ok('G6 no progress wipe: nothing clears storage or deletes the database, and the old key is never removed', !/localStorage\.clear|\.clear\(\)|deleteDatabase|removeItem\(OLD_KEY\)|removeItem\(['"]kms-library-v1/.test(visible))
  const cfg = text['js/config.js']
  ok('G7 config: the Worker address and the pinned Planner project; the key is a publishable one', /API_BASE = 'https:\/\/lively-cloud-d5df\.yapharden13\.workers\.dev'/.test(cfg) && /PLANNER_URL = 'https:\/\/rleqtargnhpsojfpegtf\.supabase\.co'/.test(cfg) && /PLANNER_KEY = 'sb_publishable_[A-Za-z0-9_-]{10,200}'/.test(cfg) && !/service_role|sb_secret_/.test(visible))
  ok('G8 the tests use made-up accounts only (no real owner id in tests/)', !fs.readdirSync(path.join(REPO, 'tests'), { recursive: true }).filter((f) => /\.(mjs|json)$/.test(f)).some((f) => fs.readFileSync(path.join(REPO, 'tests', f), 'utf8').includes('22ed' + '7438')))
  ok('G10 .gitignore keeps macOS .DS_Store files out of git', /^\.DS_Store$/m.test(rd('.gitignore')))
  ok('G9 the kms-api folder used is the gated one (worker.js cf71c583)', crypto.createHash('sha1').update(fs.readFileSync(path.join(KMS_API, 'worker.js'))).digest('hex').startsWith('cf71c583'))
})

console.log(`\n${passes} passed, ${fails} failed`)
process.exit(fails ? 1 : 0)
