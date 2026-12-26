// The Knowledge Worker's API, as the page uses it (contract: kms-api/worker.js header).
// Public: GET /v1/catalog. Owner only (the Planner access token): GET /v1/me, GET/PUT /v1/items.
// Every failure becomes an ApiError with a code the page can explain in plain words.

export class ApiError extends Error {
  constructor (code, status, message, retry) {
    super(message)
    this.code = code // offline | setup | db | db_empty | auth | auth_unavailable | not_allowed | not_owner_db | origin | too_large | bad_request | http
    this.status = status // 0 when the Worker could not be reached at all
    this.retry = retry // true: try again later (offline, 5xx, 429); the data stays on this device
  }
}

export function createApi ({ base, fetchFn = (...a) => globalThis.fetch(...a), timeoutMs = 20000 } = {}) {
  async function req (method, path, { token, body, etag, cache = 'no-store' } = {}) {
    const headers = {}
    if (token) headers.Authorization = 'Bearer ' + token
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (etag) headers['If-None-Match'] = etag
    const ctl = typeof AbortController === 'function' ? new AbortController() : null
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null
    let r
    try {
      r = await fetchFn(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache, credentials: 'omit', mode: 'cors', signal: ctl?.signal })
    } catch {
      throw new ApiError('offline', 0, 'Knowledge could not be reached', true)
    } finally { if (timer) clearTimeout(timer) }
    if (r.status === 304) return { notModified: true, etag }
    let json = null
    try { json = await r.json() } catch {}
    if (!r.ok) {
      const code = (json && typeof json.code === 'string') ? json.code : 'http'
      throw new ApiError(code, r.status, (json && typeof json.error === 'string') ? json.error : 'Knowledge answered ' + r.status, r.status >= 500 || r.status === 429)
    }
    if (json === null || typeof json !== 'object') throw new ApiError('http', r.status, 'Knowledge sent an answer that could not be read', true)
    return { json, etag: r.headers.get('ETag') }
  }
  return {
    // the public catalog: the browser's own cache re-checks it with the ETag (no extra preflight request)
    catalog: () => req('GET', '/v1/catalog', { cache: 'default' }),
    me: (token) => req('GET', '/v1/me', { token }).then((r) => r.json),
    getItems: (since, token) => req('GET', '/v1/items?since=' + encodeURIComponent(since), { token }).then((r) => r.json),
    putItems: (items, token) => req('PUT', '/v1/items', { token, body: { items } }).then((r) => r.json),
    getPlans: (since, token) => req('GET', '/v1/plans?since=' + encodeURIComponent(since), { token }).then((r) => r.json),
    putPlans: (plans, token) => req('PUT', '/v1/plans', { token, body: { plans } }).then((r) => r.json),
  }
}

/** The plain-words line for a sync problem (the banner and the account dialog). */
export function problemText (e) {
  const code = e?.code
  if (code === 'auth') return 'Your Planner sign-in has expired. Sign in again to sync; your changes are saved on this device.'
  if (code === 'not_allowed' || code === 'not_owner_db') return 'This Planner account can\'t open this Knowledge. Your changes are saved on this device only.'
  if (code === 'setup' || code === 'db_empty') return 'Knowledge is not set up yet. Saved on this device; syncs when Knowledge is back.'
  if (code === 'auth_unavailable') return 'The Planner sign-in check is not answering. Saved on this device; syncs when Knowledge is back.'
  if (e?.retry || code === 'offline') return 'Saved on this device; syncs when Knowledge is back.'
  return 'Knowledge refused a change (' + (e?.message || 'unknown problem') + '). Your changes are saved on this device.'
}

/** The toast after "Sync now": changes still waiting and changes Knowledge refused are counted apart
    (a refused change is kept on this device but is not sent again until it is changed). */
export function syncDoneText (waiting, refused) {
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`
  const parts = []
  if (waiting > 0) parts.push(n(waiting, 'change', 'changes') + ' still waiting to send')
  if (refused > 0) parts.push(n(refused, 'change', 'changes') + ' not accepted (kept on this device)')
  return parts.length ? parts.join(' · ') : 'Synced with Knowledge'
}

/** A change Knowledge did not accept, in plain words (the banner): the reason the Worker gave, said
    the way the owner would say it. The change stays on this device either way. */
export function refusedText (message, n = 1) {
  const m = String(message || '')
  const what = n === 1 ? 'A change was' : n + ' changes were'
  if (/note must be text up to|data is over \d+ bytes|is too (long|big)/.test(m)) return what + ' too long for Knowledge to keep (a very long note). It stays on this device; make the note shorter and it will sync.'
  if (/too large for Knowledge/.test(m)) return what + ' too large for Knowledge to take in one go. It stays on this device; make the note shorter and it will sync.'
  if (/no such catalog row/.test(m)) return what + ' for a resource Knowledge no longer has. It stays on this device.'
  if (/url must start/.test(m)) return what + ' refused because a link is not a web address (it must start with https://). It stays on this device; fix the link and it will sync.'
  return what + ' not accepted by Knowledge (' + (m || 'not valid') + '). It stays on this device.'
}
