// One sign-in: the Planner's (design §1.3, §15 D3). Knowledge reuses the Planner session already in this
// browser (same website, same saved sign-in "sb-rleqtargnhpsojfpegtf-auth-token", same supabase-js
// 2.116.0 as the Planner, vendored in vendor/). The form signs in to the Planner with the username
// (username -> <username>@planner-account.com), so it signs the Planner in on this browser too.
//
// RULE (guard test D3): Knowledge NEVER calls the Planner client's sign-out, in any scope. A local
// sign-out would clear the shared saved sign-in for the Planner and the Daily Brief on this browser;
// a global one ends every device. "Sign out of Knowledge" only sets Knowledge's own flag
// (kms2:signed-out), and keeps this device's progress.
import { PLANNER_URL, PLANNER_KEY, PLANNER_EMAIL_DOMAIN, LS } from './config.js'

let client = null
/** The Planner's Supabase client (auth only), or null if the vendored library did not load. */
export function plannerClient () {
  if (client) return client
  const lib = globalThis.supabase
  if (!lib || typeof lib.createClient !== 'function') return null
  client = lib.createClient(PLANNER_URL, PLANNER_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } })
  return client
}

export const shadowEmail = (username) => `${String(username).trim().toLowerCase()}${PLANNER_EMAIL_DOMAIN}`
/** "alex" from "alex@planner-account.com" (what the Planner calls the username). */
export function usernameOf (user) {
  const e = String(user?.email || '')
  if (!e) return null
  return e.endsWith(PLANNER_EMAIL_DOMAIN) ? e.slice(0, -PLANNER_EMAIL_DOMAIN.length) : e.replace(/@.*$/, '')
}

const ls = () => { try { return globalThis.localStorage } catch { return null } }
export function knowledgeSignedOut () { try { return ls()?.getItem(LS.signedOut) === '1' } catch { return false } }

/** The Planner session in this browser (whether or not Knowledge uses it). */
export async function plannerSession () {
  const c = plannerClient()
  if (!c) return null
  try { const { data } = await c.auth.getSession(); return data?.session || null } catch { return null }
}

/** The session Knowledge uses: the Planner's, unless the owner signed out of Knowledge here. */
export async function session () {
  if (knowledgeSignedOut()) return null
  return plannerSession()
}

/** The access token for the Worker. force: get a fresh one (once, after the Worker said 401). */
export async function accessToken (force = false) {
  if (knowledgeSignedOut()) return null
  const c = plannerClient()
  if (!c) return null
  if (force) {
    try { const { data } = await c.auth.refreshSession(); return data?.session?.access_token || null } catch { return null }
  }
  const s = await plannerSession()
  return s?.access_token || null
}

/** Sign in with the Planner username and password. Returns { session } or { error: plain words }. */
export async function signIn (username, password) {
  const c = plannerClient()
  if (!c) return { error: 'The sign-in could not load. Reload the page and try again.' }
  const u = String(username || '').trim()
  if (!u || !password) return { error: 'Type your Planner username and password.' }
  let res
  try { res = await c.auth.signInWithPassword({ email: shadowEmail(u), password }) } catch { return { error: 'Can\'t reach the Planner sign-in. Check your connection and try again.' } }
  if (res.error) {
    const st = res.error.status
    if (st === 400 || st === 401 || /invalid login/i.test(res.error.message || '')) return { error: 'Wrong username or password.' }
    if (st === 429) return { error: 'Too many tries. Wait a minute, then try again.' }
    if (!st || st >= 500) return { error: 'Can\'t reach the Planner sign-in. Check your connection and try again.' }
    return { error: 'The Planner did not accept the sign-in (' + (res.error.message || st) + ').' }
  }
  try { ls()?.removeItem(LS.signedOut) } catch {}
  return { session: res.data?.session || null }
}

/** Use the Planner sign-in already in this browser (after a Sign out of Knowledge). */
export function useExistingSignIn () { try { ls()?.removeItem(LS.signedOut) } catch {} }

/** Sign out of Knowledge on this device only. The Planner and the Daily Brief stay signed in, and this
    device keeps every tick, note and change still waiting to send. */
export function leaveKnowledgeHere () { try { ls()?.setItem(LS.signedOut, '1') } catch {} }
