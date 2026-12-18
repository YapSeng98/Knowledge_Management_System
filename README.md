# Knowledge Base

A free learning site in two pages, live at
https://yapseng98.github.io/Knowledge_Management_System/:

- **Roadmap** (`index.html`): fourteen tracks from beginner to expert (ServiceNow,
  JavaScript/TypeScript, Python, .NET, Cloud, SQL, System design, Security,
  Business analysis, Project management, Technical writing, AI, Trading, Finance).
- **Library** (`library.html`): free resources for each track and level, chosen to
  need no account or login where possible.

Both pages paint at once from a copy of the catalog kept in the page, then load the
live catalog from Supabase. The catalog is read-only for everyone.

## Your progress

Ticks, stars, notes and your own resources are saved under the email you type in.
**There is no password:** anyone who knows or guesses an email can read and change
that email's progress (migration 004 allows it on purpose). Don't keep anything
private there. A real sign-in is the recommended next step (see the team's
DIRECTION.md).

## For developers

`CLAUDE.md` explains the catalog, the two copies that must match, the migrations in
`supabase/` (run by hand, in order, in the Supabase SQL Editor) and how sources are
checked. To try it locally: `python3 -m http.server 8765`, then open
`http://localhost:8765/`.
