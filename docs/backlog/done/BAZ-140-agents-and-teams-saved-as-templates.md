---
id: BAZ-140
title: "An Agent or a Team saved as a template, as it has become"
status: done
created: 2026-12-09
release: v0.89.0
---

# BAZ-140 — An Agent or a Team saved as a template, as it has become

## Outcome

Asked for on 2026-12-09: "the ability to save agents and teams as template, so that in the future
they can be reused starting from the same agent. It's basically a clone of the agent that becomes
a template. It should probably have features to select / edit what you want into the template."
The owner's answers: before 1.0, and schedules included. A Team saved as a template used to point
each slot at the template its Agent started from, so what the Agent became (its files, skills,
schedules) was lost; an Agent could not be saved as a template at all.

## Scope

- **Save an Agent as a template**: **Save as a template** in its panel opens a page to choose
  and edit what goes in before **Save the template** (`bazilion agent-template save`):
  - name and ID, model, fallback and reasoning;
  - its skills, ticked; one it wrote itself starts unticked, saying why;
  - SOUL.md and IDENTITY.md in the Markdown editor; BOOTSTRAP.md only when asked for;
  - its repeating schedules, each with its message and notification. One it set for itself
    starts unticked: a new Agent would get it as the owner's. A one-time schedule is tied to its
    date and is not offered.
  - its role, without who added it to which Team and when; a role given at spawn replaces it.
- **Templates hold more of an Agent**: a fallback model and a reasoning level on the Settings
  card, and a Schedules card (`bazilion agent-template schedule …`). An Agent spawned from a
  template starts with them.
- **Save a Team as a template, its Agents as they are**: each Agent ticked becomes an Agent
  template made from it; one unticked keeps the template it came from (`--keep`).
- **Never copied**: conversations, memory, uploads, secrets, browser logins, Telegram.
- Schema 17: `profiles.reasoning_level`, `profiles.fallback_model`, and `profile_triggers`.

## Checks

- Daemon tests: an Agent read as a template; one saved with parts left out and edited, and the
  Agents spawned from it; template schedules; a Team saved with a new template per Agent but one.
- CLI tests: `agent-template save`, `agent-template schedule`, `team-template save --keep`.
- Browser tests: the review page from the Agent's panel, the Schedules card and the Team save,
  with axe light and dark; the review page in every-page checks.
