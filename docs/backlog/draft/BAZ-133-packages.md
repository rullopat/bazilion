---
id: BAZ-133
title: "Packages: a solution as one installable thing"
status: draft
created: 2026-12-08
release: later
---

# BAZ-133 — Packages: a solution as one installable thing

## Outcome

Part of BAZ-134 (asked for on 2026-12-08). What makes a solution for a customer is spread today
over Team templates, Agent templates, skills, MCP connections, schedules and policy. Each is made
on its own, and nothing moves them together to another Bazilion. A package does.

## Scope

- **What a package holds:** a folder or a `.tar.gz` with `bazilion-package.json` (name, version,
  description, the Bazilion it needs), and any of:
  - Team and Agent templates;
  - skills;
  - MCP connections, which name their secrets but never hold them;
  - schedules of a template;
  - a Team Policy;
  - views (BAZ-131).
- **Installing** from a file, a folder, an HTTPS address or a git repository:
  - `bazilion package install|list|update|remove`, and Manage → Packages;
  - before anything is saved it shows what it adds, the commands its MCP servers run, and the
    secrets it will ask for;
  - its skills go through the skill scan.
- **Making one:** Manage → Teams → Make a package, and `bazilion package make <team>`. It takes
  the Team's templates, skills, connections and views, so a solution is built in a Bazilion and
  installed at the customer's.
- **What is a package's:** what it installed is marked with it, and an update replaces it. A
  template you change becomes yours and an update leaves it.
- **The format** is under the compatibility promise from its release.

## Not in this story

- A public catalogue of packages.
- Signing packages: an HTTPS address or a git repository says who it comes from.
- An Agent's memory or conversations, which stay in backups.

## To decide

- Whether an update replaces a template you changed, after asking, or leaves it.
- Whether a package may suggest settings (a provider, the sandbox), or only BAZ-138's managed
  settings set them.

## Checks

- Daemon tests: install, update and remove keep what is yours; refusals of a broken package.
- CLI and web tests for install and make.
- e2e: make a package from the demo Team, install it in a fresh home, and an Agent spawned from
  it answers a turn.
