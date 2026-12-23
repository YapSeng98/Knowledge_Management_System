// The Library page (library.html). Same look and controls as before; the data now lives in Knowledge:
// this device first (works offline), then the owner's Knowledge database through the Worker.
// Every resource is found by its frozen key; progress rows are "res:<key>" and "own:<id>".
import { startKnowledge, toast, download } from './app.js'
import { toLibrary, safeHref } from './catalog-view.js'
import { mapV1, cleanLine, cleanUrl, cleanNote, LIMITS } from './migrate-v1.js'

const $ = (id) => document.getElementById(id)
const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const LEVELS = ['FOUNDATION', 'WORKING LEVEL', 'EXPERT']
let ctx = null
let CAT = null // toLibrary(catalog)
let filters = { q: '', cat: '', st: '' }
let editingId = null

/** The page's working view of the progress rows: the old { added, marks } shape, keyed by resource key. */
function view () {
  const added = []; const marks = {}
  for (const { key, data: d } of ctx.store.list()) {
    if (key.startsWith('own:')) {
      const id = key.slice(4)
      added.push({ id, title: d.title || 'Untitled', url: safeHref(d.url), skill: d.skill || '', cat: Number.isInteger(d.cat) ? d.cat : 0, level: Number.isInteger(d.level) ? d.level : 0, type: d.type || 'site' })
      marks[id] = { done: !!d.done, star: !!d.star, note: d.note || '' }
    } else if (key.startsWith('res:')) {
      marks[key.slice(4)] = { done: !!d.done, star: !!d.star, note: d.note || '', edit: d.edit || null }
    }
  }
  added.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)) || (a.id < b.id ? -1 : 1))
  return { added, marks }
}
const itemKey = (id) => (/^u\d/.test(id) ? 'own:' : 'res:') + id
let state = { added: [], marks: {} }

function allItems () {
  const out = []
  CAT.tracks.forEach((sk) => {
    sk.L.forEach((lv, li) => lv.forEach((r) => {
      const base = { id: r.key, skill: sk.name, cat: sk.cat, level: li, title: r.title, url: r.url, type: r.type, mine: false }
      const ov = (state.marks[r.key] || {}).edit
      out.push(ov ? Object.assign({}, base, cleanEdit(ov)) : base)
    }))
  })
  state.added.forEach((a) => out.push(Object.assign({}, a, { mine: true })))
  return out
}
/** An edit only overrides the fields it has (an empty title or type keeps the catalog's). */
function cleanEdit (ov) {
  const o = {}
  if (ov.title) o.title = ov.title
  if ('url' in ov) o.url = safeHref(ov.url)
  if (typeof ov.skill === 'string' && ov.skill) o.skill = ov.skill
  if (Number.isInteger(ov.cat)) o.cat = ov.cat
  if (Number.isInteger(ov.level) && ov.level >= 0 && ov.level <= 2) o.level = ov.level
  if (ov.type) o.type = ov.type
  return o
}
function passes (it) {
  const m = state.marks[it.id] || {}
  if (filters.cat !== '' && String(it.cat) !== filters.cat) return false
  if (filters.st === 'done' && !m.done) return false
  if (filters.st === 'todo' && m.done) return false
  if (filters.st === 'star' && !m.star) return false
  if (filters.st === 'mine' && !it.mine) return false
  if (filters.q && !((it.title + ' ' + it.skill + ' ' + (m.note || '')).toLowerCase().includes(filters.q.toLowerCase()))) return false
  return true
}
function itemHtml (it) {
  const m = state.marks[it.id] || {}
  const edited = !it.mine && m.edit
  const href = safeHref(it.url)
  return '<div class="item ' + (m.done ? 'done' : '') + '">' +
    '<div class="box ' + (m.done ? 'on' : '') + '" data-done="' + esc(it.id) + '" role="checkbox" aria-checked="' + (m.done ? 'true' : 'false') + '" tabindex="0" aria-label="Done: ' + esc(it.title) + '"></div><div class="meta">' +
    (href ? '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + esc(it.title) + '</a>'
      : '<span class="t">' + esc(it.title) + '</span>') +
    '<div class="tags"><span class="tag">' + esc(it.type) + '</span>' +
      (it.mine ? '<span class="tag mine">yours</span>' : '') +
      (edited ? '<span class="tag mine">edited</span>' : '') +
      '</div>' +
    (m.note ? '<div class="note">' + esc(m.note) + '</div>' : '') +
    '</div><button class="star ' + (m.star ? 'on' : '') + '" data-star="' + esc(it.id) + '" aria-label="Star" aria-pressed="' + (m.star ? 'true' : 'false') + '">&#9733;</button>' +
    '<button class="ghost" data-edit="' + esc(it.id) + '" title="Edit" aria-label="Edit">&#9998;</button>' +
    (it.mine ? '<button class="ghost" data-del="' + esc(it.id) + '" title="Delete" aria-label="Delete">&times;</button>'
      : (edited ? '<button class="ghost" data-reset="' + esc(it.id) + '" title="Reset to original" aria-label="Reset to original">&#8635;</button>' : '')) +
    '</div>'
}

/** Progress on catalog rows that are no longer in the catalog (retired, or unknown here): shown, never hidden. */
function removedHtml () {
  const rows = []
  for (const [id, m] of Object.entries(state.marks)) {
    if (/^u\d/.test(id) || CAT.tracks.some((t) => t.L.some((l) => l.some((r) => r.key === id)))) continue
    if (!m.done && !m.star && !m.note && !m.edit) continue
    const r = CAT.retired.get(id)
    rows.push({ id, title: (m.edit && m.edit.title) || (r ? r.title : 'Resource ' + id), url: r ? r.url : null, type: r ? r.type : 'removed', mine: false })
  }
  if (!rows.length) return ''
  return '<section class="removed" style="--accent:#8F8D86;--accent-line:rgba(255,255,255,0.13);--accent-text:#C8C6BF">' +
    '<div class="cat"><b>Removed from the catalog</b><i>your ticks and notes are kept</i><span class="rule"></span></div>' +
    '<div class="card removed-card" style="--i:0;opacity:1">' + rows.map(itemHtml).join('') + '</div></section>'
}

function render () {
  if (!ctx) return
  state = view()
  const items = allItems(); const shown = items.filter(passes)
  const doneN = items.filter((i) => (state.marks[i.id] || {}).done).length
  $('sDone').textContent = doneN; $('sTotal').textContent = items.length
  $('sBar').style.width = (items.length ? doneN / items.length * 100 : 0) + '%'
  $('sMine').textContent = items.filter((i) => i.mine).length
  $('sStar').textContent = items.filter((i) => (state.marks[i.id] || {}).star).length
  $('hDone').textContent = doneN; $('hMine').textContent = items.filter((i) => i.mine).length; $('hStar').textContent = $('sStar').textContent

  const order = CAT.tracks.map((s) => s.name)
  state.added.forEach((a) => { if (order.indexOf(a.skill) < 0) order.push(a.skill) })

  let html = ''
  CAT.cats.forEach((cat) => {
    const skills = order.filter((n) => {
      const sk = CAT.tracks.find((s) => s.name === n)
      const c = sk ? sk.cat : ((state.added.find((a) => a.skill === n) || {}).cat || 0)
      return c === cat.id && shown.some((i) => i.skill === n)
    })
    if (!skills.length) return
    html += '<section style="--accent:' + cat.accent + ';--accent-line:' + cat.line + ';--accent-text:' + cat.text + '">' +
        '<div class="cat"><b>' + esc(cat.name) + '</b><i>' + esc(cat.note) + '</i><span class="rule"></span></div>'
    skills.forEach((skName) => {
      const all = items.filter((i) => i.skill === skName)
      const mine = shown.filter((i) => i.skill === skName)
      const dN = all.filter((i) => (state.marks[i.id] || {}).done).length
      const pct = all.length ? dN / all.length * 100 : 0
      const sk = CAT.tracks.find((s) => s.name === skName)
      html += '<div class="row"><div class="label">' +
          '<div class="chip">' + (sk ? sk.n : '+') + '</div>' +
          '<h3>' + esc(skName) + '</h3>' +
          '<p>' + esc(sk ? sk.sub : 'your own track') + '</p>' +
          '<div class="mini"><i style="width:' + pct + '%"></i></div>' +
          '<span class="n">' + dN + ' of ' + all.length + ' done</span>' +
          '</div>';
      [0, 1, 2].forEach((li) => {
        const l = mine.filter((i) => i.level === li)
        html += '<div class="card" style="--i:' + li + '">' +
            '<div class="bars">' + [0, 1, 2].map((k) => '<i class="' + (k <= li ? 'on' : '') + '"></i>').join('') + '</div>' +
            (l.length ? l.map(itemHtml).join('') : '<div class="none">Nothing here matches the filter.</div>') +
            '</div>'
      })
      html += '</div>'
    })
    html += '</section>'
  })
  html += filters.q || filters.cat || filters.st ? '' : removedHtml()
  $('app').innerHTML = html || '<div class="none" style="padding:40px;text-align:center">Nothing matches those filters.</div>'
  wire()
}

function wire () {
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target) } }), { threshold: 0.12, rootMargin: '0px 0px -50px 0px' })
  document.querySelectorAll('.row').forEach((r) => io.observe(r))
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  document.querySelectorAll('.card').forEach((card) => {
    card.addEventListener('pointermove', (e) => {
      if (e.target.closest('.item')) return
      const r = card.getBoundingClientRect()
      const px = (e.clientX - r.left) / r.width; const py = (e.clientY - r.top) / r.height
      card.style.setProperty('--mx', px * 100 + '%'); card.style.setProperty('--my', py * 100 + '%')
      card.style.transform = 'translateY(-4px) rotateX(' + ((0.5 - py) * 4) + 'deg) rotateY(' + ((px - 0.5) * 5) + 'deg)'
    })
    card.addEventListener('pointerleave', () => { card.style.transform = '' })
  })
}

/* ---------- changes: each one goes to this device first, then Knowledge ---------- */
const edit = (id, fn, deleted) => ctx.store.edit(itemKey(id), fn, deleted)
function toggle (id, f) {
  return edit(id, (d) => { d[f] = !d[f]; if (!d[f]) delete d[f]; d[f + 'At'] = d[f] ? Date.now() : null; if (!d[f]) delete d[f + 'At'] })
}
$('app').addEventListener('click', (e) => {
  const t = e.target
  if (t.dataset.done) { toggle(t.dataset.done, 'done'); return }
  if (t.dataset.star) { toggle(t.dataset.star, 'star'); return }
  if (t.dataset.del) { edit(t.dataset.del, null, true).then(() => toast('Removed')); return }
  if (t.dataset.edit) { const it = allItems().find((i) => i.id === t.dataset.edit); if (it) openAddBoxForEdit(it); return }
  if (t.dataset.reset) { edit(t.dataset.reset, (d) => { delete d.edit }).then(() => toast('Reset to original')) }
})
$('app').addEventListener('keydown', (e) => {
  if ((e.key === ' ' || e.key === 'Enter') && e.target.dataset.done) { e.preventDefault(); toggle(e.target.dataset.done, 'done') }
})
$('q').addEventListener('input', (e) => { filters.q = e.target.value; render() })
$('fCat').addEventListener('change', (e) => { filters.cat = e.target.value; render() })
$('fState').addEventListener('click', (e) => {
  if (e.target.dataset.s === undefined) return
  Array.prototype.forEach.call($('fState').children, (b) => b.classList.remove('on'))
  e.target.classList.add('on'); filters.st = e.target.dataset.s; render()
})

function closeAddBox () {
  $('addbox').classList.remove('open');
  ['aTitle', 'aUrl', 'aNote'].forEach((i) => { $(i).value = '' })
  editingId = null
  $('aSave').textContent = 'Save'
}
function openAddBoxForEdit (it) {
  $('aTitle').value = it.title
  $('aUrl').value = it.url || ''
  $('aSkill').value = it.skill
  $('aLevel').value = String(it.level)
  $('aType').value = it.type
  $('aNote').value = (state.marks[it.id] || {}).note || ''
  editingId = it.id
  $('aSave').textContent = 'Update'
  $('addbox').classList.add('open')
  $('aTitle').focus()
}
$('btnAdd').addEventListener('click', () => {
  if ($('addbox').classList.contains('open')) { closeAddBox(); return }
  editingId = null; $('aSave').textContent = 'Save'
  $('addbox').classList.add('open'); $('aTitle').focus()
})
$('aCancel').addEventListener('click', closeAddBox)
$('aSave').addEventListener('click', async () => {
  // the same rules Knowledge keeps (no control characters, lengths, http(s) links only)
  const title = cleanLine($('aTitle').value, LIMITS.title)
  if (!title) { toast('A title is needed'); return }
  let url = $('aUrl').value.trim()
  if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url
  if (url) { url = cleanUrl(url); if (!url) { toast('That link is not a web address'); return } } else url = null
  const skill = cleanLine($('aSkill').value, LIMITS.skill) || ''
  const sk = CAT.tracks.find((s) => s.name === skill) || { cat: 0 }
  const note = cleanNote($('aNote').value.trim()) || ''
  const level = Number($('aLevel').value); const type = cleanLine($('aType').value, LIMITS.type) || 'doc'

  if (editingId) {
    const id = editingId
    if (state.added.find((a) => a.id === id)) {
      await edit(id, (d) => { Object.assign(d, { title, url, skill, cat: sk.cat, level, type }); if (note) { d.note = note; d.noteAt = Date.now() } else { delete d.note; delete d.noteAt } })
    } else {
      await edit(id, (d) => { d.edit = { title, url, skill, cat: sk.cat, level, type }; if (note) { if (d.note !== note) d.noteAt = Date.now(); d.note = note } else { delete d.note; delete d.noteAt } })
    }
    closeAddBox(); toast('Updated')
    return
  }
  const id = 'u' + Date.now()
  await edit(id, (d) => { Object.assign(d, { title, url, skill, cat: sk.cat, level, type }); if (note) { d.note = note; d.noteAt = Date.now() } })
  ;['aTitle', 'aUrl', 'aNote'].forEach((i) => { $(i).value = '' })
  toast('Added to ' + (skill || 'your own track'))
})

/* ---------- backup, restore, markdown, reset ---------- */
$('btnBackup').addEventListener('click', () => {
  const rows = [...ctx.store.rows.values()].filter((r) => /^(res|own):/.test(r.key)).map((r) => ({ key: r.key, data: r.data, deleted: !!r.deleted }))
  download('kms-library-' + new Date().toISOString().slice(0, 10) + '.json', { v: 2, app: 'Knowledge', saved: new Date().toISOString(), items: rows, state })
  toast('Backup downloaded')
})
$('btnRestore').addEventListener('click', () => $('fileIn').click())
$('fileIn').addEventListener('change', (e) => {
  const f = e.target.files[0]; if (!f) return
  const r = new FileReader()
  r.onload = async () => {
    let incoming
    try {
      const p = JSON.parse(r.result)
      if (p && Array.isArray(p.items)) {
        incoming = p.items.filter((x) => x && typeof x.key === 'string' && /^(res|own):/.test(x.key) && !x.deleted && x.data && typeof x.data === 'object')
          .map((x) => ({ key: x.key, data: x.data }))
        // the same cleaning as the move: rebuild through the old shape
        const old = { added: [], marks: {} }
        for (const x of incoming) {
          const id = x.key.slice(4)
          if (x.key.startsWith('own:')) old.added.push({ id, title: x.data.title, url: x.data.url, skill: x.data.skill, cat: x.data.cat, level: x.data.level, type: x.data.type })
          old.marks[id] = { done: x.data.done, star: x.data.star, note: x.data.note, edit: x.data.edit }
        }
        incoming = mapV1(old, CAT.keys).items
      } else {
        const s = (p && p.state) || p
        if (!s || typeof s !== 'object') throw new Error('no state')
        incoming = mapV1({ added: s.added || [], marks: s.marks || {} }, CAT.keys).items
      }
    } catch { toast('That file could not be read'); return }
    if (!confirm('Replace your progress with this file (' + incoming.length + ' items)? When you are signed in, this changes it in Knowledge too.')) return
    const want = new Map(incoming.map((x) => [x.key, x.data]))
    const list = []
    for (const row of ctx.store.rows.values()) {
      if (!/^(res|own):/.test(row.key) || row.deleted || want.has(row.key)) continue
      list.push(row.key.startsWith('own:') ? { key: row.key, deleted: true } : { key: row.key, mutate: clearMarks })
    }
    for (const [key, data] of want) list.push({ key, deleted: false, mutate: (d) => { clearMarks(d); if (key.startsWith('own:')) for (const f of ['title', 'url', 'type', 'skill', 'cat', 'level']) delete d[f]; Object.assign(d, data) } })
    await ctx.store.editMany(list)
    toast('Restored')
  }
  r.readAsText(f); e.target.value = ''
})
function clearMarks (d) { for (const f of ['done', 'doneAt', 'star', 'starAt', 'note', 'noteAt', 'edit']) delete d[f] }

$('btnMd').addEventListener('click', () => {
  let md = '# Skill resource library\n'
  const items = allItems(); const order = CAT.tracks.map((s) => s.name)
  state.added.forEach((a) => { if (order.indexOf(a.skill) < 0) order.push(a.skill) })
  order.forEach((sk) => {
    const mine = items.filter((i) => i.skill === sk); if (!mine.length) return
    md += '\n## ' + sk + '\n';
    [0, 1, 2].forEach((li) => {
      const l = mine.filter((i) => i.level === li); if (!l.length) return
      md += '\n### ' + LEVELS[li].toLowerCase() + '\n'
      l.forEach((it) => {
        const m = state.marks[it.id] || {}
        md += '- [' + (m.done ? 'x' : ' ') + '] ' + (m.star ? '* ' : '') + it.title + (it.url ? ' — ' + it.url : '') + (m.note ? '  \n      ' + m.note : '') + '\n'
      })
    })
  })
  $('mdText').value = md; $('dlgMd').showModal()
})
$('mdClose').addEventListener('click', () => $('dlgMd').close())
$('btnReset').addEventListener('click', async () => {
  if (!confirm('Clear all ticks, stars, notes, edits and your own resources? When you are signed in, this clears them in Knowledge too. Back up first if unsure.')) return
  const list = []
  for (const row of ctx.store.rows.values()) {
    if (row.deleted || !/^(res|own):/.test(row.key)) continue
    list.push(row.key.startsWith('own:') ? { key: row.key, deleted: true } : { key: row.key, mutate: clearMarks })
  }
  await ctx.store.editMany(list)
  toast('Reset')
})

function populateSkillDropdown () {
  $('skillList').innerHTML = CAT.tracks.map((s) => '<option>' + esc(s.name) + '</option>').join('')
}

function draw (c) {
  ctx = c
  CAT = toLibrary(c.catalog)
  populateSkillDropdown()
  render()
  const v = $('catVersion'); if (v) v.textContent = 'Catalog ' + (c.catalog.version || '')
}

startKnowledge({ draw }).catch((e) => {
  console.error(e)
  toast('Knowledge could not start: ' + (e?.message || e))
})
