---
id: BAZ-152
title: "An Agent's role in ROLE.md, and its card"
status: done
created: 2026-12-23
release: v0.99.0
---

# BAZ-152 — An Agent's role in ROLE.md, and its card

## Outcome

Part of BAZ-112, with BAZ-151. SOUL.md holds an Agent's role and rules beside its personality, so
nothing can tell another Agent what it does without showing who it is. The role and rules move to
ROLE.md. An Agent looks up a teammate's card (its IDENTITY.md and ROLE.md) before asking it for
something. The file is not called AGENTS.md: coding agents read that name as instructions for
themselves, and Bazilion already reads it from a project. This goes in before 1.0, since the files
Agents read and write are promised from then on.

## Scope

- **Three files, one job each.**
  - IDENTITY.md: how others see the Agent. Unchanged.
  - ROLE.md: what it does and the rules it works by.
  - SOUL.md: who it is. Only the Agent itself reads it.
- **What goes in ROLE.md.** It starts with the role the Agent was given, or empty, with no default
  text: BAZ-105 removed AGENTS.md for being default text nobody wrote. A rule you give goes there
  under `## How you work`, as the Agent Home section and `home_edit` say.
- **The default SOUL.md** names ROLE.md in Continuity. Its `## Vibe` becomes `## Voice`, to keep it
  apart from IDENTITY.md's Vibe line.
- **Existing homes and templates, at the first start.** The `# Your role` section and
  `## How you work` move from SOUL.md to ROLE.md; both have fixed markers. The rest stays. Copies
  of the files as they were go to `upgrades/` first, as in BAZ-105, and a SOUL.md that is still a
  shipped default becomes the new one.
- **Everywhere a home file is.**
  - The Soul and identity sheet gets a Role tab.
  - `bazilion agent file show|set|edit` takes ROLE.md, and so do the template editor and its CLI
    flags.
  - `home_read`, `home_write`, `home_edit`, `/context` and saving as a template know ROLE.md.
  - A role given when an Agent is added (`agent_create`, `withRole`) is written to ROLE.md.
- **The card.** `agent_card {agent}` gives an Agent's IDENTITY.md lines and its ROLE.md, for any
  Agent it may message. The teammate list says the tool is there. An Agent of another Team gets the
  `# Your role` section only, not the rules. `bazilion agent card <agent>` and the Role tab show you
  what teammates see.
- No schema change.

## Limits

- A rule an Agent wrote outside `## How you work` stays in SOUL.md until it moves it.
- A card is what its Agent wrote about itself. It informs whoever asks, who still decides.

## Checks

- Unit:
  - a 0.98 home with a role, rules and other text splits as said, a second start changes nothing,
    and the copies are kept;
  - a template splits the same way;
  - `agent_card` in the Team, from another Team (role only), and refused without a connection.
- CLI: `agent file` with ROLE.md, and `agent card`. Browser: the Role tab.
- `pnpm after-publish`: a home updated from 0.98.x keeps every word of SOUL.md across the two files.
