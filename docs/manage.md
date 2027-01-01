# Manage

**Manage** in the top bar holds the pages for what Agents are made of: **Agents**, **Teams**,
**Agent templates**, **Team templates** and **Skills**, and what they used, **Usage**, under one
tab bar. The workspace (`/`) is
for working with Agents; these pages are for housekeeping. Each lists what there is first, and
creates new things in a dialog from the button at the top right. The rarer and destructive
actions of a row are behind its **⋯** button; one the daemon would refuse is shown disabled,
with the reason.

| Page | Address | What you do there | CLI |
| --- | --- | --- | --- |
| Agents | `/agents` | Find an Agent, add one, archive, restore, move to another Team, delete | `bazilion agent list\|spawn\|archive\|unarchive\|move\|rm` |
| Teams | `/teams` | Create a Team in a new folder or on a project folder; delete one, with the Agents it has (rename one in its settings) | `bazilion team add\|edit\|list\|rm` |
| Agent templates | `/templates/agents` | Create a template, or save an Agent as one; edit its settings, files and schedules; add an Agent from it; delete an unused one | `bazilion agent-template create\|save\|list\|show\|edit\|file\|schedule\|rm` |
| Team templates | `/templates/teams` | Create a roster; arrange its Agents and connections; use it for a Team; export and import it as a file | `bazilion team-template list\|create\|show\|spawn\|save\|export\|import\|rm` |
| Skills | `/skills` | Import from OpenClaw, a folder or a ZIP file; see what Agents wrote for themselves; read and edit a skill; read the scan's findings; remove ([skills](skills.md)) | `bazilion skill list\|show\|set\|import\|rm` |
| Usage | `/usage` | Tokens and money per day, Team, Agent and model ([usage](usage.md)) | `bazilion usage` |

## Agents

Agents are grouped by Team, in the order of the workspace's list, not by name (set there by
dragging or **Move up** / **Move down**, or with `bazilion team order` and `bazilion agent
order`). **Find**
matches a name, or the creature and vibe from IDENTITY.md;
**Current**, **Archived** and **All** choose which Agents are shown. Each row says the template
the Agent was spawned from and the model it answers with, and says so when that model is not in
Chat. An archived Agent keeps its files and conversations and takes no work; **Restore** brings
it back. **Move to another Team** keeps its conversations and files and leaves its connections
behind. **Delete permanently** removes everything, after asking. A row shows the name an Agent
gave itself in IDENTITY.md when it differs (`· calls itself Juniper`).

An Agent's SOUL.md (who it is), ROLE.md (what it does and the rules it keeps) and IDENTITY.md
(its name and look) open under **Soul and identity** in its side panel, one at a time, to read
and edit (`bazilion agent file show|set|edit <agent> [SOUL.md|ROLE.md|IDENTITY.md]`). The Agent
reads them at the start of every turn and changes them itself as it learns, so a save from the web
or `edit` is refused when the Agent changed the file since it was opened, and says so; nothing it
wrote is lost. `set` replaces the file whatever it holds. The Agents that can message it read its
ROLE.md and IDENTITY.md as its card before asking it for something, and those of other Teams only
the role at the top of ROLE.md; `bazilion agent card <agent>` shows both. Nobody else reads
SOUL.md.

**Add an Agent** asks for a template, a Team, a name and a model. An Agent whose template has a
BOOTSTRAP.md starts with a first conversation that asks its name and look and about you. Tell it
what it is for in a conversation, and ask it to keep that in its ROLE.md so that later
conversations start knowing it, or write it there yourself. From the CLI: `bazilion agent spawn --template <template> --name
Ana`. Names are unique within a Team, whatever their case: adding, renaming or moving an Agent to a
Team that has one by that name is refused (an Agent added without a name takes its template's,
numbered when taken: `Writer 2`).

## Teams

**Create a Team** asks for a name (the ID is made from it), where the files are (**A new
folder** in the Bazilion home, or **A project folder** that exists, which the Team links to),
and whether its Agents are told [About you](about-you.md). A name is one line, and no two Teams
have the same one, whatever its case: a name you give that another Team has is refused, and one
left blank is the ID, numbered when another Team is called that (`launch 2`), as first run's
Default Team is. **Name** in the Team's settings
(workspace, **Team** tab, settings) renames it, as does `bazilion team edit <team> --name "New
name"`; the ID never changes, since commands, addresses and its folder use it.
Its members, its notes about you, memory and connections are in the workspace's **Team** tab.

**Delete…** deletes a Team: in its row's menu here, in its menu in the workspace's list, and
under its settings. The Team goes with its notes about you, its memory, the files saved for it
and its folder in the Bazilion home; a project folder it links to is kept, only the link goes. A
Team that has Agents is deleted with them, the archived ones too. The question names each of
them first, and each goes as **Delete permanently** removes it: its conversations, messages,
schedules and private files, with whatever helpers and background jobs it had running stopped.
Only the Agents you were shown are deleted: when one joined or left the Team meanwhile, nothing
goes, and the question lists them again. Nothing goes either while one of them is working: the
refusal names it, and you stop it or wait. None of it can be undone.
From a terminal, `bazilion team rm <team>` deletes a Team without Agents and refuses one that
has some, naming them; `bazilion team rm <team> --with-agents` deletes them with it. Both ask
first, and `--yes` answers.

## Agent templates

A template is what a new Agent starts with. Its page has three cards:

- **Settings**, saved with one **Save**: the name (it cannot be blank; a template created without
  one takes its id), the default model, the fallback (Setup's, none, or a model), the reasoning
  level, and the skills attached at spawn (all installed skills, or chosen ones). A banner says
  when the default model is not in Chat: Agents spawned from it are refused until it is.
- **Files**: SOUL.md (who the Agent is), ROLE.md (what it does and its rules, empty unless you
  write it: `--role-file` from the CLI), IDENTITY.md and BOOTSTRAP.md, one at a time. A dot marks a file changed and not saved; **Save** keeps every changed file. A template
  without a BOOTSTRAP.md can add one, starting from the built-in text.
- **Schedules**: the messages each new Agent gets at set times, as schedules of its own, set by
  you and run in its selected conversation. They repeat (every few minutes, hourly, daily,
  weekdays, weekly or a cron expression): a one-time schedule is tied to its date. One can start
  paused or quiet. `bazilion agent-template schedule add|edit|list|rm|enable|disable|notify`.

Agents already spawned keep their own copies, and only the model is read from the template each
turn (unless the Agent has its own). A template cannot be deleted while an Agent was spawned from
it or a Team template uses it.

**Save as a template** in an Agent's panel makes a template of the Agent as it is now
(`bazilion agent-template save <agent> <template>`). A page shows what it takes, to choose and
change before **Save the template**: the name and an ID no template has, its model, fallback and
reasoning, the skills attached to it, its SOUL.md, ROLE.md and IDENTITY.md, and its repeating schedules,
each with its message in view and who set it, you or the Agent. A skill the Agent wrote for itself starts unticked: a template that names it
keeps the Agent from rewriting it ([skills](skills.md)). So does a schedule it set for itself,
since each Agent spawned from the template gets it as one you set, in your words. A role it was
given keeps its words, without who added it to which Team and when; an Agent spawned from the
template with a role of its own has that one instead. The Name in its IDENTITY.md is not passed
on: each Agent spawned from the template has its own name there, and takes the rest (creature,
vibe, emoji, avatar). BOOTSTRAP.md is left out, since the Agent knows who it is; **Ask who it is in its first conversation** adds the built-in one. The Agent
stays as it is, and its conversations, memory, uploads, secrets, browser logins and Telegram are
never copied. From the CLI, `--skills` chooses the skills, `--no-schedules` leaves the schedules
(those it set for itself are always left, and named) and `--bootstrap` adds BOOTSTRAP.md; the
files are edited afterwards with `agent-template file`. A link to a template that no longer exists, Agent or
Team template, opens the list of them, which says so.

## Team templates

A Team template is a roster: one Agent per slot, each from an Agent template, and the
connections between them. Its page draws them as a Team's Connections map does: drag from one
Agent to another to connect them, select a line to switch each direction, or choose **Table**;
**Save** keeps the roster and where you placed each Agent. **Save as a template…** in a Team's
settings opens a page that saves the Team as a template. Each Agent keeps the Agent template it
was spawned from, with its own model and reasoning, unless you choose **A new template made from**
it: then the page shows that template as **Save as a template** does, to choose and change, with
`<template>-<agent>` for an ID. Nothing is saved until **Save the Team template**, which makes the
Team template and the new Agent templates together, or none of them. From the CLI,
`bazilion team-template save <team> <template> --new <agent>[=<id>],…` makes a new one of each
Agent named, with what the page ticks at first. **Use this template** adds the Agents
and connections to a new Team, which it asks a name and an ID for, as **Create a Team** does, or
to one that exists ([team policy](team-policy.md)). **Export** in a template's **⋯** menu saves it
as the JSON file `bazilion team-template export` prints; **Import…** at the top takes such a file
and creates the template, or replaces the one with its ID. A file exported before 0.77.0 is
refused with the names to change in it.

## Skills

The library holds the skills you imported and the ones Agents wrote for themselves; each row
says which, with the Agent and when ([skills](skills.md)). Every skill is scanned when it is
imported or written. A risky finding, or a SKILL.md that cannot be read, is shown under the
skill and in a banner at the top. Each row says which templates chose the skill by name;
templates that take all skills attach every imported one. **Import skills** takes skills from
OpenClaw, a folder on the computer Bazilion runs on, or a ZIP file uploaded from the browser; to
replace installed skills or import despite findings, tick the box in the dialog. **Read and
edit…** in a row's menu opens its SKILL.md; **Remove…** deletes it and detaches it from every
Agent.
