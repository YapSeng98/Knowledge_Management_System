# Knowledge Base

A free learning site in two pages, live at
https://yapseng98.github.io/Knowledge_Management_System/:

- **Roadmap** (`index.html`): fourteen tracks from beginner to expert (ServiceNow,
  JavaScript/TypeScript, Python, .NET, Cloud, SQL, System design, Security,
  Business analysis, Project management, Technical writing, AI, Trading, Finance).
- **Library** (`library.html`): free resources for each track and level, chosen to
  need no account or login where possible.

Both pages paint at once from the catalog built into the page, then check the live catalog in
Knowledge's own database (Cloudflare). The catalog is read-only for everyone.

## Your progress

Ticks, stars, notes and your own resources are saved on this device first, so the pages work
offline. Sign in with your **Planner username and password** (the same account as the Planner; one
sign-in) and they are kept in Knowledge's own database, where only your account can read or change
them, and your other devices see them. Changes made offline send when Knowledge is back.

**Sign out of Knowledge** keeps everything on this device and leaves the Planner signed in. The first
time you sign in on a device, your old progress from this browser moves over once; Knowledge shows the
counts before and after, and keeps the old copy in the browser (Download old copy).

## For developers

`CLAUDE.md` explains the catalog file and its keys, the Worker and the sign-in rules, the tests and
how sources are checked. To look at the pages locally (signed out): `python3 -m http.server 8765`, then
open `http://localhost:8765/`.
