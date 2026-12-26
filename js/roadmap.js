// The Roadmap page (index.html) on Lumen: "Your plan" from the Planner (overdue, today, coming up; hidden
// when nothing is planned), then every category with one lane per track: Foundation -> Working -> Expert as
// three rings joined by a line that lights when the level before is done. Each lane opens its topics and
// sources (the owner's own resources and edits included, found by key).
import { startKnowledge, toast, itemState, progressOf } from './app.js'
import { initDetail, initEditor } from './detail.js'
import { localDay } from './plans.js'
import { esc, icon, ring, segRing, catDot, paintVars, dayWords, asOfWords, plural } from './ui.js'

const $ = (id) => document.getElementById(id)
const LEVEL = ['Foundation', 'Working', 'Expert']
const nice = (s) => String(s).charAt(0) + String(s).slice(1).toLowerCase()
let ctx = null; let detail = null; let first = true
const opened = new Set()

function homeLite () {
  const box = $('homeLite')
  const today = localDay(Date.now())
  const rows = []; const waiting = []
  let asOf = 0; let live = false
  for (const it of ctx.items.map.values()) {
    const s = itemState(ctx, it.key)
    if (s.kind === 'waiting') { waiting.push({ it, s }); continue }
    if (!['planned', 'partial', 'behind'].includes(s.kind)) continue
    asOf = Math.max(asOf, s.v.asOf || 0); live = live || s.v.live
    for (const x of s.v.sessions) if (x.state === 'o') rows.push({ it, s, x })
  }
  const byDue = (a, b) => (a.x.due < b.x.due ? -1 : a.x.due > b.x.due ? 1 : a.x.part - b.x.part)
  const overdue = rows.filter((r) => r.x.due < today).sort(byDue)
  const now = rows.filter((r) => r.x.due === today).sort(byDue)
  const seen = new Set(); const next = []
  for (const r of rows.filter((r) => r.x.due > today).sort(byDue)) { if (seen.has(r.it.key)) continue; seen.add(r.it.key); next.push(r); if (next.length >= 5) break }
  if (!overdue.length && !now.length && !next.length && !waiting.length) { box.hidden = true; box.innerHTML = ''; return }
  const line = (r, kind) => {
    const when = kind === 'overdue' ? 'Was due ' + dayWords(r.x.due) : kind === 'today' ? 'Today' : dayWords(r.x.due)
    const focus = kind !== 'next' ? `<a class="btn btn-sm" href="${esc(ctx.taskUrl(r.x.id, true))}" target="_blank" rel="noopener noreferrer">${icon('play', 'i13')}Start focus</a>` : ''
    return `<div class="row hl-row">${segRing(r.s.v.ring, r.s.v.parts, 'r34', '', '', `${r.s.v.done} of ${r.s.v.parts} sessions`)}<div class="r-main"><button class="r-title" type="button" data-open="${esc(r.it.key)}">${esc(r.it.title)}</button>` +
      `<div class="r-sub"><span class="${kind === 'overdue' ? 'st st--warn' : 'st st--accent'}">${kind === 'overdue' ? '▲ ' : '◷ '}${esc(when)}${r.x.start ? ' · ' + esc(r.x.start) : ''}</span>${r.s.v.parts > 1 ? `<span class="dim">·</span><span>part ${esc(r.x.part)} of ${esc(r.s.v.parts)}</span>` : ''}</div></div>` +   // one session: no "part 1 of 1" (W-2)
      `<div class="r-end">${focus}<a class="btn btn-sm" href="${esc(ctx.taskUrl(r.x.id))}" target="_blank" rel="noopener noreferrer">Open in Planner${icon('ext', 'i13')}</a></div></div>`
  }
  let html = `<div class="sec"><h2 class="h2">Your plan</h2><span class="src-line"><span class="live${live ? '' : ' off'}"></span>${live ? 'From your Planner' : 'Saved in Knowledge'}<span${live ? ' data-asof-live' : ''}>${asOf ? ' · ' + esc(asOfWords(asOf)) : ''}</span></span></div>`
  if (overdue.length) html += `<div class="grp-h"><span class="lbl st--warn">Overdue · ${overdue.length}</span></div><div class="list">` + overdue.map((r) => line(r, 'overdue')).join('') + '</div>'
  if (now.length) html += `<div class="grp-h"><span class="lbl">Today · ${now.length}</span></div><div class="list">` + now.map((r) => line(r, 'today')).join('') + '</div>'
  if (next.length) html += '<div class="grp-h"><span class="lbl">Coming up</span></div><div class="list">' + next.map((r) => line(r, 'next')).join('') + '</div>'
  if (waiting.length) html += `<div class="grp-h"><span class="lbl">Waiting to send · ${waiting.length}</span></div><div class="list">` + waiting.map(({ it }) => `<div class="row hl-row"><div class="r-main"><button class="r-title" type="button" data-open="${esc(it.key)}">${esc(it.title)}</button><div class="r-sub"><span class="st st--accent">◷ Waiting to send to Planner</span></div></div></div>`).join('') + '</div>'
  box.innerHTML = html; box.hidden = false
}

function draw (c) {
  ctx = c
  const { C, map } = ctx.items
  const all = [...map.values()].filter((it) => !it.retired)
  const prog = (it) => progressOf(itemState(ctx, it.key))
  const pct = (l) => (l.length ? Math.floor(l.reduce((a, it) => a + prog(it), 0) / l.length) : 0)
  const topics = ctx.catalog.topics.filter((t) => !t.retired).sort((a, b) => a.track - b.track || a.level - b.level || a.pos - b.pos)
  const labels = new Map(ctx.catalog.resources.map((r) => ['res:' + r.key, r.label || r.title]))
  const sources = C.tracks.reduce((n, t) => n + t.L.reduce((m, l) => m + l.length, 0), 0)
  $('statusText').textContent = `${C.tracks.length} tracks · beginner to expert · ${sources} free sources`
  homeLite()
  let html = ''
  for (const k of C.cats) {
    const ts = C.tracks.filter((t) => t.cat === k.id)
    if (!ts.length) continue
    html += `<section class="panel cat"><div class="cat-h">${catDot(k.accent)}<span class="h2 cat-name">${esc(nice(k.name))}</span><span class="meta">${esc(k.note)}</span></div>`
    for (const t of ts) {
      const items = all.filter((it) => it.track === t.id)
      const lv = [0, 1, 2].map((li) => pct(items.filter((it) => it.level === li)))
      const tp = pct(items)
      const id = String(t.id)
      html += `<div class="lane"><div class="ln-name"><a class="ln-t" href="./library.html#/track/${t.id}">${esc(t.name)}</a><div class="meta">${esc(t.sub)} · ${tp}%</div></div>` +
        '<div class="ln-path">' + lv.map((p, i) => (i ? `<span class="conn${lv[i - 1] === 100 ? ' lit' : ''}" aria-hidden="true"></span>` : '') +
          `<a class="node" href="./library.html#/track/${t.id}" aria-label="${esc(t.name + ' · ' + LEVEL[i] + ' ' + p + '%')}">${ring(p, 'r40', `<b>${p === 100 ? '✓' : p}</b>`, p === 100 ? 'ring--glow' : '', LEVEL[i] + ' ' + p + '%')}<span class="nl">${LEVEL[i]}</span></a>`).join('') + '</div>' +
        `<details class="ln-more" data-track="${id}"${opened.has(id) ? ' open' : ''}><summary>${icon('down', 'i16')}Topics and sources</summary><div class="ln-levels">` +
        [0, 1, 2].map((li) => {
          const tp2 = topics.filter((x) => x.track === t.id && x.level === li)
          const src = items.filter((it) => it.level === li).sort((a, b) => a.pos - b.pos)
          return `<div class="ln-lv"><span class="lbl">${LEVEL[li]}</span><ul>${tp2.map((x) => `<li>${esc(x.text)}</li>`).join('')}</ul><div class="src">` + src.map((it) => {
            const label = it.mine || it.edited ? it.title : (labels.get(it.key) || it.title)
            const tag = it.mine ? ' <b class="mine">yours</b>' : it.edited ? ' <b class="mine">edited</b>' : ''
            return it.url ? `<a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(label)}${tag}</a>` : `<span>${esc(label)}${tag}</span>`
          }).join('') + '</div></div>'
        }).join('') + '</div></details></div>'
    }
    html += '</section>'
  }
  // own resources whose track is not in the catalog
  const own = all.filter((it) => it.track === null)
  if (own.length) html += `<section class="panel cat"><div class="cat-h"><span class="h2 cat-name">Your own track</span><span class="meta">resources you added</span></div><div class="lane"><div class="src own-src">${own.map((it) => it.url ? `<a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(it.title)} <b class="mine">yours</b></a>` : `<span>${esc(it.title)} <b class="mine">yours</b></span>`).join('')}</div></div></section>`
  $('lanes').innerHTML = html
  paintVars($('lanes')); paintVars($('homeLite'))
  if (first) { for (const r of $('lanes').querySelectorAll('.ring')) r.classList.add('fill') }
  first = false
  detail?.refresh()
  document.body.dataset.ready = '1'
}

document.addEventListener('toggle', (e) => { const d = e.target; if (d.matches?.('details.ln-more')) { if (d.open) opened.add(d.dataset.track); else opened.delete(d.dataset.track) } }, true)
document.addEventListener('click', (e) => { const t = e.target.closest('[data-open]'); if (t && ctx) detail.open(t.dataset.open) })

startKnowledge({
  draw: (c) => { if (!detail) { ctx = c; detail = initDetail(c); initEditor(c) } draw(c) },
  route: (key) => detail.open(key),
}).catch((e) => { console.error('Knowledge could not start:', e); toast('Knowledge could not start: ' + (e?.message || e), { warn: true }) })
export { plural }
