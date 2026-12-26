# Knowledge

A free learning site in two pages, live at
https://yapseng98.github.io/Knowledge_Management_System/:

- **Roadmap** (`index.html`): fourteen tracks from beginner to expert (ServiceNow,
  JavaScript/TypeScript, Python, .NET, Cloud, SQL, System design, Security,
  Business analysis, Project management, Technical writing, AI, Trading, Finance), with a ring for each
  level, and **Your plan** at the top once you have planned something.
- **Library** (`library.html`): free resources for each track and level, chosen to
  need no account or login where possible. Search, filters (Not planned, In Planner, Done, Starred, Mine),
  and **Add resource** for your own.

Both pages paint at once from the catalog built into the page, then check the live catalog in
Knowledge's own database (Cloudflare). The catalog is read-only for everyone. The pages open in dark; the sun
button switches to light.

## Your progress

Ticks, stars, notes and your own resources are saved on this device first, so the pages work
offline. Sign in with your **Planner username and password** (the same account as the Planner; one
sign-in) and they are kept in Knowledge's own database, where only your account can read or change
them, and your other devices see them. Changes made offline send when Knowledge is back.

**Sign out of Knowledge** keeps everything on this device and leaves the Planner signed in. The first
time you sign in on a device, your old progress from this browser moves over once; Knowledge shows the
counts before and after, and keeps the old copy in the browser (Download old copy).

## Plan it

Press **Plan it** on any resource and choose **A date**, **A time block**, or **Split** (several sessions over some
days). Knowledge shows the dates first and sends nothing until you press **Add to Planner**. Each session becomes a
task in your Planner called "Study: <title> · part k" (just "Study: <title>" when there is one session), with the
resource link and **Open in Knowledge**. Plan it remembers your last choices for the next one.

As you tick the sessions in the Planner (or run Focus on them), Knowledge shows a ring and a status on the
resource within a minute while the page is open:

- **○ Not planned**
- **◔ Planned · 0 of 4 · next Thu 24 Dec**
- **◑ Partial · 2 of 4 sessions** (the item's sheet also shows "Time spent 2 h 20 min")
- **▲ 1 session overdue**: press **Catch up**
- **✓ Done · Sun 3 Jan**: every session is ticked, or you pressed **Mark done**
- **◷ Waiting to send to Planner**: planned while offline or signed out; it sends by itself later

**Catch up** spreads the open sessions again from a day you pick, and shows the change before it moves anything.
**Re-plan** changes the number of sessions. **Mark done** asks what to do with sessions still open in the
Planner: **Close them**, **Remove them** or **Keep them**. **Open in Planner** opens that session's task, and
**Start focus** opens it with the Planner's focus timer.

On the Roadmap, **Your plan** lists overdue sessions, today's and the next ones, and says where the figures come
from: "From your Planner · as of 10:12", or "Saved in Knowledge · as of …" when it shows the last copy it saved.
It is hidden when nothing is planned.

If the Planner or Knowledge can't be reached, the change is saved on this device and sends by itself when both
answer; the banner says which one is down. A note you type stays in the box ("Not saved yet") until you press
**Save note**. A tick, a star, a note or an edit can be undone for 10 seconds with **Undo**. Sessions already
in the Planner are taken out with Mark done → Remove them, not with Undo. On the Library page,
**⋯ → Export everything** downloads all your items and plans as one file.

## For developers

`CLAUDE.md` explains the catalog file and its keys, the Worker and the sign-in rules, the tests and
how sources are checked. To look at the pages locally (signed out): `python3 -m http.server 8765`, then
open `http://localhost:8765/`.
