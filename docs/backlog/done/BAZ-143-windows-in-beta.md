---
id: BAZ-143
title: "Windows, in beta"
status: done
created: 2026-12-15
release: v0.95.0
---

# BAZ-143 — Windows, in beta

## Outcome

Asked for on 2026-12-15, as the last feature before 1.0: "at least Windows support in beta".
Bazilion ran on Linux and macOS only; its process handling (process groups, signals), its
sign-in and its installer assumed them. Here it installs and runs on Windows itself.

## What the owner chose

- **Native Windows**, not WSL2, which the guides do not mention.
- **A PowerShell installer** that brings its own Node.js, as the one-line installer does, and a
  Start menu entry.
- **GitHub's Windows runners** as the only Windows it is tried on: the owner has none.

## How it was settled

- **Processes.** Windows has no process groups and no signals to ask with. A child is started in
  its parent's tree (Node puts it in a job that ends with the parent), a tree is ended with
  `taskkill /T`, and a process that must be asked to stop (the daemon, the web server, a turn's
  worker) gets an IPC channel whose end is the request (`src/lib/process-tree.ts`).
- **Commands** run in Git for Windows' bash, which Pi finds; a background job can be stopped but
  not sent Ctrl-C. Approval also knows `C:\` paths and `%USERPROFILE%`.
- **The pidfile** is checked with `tasklist` (a Node.js with that PID), not `ps`.
- **Sign-in** opens the browser through `rundll32 url.dll`, which takes a link whole.
- **Names** Windows keeps (CON, NUL, `:`, a trailing dot) are refused there for Team, Agent and
  template ids, skills and memory notes; Windows' own variables for an Agent's secret names.
- **Linked Teams** are junctions, which need no administrator, and are removed alone.
- **Updates** are the installer's: the update swaps the package's folder while its own process
  runs from it, which Windows refuses.
- **CI** runs the unit suite, the packed CLI's smoke test and `scripts/install-check.ps1`, which
  installs as a new user, starts Bazilion from the Start menu entry, signs in once, closes its
  window and installs again.

## Limits

- No background service and no start at login: Bazilion runs while its window is open.
- The sign-in link is a command's argument, which other users of the computer can read.
- No review of changes: its capture reaches a repository's files as Linux and macOS allow.
- No Docker sandbox: its file tools map container paths as Linux and macOS do, and nothing
  here could try it, so it is not offered.
- Never run on a Windows computer of ours; outside the 1.x compatibility promise while in beta.
