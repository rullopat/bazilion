---
id: BAZ-108
title: "About you, shared by every Team"
status: draft
created: 2026-11-29
release: v1.0.0
---

# BAZ-108 — About you, shared by every Team

## Outcome

Asked for on 2026-11-29: "A centralized USER.md", with the Default Team's USER.md as the one every
other Team follows by default, and a private one for a Team when the situation needs it. You write
facts about yourself once and every Agent knows them; what an Agent learns about you in one Team
reaches the others.

## Today

- Each Team has its own USER.md in the database (`teams.user_md`, at most 12,000 bytes), in every
  turn's instructions under "About the User". You edit it in the Team panel (**About you**).
- Agents rewrite it whole with `user_md_get` and `user_md_write`; a write is refused when another
  Agent changed it in between. Team templates carry one (`--user-md-file`).
- The Default Team is an ordinary Team: it can be renamed, or deleted once it has no Agents.

## Elsewhere (researched 2026-11-29)

- **OpenClaw:** a USER.md in each agent's workspace. `sharedUserDir` points agents at one file
  that replaces theirs whole. With two or more people, a shared file holds the defaults and
  `users/<profile>/USER.md` adds to it (4,000 characters); agents write only the speaker's file
  (`personal_instructions`). docs.openclaw.ai/concepts/user-model.md
- **Hermes:** one USER.md per profile (`~/.hermes/memories/`, 1,375 characters), written by the
  agent's `memory` tool; profiles share nothing once copied; the Honcho plugin models the user
  on a server. hermes-agent.nousresearch.com/docs/user-guide/features/memory
- **Grok Bot:** each Bot has its own memory; a few facts (your name, time zone) are shared by all
  your Bots. docs.x.ai/grok-bot/how-grok-bot-works

## Recommended

- **About you belongs to the home**, not to the Default Team: a Setup page and a CLI command.
- **Layered:** a Team's Agents read About you plus the Team's own notes (your role there). A
  switch on the Team leaves About you out ("private"), for a Team that works for someone else.
- Agents put facts about you in About you, and what only matters in one Team in its notes.
- The upgrade starts About you from the Default Team's USER.md; every other Team keeps its text
  as its notes. Nothing is lost.

## To decide

- Home-level About you (recommended), or the Default Team's file as first proposed.
- Layered (recommended), or either/or: a Team follows the shared file or has its own.
- Whether Agents change About you directly, or only their Team's notes and propose the rest.
- One size limit for the two together (they share the prompt), or one each.
- Whether lines repeated between About you and a Team's notes are removed at the upgrade.
- Whether Team templates keep carrying a USER.md, as Team notes.
- Order with BAZ-109: with more than one person, About you becomes one per person. Build this so
  that step adds people instead of redoing it.

## Notes

- A schema change, with a migration that keeps every Team's text; CLI and web UI both.
