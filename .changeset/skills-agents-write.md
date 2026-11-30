---
"bazilion": minor
---

**Agents write skills for themselves.** When an Agent has worked out how to do something that will come back (a deploy, a report, the quirks of an API), it writes that down as a skill with the new `skill_write` tool, on your word ("remember how to do this") or on its own, and its next turn has it. Nobody is asked first: this is what replaces the reviewed learning removed in 0.66.0. The skill is its author's alone: you attach it to another Agent as any skill, templates that take all skills leave it out, and an Agent cannot write under a name another Agent or a template already points at. It passes the scan imported skills get, and one with findings is not saved. The conversation says **Wrote the skill**; **Manage → Skills** says which skills an Agent wrote, who and when, and **Read and edit…** there opens any skill's `SKILL.md` (`bazilion skill show` and `skill set`). Removing a skill now detaches it from every Agent that had it.
