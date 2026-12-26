// Knowledge's progress store on this device, and its sync with the Worker (design §15 D4).
// - Every row (ticks, stars, notes, edits, own resources) lives on this device first (IndexedDB "kms-v2"),
//   so the page works offline and after a reload. A changed row is "waiting to send" until the Worker
//   accepts it: never a silent "saved".
// - Sync: PUT /v1/items with base_rev (the rev this device last saw). A stale write is refused by the
//   Worker with the current row ("conflict"); the device MERGES and sends again. Then GET /v1/items?since.
// - Merge rule: each group of fields (done, star, note, edit, own details, delete) carries its own edit
//   time in data.ft. For each group the newer time wins, so a tick on one device and a note on another
//   both survive. Values with no time (moved from the old browser copy) never beat a timed value, and on
//   a tie the Worker's copy wins unless it is empty for that group (fill gaps, never overwrite).
// - Reserved: no data field may be named "ft" (the edit times) or "del" (the delete flag's time lives in
//   ft.del, and merge skips a group called "del"). A page field with either name would be lost.
// - Clocks: edit times are in the Worker's time (this device's clock + the offset /v1/me measured), and
//   never more than 2 minutes past it, so a device with a fast clock can't make an older edit win. A
//   Worker copy's times are capped at its server_at + 2 minutes when merged (the Worker's own skew rule).
//   An edit made before this device ever measured the Worker's clock is marked (row.uc = its groups);
//   once the offset is known, those stamps move by it (P1: a fast clock can't win once before /v1/me).
// - Tabs: every local write carries the lv it read (blv). IndexedDB writes it only if the row there still
//   has that lv (compare and swap, in one readwrite transaction); otherwise the edit is made again on the
//   newer row, so two tabs changing one row at the same instant both keep their change (P1).

export const GROUP_OF = {
  done: 'done', doneAt: 'done', doneVia: 'done', star: 'star', starAt: 'star', note: 'note', noteAt: 'note', edit: 'edit',
  title: 'own', url: 'own', type: 'own', skill: 'own', cat: 'own', level: 'own',
}
export const groupOf = (f) => GROUP_OF[f] || f // a field the page doesn't know yet is its own group
export const SKEW_MAX = 120_000 // an edit time is at most 2 minutes past the Worker's clock (worker.js SKEW)
/** The next edit time for a group: later than its last one, but never past now + 2 minutes. */
export const stampAfter = (prev, now) => Math.min(Math.max(now, (Number(prev) || 0) + 1), now + SKEW_MAX)
/** A Worker copy's edit times, capped at the time the Worker stored it + 2 minutes (no fast-clock stamps). */
export function capTimes (ft, serverAt) {
  if (!ft || typeof ft !== 'object' || !Number.isFinite(serverAt)) return ft
  const cap = serverAt + SKEW_MAX
  return Object.fromEntries(Object.entries(ft).map(([g, t]) => [g, Number(t) > cap ? cap : t]))
}

/** JSON with sorted keys, to compare values. */
export function canon (v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']'
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}'
  return JSON.stringify(v === undefined ? null : v)
}
const empty = (v) => v === undefined || v === null || v === false || v === ''
function fieldsByGroup (data) {
  const m = new Map()
  for (const f of Object.keys(data || {})) {
    if (f === 'ft') continue
    const g = groupOf(f)
    if (!m.has(g)) m.set(g, [])
    m.get(g).push(f)
  }
  return m
}
const groupEmpty = (data, fields) => !fields || fields.every((f) => empty(data[f]))
const groupCanon = (data, fields) => canon(Object.fromEntries((fields || []).filter((f) => !empty(data[f])).sort().map((f) => [f, data[f]])))

/**
 * Merge two copies of one row. a: this device's {data, deleted}; b: the Worker's {data, deleted}.
 * Returns { data, deleted, same } where same = the result equals b (nothing left to send).
 */
export function mergeRows (a, b) {
  const ad = a.data || {}; const bd = b.data || {}
  const fa = ad.ft || {}; const fb = capTimes(bd.ft, b.server_at) || {}
  const ga = fieldsByGroup(ad); const gb = fieldsByGroup(bd)
  const out = {}; const ft = {}
  for (const g of new Set([...ga.keys(), ...gb.keys(), ...Object.keys(fa), ...Object.keys(fb)])) {
    if (g === 'del') continue
    const ta = Number(fa[g]) || 0; const tb = Number(fb[g]) || 0
    let useA
    if (ta !== tb) useA = ta > tb
    else useA = groupEmpty(bd, gb.get(g)) && !groupEmpty(ad, ga.get(g)) // tie: the Worker's copy, unless it has nothing here
    const src = useA ? ad : bd
    for (const f of (useA ? ga : gb).get(g) || []) out[f] = src[f]
    const t = Math.max(ta, tb)
    if (t) ft[g] = t
  }
  const da = Number(fa.del) || 0; const db = Number(fb.del) || 0
  const deleted = da > db ? !!a.deleted : !!b.deleted
  if (Math.max(da, db)) ft.del = Math.max(da, db)
  if (Object.keys(ft).length) out.ft = ft
  return { data: out, deleted, same: canon(out) === canon(bd) && deleted === !!b.deleted }
}

/** A local edit: mutate a copy, then stamp each changed group with a time (later than its last, at most
    now + 2 minutes). now: the Worker's time as this device knows it. */
export function applyEdit (data, mutate, now) {
  const before = data || {}
  const next = JSON.parse(JSON.stringify(before))
  delete next.ft
  mutate(next)
  delete next.ft // reserved: only this function writes edit times
  for (const f of Object.keys(next)) if (next[f] === undefined) delete next[f]
  const ft = { ...(before.ft || {}) }
  const gb = fieldsByGroup(before); const gn = fieldsByGroup(next)
  for (const g of new Set([...gb.keys(), ...gn.keys()])) {
    if (groupCanon(before, gb.get(g)) !== groupCanon(next, gn.get(g))) ft[g] = stampAfter(ft[g], now)
  }
  if (Object.keys(ft).length) next.ft = ft
  return next
}

// ---------- where rows are kept on this device ----------
/** Did another tab save this row after the copy we are about to write? */
const newerLv = (saved, row) => !!saved && (Number(saved.lv) || 0) > (Number(row.lv) || 0)
/** A row written with blv (the lv it read) is written only if the saved row still has that lv. Other
    writes (sync results, which keep the row's lv) keep the old rule: a later write is never replaced. */
const clash = (saved, row) => ('blv' in row ? (Number(saved?.lv) || 0) !== (Number(row.blv) || 0) : newerLv(saved, row))
const bare = (row) => { const { blv, ...r } = row; return r }

/** In memory only (tests, or a browser that blocks storage: then the page says nothing persists). */
export function memoryAdapter () {
  const items = new Map(); const meta = new Map()
  return {
    kind: 'memory',
    async getAll () { return [...items.values()].map((r) => structuredClone(r)) },
    async get (key) { const r = items.get(key); return r ? structuredClone(r) : null },
    async putRows (rows) { // same rule as IndexedDB: a row saved later (higher lv) is kept and returned
      const kept = []
      for (const r of rows) { const cur = items.get(r.key); if (clash(cur, r)) { if (cur) kept.push(structuredClone(cur)) } else items.set(r.key, structuredClone(bare(r))) }
      return kept
    },
    async getMeta (k) { return meta.has(k) ? structuredClone(meta.get(k)) : null },
    async setMeta (k, v) { meta.set(k, structuredClone(v)) },
  }
}

/** IndexedDB "kms-v2": store "items" (one row per key) and "meta" (cursor, owner). */
export function idbAdapter (name) {
  const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
  const dbp = new Promise((resolve, reject) => {
    const o = indexedDB.open(name, 1)
    o.onupgradeneeded = () => {
      const db = o.result
      if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'key' })
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta')
    }
    o.onsuccess = () => resolve(o.result)
    o.onerror = () => reject(o.error)
    o.onblocked = () => reject(new Error('IndexedDB blocked'))
  })
  const tx = async (store, mode, fn) => {
    const db = await dbp
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode)
      let out
      Promise.resolve(fn(t.objectStore(store))).then((v) => { out = v }, reject)
      t.oncomplete = () => resolve(out)
      t.onerror = () => reject(t.error)
      t.onabort = () => reject(t.error || new Error('IndexedDB aborted'))
    })
  }
  return {
    kind: 'idb',
    ready: dbp,
    getAll: () => tx('items', 'readonly', (s) => req(s.getAll())),
    get: (key) => tx('items', 'readonly', (s) => req(s.get(key)).then((r) => r || null)),
    // read and write in ONE readwrite transaction: a row another tab saved later (higher lv) is never
    // overwritten; it is returned so this tab can take it
    putRows: (rows) => tx('items', 'readwrite', (s) => new Promise((resolve, reject) => {
      const kept = []; let left = rows.length
      if (!left) { resolve(kept); return }
      for (const r of rows) {
        const g = s.get(r.key)
        g.onsuccess = () => { if (clash(g.result, r)) { if (g.result) kept.push(g.result) } else s.put(bare(r)); if (--left === 0) resolve(kept) }
        g.onerror = () => reject(g.error)
      }
    })),
    getMeta: (k) => tx('meta', 'readonly', (s) => req(s.get(k)).then((v) => (v === undefined ? null : v))),
    setMeta: (k, v) => tx('meta', 'readwrite', (s) => { s.put(v, k) }),
  }
}

/** IndexedDB when the browser allows it, else memory (and the page says nothing persists). */
export async function openAdapter (name) {
  try {
    if (typeof indexedDB === 'undefined') throw new Error('no IndexedDB')
    const a = idbAdapter(name)
    await a.ready
    return a
  } catch { return memoryAdapter() }
}

// ---------- the store ----------
// lv: this device's write stamp for a row (a time, always rising), so the latest write wins between tabs
const nextLv = (lv, now) => Math.max((Number(lv) || 0) + 1, now)
const PUT_MAX = 100 // items per PUT (the Worker's limit)
const PUT_BYTES = 200_000 // UTF-8 bytes per PUT body (wrapper included), under the Worker's 262,144-byte cap
const PUT_WRAP = '{"items":[]}'.length
const utf8 = new TextEncoder()

export class Store {
  /**
   * adapter: memoryAdapter() / idbAdapter(); api: createApi(); now: () => ms.
   * channel: an optional BroadcastChannel-like {postMessage, onmessage} to tell other tabs.
   */
  constructor ({ adapter, api, now = () => Date.now(), channel = null }) {
    this.adapter = adapter; this.api = api; this.now = now; this.channel = channel
    this.rows = new Map()
    this.cursor = 0
    this.owner = null
    this.offset = 0 // the Worker's clock minus this device's (ms), measured at /v1/me and kept
    this.checked = false // /v1/me done for this page load
    this.clockKnown = false // this device has measured the Worker's clock at least once (meta "clock")
    this.listeners = new Set()
    this.syncing = null
    this.queue = Promise.resolve()
    this.status = { phase: 'local', lastSync: null, error: null }
    if (channel) channel.onmessage = () => { this.serial(() => this.reload()).catch(() => {}) } // never in the middle of an edit
  }

  /** Now, in the Worker's time (edit times use it; lv uses this device's own clock). */
  serverNow () { return this.now() + this.offset }

  async open () {
    for (const r of await this.adapter.getAll()) this.rows.set(r.key, r)
    this.cursor = Number(await this.adapter.getMeta('cursor')) || 0
    this.owner = await this.adapter.getMeta('owner')
    const clock = await this.adapter.getMeta('clock')
    this.offset = Number(clock) || 0
    this.clockKnown = clock !== null && clock !== undefined
    return this
  }

  /** Re-read rows another tab wrote. */
  async reload () {
    const all = await this.adapter.getAll()
    this.rows = new Map(all.map((r) => [r.key, r]))
    this.cursor = Number(await this.adapter.getMeta('cursor')) || 0
    const clock = await this.adapter.getMeta('clock')
    this.offset = Number(clock) || 0
    this.clockKnown = clock !== null && clock !== undefined
    this.emit('data')
  }

  on (fn) { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  /** kind: 'data' (rows changed: draw again) or 'status' (only the sync state changed). */
  emit (kind = 'data') { for (const fn of this.listeners) { try { fn(kind, this) } catch (e) { console.error(e) } } }
  setStatus (s) { this.status = { ...this.status, ...s }; this.emit('status') }

  /** Live rows (not deleted), as {key, data}. */
  list () { return [...this.rows.values()].filter((r) => !r.deleted).map((r) => ({ key: r.key, data: r.data })) }
  get (key) { const r = this.rows.get(key); return r && !r.deleted ? r.data : null }
  pending () { let n = 0; for (const r of this.rows.values()) if (r.dirty) n++; return n }
  invalid () { return [...this.rows.values()].filter((r) => r.dirty && r.error).map((r) => ({ key: r.key, error: r.error })) }

  /** Save rows on this device. A row another tab saved later is kept (never overwritten) and taken here. */
  async persist (rows) {
    const kept = (await this.adapter.putRows(rows)) || []
    const lost = new Set(kept.map((k) => k.key))
    for (const r of rows) if (!lost.has(r.key) && 'blv' in r) this.rows.set(r.key, bare(r))
    for (const k of kept) this.rows.set(k.key, k)
    if (this.channel) { try { this.channel.postMessage({ t: 'rows' }) } catch {} }
    if (kept.length) this.emit('data')
    return kept
  }

  /**
   * Local edits: [{ key, mutate(data), deleted? }]. Each row is read fresh from this device's store first
   * (another tab may have written it). deleted: true/false changes the row's delete flag (own resources).
   */
  editMany (list) { return this.serial(() => this.editManyNow(list)) }
  /** One local change at a time (two quick taps on one box must give two changes, not one). */
  serial (fn) { const p = this.queue.then(fn, fn); this.queue = p.catch(() => {}); return p }
  async editManyNow (list) {
    return this.writeLoop(list.map((e) => ({ key: e.key, make: (cur, now, t) => {
      const before = cur.data || {}
      let data = applyEdit(before, e.mutate || (() => {}), t)
      let del = !!cur.deleted
      if (e.deleted !== undefined && e.deleted !== del) {
        del = e.deleted
        data = { ...data, ft: { ...(data.ft || {}), del: stampAfter(data.ft?.del, t) } }
      }
      if (canon(data) === canon(before) && del === !!cur.deleted) return null
      const row = { ...cur, key: e.key, data, deleted: del, edited_at: t, dirty: true, lv: nextLv(cur.lv, now), error: null }
      if (!this.clockKnown) { // stamped with this device's own clock: moved by the offset once it is known
        const uc = { ...(cur.uc || {}) }
        for (const [g, v] of Object.entries(data.ft || {})) if (v !== before.ft?.[g]) uc[g] = 1
        row.uc = uc
      }
      return row
    } })))
  }
  /**
   * Write rows read fresh from this device's store: make(cur, now, serverNow) returns the new row or null.
   * A row another tab wrote in between (its lv moved) is read again and made again, so no change is lost.
   */
  async writeLoop (todo) {
    let total = 0
    for (let round = 0; round < 10 && todo.length; round++) {
      const now = this.now(); const t = this.serverNow(); const changed = []; const byKey = new Map()
      for (const e of todo) {
        const fresh = await this.adapter.get(e.key)
        const cur = fresh || this.rows.get(e.key) || { key: e.key, data: {}, deleted: false, rev: 0, lv: 0 }
        const row = e.make(cur, now, t)
        if (!row) continue
        row.blv = fresh ? Number(fresh.lv) || 0 : 0
        changed.push(row); byKey.set(e.key, e)
      }
      if (!changed.length) break
      const kept = await this.persist(changed)
      const lost = new Set(kept.map((k) => k.key))
      total += changed.length - lost.size
      todo = [...lost].map((k) => byKey.get(k))
    }
    if (total) this.emit('data')
    return total
  }
  edit (key, mutate, deleted) { return this.editMany([{ key, mutate, deleted }]) }

  /**
   * Fill gaps from values that carry no edit time (the move from the old browser copy): a value fills a
   * group this device has nothing in; it never replaces one. Returns the number of rows changed.
   */
  fillGaps (items) { return this.serial(() => this.fillGapsNow(items)) }
  async fillGapsNow (items) {
    return this.writeLoop(items.map((it) => ({ key: it.key, make: (cur, now) => {
      if (!cur.lv && !cur.rev && !Object.keys(cur.data || {}).length) return { key: it.key, data: it.data, deleted: false, rev: 0, edited_at: now, dirty: true, lv: nextLv(0, now), error: null }
      const m = mergeRows({ data: it.data, deleted: false }, cur)
      if (m.same) return null
      return { ...cur, data: m.data, deleted: m.deleted, edited_at: now, dirty: true, lv: nextLv(cur.lv, now), error: null }
    } })))
  }

  /** Edits stamped before this device knew the Worker's clock: move their stamps by the offset (capped at
      now + 2 minutes), so a fast or slow device clock can't decide which edit wins (P1, known limit C5). */
  rebaseUnclocked () {
    const keys = [...this.rows.values()].filter((r) => r.uc && Object.keys(r.uc).length).map((r) => r.key)
    if (!keys.length) return 0
    return this.writeLoop(keys.map((key) => ({ key, make: (cur, now, t) => {
      if (!cur.uc || !Object.keys(cur.uc).length) return null
      const ft = { ...(cur.data?.ft || {}) }
      for (const g of Object.keys(cur.uc)) if (Number.isFinite(Number(ft[g]))) ft[g] = Math.min(Number(ft[g]) + this.offset, t + SKEW_MAX)
      const { uc, ...rest } = cur
      return { ...rest, data: { ...cur.data, ft }, lv: nextLv(cur.lv, now) }
    } })))
  }

  /** Take a row from the Worker: replace a clean row, merge into a changed one. */
  takeServer (s, changed) {
    const r = this.rows.get(s.key)
    if (!r || !r.dirty) {
      const data = s.data?.ft ? { ...s.data, ft: capTimes(s.data.ft, s.server_at) } : s.data
      const row = { key: s.key, data, deleted: !!s.deleted, rev: s.rev, seq: s.seq, edited_at: s.edited_at, dirty: false, lv: r?.lv || 0, error: null }
      if (!r || canon(r.data) !== canon(row.data) || r.deleted !== row.deleted || r.rev !== row.rev) { this.rows.set(s.key, row); changed.push(row) }
      return
    }
    const m = mergeRows(r, s)
    const row = { ...r, data: m.data, deleted: m.deleted, rev: s.rev, seq: s.seq, dirty: !m.same }
    if (!row.dirty) row.edited_at = s.edited_at
    this.rows.set(s.key, row); changed.push(row)
  }

  /**
   * Send what is waiting, then pull what changed. getToken(force) gives the Planner access token
   * (force: refresh it once after a 401). Never throws: the result says what happened, and
   * status.phase is synced | offline | auth | denied | error | local.
   */
  sync (getToken) {
    if (this.syncing) { this.again = true; return this.syncing }
    this.syncing = (async () => {
      let res
      do { this.again = false; res = await this.syncOnce(getToken) } while (this.again && res.ok)
      return res
    })().finally(() => { this.syncing = null })
    return this.syncing
  }

  async syncOnce (getToken) {
    let token = await getToken(false)
    if (!token) { this.setStatus({ phase: 'local', error: null }); return { ok: false, code: 'signed-out' } }
    this.setStatus({ phase: 'syncing' })
    const stats = { pushed: 0, conflicts: 0, invalid: 0, pulled: 0, changed: 0 }
    const run = async (fn) => {
      try { return await fn(token) } catch (e) {
        if (e?.code !== 'auth') throw e
        token = await getToken(true) // one fresh token after a 401, then give up
        if (!token) throw e
        return fn(token)
      }
    }
    try {
      if (!this.checked) {
        const t0 = this.now()
        const me = await run((t) => this.api.me(t))
        const t1 = this.now()
        if (Number.isFinite(me.server_time)) { this.offset = Math.round(me.server_time - (t0 + t1) / 2); await this.adapter.setMeta('clock', this.offset); this.clockKnown = true }
        if (this.owner && me.user && this.owner !== me.user) {
          const e = new Error('This device\'s Knowledge copy belongs to another account'); e.code = 'other_owner'; throw e
        }
        if (!this.owner && me.user) { this.owner = me.user; await this.adapter.setMeta('owner', me.user) }
        if (me.cursor && Number(me.cursor.items) < this.cursor) { this.cursor = 0; await this.adapter.setMeta('cursor', 0) } // the database was rebuilt: pull everything again
        this.checked = true
      }
      if (this.clockKnown) await this.rebaseUnclocked() // edits made here (or in another tab) before the clock was known
      // 1. send (a few rounds: a conflict merges and goes again)
      for (let round = 0; round < 5; round++) {
        const dirty = [...this.rows.values()].filter((r) => r.dirty && !r.error && !(r.uc && Object.keys(r.uc).length))
        if (!dirty.length) break
        // batches of at most 100 rows and PUT_BYTES bytes as sent (UTF-8: a Chinese character is 3 bytes)
        const chunks = []; let cur = []; let size = PUT_WRAP
        for (const r of dirty) {
          const item = { key: r.key, data: r.data, deleted: !!r.deleted, base_rev: r.rev || 0, edited_at: Math.max(r.edited_at || 0, 1577836800000) }
          const n = utf8.encode(JSON.stringify(item)).length + 1 // + the comma between items
          if (cur.length && (cur.length >= PUT_MAX || size + n > PUT_BYTES)) { chunks.push(cur); cur = []; size = PUT_WRAP }
          cur.push({ item, lv: r.lv }); size += n
        }
        if (cur.length) chunks.push(cur)
        while (chunks.length) {
          const chunk = chunks.shift()
          let out
          try { out = await run((t) => this.api.putItems(chunk.map((c) => c.item), t)) } catch (e) {
            if (e?.code !== 'too_large') throw e
            // still too big for the Worker: send it in two halves; one row alone that is too big stays
            // on this device with its reason, and everything else still syncs
            if (chunk.length > 1) { const half = Math.ceil(chunk.length / 2); chunks.unshift(chunk.slice(0, half), chunk.slice(half)); continue }
            out = { results: [{ ok: false, error: 'too large for Knowledge' }] }
          }
          const changed = []
          chunk.forEach(({ item, lv }, i) => {
            const res = out.results?.[i]; const r = this.rows.get(item.key)
            if (!r || !res) return
            if (res.ok) {
              stats.pushed++
              const row = { ...r, rev: res.rev, seq: res.seq, error: null }
              if (r.lv === lv) row.dirty = false // not edited again while this was on its way
              this.rows.set(r.key, row); changed.push(row)
            } else if (res.code === 'conflict') {
              stats.conflicts++
              if (!res.current) { const row = { ...r, rev: 0 }; this.rows.set(r.key, row); changed.push(row); return } // gone from the Worker (rebuilt): create it again
              this.takeServer(res.current, changed); stats.changed++
            } else {
              stats.invalid++
              const row = { ...r, error: String(res.error || 'refused') }
              this.rows.set(r.key, row); changed.push(row)
            }
          })
          if (changed.length) await this.persist(changed)
        }
      }
      // 2. pull
      for (let page = 0; page < 200; page++) {
        const out = await run((t) => this.api.getItems(this.cursor, t))
        const changed = []
        for (const s of out.items || []) { this.takeServer(s, changed); stats.pulled++ }
        if (changed.length) { await this.persist(changed); stats.changed += changed.length }
        if (Number.isFinite(out.cursor) && out.cursor !== this.cursor) { this.cursor = out.cursor; await this.adapter.setMeta('cursor', this.cursor) }
        if (!out.more) break
      }
      const pending = this.pending()
      if (stats.changed) this.emit('data')
      this.setStatus({ phase: 'synced', lastSync: this.now(), error: stats.invalid || this.invalid().length ? { code: 'invalid', message: this.invalid()[0]?.error } : null })
      return { ok: true, ...stats, pending }
    } catch (e) {
      if (stats.changed) this.emit('data')
      const code = e?.code || 'error'
      const phase = code === 'auth' ? 'auth' : (code === 'not_allowed' || code === 'not_owner_db' || code === 'other_owner') ? 'denied' : (e?.retry || code === 'offline') ? 'offline' : 'error'
      this.setStatus({ phase, error: { code, message: e?.message || String(e), retry: !!e?.retry } })
      return { ok: false, code, error: e, ...stats }
    }
  }
}
