---
id: BAZ-135
title: "A public API that stays"
status: draft
created: 2026-12-08
release: later
---

# BAZ-135 — A public API that stays

## Outcome

Part of BAZ-134 (asked for on 2026-12-08). Other software connects to Bazilion through its HTTP
API, which the compatibility promise leaves free to change: "the HTTP API and `--json` output
change directly". A solution built on it would break with any release. A part of it has to be
promised.

## Scope

- **`/api/v1`**, a promised subset that holds through 1.x while the rest stays free to change:
  - Agents and Teams: list, read, spawn from a template;
  - conversations: send a message, wait for the reply, read;
  - files: list, read, download;
  - schedules, questions and Attention;
  - packages (BAZ-133);
  - status: version, health, usage.
- **Described:** an OpenAPI document at `/api/v1/openapi.json` and in the guides, so other
  software makes its client in any language. Only the `bazilion` package stays published, so
  `@bazilion/client` stays private.
- **Credentials for software:**
  - `bazilion token create --name <software>`, and Setup → Access;
  - each is named, listed with its last use, and revocable;
  - what a credential's software did is marked with its name in conversations and Attention.
- **Reached** on the computer's own address or through the private gateway, from software on
  the tailnet.
- **The promise:** `docs/compatibility.md` names `/api/v1` beside the home, the CLI, the settings
  and Agents' files.

## To decide

- **Token scopes** (only this Team, only read): they were removed in November 2026 and are not
  to come back unless you ask. A token that can do everything you can is the simplest. Software
  made for a customer may need less power than its owner has.
- Whether `--json` output joins the promise too.

## Checks

- A test that the OpenAPI document matches the routes.
- Contract tests for `/api/v1`, pinned like migrations, so a change to the promise fails.
- An e2e conversation through a token alone.
