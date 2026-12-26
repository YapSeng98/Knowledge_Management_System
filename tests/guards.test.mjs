// Knowledge guard tests (P0 + P1): rules read straight from the shipped files (no browser, no network).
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
  // ---------------- P1 (Lumen, Plan it) ----------------
  const PLANNER_MOCK = process.env.KMS_PLANNER_LUMEN || path.resolve(REPO, '../Planning System/.claude/team/review/mock/hightech/shared')
  const sha = (f) => (fs.existsSync(f) ? crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex') : 'missing')
  const lumen = ['tokens.css', 'lumen.css', 'shell.css', 'fonts/sora.woff2', 'fonts/inter.woff2', 'fonts/LICENSE-Sora-OFL.txt', 'fonts/LICENSE-Inter-OFL.txt']
  const diffL = lumen.filter((f) => sha(J('assets/lumen/' + f)) !== sha(path.join(PLANNER_MOCK, f)) || sha(J('assets/lumen/' + f)) === 'missing')
  ok('G11 (Lumen rule 1) assets/lumen/ tokens, components, shell and the 2 fonts with their OFL licences are byte for byte the Planner\'s copy', diffL.length === 0, diffL.join(','))
  ok('G11b tokens.css is the approved v1 (sha1 8bed1b32), lumen.css 53138361, shell.css 4b4703ba', sha(J('assets/lumen/tokens.css')).startsWith('8bed1b32') && sha(J('assets/lumen/lumen.css')).startsWith('53138361') && sha(J('assets/lumen/shell.css')).startsWith('4b4703ba'))
  const pages = ['index.html', 'library.html']
  ok('G12 local fonts only: no Google Fonts or any font host in the pages, CSS or scripts', !/fonts\.googleapis|fonts\.gstatic|typekit|fonts\.bunny/.test(Object.values(text).join('\n') + rd('css/kms.css')))
  for (const f of pages) {
    const csp = (text[f].match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || ''
    ok(`G13 ${f}: style-src 'self' (no inline styles at all) and font-src 'self'`, /style-src 'self';/.test(csp) && /font-src 'self';/.test(csp) && !/unsafe-inline|unsafe-eval/.test(csp), csp)
    ok(`G13b ${f}: the stylesheets it loads are the 3 Lumen files then css/kms.css, all local`, JSON.stringify([...text[f].matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1])) === JSON.stringify(['assets/lumen/tokens.css', 'assets/lumen/lumen.css', 'assets/lumen/shell.css', 'css/kms.css']))
  }
  const styleAttr = shipped.filter((f) => /\sstyle\s*=\s*["'`$]|style="/.test(text[f]))
  ok('G13c no style="" attribute in any page or script (ring numbers and colours go through the CSSOM)', styleAttr.length === 0, styleAttr.join(','))
  const refLink = path.join(REPO, '.claude/team/review/kms-link/planner-link.mjs')
  ok('G14 js/planner-link.js is the reviewed planner-link.mjs v2.1, byte for byte', sha(J('js/planner-link.js')) === sha(refLink) && sha(refLink).startsWith('a7c22772'))
  ok('G14b Knowledge writes the Planner only through sync_push, and reads only tasks (no insert, update, delete or other table)', /c\.rpc\('sync_push'/.test(text['js/planner-api.js'] || '') && !/\.(insert|update|upsert|delete)\(/.test(text['js/planner-api.js'] || '') && [...(text['js/planner-api.js'] || '').matchAll(/\.from\('([a-z_]+)'\)/g)].every((m) => m[1] === 'tasks'))
  ok('G14c the time block option is on only because the Planner\'s contract v2 is live (config CONTRACT_V2)', /export const CONTRACT_V2 = true/.test(cfg) && /allowTimeBlock: CONTRACT_V2/.test(text['js/app.js'] || ''))
  const dir = (d) => (fs.existsSync(J(d)) ? fs.readdirSync(J(d), { recursive: true }).filter((x) => fs.statSync(J(d + '/' + x)).isFile()).map((x) => d + '/' + x) : [])
  const allShipped = [...pages, 'favicon.svg', ...dir('js'), ...dir('css'), ...dir('assets'), ...dir('vendor')]
  const mentioned = new Set()
  for (const f of pages) for (const m of text[f].matchAll(/(?:href|src)="([^"#:]+)"/g)) if (!m[1].startsWith('./index') && !m[1].startsWith('./library')) mentioned.add(m[1].replace(/^\.\//, ''))
  for (const f of dir('js')) for (const m of rd(f).matchAll(/from '\.\/([a-z0-9-]+\.js)'/g)) mentioned.add('js/' + m[1])
  ok('G15 every file a page links or imports exists in this build (nothing missing at the push)', [...mentioned].every((f) => fs.existsSync(J(f))), [...mentioned].filter((f) => !fs.existsSync(J(f))).join(','))
  ok('G9 the kms-api folder used is the gated one (worker.js cf71c583)', crypto.createHash('sha1').update(fs.readFileSync(path.join(KMS_API, 'worker.js'))).digest('hex').startsWith('cf71c583'))
})

console.log(`\n${passes} passed, ${fails} failed`)
process.exit(fails ? 1 : 0)
