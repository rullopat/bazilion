---
id: BAZ-140
title: "An Agent or a Team saved as a template, as it has become"
status: draft
created: 2026-12-09
release: v0.89.0
---

# BAZ-140 — An Agent or a Team saved as a template, as it has become

## Outcome

Asked for on 2026-12-09: "the ability to save agents and teams as template, so that in the future
they can be reused starting from the same agent. It's basically a clone of the agent that becomes
a template. It should probably have features to select / edit what you want into the template."
The owner's answers: before 1.0, and schedules included. Today a Team saved as a template points
each slot at the template its Agent started from, so what the Agent became (its SOUL.md and
IDENTITY.md, skills, schedules) is lost; an Agent cannot be saved as a template at all.

## Scope

- **Save an Agent as a template** (its menu, and `bazilion agent-template save <agent> <id>`).
  A review shows what goes in, each part chosen and editable before **Save**:
  - name, model and reasoning;
  - skills, as a checklist; one the Agent wrote itself starts unticked, with what including it
    means (its author can no longer rewrite it);
  - SOUL.md and IDENTITY.md in the Markdown editor; BOOTSTRAP.md: the built-in one, or none;
  - schedules: the repeating ones (every N minutes, cron), each with its prompt editable and
    whether it notifies. A one-off is tied to its date and is not offered.
- **Templates carry schedules**: the Agent template page gets a Schedules card (add, change,
  remove; `bazilion agent-template schedule …`), and an Agent spawned from it starts with them.
- **Save a Team as a template, its Agents as they are**: the existing save keeps the roster,
  connections, mode, notes and About you switch, and now also where each Agent stands on the
  map. Each member is either the template it came from or a new template made from it (the same
  review, one Agent at a time); a new one is the default.
- **Never copied**: conversations, memory notes, uploads, secrets, browser logins, Telegram.
- Schema: template schedules in a table of their own, with the migration that adds it.

## Checks

- Daemon and CLI tests: an Agent saved with some parts left out and files edited; spawning from
  it gives those files, skills and schedules; a Team saved with a new template per Agent and
  used again; the migration on a home of 0.88.
- Browser tests: the review for an Agent and for a Team, keyboard and axe light and dark.
