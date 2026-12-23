// The keyed catalog (js/catalog.js = GET /v1/catalog) shaped for the two pages. Every resource is found
// by its frozen key ("s2-1-1"), never by its position, so a removed (retired) row can't shift the
// ticks and notes of the rows after it.

const KEY = /^[A-Za-z0-9._-]{1,60}$/
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi
const isStr = (v, max) => typeof v === 'string' && v.length <= max

/**
 * A web link the page may save and open, or null: http(s) only, readable by the browser's own parser
 * (new URL), no spaces or quotes, at most 2,000 characters. A link already written that way is kept as
 * typed; any other is written the standard way (new URL().href, with ' and ` also escaped). What is
 * saved (cleanUrl), what the Worker accepts (http(s), no spaces, 2,000) and what opens (safeHref) agree.
 */
export function normUrl (v) {
  if (typeof v !== 'string') return null
  let u
  try { u = new URL(v.trim()) } catch { return null }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  const clean = (s) => s.length <= 2000 && /^https?:\/\/[^\s"'<>`]+$/i.test(s)
  if (clean(v)) return v
  const href = u.href.replace(/'/g, '%27').replace(/`/g, '%60')
  return clean(href) ? href : null
}

/** A link the page may open: http(s) only, else null (no javascript: or data: links, ever). */
export const safeHref = (url) => normUrl(url)

/** Is catalog version a the same as or newer than b? Numbers part by part ("2026-12-23.10" > "2026-12-23.9"). */
export function versionAtLeast (a, b) {
  const parts = (v) => String(v ?? '').split(/\D+/).filter(Boolean).map(Number)
  const pa = parts(a); const pb = parts(b)
  if (!pa.length) return false
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const x = pa[i] || 0; const y = pb[i] || 0; if (x !== y) return x > y }
  return true
}

/** Is this a catalog the pages can draw? (A broken live answer is ignored; the built-in copy stays.) */
export function validCatalog (c) {
  if (!c || typeof c !== 'object' || !Array.isArray(c.categories) || !Array.isArray(c.tracks) || !Array.isArray(c.resources) || !Array.isArray(c.topics)) return false
  if (!c.categories.length || !c.tracks.length || !c.resources.length) return false
  const cats = new Set(); const tracks = new Set()
  for (const k of c.categories) { if (!isInt(k.id, 0, 99) || !isStr(k.name, 80) || !isStr(k.note, 200) || !isStr(k.accent, 40) || !isStr(k.line, 60) || !isStr(k.text, 40)) return false; cats.add(k.id) }
  for (const t of c.tracks) { if (!isInt(t.id, 0, 999) || !isInt(t.n, 1, 1000) || !isStr(t.name, 80) || !isStr(t.sub, 200) || !cats.has(t.cat)) return false; tracks.add(t.id) }
  for (const r of c.resources) {
    if (!KEY.test(r.key || '') || !tracks.has(r.track) || !isInt(r.level, 0, 2) || !isInt(r.pos, 0, 999) || !isStr(r.title, 300) || !r.title) return false
    if (r.url !== null && !safeHref(r.url)) return false
    if (!isStr(r.type, 20) || (r.label !== null && r.label !== undefined && !isStr(r.label, 300))) return false
  }
  for (const t of c.topics) if (!KEY.test(t.key || '') || !tracks.has(t.track) || !isInt(t.level, 0, 2) || !isStr(t.text, 300)) return false
  return true
}

// Colours are plain CSS values from the catalog; only safe characters reach a style attribute.
const cssColour = (v, fallback) => (typeof v === 'string' && /^[#(),.%\w\s-]{1,60}$/.test(v) ? v : fallback)

/** Library shape: categories, tracks in order with their 3 levels of resources (live rows only). */
export function toLibrary (c) {
  const cats = [...c.categories].sort((a, b) => a.id - b.id).map((k) => ({ id: k.id, name: k.name, note: k.note, accent: cssColour(k.accent, '#888'), line: cssColour(k.line, 'rgba(255,255,255,0.2)'), text: cssColour(k.text, '#ccc') }))
  const tracks = [...c.tracks].sort((a, b) => a.n - b.n).map((t) => ({ id: t.id, n: t.n, name: t.name, sub: t.sub, cat: t.cat, L: [[], [], []] }))
  const byId = new Map(tracks.map((t) => [t.id, t]))
  const live = c.resources.filter((r) => !r.retired).sort((a, b) => a.track - b.track || a.level - b.level || a.pos - b.pos)
  for (const r of live) byId.get(r.track)?.L[r.level].push({ key: r.key, title: r.title, url: r.url, type: r.type })
  const retired = new Map(c.resources.filter((r) => r.retired).map((r) => [r.key, { key: r.key, title: r.title, url: r.url, type: r.type, track: r.track, level: r.level }]))
  return { cats, tracks, retired, keys: new Set(c.resources.map((r) => r.key)), version: c.version }
}

/** Roadmap shape (as its old CATS_FALLBACK): categories -> tracks -> levels { b: topics, s: sources }.
    The Roadmap draws its category line a little stronger (alpha 0.45, index.html at 803e684). */
export function toRoadmap (c) {
  const L = toLibrary(c)
  const topics = c.topics.filter((t) => !t.retired).sort((a, b) => a.track - b.track || a.level - b.level || a.pos - b.pos)
  const label = new Map(c.resources.map((r) => [r.key, r.label || r.title]))
  return L.cats.map((k) => ({
    id: k.id, name: k.name, note: k.note, accent: k.accent, line: k.line.replace(/,\s*0?\.30\)\s*$/, ',0.45)'), text: k.text,
    tracks: L.tracks.filter((t) => t.cat === k.id).map((t) => ({
      id: t.id, n: t.n, name: t.name, sub: t.sub,
      levels: [0, 1, 2].map((lv) => ({
        b: topics.filter((x) => x.track === t.id && x.level === lv).map((x) => x.text),
        s: t.L[lv].map((r) => ({ key: r.key, label: label.get(r.key), url: r.url })),
      })),
    })),
  }))
}
