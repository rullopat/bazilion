---
id: BAZ-114
title: "Safe to start: first run asks where commands run, and a security page"
status: done
created: 2026-11-30
shipped: 2026-11-30
release: v0.69.0
---

# BAZ-114 — Safe to start

## Outcome

From the 1.0 epic ([BAZ-112](../draft/BAZ-112-bazilion-1-0.md), item 2), asked for on 2026-11-30
as "what is planned for 0.69.0". A new installation used to run its Agents' commands on the
host without having said so. Now it is asked, and a page says what Bazilion protects and what it
does not.

## As built

- **The question:** first run has a fourth step, **Where commands run**, after the provider is
  connected: **On this computer** (as you, with nothing isolated) or **In a Docker container**
  (a fresh container without network for every command), with what Docker would meet on this
  computer. Nothing is chosen beforehand, and **Continue** waits for a choice.
- **Nothing starts before the answer:** until `BAZILION_BASH_SANDBOX` is stored (or set in the
  daemon's environment), the API answers only the Setup routes and every page leads to first
  run, as before a provider works. The refusal says what is missing and the two commands.
- **In a terminal:** `bazilion provider connect` says what is left; `bazilion config set
  BAZILION_BASH_SANDBOX docker|off` answers; `bazilion doctor` says "not said yet".
- **Setup → Tools:** the Commands card says **Not chosen yet** until then, with neither chosen.
- **Said once, it stays said:** the setting can be changed, not removed, since a missing value
  would fall back to the host. A place named in the daemon's environment is stored at start.
- **A home that already has Agents** is not asked: `off`, what it lived with, is stored the
  first time 0.69.0 starts on it. No change to the database's schema.
- **The security page:** [docs/security.md](../../security.md), and on bazilion.com, linked from
  the question: who can reach Bazilion, what the home holds, what an Agent can reach on the
  host and in Docker, what the approval modes are and are not, what to do after a leak.

## Decided while building (not asked)

- The question comes after the model works, not before: a first screen about Docker would lose
  people before they have seen anything.
- Homes from before 0.69.0 are not asked: an upgrade must not stop Agents that are working.
- Docker may be chosen while it is not ready: commands then fail and nothing falls back.

## Limits

- The question is about commands only. MCP servers and the browser run on the host in both
  modes (the security page says so).
- Dangerous-command approval is not part of first run; it is on the same card under Setup.

## Not done

A way to report a vulnerability in private (GitHub's private reporting is not switched on for
the repository); asking homes from before 0.69.0.
