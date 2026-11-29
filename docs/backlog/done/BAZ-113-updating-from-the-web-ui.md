---
id: BAZ-113
title: "Updating from the web UI"
status: done
created: 2026-11-29
shipped: 2026-11-29
release: v0.68.0
---

# BAZ-113 — Updating from the web UI

## Outcome

Asked for on 2026-11-29: "a simpler way to update Bazilion, like with a notification on the GUI".
Bazilion says when a newer release exists, and updates itself when you say so. Part of 1.0
([BAZ-112](../draft/BAZ-112-bazilion-1-0.md)).

## Decided (2026-11-29)

The owner took what was recommended: the notice and **Update now**, and a service on Linux. With
them: no automatic updates, the update waits for running turns, npm is asked once a day.

## As built

- **The check:** the daemon asks the npm registry for the latest `bazilion` release when it
  starts and once a day. `BAZILION_UPDATE_CHECK` (a switch on Setup → System) stops it; **Look
  now** and `bazilion update --check` ask at once.
- **The notice:** **Update** at the top of every page and the Version card of Setup → System,
  with the release and a link to What's new, pushed over the live feed.
- **Update now** and `bazilion update`: after a confirmation that names both releases, the
  daemon waits for running turns (it can be given up meanwhile), writes `update.json` in the
  home and ends. The `bazilion dashboard` that started it has npm install the release beside the
  running one, swaps the two and starts it; pages say that Bazilion is updating and come back.
- **A release that does not start** is replaced by the one before, kept until then; the database
  goes back to the copy from before the new release's upgrade. Every page says so.
- **Where it cannot** (a source checkout, an install that needs `sudo`, `bazilion serve`, a
  release that needs another Node.js) it says why and gives the command.
- **Linux:** `bazilion service install|remove|status` makes a systemd user service, which the
  installer starts where systemd runs one; `bazilion open` starts it.
- The installer's run in CI makes a real update, and one to a release that does not start.

## Elsewhere (researched 2026-11-29)

OpenClaw checks at most daily against its own server, shows "Update available" in the web UI,
updates on "Update and restart?" and rolls back after two failed starts; automatic updates are
off by default. Hermes has a dashboard badge with **Update now**, snapshots state and rolls back
code that fails to load. docs.openclaw.ai/install/updating.md,
hermes-agent.nousresearch.com/docs/getting-started/updating

## Limits

- Bazilion is away while npm downloads the release: about a minute.
- The process that carries updates out stays the release it was until Bazilion is next started
  from nothing; the app and service files are rewritten by the installer only.
- Files of the home a failed release had changed, other than the database, stay changed.

## Not done

Automatic updates; `/update` in Telegram and an Agent updating Bazilion; the notice in the
Telegram service topic; asking bazilion.com instead of npm.
