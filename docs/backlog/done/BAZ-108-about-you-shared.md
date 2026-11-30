---
id: BAZ-108
title: "About you, shared by every Team"
status: done
created: 2026-11-29
shipped: 2026-11-30
release: v0.70.0
---

# BAZ-108 — About you, shared by every Team

## Outcome

Asked for on 2026-11-29: "A centralized USER.md", with the Default Team's USER.md as the one every
other Team follows by default, and a private one for a Team when the situation needs it. You write
facts about yourself once and every Agent knows them; what an Agent learns about you in one Team
reaches the others. Built on 2026-11-30 ("lets go for 0.70.0 with BAZ-108 too"), as the draft
recommended. From the 1.0 epic ([BAZ-112](../draft/BAZ-112-bazilion-1-0.md)).

## As built

- **About you** belongs to the home (`about_you`): **Setup → About you** and `bazilion about-you
  show|set|clear`. The Agents of every Team are told it on every turn.
- **A Team's own notes** (`teams.user_md`, as before) are told beside it: **About you in this
  Team** in the Team tab, `bazilion team user-md`.
- **A Team can leave About you out:** the switch **Read About you** on that card, or `bazilion
  team about-you <team> off`. Its Agents then read and write its notes only.
- **Agents** keep both with `user_md_get` and `user_md_write` and a `part`: `shared` (the
  default; USER.md to them) or `team`. Each part has its own etag, so Agents of different Teams
  never overwrite each other.
- **The upgrade (schema 6):** the Default Team's USER.md becomes About you and that Team's notes
  start empty, so its Agents are told what they were told before. Every other Team keeps its
  text as its notes. Nothing is lost ([About you](../../about-you.md)).

## Decided while building (not asked)

The draft's open choices, taken as it recommended or as follows:

- About you is the home's, not the Default Team's file: that Team can be renamed or deleted.
- Layered, not either/or. Agents change About you directly: a proposal to approve is what
  reviewed learning was.
- A call that names no part means the shared one, since first-run texts in existing homes say
  "the shared USER.md" and name none.
- Each part keeps the limit a Team's USER.md had (12,000 bytes); no limit for the two together.
- The upgrade removes no line: what a Team's notes repeat from About you is said twice until
  you or an Agent tidy it.
- Team templates go on carrying a USER.md, as the notes of the Team they make.

## Limits

- Every Agent that reads About you can rewrite all of it; there is no history of it.
- Until 0.70.1 the switch could be set only after a Team was made. Since then **Create a
  Team**, `team add --no-about-you` and Team templates carry it (asked for on 2026-11-30).

## Not done

One About you per person ([BAZ-109](../draft/BAZ-109-more-than-one-person.md)): a person there
adds a row to what is one row here.
