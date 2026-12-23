# Knowledge Management System

A static two-page site on GitHub Pages: `index.html` (Roadmap) and `library.html` (Library). Since v2
phase P0 (2026-12-23) the catalog and the owner's progress live in Knowledge's own database
(Cloudflare D1 `knowledge`), reached only through one Worker. The old Supabase project is retired.

## Architecture (v2, P0)

- **Files the pages load:** `vendor/supabase-2.116.0.js` (the Planner's client, pinned and vendored,
  sha256 84ee9bf45695c1dd3ba1595b6bcfb0f09672434631351ffc8ebe9140545d5ff6, loaded with an integrity
  hash), `js/config.js`, `js/catalog.js`, `js/catalog-view.js`, `js/api.js`, `js/auth.js`, `js/store.js`,
  `js/migrate-v1.js`, `js/app.js`, and `js/library.js` or `js/roadmap.js`; plus `favicon.svg` and the
  Google Fonts stylesheet. No other outside script. Each page has a CSP meta (`script-src 'self'`).
  All of these must be in git before a push.
- **Catalog:** `js/catalog.js` is generated (`node tools/gen-catalog.mjs --write`) and equals
  `GET /v1/catalog`. The page paints from it at once, then checks the live catalog. There are no
  hand-kept copies any more. **A catalog change is a new numbered D1 paste first (the Architect),
  then catalog.js is regenerated.** Never edit catalog.js by hand.
- **Keys:** every resource and topic has a frozen key (`s<track>-<level>-<pos>`, `t…`), set on
  2026-12-23. A key never changes and is never reused. A removed row stays with `retired = 1`. New rows
  get `r<track>.<yyyymmdd>.<n>` / `t<track>.<yyyymmdd>.<n>`, never positional keys. A replaced resource
  gets a new key. Progress rows are `res:<key>`, `own:<id>`, `cfg:<name>` (design §4).
- **Worker** `https://lively-cloud-d5df.yapharden13.workers.dev` (code and contract:
  `.claude/team/review/kms-api/worker.js`, outside git; D1 binding `KMS_DB`; settings `SUPABASE_URL`,
  `SUPABASE_KEY`, `ALLOW_USERS`). Public: `/v1/health`, `/v1/catalog`. Owner only: `/v1/me`,
  `/v1/items`, `/v1/plans`. Worker or D1 changes go through the Architect and the owner's OK.
- **Sign-in = the Planner's** (one sign-in): the page reuses the Planner session saved on this website
  (`sb-rleqtargnhpsojfpegtf-auth-token`) or signs in with the Planner username + password
  (`<username>@planner-account.com`). **Never call the Planner client's `signOut`** (any scope): it
  would sign the Planner and the Daily Brief out on this browser. "Sign out of Knowledge" only sets
  `kms2:signed-out`. The guard test G1 fails if `signOut` appears in our code.
- **Progress on the device first:** IndexedDB `kms-v2` (rows + "waiting to send"), synced with
  `PUT /v1/items` (rev-checked; a stale write is refused and merged per field group by edit time in
  `data.ft`) and `GET /v1/items?since`. Offline works; nothing is ever wiped on sign-out.
  Edit times use the Worker's clock (offset from `/v1/me` `server_time`, kept in meta `clock`) and are
  capped at +2 minutes; `ft` and `del` are reserved data field names. Sends are batched by UTF-8 bytes
  (a 413 halves the batch). Tabs share the store: a row saved later (higher `lv`) is never overwritten.
- **The one-time move:** the old `kms-library-v1` is copied once to `kms2:backup-v1` (save-once, never
  overwritten) and never deleted; its values are cleaned to the Worker's rules and fill gaps (never
  overwrite) in Knowledge; the counts before and after are shown in words once
  (`kms2:imported-v1`, `cfg:import.<device>`). The old `kms-cloud-cfg` is removed on first load.
- **Retired:** the Supabase project `jhhzdnyjusufyhevczcr` (paused; its old email-keyed tables were
  open). If it is ever restored, run `.claude/team/review/kms-signin/kms-project-lockdown-ONLY-IF-RESTORED.sql`
  first. `supabase/` migrations 001–018 are history only.

## Catalog ids: `tracks.id` is NOT the display number

`tracks.id` (0-based, Trading = 12, Finance = 13) is what resources and keys use; `tracks.n` is the
number shown (Trading = 13, Finance = 14). Keys were frozen from `tracks.id`, so `s12-0-0` is Trading.
Check the live catalog (`GET /v1/catalog`) before writing any new paste.

## Verifying a "free" source before adding it

Curl/HTTP status codes are **not** reliable evidence a source is dead or paywalled — many
legitimate free sites (Investopedia, edX) return 401/402/403/429 to bot-like requests while
working fine for a real browser. Verify by actually navigating there in a real browser
session and reading the page.

Beyond that: **a page displaying "Audit" or "free" is not proof the content is actually
reachable without payment.** edX in particular shows an "Audit course" button on essentially
every course page, but at least one course (Cambridge's "Foundations of Finance") required
payment in practice despite this. This assistant cannot create an account to verify past the
signup wall, so edX-hosted courses (and anything with an equivalent audit/trial-tier model)
carry residual risk that can't be fully closed out short of the user testing it directly. Per
explicit decision, **all edX sources were removed from Trading/Finance** (see migrations
015-016) rather than re-litigated one by one.

Prefer sources with **no account or login step of any kind**:
- MIT OpenCourseWare — never requires an account, ever.
- Khan Academy — free to view without an account.
- OpenLearn (Open University) — has a clear "Enter course" path for free content access,
  separate from an optional "Create account to get more" (progress tracking, certificates).
  Confirmed reliable across multiple courses this session.
- Static institutional pages (Damodaran/NYU Stern, CBOE, CME, Options Industry Council, CFA
  Institute Research Foundation) — no login mechanism exists at all.

Also avoid country/jurisdiction-specific sources (e.g. a single nation's securities regulator
or government financial-literacy site) for tracks meant to be globally applicable — this was
an explicit, separate correction from the sourcing-quality one above.

## Verifying a change

```bash
node tests/guards.test.mjs     # rules: no signOut, no outside script, CSP, no old sync code, no wipe
node tests/unit.test.mjs       # catalog = D1 paste = old pages' slots; the move (S5, S9); store + sync on the real worker.js
node tests/e2e.mjs             # the real pages in Chromium and WebKit (1366, 390, 360), backend answered in the test
node tools/gen-catalog.mjs     # js/catalog.js still equals the D1 paste
node tests/live-readonly.mjs   # read-only GETs of the live /v1/health and /v1/catalog
```

The unit and e2e tests need the Architect's `.claude/team/review/kms-api/` folder (or `KMS_API_DIR`) and
Playwright (`KMS_PLAYWRIGHT=<playwright package folder>`). They use made-up accounts only and never
sign in to a real account. Fail-before logs go in `qa/fail-before/<topic>/` (kept out of git).

The link check is now part of `tests/unit.test.mjs` (C3): catalog.js has 130 links in the same order
as the old two copies (132 resources; `s11-0-2` and `s11-1-2` have no link).

## Local testing

`python3 -m http.server 8765` shows the pages signed out (catalog and this device's progress). Sign-in
and sync only work at the real address (the Worker allows only https://yapseng98.github.io); for that,
use `tests/e2e.mjs`, which serves the page at its real address inside the test browser.

## Tracks reference (Trading & Finance, category "Money and markets")

- Trading: `tracks.id` 12, `n` 13. Finance: `tracks.id` 13, `n` 14.
- Both are "beginner to expert as professional" depth, non-country-specific, zero-login
  sources only (see above). Current per-level source counts and full source-to-topic mapping
  are not duplicated here since they drift — check the live files/DB directly.
