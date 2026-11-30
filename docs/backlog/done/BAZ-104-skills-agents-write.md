---
id: BAZ-104
title: "Skills Agents write for themselves"
status: done
created: 2026-11-28
shipped: 2026-11-30
release: v0.70.0
---

# BAZ-104 — Skills Agents write for themselves

## Outcome

The replacement for reviewed learning (BAZ-103), asked for on 2026-11-28: "a proper substitute,
probably a SKILL generator that will be automatically used by the agents at the next turn".
When an Agent works out how to do something that will come back (a deploy, a report, an API's
quirks), it writes that down as a skill, and its next turns have it, without a review to switch
on or a proposal to wait for. From the 1.0 epic ([BAZ-112](../draft/BAZ-112-bazilion-1-0.md)).

## As built

- **`skill_write`** (name, description, body) saves one `SKILL.md` in the library, in the format
  of imported skills, records the Agent as its author and attaches it: the next turn's
  instructions hold it. The same call with the same name rewrites it whole.
- **When:** the prompt says to write one on your word ("remember how to do this"), or after
  getting something to work that will come back; not for facts, rules or one-off tasks.
- **Whose:** its author's alone (decided 2026-11-30: "most of the times should be a skill for
  the agent that created it"). You attach it to another Agent as any skill; templates that take
  all skills leave it out. An Agent changes only skills it wrote, until you give one to another
  Agent or a template: then it is yours to change. It cannot take a name that a skill has or
  that another Agent or a template still points at.
- **The scan** imported skills get: a skill with findings is not saved, and the Agent is told
  which lines.
- **What you see:** **Wrote the skill** in the conversation; under Manage → Skills the chip
  **Written by an Agent**, with who, its Team and when; **Read and edit…** for its text; the
  author marked in every Agent's Skills sheet. CLI: `bazilion skill list|show|set|rm`.
- **Schema 7:** `skill_meta` says who wrote a skill and when ([skills](../../skills.md)).

## Decided while building (not asked)

- One `SKILL.md` of plain text and no scripts: a script written by a misled Agent would run for
  whoever you attach the skill to.
- No tool to delete: an Agent rewrites its skill; removing is yours. A skill you detached from
  its author stays detached when it rewrites it.
- Your edit leaves the skill its author's. An import over it makes it an imported skill.
- Removing a skill detaches it from every Agent (before, their prompts kept naming it).
- A skill outlives its Agent, with that Agent's name. A helper's turn has no `skill_write`.
- Lessons carried into `SOUL.md` by BAZ-103 stay there: they are rules, not procedures.

## Limits

- What an Agent reads can end in a skill that steers its later turns; the scan reads patterns
  only ([security](../../security.md)). Every attached skill is whole in every turn's prompt.

## Not done

Sharing a skill with every Agent, left for after 1.0 (2026-11-30: "maybe we can do something
about it later after release 1.0"). The sketch: a switch on the skill, **For every Agent**, that
only you set, reaching Agents made later too; a shared skill changed by you alone; shared
skills in the prompt by name and description, opened when a task calls for them.
