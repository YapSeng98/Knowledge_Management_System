// A local stand-in for the Planner's database, for tests only (no network): the REAL
// Planning System/supabase/schema.sql in PGlite (the Planner's own test tool), so sync_push, RLS and the
// field-time rules are the Planner's own. The same approach as the Architect's kms-api/test-kms-api.mjs §E.
// It answers the three calls Knowledge makes (planner-api.js), in PostgREST's shape:
//   GET  /rest/v1/tasks?select=…&deleted=eq.false&due=in.(…)     ("taken")
//   GET  /rest/v1/tasks?select=…&source=eq.kb&order=source_ref…   (the read-back)
//   POST /rest/v1/rpc/sync_push  { items }
// Made-up accounts only.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT } from './backend.mjs'

export const PLANNER_DIR = process.env.KMS_PLANNER_DIR || path.resolve(ROOT, '../Planning System')
const rd = (p) => fs.readFileSync(p, 'utf8')

const SUPABASE_BASE = `create schema if not exists auth;
 create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb, email_confirmed_at timestamptz);
 create or replace function auth.uid() returns uuid language sql stable as $$
   select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
 do $$ begin create role anon; exception when duplicate_object then null; end $$;
 do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
 do $$ begin create role service_role bypassrls; exception when duplicate_object then null; end $$;
 grant usage on schema public, auth to anon, authenticated, service_role;
 grant execute on function auth.uid() to anon, authenticated, service_role;
 alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
 alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
 alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
 create schema if not exists storage;
 create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint);
 create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
 create or replace function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;`

const iso = (v) => (v instanceof Date ? v.toISOString().replace(/\.\d{3}Z$/, '+00:00') : v ?? null)
/** PGlite gives Date objects and numeric text; PostgREST sends 'YYYY-MM-DD' dates, ISO times and numbers. */
export const restRow = (x) => {
  const o = { ...x }
  if (o.due instanceof Date) o.due = o.due.toISOString().slice(0, 10)
  for (const k of ['time_block_start', 'time_block_end', 'updated_at', 'edited_at', 'created_at']) if (k in o) o[k] = iso(o[k])
  if ('actual_hours' in o && o.actual_hours !== null) o.actual_hours = Number(o.actual_hours)
  if ('rev' in o && o.rev !== null) o.rev = Number(o.rev)
  return o
}

let shared = null
/** One PGlite per process (it takes a second to start); reset() empties the tasks between tests. */
export async function fakePlanner (users) {
  if (!shared) {
    const nm = path.join(PLANNER_DIR, 'frontend/node_modules/@electric-sql/pglite/dist/')
    if (!fs.existsSync(nm)) throw new Error('PGlite not found in ' + nm + ' (set KMS_PLANNER_DIR to the Planning System folder)')
    const { PGlite } = await import(pathToFileURL(nm + 'index.js').href)
    const { citext } = await import(pathToFileURL(nm + 'contrib/citext.js').href)
    const { pgcrypto } = await import(pathToFileURL(nm + 'contrib/pgcrypto.js').href)
    const pdb = new PGlite({ extensions: { citext, pgcrypto } })
    await pdb.exec("set time zone 'UTC'") // as Supabase: a wall-clock time block "2026-12-24T20:00" is stored as 20:00+00
    await pdb.exec(SUPABASE_BASE)
    let pubOk = true; try { await pdb.exec('create publication supabase_realtime') } catch { pubOk = false }
    const strip = (s) => (pubOk ? s : s.replace(/do \$\$\n(begin\n {2}if not exists \(select 1 from pg_publication_tables|declare t text;)[\s\S]*?end \$\$;/g, '-- skipped'))
    await pdb.exec(strip(rd(path.join(PLANNER_DIR, 'supabase/schema.sql'))))
    shared = { pdb, users: new Set() }
  }
  const { pdb } = shared
  for (const u of users || []) {
    if (shared.users.has(u)) continue
    await pdb.exec(`insert into auth.users (id, email) values ('${u}', 'u${shared.users.size}@planner-account.com') on conflict do nothing`)
    shared.users.add(u)
  }
  let queue = Promise.resolve()
  const serial = (fn) => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p }
  const asRole = (uid, sql, params) => serial(async () => {
    try {
      await pdb.exec(`begin; set local role authenticated; select set_config('request.jwt.claims', '${JSON.stringify({ sub: uid, role: 'authenticated' })}', true);`)
      const r = await pdb.query(sql, params); await pdb.exec('commit'); return { ok: true, rows: r.rows }
    } catch (e) { await pdb.exec('rollback').catch(() => {}); return { ok: false, err: e.message } }
  })
  const P = {
    pdb, asRole,
    calls: [], // every REST call, for counting (QA reads them)
    down: false, // true: every call fails like a network error
    downOps: new Set(), // only these calls fail ('taken', 'read', 'push')
    async reset () { await serial(() => pdb.exec('delete from public.tasks')) },
    async push (uid, items) { const r = await asRole(uid, 'select public.sync_push($1::jsonb) r', [JSON.stringify(items)]); if (!r.ok) throw new Error(r.err); return r.rows[0].r },
    async tasks (uid, where = 'true') { const r = await asRole(uid, `select id, title, notes, state, deleted, due, time_block_start, time_block_end, checklist, focus_log, actual_hours, source, source_ref, priority, rev, field_times from public.tasks where ${where} order by source_ref nulls first, title`); if (!r.ok) throw new Error(r.err); return r.rows.map(restRow) },
    /** An edit made in the Planner app itself (sync_push, as the Planner sends it). */
    edit (uid, id, payload, t) { return P.push(uid, [{ table: 'task', client_uuid: id, payload, edited_at: t, base_rev: null, fields: Object.keys(payload), field_times: Object.fromEntries(Object.keys(payload).map((f) => [f, t])) }]) },
    /** planner-api.js's three calls, for a PlanStore in Node. */
    adapter (uid) {
      const guard = (op) => { if (P.down || P.downOps.has(op)) { const e = new Error('The Planner can\'t be reached'); e.code = 'planner_offline'; throw e } }
      return {
        async userId () { return uid },
        async taken (dates) { guard('taken'); P.calls.push('taken'); const r = await asRole(uid, 'select id, title, due, time_block_start, deleted from public.tasks where not deleted and due = any($1::date[])', [dates]); if (!r.ok) throw new Error(r.err); return r.rows.map(restRow) },
        async readBack () { guard('read'); P.calls.push('read'); const r = await asRole(uid, 'select id, title, state, deleted, due, time_block_start, time_block_end, checklist, focus_log, actual_hours, field_times, source, source_ref, rev, updated_at from public.tasks where source = \'kb\' order by source_ref'); if (!r.ok) throw new Error(r.err); return r.rows.map(restRow) },
        async push (items) { guard('push'); P.calls.push('push:' + items.length); return P.push(uid, items) },
      }
    },
    /** PostgREST subset for the browser harness: returns { status, body }. */
    async rest (uid, method, url, bodyText) {
      if (!uid) return { status: 401, body: { code: 'PGRST301', message: 'JWT expired' } }
      const u = new URL(url)
      if (method === 'POST' && u.pathname === '/rest/v1/rpc/sync_push') {
        let body; try { body = JSON.parse(bodyText || '{}') } catch { return { status: 400, body: { message: 'bad json' } } }
        P.calls.push('push:' + (body.items?.length ?? 0))
        const r = await asRole(uid, 'select public.sync_push($1::jsonb) r', [JSON.stringify(body.items ?? [])])
        return r.ok ? { status: 200, body: r.rows[0].r } : { status: 400, body: { message: r.err } }
      }
      if (method === 'GET' && u.pathname === '/rest/v1/tasks') {
        const cols = u.searchParams.get('select') || '*'
        if (!/^[a-z_,]+$/.test(cols)) return { status: 400, body: { message: 'bad select' } }
        const where = []; const params = []
        for (const [k, v] of u.searchParams) {
          if (['select', 'order', 'limit', 'offset'].includes(k)) continue
          if (!['deleted', 'due', 'source', 'id'].includes(k)) return { status: 400, body: { message: 'filter not in the fake: ' + k } }
          let m
          if ((m = /^(eq|is)\.(true|false)$/.exec(v)) && k === 'deleted') where.push(`${k} = ${m[2]}`)
          else if ((m = /^eq\.(.+)$/.exec(v))) { params.push(m[1]); where.push(`${k}::text = $${params.length}`) } else if ((m = /^in\.\((.*)\)$/.exec(v))) { params.push(m[1].split(',').map((x) => x.replace(/^"|"$/g, ''))); where.push(`${k}::text = any($${params.length}::text[])`) } else return { status: 400, body: { message: 'operator not in the fake: ' + v } }
        }
        const order = /^source_ref(\.asc)?$/.test(u.searchParams.get('order') || '') ? ' order by source_ref' : ''
        const lim = Math.min(Number(u.searchParams.get('limit')) || 1000, 5000)
        P.calls.push(where.some((w) => /^source/.test(w)) ? 'read' : 'taken')
        const r = await asRole(uid, `select ${cols} from public.tasks${where.length ? ' where ' + where.join(' and ') : ''}${order} limit ${lim}`, params)
        return r.ok ? { status: 200, body: r.rows.map(restRow) } : { status: 400, body: { message: r.err } }
      }
      return { status: 404, body: { message: 'not in the fake' } }
    },
  }
  return P
}
