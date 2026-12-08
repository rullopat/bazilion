---
id: BAZ-134
title: "Bazilion as a building block for custom solutions (epic)"
status: draft
created: 2026-12-08
release: later
---

# BAZ-134 — Bazilion as a building block for custom solutions (epic)

## Outcome

Asked for on 2026-12-08: "the license will be always MIT, what I want is not to resell Bazilion
but that it's structured in a way that can be put together, expanded and connected to probably
other custom software (for centralization for example, or just integration with other software)
for selling custom solutions to customers." It started from libghostty: a core that other
software builds on.

A custom solution is then a Bazilion as it ships, plus:
- a package of Agents, skills, connections and views made for the customer;
- the customer's own software connected through promised surfaces;
- no fork.

## Principles

- **One Bazilion stays one person's.** Its trust model (Agents run as the daemon's user, your
  Chrome, About you) holds. Centralization means other software managing many Bazilions
  (BAZ-138), not one Bazilion for many people. That stays BAZ-109, to decide separately.
- **Every surface is promised.** It is documented, versioned and under the compatibility promise
  from its release, so a solution built on 1.x keeps working through 1.x.
- **Extend from outside:**
  - packages add what Agents are and know;
  - MCP adds tools from other software, as today;
  - the API and events connect other software.

  Nothing needs Bazilion's code changed.

## The stories

| Story | What it adds | Suggested |
| --- | --- | --- |
| [BAZ-133](BAZ-133-packages.md) | A solution as one installable package | 1.3 |
| [BAZ-135](BAZ-135-a-public-api-that-stays.md) | An API other software can rely on | 1.3 |
| [BAZ-136](BAZ-136-events-in-and-out.md) | Events out to other software, wakes in from it | 1.4 |
| [BAZ-137](BAZ-137-bazilion-as-an-mcp-server.md) | Bazilion's Agents as tools of other agents | 1.4 |
| [BAZ-138](BAZ-138-managed-by-other-software.md) | Many Bazilions run from one place | 1.5 |

Views (BAZ-131, 1.1) are part of it, since a package carries them. The terminal (BAZ-132) is 1.2.

## Already there

MCP connections, so other software's tools reach Agents; the CLI with `--json`; Telegram;
backups, which move a whole home; and the private gateway, which lets other machines on the
tailnet reach a Bazilion.

## To decide

- The order. The table is my suggestion; all of it is additive and fits 1.x.
- Whether a solution may restyle the web UI with the customer's name and colours.
