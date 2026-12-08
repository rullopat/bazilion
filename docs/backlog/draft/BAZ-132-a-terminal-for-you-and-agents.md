---
id: BAZ-132
title: "A terminal for you and for Agents"
status: draft
created: 2026-12-08
release: later
---

# BAZ-132 — A terminal for you and for Agents

## Outcome

Asked for on 2026-12-08: "a terminal emulator using libghostty available for using it in docker
containers and maybe for the local machine too." Two needs:
- you look into the place where a Team's commands run, and act there;
- Agents use programs that need a screen. Today `bash` runs one command and returns, so a REPL,
  `ssh`, a setup wizard or a full-screen program hangs.

## Scope

- **In the browser:** libghostty-vt's official WebAssembly build, 1.0 since 2026-11-06 with a
  stable ABI, drawn on a canvas. It is not `ghostty-web` 0.4.0, which is unmaintained and has an
  unfixed paste vulnerability (CVE-2026-26982). It offers:
  - copy and paste, links, search and resizing;
  - the light and dark themes;
  - a row of keys on the phone: Esc, Tab, Ctrl and arrows.
- **Where it runs:**
  - **A Team's Docker container**, opened from the Team's panel and the Coding view (BAZ-131).
    Docker's exec API gives the terminal itself, so no native module enters the package.
  - **The host**, behind a setting that starts off. A shell of the computer in a web page that a
    phone reaches through the gateway puts the whole machine behind one sign-in.
- **Sessions are the Team's.** They outlive a page reload, end when the daemon stops, and are
  listed with the background jobs.
- **For Agents:** `terminal_open`, `terminal_type {keys}`, `terminal_screen` and
  `terminal_close`.
  - The daemon keeps each screen with libghostty-vt, which also runs in Node, and gives it to
    the Agent as text, as `browser_snapshot` gives a page.
  - You watch the same screen live and can take the keyboard; the Agent waits until you hand it
    back.

## To decide

- **Dangerous-command approval** checks a `bash` command before it runs. Keys typed into a
  terminal cannot be checked that way, so an Agent's terminal could be allowed only in Docker,
  or ask before each Enter on the host.
- **The host terminal:** on the computer's own address only, or also through the gateway.
- **The host's terminal device:** `node-pty`, a native module that breaks the one-package
  install, or the system's `script` command.

## Checks

- Daemon tests: a container session, reading the screen, taking and giving back the keyboard, a
  stop that ends sessions.
- e2e: typing, resizing and a full-screen program, in light and dark, with axe.
- Docker-suite tests in a real container.
