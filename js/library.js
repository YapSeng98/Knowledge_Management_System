// The Library page (library.html) on Lumen: the 14 tracks, one track at a time (or every match while a
// filter or a search is on), each resource with its ring, status and one action (Plan it, or Open in
// Planner). Every resource is found by its frozen key; progress rows are "res:<key>" and "own:<id>".
import { startKnowledge, toast, download, itemState, progressOf, countsFor } from './app.js'
import { itemRow, toggleDone, toggleStar, initDetail, initEditor, openEditor } from './detail.js'
import { mapV1 } from './migrate-v1.js'
import { esc, icon, ring, catDot, paintVars, plural, openSheet, closeOnBackdrop } from './ui.js'

const $ = (id) => document.getElementById(id)
const LEVEL = ['Foundation', 'Working', 'Expert']
const LEVEL_SUB = ['know the vocabulary', 'can do the job with it', 'others come to you']
let ctx = null; let detail = null; let first = true
const ui = { st: '', q: '', track: null, open: new Set() }
try { const t = localStorage.getItem('kms2:track'); if (t !== null && /^\d{1,3}$/.test(t)) ui.track = Number(t) } catch {}
{ const m = /^#\/track\/(\d{1,3})$/.exec(location.hash); if (m) { ui.track = Number(m[1]); history.replaceState(null, '', location.pathname + location.search) } } // from a Roadmap lane

const keyOf = (id) => (/^u\d/.test(id) ? 'own:' : 'res:') + id
const pct = (list) => (list.length ? Math.floor(list.reduce((a, x) => a + x, 0) / list.length) : 0)

function passes (it, s) {
  if (ui.st === 'np' && s.kind !== 'none') return false
  if (ui.st === 'plan' && !['planned', 'partial', 'behind', 'waiting'].includes(s.kind)) return false
  if (ui.st === 'done' && s.kind !== 'done') return false
  if (ui.st === 'star' && !s.d.star) return false
  if (ui.st === 'mine' && !it.mine) return false
  if (ui.q) { const q = ui.q.toLowerCase(); if (!(it.title + ' ' + it.trackName + ' ' + (s.d.note || '') + ' ' + it.type).toLowerCase().includes(q)) return false }
  return true
}

function draw (c) {
  ctx = c
  const { C, map } = ctx.items
  const all = [...map.values()]
  const states = new Map(all.map((it) => [it.key, itemState(ctx, it.key)]))
  const prog = (it) => progressOf(states.get(it.key))
  // tracks: the catalog's 14, plus "Your own track" when an own resource has no catalog track
  const tracks = C.tracks.map((t) => ({ id: t.id, n: t.n, name: t.name, sub: t.sub, cat: C.cats.find((k) => k.id === t.cat) }))
  const own = all.filter((it) => it.track === null && !it.retired)
  if (own.length) tracks.push({ id: -1, n: '+', name: 'Your own track', sub: 'resources you added', cat: C.cats[0], own: true })
  const inTrack = (t, it) => (t.id === -1 ? it.track === null : it.track === t.id)
  if (ui.track === null || !tracks.some((t) => t.id === ui.track)) ui.track = tracks[0].id

  // the numbers (one counting function: the export says the same)
  const n = countsFor(ctx)
  $('sDone').textContent = n.done; $('sTotal').textContent = n.resources; $('sPlan').textContent = n.inPlanner; $('sStar').textContent = n.starred; $('sMine').textContent = n.own

  // the track list (laptop) and the track picker (phone)
  let tl = `<div class="lbl tl-h">${tracks.filter((t) => !t.own).length} tracks</div>`
  for (const k of C.cats) {
    const ts = tracks.filter((t) => !t.own && t.cat?.id === k.id)
    if (!ts.length) continue
    tl += `<div class="tgrp"><div class="tcat">${catDot(k.accent)}${esc(k.name)}</div>` + ts.map((t) => trow(t, pct(all.filter((it) => !it.retired && inTrack(t, it)).map(prog)))).join('') + '</div>'
  }
  const ot = tracks.find((t) => t.own)
  if (ot) tl += `<div class="tgrp"><div class="tcat">Yours</div>${trow(ot, pct(own.map(prog)))}</div>`
  $('trackList').innerHTML = tl
  $('trackPick').innerHTML = tracks.map((t) => `<option value="${t.id}"${t.id === ui.track ? ' selected' : ''}>${esc(t.name)}</option>`).join('')

  // the main column
  let html = ''
  const filtering = !!(ui.st || ui.q)
  $('trackPickWrap').hidden = filtering
  if (filtering) {
    const hits = all.filter((it) => passes(it, states.get(it.key)))
    html += `<div class="sec"><h2 class="h2">${esc(plural(hits.length, 'match', 'matches'))} <span class="lbl">across all tracks</span></h2><button class="btn btn-sm" type="button" id="clearFilters">Clear filters</button></div>`
    if (!hits.length) html += '<div class="panel empty"><p class="meta">Nothing matches. Try another word, or Clear filters.</p></div>'
    for (const t of tracks) {
      const list = hits.filter((it) => inTrack(t, it)).sort((a, b) => a.level - b.level || a.pos - b.pos)
      if (!list.length) continue
      html += `<div class="grp-h"><span class="lbl">${catDot(t.cat?.accent || '#888')}${esc(t.name)}</span></div><div class="list">` + list.map((it) => itemRow(ctx, it, it.retired ? ' removed' : '')).join('') + '</div>'
    }
  } else {
    const t = tracks.find((x) => x.id === ui.track)
    const items = all.filter((it) => !it.retired && inTrack(t, it))
    const tp = pct(items.map(prog))
    html += `<div class="panel panel--raised trackhead"><span class="brackets" aria-hidden="true"></span>${ring(tp, 'r72', `<div><b>${tp}</b><small>%</small></div>`, tp ? 'ring--glow' + (first ? ' fill' : '') : '', t.name + ' ' + tp + '%')}` +
      `<div class="th-text"><div class="lbl">${catDot(t.cat?.accent || '#888')}${esc(t.cat?.name || '')}${t.own ? '' : ' · track ' + esc(t.n)}</div><h2 class="h2 th-name">${esc(t.name)}</h2><div class="meta">${esc(t.sub)} · ${esc(plural(items.length, 'resource', 'resources'))}</div></div></div>`
    for (let li = 0; li < 3; li++) {
      const lv = items.filter((it) => it.level === li).sort((a, b) => a.pos - b.pos)
      if (!lv.length && t.own) continue
      const p = pct(lv.map(prog))
      const done = lv.filter((it) => states.get(it.key).kind === 'done').length
      const inPl = lv.filter((it) => ['planned', 'partial', 'behind', 'waiting'].includes(states.get(it.key).kind)).length
      const allDone = lv.length && done === lv.length
      const fid = t.id + '.' + li
      html += `<div class="lvl-block"><div class="sec"><h2 class="h2">${ring(p, 'r34', '', p === 100 ? 'ring--glow' : '', LEVEL[li] + ' ' + p + '%')}${LEVEL[li]} <span class="lbl">${p}% · ${done} of ${lv.length} done${inPl ? ' · ' + inPl + ' in Planner' : ''}</span></h2><span class="meta lv-sub">${LEVEL_SUB[li]}</span></div>`
      if (!lv.length) html += '<p class="meta empty-l">Nothing here yet.</p>'
      else if (allDone && !ui.open.has(fid)) html += `<button class="done-fold" type="button" data-fold="${esc(fid)}">${icon('down', 'i16')}Show ${lv.length} done</button>`
      else html += '<div class="list">' + lv.map((it) => itemRow(ctx, it)).join('') + '</div>'
      html += '</div>'
    }
    const gone = all.filter((it) => it.retired && inTrack(t, it))
    if (gone.length) html += '<section class="removed lvl-block"><div class="sec"><h2 class="h2">Removed from the catalog <span class="lbl">your ticks and notes are kept</span></h2></div><div class="list">' + gone.map((it) => itemRow(ctx, it, ' removed')).join('') + '</div></section>'
  }
  $('lib').innerHTML = html
  paintVars($('lib')); paintVars($('trackList'))
  first = false
  const v = $('catVersion'); if (v) v.textContent = 'Catalog ' + (ctx.catalog.version || '')
  detail?.refresh()
  document.body.dataset.ready = '1'
}
function trow (t, p) {
  return `<button class="trow" type="button" data-track="${t.id}" aria-current="${t.id === ui.track && !ui.st && !ui.q}">${ring(p, 'r28', '', '', t.name + ' ' + p + '%')}<span class="tn">${esc(t.name)}</span><span class="tp data">${p}%</span></button>`
}

// ---------------------------------------------------------------- taps
function pickTrack (id) {
  ui.track = id; ui.st = ''; ui.q = ''; $('q').value = ''
  for (const b of $('fState').children) b.setAttribute('aria-pressed', String(b.dataset.s === ''))
  try { localStorage.setItem('kms2:track', String(id)) } catch {}
  draw(ctx)
  if (window.matchMedia('(min-width: 1000px)').matches) $('lib').scrollIntoView({ block: 'start' })
}
document.addEventListener('click', (e) => {
  if (!ctx) return
  const t = e.target.closest('button, a'); if (!t) return
  if (t.dataset.done !== undefined && t.closest('#lib')) { toggleDone(ctx, keyOf(t.dataset.done), detail); return }
  if (t.dataset.star !== undefined && t.closest('#lib')) { toggleStar(ctx, keyOf(t.dataset.star)); return }
  if (t.dataset.open) { detail.open(t.dataset.open); return }
  if (t.dataset.plan) { detail.open(t.dataset.plan); return }
  if (t.dataset.track !== undefined) { pickTrack(Number(t.dataset.track)); return }
  if (t.dataset.fold) { ui.open.add(t.dataset.fold); draw(ctx); return }
  if (t.id === 'clearFilters') { ui.st = ''; ui.q = ''; $('q').value = ''; for (const b of $('fState').children) b.setAttribute('aria-pressed', String(b.dataset.s === '')); draw(ctx) }
})
$('trackPick').addEventListener('change', (e) => pickTrack(Number(e.target.value)))
$('fState').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || b.dataset.s === undefined) return
  ui.st = b.dataset.s
  for (const x of $('fState').children) x.setAttribute('aria-pressed', String(x === b))
  draw(ctx)
})
let qTimer = null
$('q').addEventListener('input', (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { ui.q = e.target.value.trim(); draw(ctx) }, 120) })
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') && !document.querySelector('dialog[open]')) { e.preventDefault(); $('q').focus() }
})
$('btnAdd').addEventListener('click', () => openEditor(ctx))

// ---------------------------------------------------------------- more: export, restore, markdown, reset
const more = $('dlgMore'); closeOnBackdrop(more)
$('btnMore').addEventListener('click', () => openSheet(more))
$('moreClose').addEventListener('click', () => more.close())
$('btnExport').addEventListener('click', () => { ctx.exportNow(); more.close() })
$('btnRestore').addEventListener('click', () => $('fileIn').click())
$('fileIn').addEventListener('change', (e) => {
  const f = e.target.files[0]; if (!f) return
  const r = new FileReader()
  r.onload = async () => {
    let incoming
    try {
      const p = JSON.parse(r.result)
      if (p && Array.isArray(p.items)) {
        const old = { added: [], marks: {} }
        for (const x of p.items) {
          if (!x || typeof x.key !== 'string' || !/^(res|own):/.test(x.key) || x.deleted || !x.data || typeof x.data !== 'object') continue
          const id = x.key.slice(4)
          if (x.key.startsWith('own:')) old.added.push({ id, title: x.data.title, url: x.data.url, skill: x.data.skill, cat: x.data.cat, level: x.data.level, type: x.data.type })
          old.marks[id] = { done: x.data.done, star: x.data.star, note: x.data.note, edit: x.data.edit }
        }
        incoming = mapV1(old, ctx.items.C.keys).items // the same cleaning as the move
      } else {
        const s = (p && p.state) || p
        if (!s || typeof s !== 'object') throw new Error('no state')
        incoming = mapV1({ added: s.added || [], marks: s.marks || {} }, ctx.items.C.keys).items
      }
    } catch { toast('That file could not be read', { warn: true }); return }
    if (!confirm('Replace your progress with this file (' + incoming.length + ' items)? When you are signed in, this changes it in Knowledge too. Plans in your Planner are not changed.')) return
    const want = new Map(incoming.map((x) => [x.key, x.data]))
    const list = []
    for (const row of ctx.store.rows.values()) {
      if (!/^(res|own):/.test(row.key) || row.deleted || want.has(row.key)) continue
      list.push(row.key.startsWith('own:') ? { key: row.key, deleted: true } : { key: row.key, mutate: clearMarks })
    }
    for (const [key, data] of want) list.push({ key, deleted: false, mutate: (d) => { clearMarks(d); if (key.startsWith('own:')) for (const f of ['title', 'url', 'type', 'skill', 'cat', 'level']) delete d[f]; Object.assign(d, data) } })
    more.close()
    await ctx.change(list, 'Restored ' + plural(incoming.length, 'item', 'items'))
  }
  r.readAsText(f); e.target.value = ''
})
function clearMarks (d) { for (const f of ['done', 'doneAt', 'star', 'starAt', 'note', 'noteAt', 'edit']) delete d[f] }
$('btnMd').addEventListener('click', () => {
  let md = '# Knowledge library\n'
  const all = [...ctx.items.map.values()].filter((it) => !it.retired)
  const names = [...new Set(all.map((it) => it.trackName))]
  for (const name of names) {
    const mine = all.filter((it) => it.trackName === name)
    md += '\n## ' + name + '\n'
    for (let li = 0; li < 3; li++) {
      const l = mine.filter((it) => it.level === li).sort((a, b) => a.pos - b.pos); if (!l.length) continue
      md += '\n### ' + LEVEL[li].toLowerCase() + '\n'
      for (const it of l) { const s = itemState(ctx, it.key); md += '- [' + (s.kind === 'done' ? 'x' : ' ') + '] ' + (s.d.star ? '* ' : '') + it.title + (it.url ? ' — ' + it.url : '') + (s.d.note ? '  \n      ' + s.d.note.replace(/\n/g, '\n      ') : '') + '\n' }
    }
  }
  more.close()
  $('mdText').value = md; openSheet($('dlgMd'))
})
$('mdClose').addEventListener('click', () => $('dlgMd').close())
$('btnReset').addEventListener('click', async () => {
  if (!confirm('Clear all ticks, stars, notes, edits and your own resources? When you are signed in, this clears them in Knowledge too. Plans in your Planner are not changed. Export first if unsure.')) return
  const list = []
  for (const row of ctx.store.rows.values()) {
    if (row.deleted || !/^(res|own):/.test(row.key)) continue
    list.push(row.key.startsWith('own:') ? { key: row.key, deleted: true } : { key: row.key, mutate: clearMarks })
  }
  more.close()
  await ctx.change(list, 'Everything cleared')
})

startKnowledge({
  draw: (c) => { if (!detail) { ctx = c; detail = initDetail(c); initEditor(c) } draw(c) },
  route: (key) => { const it = ctx.items.map.get(key); if (it && !it.retired) { ui.track = it.track === null ? -1 : it.track; ui.st = ''; ui.q = '' } draw(ctx); detail.open(key) },
}).catch((e) => {
  console.error(e)
  toast('Knowledge could not start: ' + (e?.message || e), { warn: true })
})
export { download }
