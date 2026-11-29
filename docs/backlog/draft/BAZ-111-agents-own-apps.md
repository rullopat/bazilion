---
id: BAZ-111
title: "Databases and apps Agents make"
status: draft
created: 2026-11-29
release: later
---

# BAZ-111 — Databases and apps Agents make

## Outcome

Asked for on 2026-11-29: sometimes Agents should "just decide to create a relational DB, document
DB, etc. and create an app that interacts with it, even if it's just a GUI with a dashboard",
with "complete freedom to agents". Agents choose the database and the framework; Bazilion keeps
the app running and opens it wherever you open Bazilion.

## Today

- Agents can write code, make a SQLite file in the Team folder and run a server as a background
  job (`bash` with `background: true`), kept past the turn and listed under Background jobs.
- That server is reachable only on the machine itself (a Docker job has no network), a daemon
  stop stops every job, and nothing presents it as an app.
- `canvas` shows a small HTML page or SVG in the chat, sealed: no network, no forms, no way to
  reach Bazilion. A Team linked to a project (`--link`) is backed up as the link only.

## Elsewhere (researched 2026-11-29)

None gives agents a database of their own.
- **OpenClaw:** `show_widget` pages and `dashboard` boards of live widgets, on every device.
  Served from a separate origin, sandboxed; network origins, tools and queries are declared and
  approved against a hash of the page. docs.openclaw.ai/web/dashboard-architecture.md
- **Hermes:** `desktop_preview` shows a local server or an HTML file beside the chat; desktop
  plugins written by users or agents have their own storage, "not sandboxed".
- **Grok Bot:** Pages (a report, a dashboard, a tracker) to share; "Nothing you do on the page
  is saved". docs.x.ai/grok-bot/files-and-results

## Recommended

Leave the stack to the Agent, with no database tool of Bazilion's. Bazilion gives:
1. **A place:** `apps/<name>/` in the Team folder, with a short file saying how to start the app,
   its port and where its data lives.
2. **Running:** the daemon starts it, keeps it up across restarts, shows its log and stops it;
   listed in the Team's side panel and with `bazilion app list`.
3. **Reaching it:** behind your sign-in, from the phone too through the Tailscale address.
4. **Keeping it:** its data in the Team folder, in backups.

**Firm rule:** never served from Bazilion's own address. A page an Agent wrote, served there,
could use your sign-in to tell Bazilion to run commands. Each app gets an address of its own.

## To decide

- An app per Team or per Agent; who starts and stops one (an Agent, approved like any command).
- The address: a port per app, or one listener with a name per app; how Tailscale Serve
  publishes it.
- Docker mode: an app in a container needs a network to be reached, which jobs lack today.
- What an app may reach: the internet, Bazilion's API (with which rights), other apps.
- Whether `canvas` pages may read data from an app.
- When Bazilion stops restarting a failing app, and how you are told (Attention).
- Who sees which app once there are people (BAZ-109).
