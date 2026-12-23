// Moving the browser's old progress (localStorage "kms-library-v1") into Knowledge v2, once per device.
// Built on the Architect's reference kms-api/migrate-v1.mjs (design §10), plus the Code Reviewer's:
//   S5: every value is cleaned to the Worker's rules first (a bad link becomes null but the item stays,
//       control characters are removed, lengths are clipped), so the counts before = after;
//   S9: backupOnce() saves the old value once and never overwrites it; a second device MERGES into what
//       Knowledge already holds (fills gaps, keeps Knowledge's copy on a clash), never overwrites.
// Browser and Node; its only import is the link rule shared with the pages (catalog-view.js).
//
// Old shape (library.html at 803e684): { added: [ {id:"u<ms>", title, url, skill, cat, level, type} ],
//   marks: { "<id>": { done?, star?, note?, edit?: {title,url,skill,cat,level,type} } } }
// Catalog ids were positions "s<track>-<level>-<pos>". The keys were frozen on 2026-12-23 at exactly
// those ids, so "s2-1-1" -> item "res:s2-1-1". Own resources "u<ms>" -> "own:u<ms>".

import { normUrl } from './catalog-view.js'

export const OLD_KEY = 'kms-library-v1' // never deleted
export const BACKUP_KEY = 'kms2:backup-v1' // save-once copy of the old value: { at, raw }
export const DONE_KEY = 'kms2:imported-v1' // { at, before, after, ... } once Knowledge holds this device's old progress
const POS_ID = /^s\d{1,3}-[0-2]-\d{1,3}$/
const OWN_ID = /^u\d{1,16}$/
export const LIMITS = { title: 300, url: 2000, type: 20, skill: 80, note: 20000, data: 32768 }
const LINE_CTRL = /[\u0000-\u001f\u007f]+/g // one-line text: no control characters at all
const NOTE_CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g // notes keep tab, LF and CR

/** Cut to max UTF-16 units without splitting a surrogate pair. */
export function clip (s, max) {
  if (s.length <= max) return s
  let t = s.slice(0, max)
  const last = t.charCodeAt(t.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) t = t.slice(0, -1)
  return t
}

/** One-line text for the Worker: control characters become one space, trimmed, clipped. */
export function cleanLine (v, max, note) {
  if (typeof v !== 'string') return null
  const s = v.replace(LINE_CTRL, ' ').trim()
  if (note && s !== v.trim()) note('control characters removed')
  const c = clip(s, max)
  if (note && c !== s) note(`shortened to ${max} characters`)
  return c
}

/** A web link the Worker accepts (http/https, no spaces, at most 2,000), or null. A link with a space
    or other fixable characters is written the standard way (space -> %20) so it still works. */
export function cleanUrl (v, note) {
  if (v === null || v === undefined || v === '') return null
  if (typeof v !== 'string') { note?.('link removed (not text)'); return null }
  const n = normUrl(v) // the same rule the page uses to open a link (safeHref) and the Worker accepts
  if (n === null) { note?.('link removed (not a valid web address)'); return null }
  if (n !== v) note?.('link written the standard way')
  return n
}

/** Note text: odd control characters removed (tab and new lines kept), at most 20,000 characters. */
export function cleanNote (v, note) {
  if (typeof v !== 'string') return null
  const s = v.replace(NOTE_CTRL, '')
  if (note && s !== v) note('control characters removed')
  if (!s.trim()) return null
  const c = clip(s, LIMITS.note)
  if (note && c !== s) note(`note shortened to ${LIMITS.note} characters`)
  return c
}

const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi

function pickMark (m, note) {
  const d = {}
  if (!m || typeof m !== 'object') return d
  if (m.done === true) d.done = true
  if (m.star === true) d.star = true
  const n = cleanNote(m.note, note)
  if (n) d.note = n
  if (m.edit && typeof m.edit === 'object') {
    const e = {}
    for (const [f, max] of [['title', LIMITS.title], ['skill', LIMITS.skill], ['type', LIMITS.type]]) {
      if (typeof m.edit[f] === 'string') { const c = cleanLine(m.edit[f], max, note); if (c || f === 'skill') e[f] = c } // an empty title or type falls back to the catalog's
    }
    if ('url' in m.edit) e.url = cleanUrl(m.edit.url, note)
    for (const [f, hi] of [['cat', 99], ['level', 2]]) if (intIn(m.edit[f], 0, hi)) e[f] = m.edit[f]
    if (Object.keys(e).length) d.edit = e
  }
  return d
}

/** Keeps a row's JSON within the Worker's 32 KB: shortens the note if needed. */
function fitData (d, note) {
  const size = () => new TextEncoder().encode(JSON.stringify(d)).byteLength
  if (size() <= LIMITS.data) return d
  if (typeof d.note === 'string') {
    let lo = 0; let hi = d.note.length; const full = d.note
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); d.note = clip(full, mid); if (size() <= LIMITS.data) lo = mid; else hi = mid - 1 }
    d.note = clip(full, lo)
    note?.('note shortened to fit 32 KB')
  }
  return d
}

/** Counts the owner sees: done, starred, notes, edits, own resources. */
export function countsOf (items) {
  const c = { done: 0, star: 0, notes: 0, edits: 0, own: 0 }
  for (const { key, data } of items) {
    if (data.done) c.done++
    if (data.star) c.star++
    if (data.note) c.notes++
    if (data.edit) c.edits++
    if (key.startsWith('own:')) c.own++
  }
  return c
}

/** What the old Library page itself showed for this value (its own counting rules), for "before". */
export function v1PageCounts (old, catalogKeys) {
  const marks = old && typeof old.marks === 'object' && old.marks ? old.marks : {}
  const added = Array.isArray(old?.added) ? old.added : []
  const c = { done: 0, star: 0, notes: 0, edits: 0, own: added.length }
  const ids = [...catalogKeys, ...added.map((a) => a?.id)]
  for (const id of ids) {
    const m = marks[id]; if (!m) continue
    if (m.done) c.done++
    if (m.star) c.star++
    if (m.note) c.notes++
    if (m.edit && catalogKeys.has(id)) c.edits++
  }
  return c
}

/**
 * old: the parsed kms-library-v1 value. catalogKeys: Set of resource keys (retired ones count).
 * Returns { items: [{key, data}], skipped: [{id, why}], cleaned: [{key, what}], before }:
 * every value already cleaned to the Worker's rules (S5).
 */
export function mapV1 (old, catalogKeys) {
  const items = []; const skipped = []; const cleaned = []
  const marks = old && typeof old.marks === 'object' && old.marks ? old.marks : {}
  const added = Array.isArray(old?.added) ? old.added : []
  const own = new Map()
  for (const a of added) {
    if (!a || typeof a !== 'object' || !OWN_ID.test(a.id ?? '')) { skipped.push({ id: a?.id ?? null, why: 'own resource without a valid id' }); continue }
    if (own.has(a.id)) { skipped.push({ id: a.id, why: 'the same own resource twice' }); continue }
    own.set(a.id, a)
  }
  for (const [id, a] of own) {
    const key = 'own:' + id
    const note = (what) => cleaned.push({ key, what })
    let title = cleanLine(a.title, LIMITS.title, note)
    if (!title) { title = 'Untitled'; note('empty title named "Untitled"') }
    const d = { title, url: cleanUrl(a.url, note), type: cleanLine(a.type, LIMITS.type, note) || 'site' }
    if (typeof a.skill === 'string') d.skill = cleanLine(a.skill, LIMITS.skill, note)
    d.cat = intIn(a.cat, 0, 99) ? a.cat : 0
    d.level = intIn(a.level, 0, 2) ? a.level : 0
    if (d.cat !== a.cat) note('category set to the first one')
    if (d.level !== a.level) note('level set to Foundation')
    const m = pickMark(marks[id], note)
    delete m.edit // own resources were edited in place, never through "edit"
    items.push({ key, data: fitData(Object.assign(d, m), note) })
  }
  for (const [id, m] of Object.entries(marks)) {
    if (OWN_ID.test(id)) { if (!own.has(id)) skipped.push({ id, why: 'mark of an own resource that was deleted' }); continue }
    const key = 'res:' + id
    const note = (what) => cleaned.push({ key, what })
    const d = pickMark(m, note)
    if (!Object.keys(d).length) continue // an empty mark (untick, unstar) carries nothing
    if (!POS_ID.test(id) || !catalogKeys.has(id)) { skipped.push({ id, why: 'not in today\'s catalog' }); continue }
    items.push({ key, data: fitData(d, note) })
  }
  return { items, skipped, cleaned, before: countsOf(items) }
}

/**
 * S9 save-once backup: copies the old value to kms2:backup-v1 only if there is an old value and no
 * backup yet. Never overwrites a backup. ls: localStorage (or a stand-in with getItem/setItem).
 * Returns { saved: true } | { saved: false, why: 'none' | 'exists' | 'storage' }.
 */
export function backupOnce (ls, now = Date.now()) {
  let raw
  try { raw = ls.getItem(OLD_KEY) } catch { return { saved: false, why: 'storage' } }
  if (raw === null || raw === undefined) return { saved: false, why: 'none' }
  try { if (ls.getItem(BACKUP_KEY) !== null) return { saved: false, why: 'exists' } } catch { return { saved: false, why: 'storage' } }
  try { ls.setItem(BACKUP_KEY, JSON.stringify({ at: now, raw })) } catch { return { saved: false, why: 'storage' } }
  return { saved: true }
}

/** The raw old value from the backup (or the old key if the backup is missing). */
export function backupRaw (ls) {
  try { const b = ls.getItem(BACKUP_KEY); if (b) return JSON.parse(b).raw } catch {}
  try { return ls.getItem(OLD_KEY) } catch { return null }
}

/** Parse the old value; a broken value moves nothing (it stays in the backup). */
export function parseOld (raw) {
  if (typeof raw !== 'string') return null
  try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : null } catch { return null }
}

// ---------- after the push: did everything arrive? ----------
const GROUPS = { done: (d) => d.done === true, star: (d) => d.star === true, notes: (d) => typeof d.note === 'string' && d.note !== '', edits: (d) => !!d.edit, own: (d) => typeof d.title === 'string' }
const FT = { done: 'done', star: 'star', notes: 'note', edits: 'edit', own: 'own' } // the store's field-time group
const VALUE = { notes: (d) => d.note, edits: (d) => JSON.stringify(d.edit), own: (d) => JSON.stringify([d.title, d.url ?? null, d.type, d.skill ?? null, d.cat, d.level]) }

/**
 * moved: mapV1(...).items. serverRows: GET /v1/items rows ({key, data, deleted}).
 * after: the counts Knowledge now holds for what moved (equal to before when all arrived).
 * kept: values Knowledge already had from another device and kept (S9: merge, not overwrite).
 * changed: values changed on purpose since the move (a newer edit). missing: anything lost (should be none).
 */
export function verifyMove (moved, serverRows) {
  const byKey = new Map(serverRows.map((r) => [r.key, r]))
  const after = { done: 0, star: 0, notes: 0, edits: 0, own: 0 }
  const kept = []; const changed = []; const missing = []
  for (const it of moved) {
    const row = byKey.get(it.key)
    for (const g of Object.keys(GROUPS)) {
      const had = g === 'own' ? it.key.startsWith('own:') : GROUPS[g](it.data)
      if (!had) continue
      const sd = row?.data || {}
      const live = row && !row.deleted && GROUPS[g](sd)
      if (live) {
        after[g]++
        if (VALUE[g] && VALUE[g](sd) !== VALUE[g](it.data)) kept.push({ key: it.key, group: g })
      } else if (row && (row.deleted ? sd.ft?.del : sd.ft?.[FT[g]]) > 0) {
        changed.push({ key: it.key, group: g }) // a timed edit after the move (moved values carry no time)
      } else {
        missing.push({ key: it.key, group: g })
      }
    }
  }
  return { after, kept, changed, missing }
}

const WORDS = { done: ['done', 'done'], star: ['starred', 'starred'], notes: ['note', 'notes'], edits: ['edit', 'edits'], own: ['own resource', 'own resources'] }
/** "3 done, 2 starred, 2 notes, 1 own resource" (empty groups left out; "nothing" when all are 0). */
export function countsWords (c) {
  const parts = Object.keys(WORDS).filter((g) => c[g]).map((g) => `${c[g]} ${WORDS[g][c[g] === 1 ? 0 : 1]}`)
  return parts.length ? parts.join(', ') : 'nothing'
}

/** The sentence shown once after the move, and kept in Settings. */
export function moveSentence (before, v) {
  const same = Object.keys(before).every((g) => before[g] === v.after[g])
  let s = same
    ? `Moved: ${countsWords(before)}: the same as before.`
    : `Moved ${countsWords(v.after)}. Before the move there were ${countsWords(before)}.`
  if (v.kept.length) s += ` ${v.kept.length} ${v.kept.length === 1 ? 'value was' : 'values were'} already in Knowledge from another device, so that copy was kept (yours is in the backup).`
  if (v.changed.length) s += ` ${v.changed.length} changed since on purpose (the newer change was kept).`
  if (v.missing.length) s += ` ${v.missing.length} did not arrive; they stay in the backup on this device.`
  return { same: same && !v.missing.length, text: s }
}
