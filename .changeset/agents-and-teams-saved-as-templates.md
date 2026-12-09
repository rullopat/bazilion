---
"bazilion": minor
---

Added: **an Agent or a Team saved as a template, as it has become**. **Save as a template** in an Agent's panel opens a page with what it takes, to choose and change first: name and ID, model, fallback and reasoning, the skills attached to it, its SOUL.md and IDENTITY.md in the editor, and its repeating schedules with their messages; BOOTSTRAP.md only when asked for. A skill it wrote or a schedule it set for itself starts unticked, and its role is kept without who added it to which Team and when. Its conversations, memory, uploads, secrets, browser logins and Telegram are never copied, and the Agent stays as it is. `bazilion agent-template save <agent> <template>` does the same. A Team saved as a template now makes an Agent template of each of its Agents, as they are, except those you keep on the template they came from (`bazilion team-template save … --keep`).

Added: Agent templates hold a fallback model, a reasoning level and schedules, which every Agent spawned from them starts with: the Settings card and a Schedules card on the template's page, `--fallback-model` and `--reasoning` on `agent-template create` and `edit`, and `bazilion agent-template schedule add|edit|list|rm|enable|disable|notify`. A template's schedules repeat: a one-time one is tied to its date.

Fixed: Bazilion told to stop while npm installed an update could wait for a process npm was starting at that moment, which missed the stop: with npm's `foreground-scripts` on, an install script runs with npm's output and kept it open. Once npm has ended after a stop, what is left of it is ended too.
