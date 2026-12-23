// Knowledge P0 unit and integration tests (no browser, no network).
// Run: node tests/unit.test.mjs        (Node 22.13+)
// The Worker is the real kms-api/worker.js on a D1 stand-in (tests/helpers/backend.mjs).
// KMS_MIGRATE=<file> runs the move tests against another migrate module (fail-before runs).
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { backend, call, token, ROOT, OWNER, OTHER } from './helpers/backend.mjs'

const J = (p) => path.join(ROOT, p)
const rd = (p) => fs.readFileSync(J(p), 'utf8')
let passes = 0; let fails = 0; const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null
const ok = (name, cond, extra = '') => { if (only && !only.test(name)) return; console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra && !cond ? '  ' + extra : '')); if (cond) passes++; else fails++ }
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)
async function safe (name, fn) { try { await fn() } catch (e) { ok(name + ' (threw)', false, e?.stack?.split('\n').slice(0, 3).join(' | ')) } }

const imp = (p) => import(pathToFileURL(J(p)).href)
const CATALOG = (await imp('js/catalog.js')).default
const CV = await imp('js/catalog-view.js')
const S = await imp('js/store.js')
const A = await imp('js/api.js')
const M = process.env.KMS_MIGRATE ? await import(pathToFileURL(path.resolve(process.env.KMS_MIGRATE)).href) : await imp('js/migrate-v1.js')
const { render: renderCatalogJs, catalogJson, parseCatalogJs } = await imp('tools/gen-catalog.mjs')

// ---------- the old pages (git HEAD before P0 = the live site), read straight from git ----------
const OLD_REV = process.env.KMS_OLD_REV || '48dce70'
const gitShow = (f) => execFileSync('git', ['-C', ROOT, 'show', OLD_REV + ':' + f], { encoding: 'utf8', maxBuffer: 1 << 24 })
function oldArrays () {
  const lib = gitShow('library.html'); const idx = gitShow('index.html')
  const libJs = lib.slice(lib.indexOf('const CATS_FALLBACK=['), lib.indexOf('let CATS=CATS_FALLBACK'))
  const idxJs = idx.slice(idx.indexOf('const CATS_FALLBACK = ['), idx.indexOf('let CATS = CATS_FALLBACK'))
  const L = vm.runInNewContext(libJs + ';({CATS_FALLBACK, SEED_FALLBACK, SUBS})')
  const R = vm.runInNewContext(idxJs + ';({CATS_FALLBACK})')
  return { L, R }
}

// ======================= catalog =======================
await safe('catalog', async () => {
  const src = rd('js/catalog.js')
  ok('C1 js/catalog.js = the D1 paste through the real Worker GET /v1/catalog', src === renderCatalogJs(await catalogJson()))
  ok('C1b parseCatalogJs(js/catalog.js) = the module default export', eq(parseCatalogJs(src), CATALOG))
  ok('C2 version 2026-12-23.1: 5 categories, 14 tracks, 132 resources, 126 topics',
    CATALOG.version === '2026-12-23.1' && CATALOG.categories.length === 5 && CATALOG.tracks.length === 14 && CATALOG.resources.length === 132 && CATALOG.topics.length === 126)
  const noUrl = CATALOG.resources.filter((r) => !r.url).map((r) => r.key)
  ok('C2b 130 resources have a link; the 2 without are s11-0-2 and s11-1-2', CATALOG.resources.length - noUrl.length === 130 && eq(noUrl, ['s11-0-2', 's11-1-2']), JSON.stringify(noUrl))
  ok('C2c every key is unique and frozen-shaped (s<track>-<level>-<pos>, t<…>)', new Set(CATALOG.resources.map((r) => r.key)).size === 132 && CATALOG.resources.every((r) => r.key === `s${r.track}-${r.level}-${r.pos}`) && CATALOG.topics.every((t) => t.key === `t${t.track}-${t.level}-${t.pos}`))
  ok('C2d the catalog passes the page\'s own check (validCatalog)', CV.validCatalog(CATALOG))

  const { L, R } = oldArrays()
  // CLAUDE.md link check, now against the one catalog file: the old two copies and catalog.js, URL for URL, in order
  const urlsCatalog = CV.toLibrary(CATALOG).tracks.flatMap((t) => t.L.flat().map((r) => r.url)).filter(Boolean)
  const urlsLib = L.SEED_FALLBACK.flatMap((t) => t.L.flat().map((r) => r[1])).filter(Boolean)
  const urlsIdx = R.CATS_FALLBACK.flatMap((c) => c.tracks.flatMap((t) => t.levels.flatMap((lv) => lv.s.map((s) => s[1])))).filter(Boolean)
  ok('C3 link check: catalog.js 130 = old library 130 = old roadmap 130, same order', urlsCatalog.length === 130 && eq(urlsCatalog, urlsLib) && eq(urlsCatalog, urlsIdx), `${urlsCatalog.length} ${urlsLib.length} ${urlsIdx.length}`)
  // every key = its frozen slot in the old pages: title, link, type (library) and label (roadmap)
  let bad = []
  L.SEED_FALLBACK.forEach((t, ti) => t.L.forEach((lv, li) => lv.forEach((r, ri) => {
    const c = CATALOG.resources.find((x) => x.key === `s${ti}-${li}-${ri}`)
    if (!c || c.title !== r[0] || c.url !== r[1] || c.type !== r[2]) bad.push(`s${ti}-${li}-${ri}`)
  })))
  ok('C4 all 132 keys = the old Library\'s slot (title, link, type)', bad.length === 0 && L.SEED_FALLBACK.flatMap((t) => t.L.flat()).length === 132, bad.slice(0, 5).join(','))
  bad = []
  let gi = -1
  R.CATS_FALLBACK.forEach((cat) => cat.tracks.forEach((t) => { gi++; t.levels.forEach((lv, li) => {
    lv.s.forEach((s, si) => { const c = CATALOG.resources.find((x) => x.key === `s${gi}-${li}-${si}`); if (!c || (c.label || c.title) !== s[0] || c.url !== (s[1] ?? null)) bad.push(`s${gi}-${li}-${si}`) })
    lv.b.forEach((b, bi) => { const c = CATALOG.topics.find((x) => x.key === `t${gi}-${li}-${bi}`); if (!c || c.text !== b) bad.push(`t${gi}-${li}-${bi}`) })
  }) }))
  ok('C4b every roadmap label and all 126 topics = the old Roadmap\'s', bad.length === 0, bad.slice(0, 5).join(','))
  // look kept: category colours, the Roadmap's stronger line, subtitles and numbers
  const rv = CV.toRoadmap(CATALOG)
  ok('C5 Library colours = old Library; Roadmap colours (line 0.45) = old Roadmap', eq(CV.toLibrary(CATALOG).cats.map((c) => [c.name, c.note, c.accent, c.line, c.text]), L.CATS_FALLBACK.map((c) => [c.name, c.note, c.accent, c.line, c.text])) &&
    eq(rv.map((c) => [c.name, c.note, c.accent, c.line, c.text]), R.CATS_FALLBACK.map((c) => [c.name, c.note, c.accent, c.line, c.text])))
  ok('C5b track numbers, names and subtitles = old Roadmap', eq(rv.flatMap((c) => c.tracks.map((t) => [t.n, t.name, t.sub])), R.CATS_FALLBACK.flatMap((c) => c.tracks.map((t) => [t.n, t.name, t.sub]))) &&
    eq(CV.toLibrary(CATALOG).tracks.map((t) => t.sub), L.SEED_FALLBACK.map((t) => L.SUBS[t.name])))

  // retire a middle resource in a test copy: every other row keeps its key (so its ticks and notes)
  const copy = structuredClone(CATALOG)
  copy.resources.find((r) => r.key === 's2-1-1').retired = true
  const before = new Map(CV.toLibrary(CATALOG).tracks.flatMap((t) => t.L.flat().map((r) => [r.key, r.title])))
  const after = CV.toLibrary(copy)
  const afterKeys = after.tracks.flatMap((t) => t.L.flat().map((r) => r.key))
  ok('C6 retiring s2-1-1: 131 live rows, each with the same key and title as before; s2-1-1 listed as retired',
    afterKeys.length === 131 && !afterKeys.includes('s2-1-1') && afterKeys.every((k) => before.get(k) === after.tracks.flatMap((t) => t.L.flat()).find((r) => r.key === k).title) && after.retired.has('s2-1-1'))
  ok('C6b the row after it (s2-1-2) keeps key s2-1-2, now drawn at position 1', after.tracks.find((t) => t.id === 2).L[1][1].key === 's2-1-2')

  ok('C7 links: only http(s) can be opened', CV.safeHref('https://a.b/c') === 'https://a.b/c' && CV.safeHref('javascript:alert(1)') === null && CV.safeHref('data:text/html,x') === null && CV.safeHref('https://a.b/"onmouseover=x') === 'https://a.b/%22onmouseover=x' && CV.safeHref(null) === null)
  const evil = structuredClone(CATALOG); evil.resources[0].url = 'javascript:alert(1)'
  const evil2 = structuredClone(CATALOG); evil2.resources[0].key = 'x"><img>'
  ok('C7b a live catalog with a javascript: link or a bad key is refused (the built-in copy stays)', !CV.validCatalog(evil) && !CV.validCatalog(evil2) && !CV.validCatalog({}) && !CV.validCatalog(null))

  // nit: catalog versions compare as numbers, part by part
  const vA = CV.versionAtLeast
  ok('C8 versions compare as numbers: 2026-12-23.10 is newer than .9; the same is "at least"; no version is never newer',
    typeof vA === 'function' && vA('2026-12-23.10', '2026-12-23.9') && !vA('2026-12-23.9', '2026-12-23.10') && vA('2026-12-23.1', '2026-12-23.1') && !vA('2026-12-23', '2026-12-23.1') && vA('2027-01-02.1', '2026-12-23.1') && !vA(undefined, '2026-12-23.1'))
  const app = rd('js/app.js')
  ok('C8b the page picks its first catalog with that numeric check (no string compare of versions)', /versionAtLeast\(cached\.body\.version, BUILTIN\.version\)/.test(app) && !/String\(cached\.body\.version\)\s*>=/.test(app))

  // nit: one link rule. What is saved (cleanUrl), what the Worker accepts and what opens (safeHref) agree.
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const inputs = ['https://a.com/"x"', "https://a.com/it's", 'https://a.com/a b', ' https://a.com/<b>', 'https://a.com/?q=`x`', 'HTTPS://A.COM/Path', 'https://a.com', 'https://例子.测试/路径']
    const saved = inputs.map((v) => M.cleanUrl(v))
    const items = saved.map((u, i) => ({ key: 'own:u17000000000' + String(i).padStart(2, '0'), data: { title: 'link ' + i, url: u }, deleted: false, base_rev: 0, edited_at: Date.now() }))
    const res = await putAll(B, tok, items)
    const bad = inputs.filter((v, i) => saved[i] === null || CV.safeHref(saved[i]) !== saved[i] || !res[i]?.ok)
    ok('C9 every cleaned link is kept by the Worker and opens as saved (quotes, a space, <>, backtick, IDN: 8 of 8)', bad.length === 0, JSON.stringify(bad.map((v) => [v, M.cleanUrl(v), CV.safeHref(M.cleanUrl(v))])))
    ok('C9b a link already written the standard way is kept as typed (no silent rewrite)', M.cleanUrl('https://a.com') === 'https://a.com' && M.cleanUrl('HTTPS://A.COM/Path') === 'HTTPS://A.COM/Path')
    ok('C9c an old saved link with a quote (accepted before) still opens on the page, escaped', CV.safeHref('https://a.com/"x"') === 'https://a.com/%22x%22')
  }
})

// ======================= the move (S5, S9) =======================
const KEYS = new Set(CATALOG.resources.map((r) => r.key))
const FIX = JSON.parse(fs.readFileSync(J('tests/fixtures/old-library-v1.json'), 'utf8'))
async function putAll (B, tok, items) {
  const out = []
  for (let i = 0; i < items.length; i += 100) {
    const r = await call(B, '/v1/items', { method: 'PUT', tok, body: { items: items.slice(i, i + 100) } })
    out.push(...r.body.results)
  }
  return out
}
async function serverRows (B, tok) { const r = await call(B, '/v1/items?since=0', { tok }); return r.body.items }
const asPut = (items, now = Date.now()) => items.map((it) => ({ key: it.key, data: it.data, deleted: false, base_rev: 0, edited_at: now }))
const after = (moved, rows) => (M.verifyMove ? M.verifyMove(moved, rows).after : M.countsAfter(moved, rows))

await safe('move', async () => {
  for (const [name, old] of Object.entries(FIX)) {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const m = M.mapV1(old, KEYS, Date.now())
    const res = await putAll(B, tok, asPut(m.items))
    const rows = await serverRows(B, tok)
    ok(`M1 fixture "${name}": every moved row accepted by the real Worker`, res.every((r) => r.ok), JSON.stringify(res.filter((r) => !r.ok)).slice(0, 300))
    ok(`M1b fixture "${name}": counts before = after (${JSON.stringify(m.before)})`, eq(m.before, after(m.items, rows)), JSON.stringify(after(m.items, rows)))
    if (M.v1PageCounts) ok(`M1c fixture "${name}": before = what the old page itself counted`, eq(m.before, M.v1PageCounts(old, KEYS)), JSON.stringify(M.v1PageCounts(old, KEYS)))
  }
  // S5: the reviewer's W4 case: a link with a space, a tab in a title
  const w4 = { added: [{ id: 'u1700000000000', title: 'My\tnotes', url: 'https://example.com/my page', skill: 'Python', cat: 0, level: 0, type: 'site' }],
    marks: { 's2-1-1': { done: true, star: true, note: 'keep', edit: { title: 'pandas', url: 'https://pandas.pydata.org/my docs', skill: 'Python', cat: 0, level: 1, type: 'doc' } }, u1700000000000: { done: true } } }
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const m = M.mapV1(w4, KEYS, Date.now())
    const res = await putAll(B, tok, asPut(m.items))
    const rows = await serverRows(B, tok)
    ok('S5a W4: both rows accepted (the link with a space and the tab are cleaned, not refused)', res.length === 2 && res.every((r) => r.ok), JSON.stringify(res.map((r) => r.ok ? 'applied' : r.error)))
    ok('S5b W4: counts before = after (2 done, 1 starred, 1 note, 1 edit, 1 own)', eq(m.before, { done: 2, star: 1, notes: 1, edits: 1, own: 1 }) && eq(m.before, after(m.items, rows)), JSON.stringify(after(m.items, rows)))
    const own = rows.find((r) => r.key === 'own:u1700000000000')
    ok('S5c W4: the title keeps its words ("My notes") and the link still works (space written as %20)', own?.data.title === 'My notes' && own?.data.url === 'https://example.com/my%20page')
  }
  // S5: bad links become null (the item stays), control characters go, lengths are clipped
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const big = 'x'.repeat(25000); const cjk = '漢'.repeat(15000) // 15,000 characters but 45 KB: over the 32 KB row cap
    const old = { added: [
      { id: 'u1', title: 'Bad link', url: 'javascript:alert(1)', skill: 'AI', cat: 3, level: 2, type: 'site' },
      { id: 'u2', title: 'ftp link', url: 'ftp://files.example.com/a', skill: 'AI', cat: 3, level: 0, type: 'doc' },
      { id: 'u3', title: 'T'.repeat(400), url: 'not a url', skill: 'S'.repeat(120), cat: 3, level: 1, type: 'a-very-long-type-name-here' },
      { id: 'u4', title: '\u0007\u0001', url: null, skill: 'AI', cat: 'x', level: 7, type: '' },
    ], marks: { u1: { done: true, note: 'line one\nline two\u0000\u001b' }, 's0-0-0': { note: big, star: true }, 's0-0-1': { note: cjk }, 's0-0-2': { done: true, edit: { title: '\u0000', url: 'https://ok.example.com/', type: '' } } } }
    const m = M.mapV1(old, KEYS, Date.now())
    const res = await putAll(B, tok, asPut(m.items))
    const rows = await serverRows(B, tok)
    const r = (k) => rows.find((x) => x.key === k)?.data
    ok('S5d every cleaned row is accepted by the real Worker (7 of 7)', res.length === 7 && res.every((x) => x.ok), JSON.stringify(res.filter((x) => !x.ok).map((x) => x.key + ': ' + x.error)))
    ok('S5e a javascript:, ftp: or broken link becomes null; the item is kept', r('own:u1')?.url === null && r('own:u2')?.url === null && r('own:u3')?.url === null && r('own:u1')?.title === 'Bad link')
    ok('S5f control characters removed (notes keep their new lines)', r('own:u1')?.note === 'line one\nline two' && !/[\u0000-\u001f]/.test(r('own:u4')?.title || ''))
    ok('S5g lengths clipped: title 300, skill 80, type 20, note 20,000, a 45 KB note fits 32 KB', r('own:u3')?.title.length === 300 && r('own:u3')?.skill.length === 80 && r('own:u3')?.type.length === 20 && r('res:s0-0-0')?.note.length === 20000 && new TextEncoder().encode(JSON.stringify(r('res:s0-0-1'))).length <= 32768)
    ok('S5h an empty title becomes "Untitled"; a bad level/category falls back; an empty edited title keeps the catalog\'s', r('own:u4')?.title === 'Untitled' && r('own:u4')?.level === 0 && r('own:u4')?.cat === 0 && r('res:s0-0-2')?.edit && !('title' in r('res:s0-0-2').edit) && r('res:s0-0-2').edit.url === 'https://ok.example.com/')
    ok('S5i counts before = after (4 own, 2 done, 1 starred, 3 notes, 1 edit)', eq(m.before, after(m.items, rows)) && eq(m.before, { done: 2, star: 1, notes: 3, edits: 1, own: 4 }), JSON.stringify([m.before, after(m.items, rows)]))
  }
  // S9: backupOnce
  {
    const store = new Map(); const ls = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) }
    ok('S9a backupOnce exists', typeof M.backupOnce === 'function')
    if (M.backupOnce) {
      ok('S9b no old value: nothing saved', eq(M.backupOnce(ls, 1), { saved: false, why: 'none' }) && !store.has(M.BACKUP_KEY))
      store.set(M.OLD_KEY, '{"marks":{"s0-0-0":{"done":true}}}')
      const r1 = M.backupOnce(ls, 111)
      ok('S9c first call saves the raw old value with the time', r1.saved && JSON.parse(store.get(M.BACKUP_KEY)).raw === '{"marks":{"s0-0-0":{"done":true}}}' && JSON.parse(store.get(M.BACKUP_KEY)).at === 111)
      store.set(M.OLD_KEY, '{"marks":{}}') // the old value changes later (e.g. an old cached page)
      const r2 = M.backupOnce(ls, 222)
      ok('S9d second call never overwrites the backup', !r2.saved && r2.why === 'exists' && JSON.parse(store.get(M.BACKUP_KEY)).at === 111)
      ok('S9e the old key is never deleted', store.has(M.OLD_KEY))
      const full = { getItem: (k) => (k === M.OLD_KEY ? '{}' : null), setItem: () => { throw new Error('QuotaExceededError') } }
      ok('S9f storage full: reports "storage" and writes nothing', eq(M.backupOnce(full), { saved: false, why: 'storage' }))
    }
  }
  // S9: a second device merges into what Knowledge already holds, never overwrites
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const devA = { added: [], marks: { 's0-0-0': { done: true }, 's0-0-1': { note: 'from A' } } }
    const devB = { added: [{ id: 'u1700000000001', title: 'B own', url: 'https://b.example.com', skill: 'AI', cat: 3, level: 0, type: 'doc' }], marks: { 's0-0-0': { star: true }, 's0-0-1': { note: 'from B' }, 's0-0-2': { done: true } } }
    const mA = M.mapV1(devA, KEYS, Date.now())
    await moveLikeThePage(B, tok, mA)
    const mB = M.mapV1(devB, KEYS, Date.now())
    await moveLikeThePage(B, tok, mB)
    const rows = await serverRows(B, tok)
    const r = (k) => rows.find((x) => x.key === k)?.data || {}
    ok('S9g device B\'s star joins device A\'s tick on the same resource (merge, not "Knowledge copy kept" alone)', r('res:s0-0-0').done === true && r('res:s0-0-0').star === true, JSON.stringify(r('res:s0-0-0')))
    ok('S9h a clash keeps Knowledge\'s copy (A\'s note), never overwritten', r('res:s0-0-1').note === 'from A')
    ok('S9i device B\'s new rows arrive (s0-0-2 done, its own resource)', r('res:s0-0-2').done === true && r('own:u1700000000001').title === 'B own')
    const v = M.verifyMove ? M.verifyMove(mB.items, rows) : { after: M.countsAfter(mB.items, rows), kept: [] }
    ok('S9j device B: counts before = after, and the one kept clash is reported', eq(mB.before, v.after) && v.kept.length === 1, JSON.stringify([mB.before, v.after, v.kept]))
  }
  if (M.verifyMove) {
    const moved = [{ key: 'res:s0-0-0', data: { done: true } }, { key: 'own:u5', data: { title: 'x', type: 'doc', cat: 0, level: 0 } }]
    const v = M.verifyMove(moved, [{ key: 'res:s0-0-0', data: { ft: { done: 5 } }, deleted: false }, { key: 'own:u5', data: { title: 'x', ft: { del: 9 } }, deleted: true }])
    ok('M2 an untick or delete after the move is "changed on purpose", not missing', v.changed.length === 2 && v.missing.length === 0)
    const v2 = M.verifyMove(moved, [])
    ok('M3 rows that never arrived are reported as missing (shown in words)', v2.missing.length === 2 && !M.moveSentence(M.countsOf(moved), v2).same && /did not arrive/.test(M.moveSentence(M.countsOf(moved), v2).text))
    ok('M4 the sentence the owner sees', M.moveSentence({ done: 3, star: 2, notes: 2, edits: 0, own: 1 }, { after: { done: 3, star: 2, notes: 2, edits: 0, own: 1 }, kept: [], changed: [], missing: [] }).text === 'Moved: 3 done, 2 starred, 2 notes, 1 own resource: the same as before.')
    ok('M5 a broken old value moves nothing (stays in the backup)', M.parseOld('{not json') === null && M.parseOld('42') === null && M.parseOld(null) === null)
  }
})

/** The page's way: the moved values fill gaps in this device's store, then the store syncs. */
async function moveLikeThePage (B, tok, m) {
  if (!M.backupOnce) { await putAll(B, tok, asPut(m.items)); return } // the old reference module: create only
  const store = new S.Store({ adapter: S.memoryAdapter(), api: localApi(B) })
  await store.open()
  await store.fillGaps(m.items)
  const r = await store.sync(async () => tok)
  if (!r.ok) throw new Error('sync failed: ' + r.code)
}

// ======================= the store: merge, stale writes, offline, two devices =======================
function localApi (B, state = { mode: 'up' }) {
  const fetchFn = async (url, init) => {
    if (state.mode === 'down') throw new TypeError('Failed to fetch')
    const h = { ...init.headers, Origin: 'https://yapseng98.github.io' }
    const r = await B.handle(new Request(url, { method: init.method, headers: h, body: init.body }))
    if (state.mode === '503') return new Response(JSON.stringify({ code: 'db', error: 'down' }), { status: 503 })
    return r
  }
  return A.createApi({ base: 'https://lively-cloud-d5df.yapharden13.workers.dev', fetchFn })
}
const dev = async (B, net, adapter = S.memoryAdapter(), clock) => { const s = new S.Store({ adapter, api: localApi(B, net), ...(clock ? { now: clock } : {}) }); await s.open(); return s }

await safe('store', async () => {
  // merge rules
  {
    const a = { data: { done: true, ft: { done: 200 } }, deleted: false }
    const b = { data: { note: 'n', ft: { note: 100 } }, deleted: false }
    const m = S.mergeRows(a, b)
    ok('T1 a tick on one device and a note on another both survive the merge', m.data.done === true && m.data.note === 'n' && !m.same)
    const m2 = S.mergeRows({ data: { note: 'old', ft: { note: 50 } } }, { data: { note: 'new', ft: { note: 60 } } })
    ok('T1b the newer edit of the same field wins', m2.data.note === 'new' && m2.same)
    const m3 = S.mergeRows({ data: { note: 'moved' } }, { data: { done: true, ft: { done: 5 } } })
    ok('T2 an untimed (moved) value fills a gap', m3.data.note === 'moved' && m3.data.done === true)
    const m4 = S.mergeRows({ data: { note: 'moved' } }, { data: { note: 'kept' } })
    ok('T2b an untimed value never replaces Knowledge\'s value', m4.data.note === 'kept' && m4.same)
    const m5 = S.mergeRows({ data: { note: 'moved' } }, { data: { ft: { note: 7 } } })
    ok('T2c a value cleared on purpose (timed) is not brought back by a moved value', !('note' in m5.data))
    const m6 = S.mergeRows({ data: { title: 'B edit', ft: { own: 10 } }, deleted: false }, { data: { title: 'x', ft: { own: 5, del: 20 } }, deleted: true })
    ok('T2d a later delete wins over an earlier edit', m6.deleted === true && m6.data.title === 'B edit')
    const m7 = S.mergeRows({ data: { tags: ['a'], ft: { tags: 9 } } }, { data: { tags: ['b'], estimate: 3 } })
    ok('T2e fields this page does not know yet are kept (a newer page\'s data is safe)', eq(m7.data.tags, ['a']) && m7.data.estimate === 3)
  }
  {
    const d1 = S.applyEdit({ done: true, note: 'x', ft: { done: 10, note: 10 } }, (d) => { d.note = 'y' }, 100)
    ok('T3 an edit stamps only the group it changed', d1.ft.note === 100 && d1.ft.done === 10 && d1.note === 'y')
    const d2 = S.applyEdit(d1, (d) => { d.note = 'z' }, 50) // the clock went back
    ok('T3b the stamp always rises, even if the clock goes back', d2.ft.note === 101)
  }
  // stale write refused, handled by merge (real Worker)
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const A1 = await dev(B); const B1 = await dev(B)
    await A1.edit('res:s1-0-0', (d) => { d.done = true }); await A1.sync(async () => tok)
    await B1.sync(async () => tok)
    ok('T4 both devices start at rev 1', A1.rows.get('res:s1-0-0').rev === 1 && B1.rows.get('res:s1-0-0').rev === 1)
    await A1.edit('res:s1-0-0', (d) => { d.star = true }); await A1.sync(async () => tok) // rev 2
    await B1.edit('res:s1-0-0', (d) => { d.note = 'from B' }) // B still thinks rev 1
    const direct = await call(B, '/v1/items', { method: 'PUT', tok, body: { items: [{ key: 'res:s1-0-0', data: { note: 'stale' }, base_rev: 1, edited_at: Date.now() }] } })
    ok('T4b the Worker refuses the stale write (base_rev 1 < rev 2) with the current row', direct.body.results[0].code === 'conflict' && direct.body.results[0].current.rev === 2)
    const r = await B1.sync(async () => tok)
    const row = (await serverRows(B, tok)).find((x) => x.key === 'res:s1-0-0')
    ok('T4c the stale device merges and sends again: tick, star and note all kept (rev 3)', r.ok && r.conflicts === 1 && row.rev === 3 && row.data.done && row.data.star && row.data.note === 'from B', JSON.stringify(row))
    await A1.sync(async () => tok)
    ok('T4d the first device then sees the merged row', A1.get('res:s1-0-0').note === 'from B' && A1.pending() === 0)
  }
  // two devices
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const lap = await dev(B); const phone = await dev(B)
    await lap.edit('res:s4-2-1', (d) => { d.done = true; d.doneAt = Date.now() })
    await lap.sync(async () => tok)
    await phone.sync(async () => tok)
    ok('T5 a tick on laptop A shows on phone B after its next sync', phone.get('res:s4-2-1')?.done === true)
    await phone.edit('own:u1800000000000', (d) => Object.assign(d, { title: 'Phone add', url: null, type: 'doc', skill: 'Python', cat: 0, level: 1 }))
    await phone.sync(async () => tok); await lap.sync(async () => tok)
    ok('T5b an own resource added on the phone appears on the laptop', lap.get('own:u1800000000000')?.title === 'Phone add')
    await lap.edit('own:u1800000000000', null, true); await lap.sync(async () => tok); await phone.sync(async () => tok)
    ok('T5c deleting it on the laptop removes it on the phone (a flag, never a lost row)', phone.get('own:u1800000000000') === null && phone.rows.get('own:u1800000000000').deleted === true)
  }
  // offline, then online
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const net = { mode: 'down' }; const adapter = S.memoryAdapter()
    const s1 = await dev(B, net, adapter)
    await s1.edit('res:s5-0-0', (d) => { d.done = true })
    const r1 = await s1.sync(async () => tok)
    ok('T6 offline: the sync says offline (not "saved"), the change waits', !r1.ok && s1.status.phase === 'offline' && s1.pending() === 1 && A.problemText(s1.status.error) === 'Saved on this device; syncs when Knowledge is back.')
    const s2 = await dev(B, net, adapter) // a reload on the same device
    ok('T6b after a reload the tick is still there and still waiting', s2.get('res:s5-0-0')?.done === true && s2.pending() === 1)
    net.mode = 'up'
    const r2 = await s2.sync(async () => tok)
    const row = (await serverRows(B, tok)).find((x) => x.key === 'res:s5-0-0')
    ok('T6c back online: it syncs once, nothing left waiting', r2.ok && s2.pending() === 0 && row?.data.done === true && row.rev === 1)
    net.mode = '503'
    await s2.edit('res:s5-0-1', (d) => { d.star = true })
    const r3 = await s2.sync(async () => tok)
    ok('T6d the Worker answering 503 is the same: offline, kept, waiting', !r3.ok && s2.status.phase === 'offline' && s2.pending() === 1)
  }
  // who may sync
  {
    const B = await backend(); const other = token(OTHER); B.valid.add(other)
    const s = await dev(B)
    await s.edit('res:s0-0-0', (d) => { d.done = true })
    const r = await s.sync(async () => other)
    ok('T7 another Planner account: 403, nothing stored in Knowledge, the change stays on the device', !r.ok && r.code === 'not_allowed' && s.status.phase === 'denied' && B.D.db.prepare('select count(*) n from kms_items').get().n === 0 && s.pending() === 1)
    const none = await s.sync(async () => null)
    ok('T7b signed out: no Worker call, phase "local"', !none.ok && none.code === 'signed-out' && s.status.phase === 'local')
    const B2 = await backend(); const fresh = token(OWNER); const expired = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.bad'
    B2.valid.add(fresh)
    const s3 = await dev(B2)
    await s3.edit('res:s0-0-0', (d) => { d.done = true })
    let asked = 0
    const r3 = await s3.sync(async (force) => { asked++; return force ? fresh : expired })
    ok('T7c an expired token (401) gets one fresh token, then the sync works', r3.ok && asked === 2 && s3.pending() === 0)
  }
  // the database was rebuilt (undo + paste again): rows come back from this device
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const s = await dev(B)
    await s.edit('res:s3-0-0', (d) => { d.done = true }); await s.sync(async () => tok)
    B.D.db.exec('delete from kms_items')
    await s.edit('res:s3-0-0', (d) => { d.note = 'after rebuild' })
    s.checked = false
    const r = await s.sync(async () => tok)
    const row = (await serverRows(B, tok)).find((x) => x.key === 'res:s3-0-0')
    ok('T8 a rebuilt database: the row is created again from this device (tick and note)', r.ok && row?.data.done === true && row.data.note === 'after rebuild')
  }
  // a refused row never blocks the rest, and is not retried in a loop
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const s = await dev(B)
    await s.edit('res:nope-9-9', (d) => { d.done = true })
    await s.edit('res:s6-1-0', (d) => { d.done = true })
    const r = await s.sync(async () => tok)
    ok('T9 a row the Worker refuses ("no such catalog row") stays on the device with its reason; the other row is saved', r.ok && r.invalid === 1 && s.invalid()[0]?.error === 'no such catalog row' && s.rows.get('res:s6-1-0').dirty === false)
    const puts = B.calls.filter((c) => c.method === 'PUT').length
    await s.sync(async () => tok)
    ok('T9b it is not sent again until it changes', B.calls.filter((c) => c.method === 'PUT').length === puts)
  }
  // a change made while a send is on its way stays waiting
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const s = await dev(B)
    await s.sync(async () => tok) // the first sync asks /v1/me; the hook must land inside the PUT
    await s.edit('res:s7-0-0', (d) => { d.done = true })
    let during
    B.D.hook = () => { during = s.edit('res:s7-0-0', (d) => { d.note = 'typed during the send' }) }
    const puts0 = B.calls.filter((c) => c.method === 'PUT').length
    const r = await s.sync(async () => tok)
    await during
    const row = (await serverRows(B, tok)).find((x) => x.key === 'res:s7-0-0')
    ok('T10 an edit made while a send is on its way is not marked sent by it: a second send carries it (rev 2)', r.ok && B.calls.filter((c) => c.method === 'PUT').length - puts0 === 2 && row.rev === 2 && row.data.note === 'typed during the send' && row.data.done === true)
    ok('T10b nothing left waiting afterwards', s.pending() === 0)
  }
  // two quick taps
  {
    const B = await backend()
    const s = await dev(B)
    await Promise.all([s.edit('res:s8-0-0', (d) => { d.done = !d.done }), s.edit('res:s8-0-0', (d) => { d.done = !d.done })])
    ok('T11 two quick taps on one box: two changes (back to not done), never one lost', !s.get('res:s8-0-0')?.done)
  }
  // many rows: chunks of at most 100
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const s = await dev(B)
    const keys = CATALOG.resources.map((r) => 'res:' + r.key).concat(CATALOG.topics.slice(0, 118).map((t) => 'top:' + t.key))
    await s.editMany(keys.map((k) => ({ key: k, mutate: (d) => { d.done = true } })))
    const r = await s.sync(async () => tok)
    const puts = B.calls.filter((c) => c.method === 'PUT').length
    ok('T12 250 changes go in 3 sends (≤ 100 each) and all arrive', r.ok && r.pushed === 250 && puts === 3 && B.D.db.prepare('select count(*) n from kms_items').get().n === 250)
  }

  // S1: the size cap counts bytes as sent (UTF-8), not characters
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const sizes = []
    const api = localApi(B); const put = api.putItems
    api.putItems = (items, t) => { sizes.push(Buffer.byteLength(JSON.stringify({ items }))); return put(items, t) }
    const s = new S.Store({ adapter: S.memoryAdapter(), api }); await s.open()
    const note = '学习笔记'.repeat(250) // 1,000 characters = 3,000 bytes
    await s.editMany(CATALOG.resources.slice(0, 100).map((r) => ({ key: 'res:' + r.key, mutate: (d) => { d.note = note } })))
    const r = await s.sync(async () => tok)
    ok('T13 100 Chinese notes (3,000 bytes each): every send is under the Worker\'s 262,144 bytes, all 100 arrive, nothing waiting', r.ok && s.pending() === 0 && B.D.db.prepare('select count(*) n from kms_items').get().n === 100 && sizes.length >= 2 && sizes.every((n) => n <= 262_144), JSON.stringify({ ok: r.ok, code: r.code, sizes, pending: s.pending() }))
  }
  // S1: a "too large" answer halves the batch; one row too large alone stays with its reason, the rest syncs
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const api = localApi(B); const put = api.putItems; const sends = []
    api.putItems = (items, t) => { // a Worker with a 20,000-byte cap
      const n = Buffer.byteLength(JSON.stringify({ items })); sends.push([items.length, n])
      if (n > 20_000) return Promise.reject(new A.ApiError('too_large', 413, 'Request too large (max 20000 bytes)', false))
      return put(items, t)
    }
    const s = new S.Store({ adapter: S.memoryAdapter(), api }); await s.open()
    await s.editMany(CATALOG.resources.slice(0, 40).map((r) => ({ key: 'res:' + r.key, mutate: (d) => { d.note = 'note '.repeat(200) } }))) // ~1 KB each, 40 KB in all
    await s.edit('res:' + CATALOG.resources[40].key, (d) => { d.note = 'x'.repeat(19_990) }) // over 20,000 bytes alone
    const r = await s.sync(async () => tok)
    const inv = s.invalid()
    ok('T13b a 413 "too large" halves the batch until it fits: the 40 small rows all arrive', r.ok && B.D.db.prepare('select count(*) n from kms_items').get().n === 40 && sends.some(([k, n]) => n > 20_000), JSON.stringify({ ok: r.ok, code: r.code, sends: sends.slice(0, 8) }))
    ok('T13c the one row too large alone stays on this device with its reason; sync is not blocked', inv.length === 1 && inv[0].key === 'res:' + CATALOG.resources[40].key && /too large/.test(inv[0].error) && s.status.phase === 'synced', JSON.stringify(inv))
  }

  // S2: a device with a fast clock can't make an older edit win
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    const netA = { mode: 'up' }
    const adA = S.memoryAdapter()
    const devA = await dev(B, netA, adA, () => Date.now() + 24 * 3600e3) // clock 1 day fast
    const devB = await dev(B)
    const gt = async () => tok
    await devB.edit('res:s2-0-0', (d) => { d.note = 'start' }); await devB.sync(gt); await devA.sync(gt)
    netA.mode = 'down'
    await devA.edit('res:s2-0-0', (d) => { d.note = 'A: older edit' }); await devA.sync(gt)
    const t0 = Date.now(); while (Date.now() - t0 < 30) await new Promise((resolve) => setImmediate(resolve)) // real time moves on
    await devB.edit('res:s2-0-0', (d) => { d.note = 'B: newer edit' }); await devB.sync(gt)
    netA.mode = 'up'; await devA.sync(gt); await devB.sync(gt)
    const row = (await serverRows(B, tok)).find((x) => x.key === 'res:s2-0-0')
    ok('T14 a fast clock (1 day ahead): the newer edit on the other device is kept, the older one does not overwrite it', row?.data.note === 'B: newer edit' && devA.get('res:s2-0-0')?.note === 'B: newer edit', JSON.stringify(row?.data))
    const re = await dev(B, netA, adA, () => Date.now() + 24 * 3600e3)
    ok('T14b the clock offset from /v1/me server_time is kept on the device (about -1 day)', Math.abs((re.offset ?? 0) + 24 * 3600e3) < 5000, String(re.offset))
  }
  {
    const now = 1_800_000_000_000
    const m = S.mergeRows({ data: { note: 'mine', ft: { note: now } } }, { data: { note: 'fast clock', ft: { note: now + 24 * 3600e3 } }, server_at: now - 180_000 }) // stored 3 minutes ago
    ok('T14c merge caps the Worker copy\'s times at its server_at + 2 minutes (a day-ahead stamp loses to a real newer one)', m.data.note === 'mine' && m.data.ft.note === now && !m.same, JSON.stringify(m.data))
    const e = S.applyEdit({ note: 'a', ft: { note: now + 1e9 } }, (d) => { d.note = 'b' }, now)
    ok('T14d a new stamp is never more than 2 minutes past now, even after a far-ahead one', e.ft.note === now + 120_000, String(e.ft.note))
    const f = S.applyEdit({ note: 'a' }, (d) => { d.ft = { note: now + 1e9, done: 1 }; d.note = 'b' }, now)
    ok('T14e ft is reserved: an edit can\'t write its own edit times', f.ft.note === now && !('done' in f.ft), JSON.stringify(f.ft))
  }

  // S3: two tabs on one device (shared store): a send in tab B never overwrites a newer edit saved by tab A
  {
    const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
    let hook = null
    const api = A.createApi({ base: 'https://lively-cloud-d5df.yapharden13.workers.dev', fetchFn: async (url, init) => {
      const r = await B.handle(new Request(url, { method: init.method, headers: { ...init.headers, Origin: 'https://yapseng98.github.io' }, body: init.body }))
      if (hook && init.method === 'PUT') { const h = hook; hook = null; await h() } // the answer is on its way back
      return r
    } })
    const shared = S.memoryAdapter()
    const q = { A: 0, B: 0 } // BroadcastChannel is async: messages are delivered when the test says
    const tabA = new S.Store({ adapter: shared, api, channel: { postMessage: () => { q.B++ }, onmessage: null } })
    const tabB = new S.Store({ adapter: shared, api, channel: { postMessage: () => { q.A++ }, onmessage: null } })
    await tabA.open(); await tabB.open()
    const deliver = async (to) => { const st = to === 'A' ? tabA : tabB; while (q[to]) { q[to]--; await st.reload() } }
    const gt = async () => tok
    await tabA.edit('res:s2-0-0', (d) => { d.done = true }); await deliver('B')
    hook = async () => { await tabA.edit('res:s2-0-0', (d) => { d.note = 'my note' }) }
    await tabB.sync(gt)
    const kept = await shared.get('res:s2-0-0')
    ok('T15 tab B\'s send does not overwrite the note tab A saved meanwhile (the device copy keeps it)', kept?.data.note === 'my note' && kept.data.done === true, JSON.stringify(kept))
    await deliver('A'); await deliver('B')
    await tabA.sync(gt); await tabB.sync(gt)
    const row = (await serverRows(B, tok)).find((x) => x.key === 'res:s2-0-0')
    ok('T15b …and it reaches Knowledge with the tick; both tabs show it, nothing waiting', row?.data.note === 'my note' && row.data.done === true && tabA.get('res:s2-0-0')?.note === 'my note' && tabB.get('res:s2-0-0')?.note === 'my note' && tabA.pending() === 0, JSON.stringify(row?.data))
    const ad = S.memoryAdapter()
    await ad.putRows([{ key: 'k', data: { v: 'new' }, lv: 5 }])
    const back = await ad.putRows([{ key: 'k', data: { v: 'old' }, lv: 3 }, { key: 'k2', data: { v: 'x' }, lv: 1 }])
    ok('T15c the device store keeps a row saved later (higher lv) and hands it back; other rows are written', (await ad.get('k')).data.v === 'new' && Array.isArray(back) && back.length === 1 && back[0].data.v === 'new' && (await ad.get('k2'))?.data.v === 'x')
  }
})

// ======================= what both pages share (app.js) =======================
await safe('app', async () => {
  ok('P1 the Sync now toast counts refused changes apart from waiting ones', typeof A.syncDoneText === 'function' &&
    A.syncDoneText(0, 0) === 'Synced with Knowledge' && A.syncDoneText(2, 0) === '2 changes still waiting to send' &&
    A.syncDoneText(0, 1) === '1 change not accepted (kept on this device)' && A.syncDoneText(1, 2) === '1 change still waiting to send · 2 changes not accepted (kept on this device)')
  ok('P1b the page uses it with waiting = pending − refused', /syncDoneText\(store\.pending\(\) - refused, refused\)/.test(rd('js/app.js')))

  // the move's step 2 runs once even when two syncs end together (one read-back, one record)
  const mem = new Map()
  const fakeLs = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)) }, removeItem: (k) => { mem.delete(k) } }
  const B = await backend(); const tok = token(OWNER); B.valid.add(tok)
  const saved = {}; for (const k of ['window', 'localStorage', 'document', 'supabase', 'fetch']) saved[k] = Object.getOwnPropertyDescriptor(globalThis, k)
  const W = 'https://lively-cloud-d5df.yapharden13.workers.dev'
  const prevFetch = globalThis.fetch
  try {
    Object.defineProperty(globalThis, 'localStorage', { value: fakeLs, configurable: true, writable: true })
    Object.defineProperty(globalThis, 'window', { value: globalThis, configurable: true, writable: true })
    Object.defineProperty(globalThis, 'document', { value: { getElementById: () => null }, configurable: true, writable: true })
    globalThis.supabase = { createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: tok, user: { email: 'owner@planner-account.com' } } } }) } }) }
    globalThis.fetch = async (url, init = {}) => String(url).startsWith(W) ? B.handle(new Request(url, { method: init.method || 'GET', headers: { ...(init.headers || {}), Origin: 'https://yapseng98.github.io' }, body: init.body })) : prevFetch(url, init)
    const APP = await imp('js/app.js')
    fakeLs.setItem(M.OLD_KEY, JSON.stringify({ added: [], marks: { 's0-0-0': { done: true }, 's0-0-1': { star: true } } }))
    const store = new S.Store({ adapter: S.memoryAdapter(), api: localApi(B) }); await store.open()
    await APP.importOldCopy(store, KEYS)
    await store.sync(async () => tok)
    const gets0 = B.calls.filter((c) => /\/v1\/items\?since=0$/.test(c.url)).length
    await Promise.all([APP.finishMove(store, KEYS), APP.finishMove(store, KEYS)])
    const gets = B.calls.filter((c) => /\/v1\/items\?since=0$/.test(c.url)).length - gets0
    const cfg = store.list().filter((r) => r.key.startsWith('cfg:import.'))
    const lv = store.rows.get(cfg[0]?.key)?.data
    ok('P2 finishMove twice at once: one read-back and one cfg:import record (the move is checked once)', gets === 1 && cfg.length === 1 && JSON.parse(fakeLs.getItem(M.DONE_KEY) || 'null')?.same === true, JSON.stringify({ gets, cfg: cfg.length, lv }))
  } finally {
    globalThis.fetch = prevFetch
    for (const [k, d] of Object.entries(saved)) { if (k === 'fetch') continue; if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k] }
  }
})

console.log(`\n${passes} passed, ${fails} failed`)
process.exit(fails ? 1 : 0)
