// The Planner, as Knowledge uses it (linking contract v2, option B): through the Planner's own client and
// sign-in on this website. Only three calls: read "taken" (ALL live tasks on some dates, so a new title
// never clashes), read Knowledge's own tasks back (source = kb, deleted ones too), and sync_push.
// Every call carries the signed-in account's token, as the Planner itself does (sync/api.ts).
import { plannerClient, accessToken, session } from './auth.js'
import { TAKEN_COLUMNS, READ_COLUMNS, isDay } from './planner-link.js'
import { PlanError } from './plans.js'

function fail (error, status) {
  const msg = String(error?.message || error || 'The Planner did not answer')
  if (!status || /Failed to fetch|NetworkError|Load failed|network/i.test(msg)) return new PlanError('planner_offline', 'The Planner can\'t be reached')
  if (status === 401 || status === 403 || /JWT/i.test(msg)) return new PlanError('planner_auth', 'Your Planner sign-in has expired. Sign in again.')
  return new PlanError('planner_error', 'The Planner answered: ' + msg.slice(0, 160))
}

export function plannerApi () {
  async function ready () {
    const c = plannerClient()
    if (!c) throw new PlanError('planner_offline', 'The sign-in could not load. Reload the page and try again.')
    const t = await accessToken()
    if (!t) throw new PlanError('planner_auth', 'Sign in with your Planner account first')
    return { c, auth: 'Bearer ' + t }
  }
  async function call (q) {
    let res
    try { res = await q } catch (e) { throw fail(e, 0) }
    if (res.error) throw fail(res.error, res.status)
    return res.data
  }
  return {
    async userId () {
      const s = await session()
      if (!s?.user?.id) throw new PlanError('planner_auth', 'Sign in with your Planner account first')
      return s.user.id
    },
    async taken (dates) {
      const list = [...new Set(dates || [])]
      if (!list.length || !list.every(isDay)) throw new PlanError('choice', 'No dates to check')
      const { c, auth } = await ready()
      return call(c.from('tasks').select(TAKEN_COLUMNS).eq('deleted', false).in('due', list).limit(2000).setHeader('Authorization', auth))
    },
    async readBack () {
      const { c, auth } = await ready()
      return call(c.from('tasks').select(READ_COLUMNS).eq('source', 'kb').order('source_ref').limit(5000).setHeader('Authorization', auth))
    },
    async push (items) {
      const { c, auth } = await ready()
      return call(c.rpc('sync_push', { items }).setHeader('Authorization', auth))
    },
  }
}
