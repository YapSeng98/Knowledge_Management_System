// The Roadmap page (index.html). Same look as before. It draws the keyed catalog and folds in the
// owner's own resources and edits from Knowledge (this device first, then the Worker), found by key.
import { startKnowledge } from './app.js'
import { toRoadmap, safeHref } from './catalog-view.js'

const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
const app = document.getElementById('app')
let CATS = []

function catalogCounts () {
  let tracks = 0; let levels = 0; let sources = 0
  CATS.forEach((cat) => cat.tracks.forEach((tr) => {
    tracks++
    tr.levels.forEach((lv) => { levels++; sources += lv.s.length })
  }))
  return { tracks, levels, sources }
}

function animateCount (el, to, duration = 900) {
  if (reduce) { el.textContent = to; return }
  const from = Number(el.textContent) || 0
  if (from === to) return
  const t0 = performance.now()
  function tick (now) {
    const p = Math.min(1, (now - t0) / duration)
    const eased = 1 - Math.pow(1 - p, 3)
    el.textContent = Math.round(from + (to - from) * eased)
    if (p < 1) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

function updateStats () {
  const { tracks, levels, sources } = catalogCounts()
  animateCount(document.getElementById('statTracks'), tracks)
  animateCount(document.getElementById('statLevels'), levels)
  animateCount(document.getElementById('statSources'), sources)
  document.getElementById('statusText').textContent = `${tracks} tracks · ${sources} free sources`
}

function populateTicker () {
  const names = CATS.flatMap((cat) => cat.tracks.map((tr) => ({ name: tr.name, accent: cat.accent })))
  const tick = (list) => list.map((t) => `<span class="tick" style="--tick-accent:${t.accent}">${esc(t.name)}</span>`).join('')
  document.getElementById('tickerTrack').innerHTML = tick(names) + tick(names)
}

function renderRoadmap () {
  app.innerHTML = CATS.map((cat) => `
    <section style="--accent:${cat.accent};--accent-line:${cat.line};--accent-text:${cat.text}">
      <div class="cat"><b>${esc(cat.name)}</b><i>${esc(cat.note)}</i><span class="rule"></span></div>
      ${cat.tracks.map((tr) => `
        <div class="row">
          <div class="label">
            <div class="chip">${esc(tr.n)}</div>
            <h3>${esc(tr.name)}</h3>
            <p>${esc(tr.sub)}</p>
          </div>
          ${tr.levels.map((lv, i) => `
            <div class="card" style="--i:${i}">
              <div class="bars">${[0, 1, 2].map((k) => `<i class="${k <= i ? 'on' : ''}"></i>`).join('')}</div>
              <ul>${lv.b.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
              <div class="src">${lv.s.map(({ label, url, mine, edited }) => {
                const tag = mine ? ' <b class="mine">yours</b>' : edited ? ' <b class="mine">edited</b>' : ''
                const href = safeHref(url)
                return href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)}${tag}</a>`
                  : `<span>${esc(label)}${tag}</span>`
              }).join('')}</div>
            </div>`).join('')}
        </div>`).join('')}
    </section>`).join('')

  /* reveal on scroll */
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target) } })
  }, { threshold: 0.15, rootMargin: '0px 0px -60px 0px' })
  document.querySelectorAll('.row').forEach((r) => io.observe(r))

  /* pointer tilt + sheen */
  if (!reduce) {
    document.querySelectorAll('.card').forEach((card) => {
      card.addEventListener('pointermove', (e) => {
        const r = card.getBoundingClientRect()
        const px = (e.clientX - r.left) / r.width
        const py = (e.clientY - r.top) / r.height
        card.style.setProperty('--mx', (px * 100) + '%')
        card.style.setProperty('--my', (py * 100) + '%')
        card.style.transform = `translateY(-6px) rotateX(${(0.5 - py) * 7}deg) rotateY(${(px - 0.5) * 8}deg) scale(1.015)`
      })
      card.addEventListener('pointerleave', () => { card.style.transform = '' })
    })
  }
}

/** The owner's own resources and edits (from Knowledge rows "own:<id>" and "res:<key>".edit). */
export function withPersonalItems (baseCats, rows) {
  const edits = new Map(); const added = []
  for (const { key, data } of rows) {
    if (key.startsWith('res:') && data.edit) edits.set(key.slice(4), data.edit)
    if (key.startsWith('own:')) added.push({ id: key.slice(4), title: data.title || 'Untitled', url: data.url ?? null, skill: data.skill || '', cat: Number.isInteger(data.cat) ? data.cat : 0, level: Number.isInteger(data.level) ? data.level : 0 })
  }
  added.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
  const cloned = baseCats.map((cat) => ({
    ...cat,
    tracks: cat.tracks.map((tr) => ({
      ...tr,
      levels: tr.levels.map((lv) => ({
        b: lv.b.slice(),
        s: lv.s.map(({ key, label, url }) => {
          const ov = edits.get(key)
          return ov
            ? { label: ov.title || label, url: 'url' in ov ? ov.url : url, edited: true, moveTo: { cat: Number.isInteger(ov.cat) ? ov.cat : null, skill: ov.skill || null, level: Number.isInteger(ov.level) ? ov.level : null } }
            : { label, url }
        }),
      })),
    })),
  }))

  // an edit that changed skill/level relocates the source, as the Library does
  const relocations = []
  cloned.forEach((cat) => cat.tracks.forEach((tr) => tr.levels.forEach((lv, li) => {
    lv.s = lv.s.filter((entry) => {
      if (!entry.moveTo) return true
      const m = entry.moveTo
      const sameSpot = (m.cat === null || cat.id === m.cat) && (m.skill === null || tr.name === m.skill) && (m.level === null || li === m.level)
      if (sameSpot) return true
      relocations.push({ entry, from: { cat, tr, li } })
      return false
    })
  })))
  relocations.forEach(({ entry, from }) => {
    const m = entry.moveTo
    const targetCat = m.cat === null ? from.cat : cloned.find((c) => c.id === m.cat)
    const targetTrack = targetCat && targetCat.tracks.find((t) => t.name === (m.skill === null ? from.tr.name : m.skill))
    const lvl = m.level === null ? from.li : m.level
    const dest = targetTrack && targetTrack.levels[lvl] ? targetTrack.levels[lvl] : from.tr.levels[from.li] // nowhere to go: stays where it was
    dest.s.push({ label: entry.label, url: entry.url, edited: true })
  })

  added.forEach((a) => {
    const cat = cloned.find((c) => c.id === a.cat) || cloned[0]
    if (!cat) return
    let tr = cat.tracks.find((t) => t.name === a.skill)
    if (!tr) {
      tr = { n: '+', name: a.skill, sub: 'your own track', custom: true, levels: [{ b: [], s: [] }, { b: [], s: [] }, { b: [], s: [] }] }
      cat.tracks.push(tr)
    }
    if (!tr.levels[a.level]) return
    tr.levels[a.level].s.push({ label: a.title, url: a.url, mine: true })
  })
  return cloned
}

function draw (ctx) {
  CATS = withPersonalItems(toRoadmap(ctx.catalog), ctx.store.list())
  renderRoadmap()
  updateStats()
  populateTicker()
}

startKnowledge({ draw }).catch((e) => console.error('Knowledge could not start:', e))
