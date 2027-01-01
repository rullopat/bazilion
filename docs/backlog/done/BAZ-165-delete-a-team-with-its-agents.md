---
id: BAZ-165
title: "Delete a Team with its Agents"
status: done
created: 2027-01-01
release: v0.106.0
---

# BAZ-165 — Delete a Team with its Agents

## Outcome

A Team could be removed only once it had no Agents, and only from Manage or a terminal: each
Agent had to be moved or deleted first, one at a time, the archived ones too, which the
workspace does not even list. Now a Team is deleted with the Agents it has, from where it is
(its menu in the list, its settings) and from Manage, after a question that says what goes.

## As built

- **The question names what goes.** Every Agent of the Team by name, the archived ones marked,
  with what goes with each (conversations, messages, schedules, private files) and with the Team
  (its notes about you, its memory, the files saved for it, its folder in the home; a project
  folder it links to is kept). The button says it once more: **Delete the Team and its 4
  Agents**.
- **Only what was shown is deleted.** The delete names the Agents (`agents` in the body of
  `DELETE /api/teams/:id`), and the daemon refuses it when they are no longer exactly the Team's
  Agents (409, `team_agents_changed`): one that joined meanwhile is never deleted unseen. The
  page then lists them again. Without `agents`, a Team that has some is refused as before (400,
  `team_has_agents`), now by name.
- **Whole or not at all.** Every Agent is held as a turn holds it before anything is touched: one
  that is working refuses the delete, and the refusal names all that are. Their helpers and
  background jobs are stopped, their folders, the Team's and its memory are set aside, and the
  rows of all of them go in one transaction; whatever fails puts the folders back.
- **From a terminal:** `bazilion team rm <team> --with-agents`, which asks first with the names
  (`--yes` answers). Without the flag a Team that has Agents is refused, with how to go on.
- **An Agent deleted alone** goes the same way (`lib/deletion.ts`), and its background jobs are
  now stopped with it: they ran on, writing to a folder that was gone.

**Not in this story:** moving a Team's Agents elsewhere as part of deleting it; deleting a Team
while its Agents work (Stop them first).

## Limits

- A deleted Team is gone: there is no archive for Teams and no undo. A backup made before holds
  it ([backup](../../backup.md)).
- An Agent's Telegram topic stays in the group, as when an Agent is deleted alone.
- A command line newer than the daemon still running (updated by hand, not restarted) is refused
  by it as before: it does not know `agents`, and deletes nothing.

## Checks

- `apps/daemon/test/core/teams.test.ts`: named, not named, other Agents named, a failure that
  puts everything back. `test/routes/team-delete.test.ts`: working Agents by name with nothing
  stopped, work that gives way ended, helpers and jobs stopped, a single Agent's jobs.
  `test/lib/jobs.test.ts`: an Agent's jobs stop together, another's run on.
- `apps/cli/test/team.test.ts`: with and without the flag, on a real daemon.
- `e2e/web-teams.e2e.test.ts`: from the list with an Agent that joins meanwhile, from Manage,
  from the settings; with an Agent at work, then stopped; the page ends on the overview.
