# Skills

A skill is a `SKILL.md`: a name, a description and instructions, in a folder of the library
(`skills/<name>/` in the home) that can also hold scripts. The text of each skill attached to an
Agent is in its instructions on every turn; its scripts run through `bash`, and Docker turns see
the folder read-only under `/skills`.

## Imported skills

**Manage → Skills → Import skills**, or `bazilion skill import --from <openclaw|folder|zip>`.
An Agent template attaches skills to the Agents made from it: the ones it names, or every
imported skill. Each Agent's own list is in its **Skills** sheet and in
`bazilion agent skill add|rm`.

## Skills Agents write for themselves

When an Agent has worked out how to do something that will come back (a deploy, a report, the
quirks of an API), it writes that down with `skill_write`, on your word ("remember how to do
this") or on its own: before it replies, as it finishes a task that can come back (most work
does, unless it is plainly a one-off) and that it had to work something out for, be it where
things are, which commands work, what counts or the calls it made; or when you ask for the same
kind of task again. When you correct how it did such a task, it rewrites the skill. Nobody is
asked first:

- The skill is saved in the library and attached to its author, so its next turn has it. The
  conversation says **Wrote the skill** with its name.
- It is its author's alone. A teammate gets it when you switch it on in that Agent's Skills
  sheet; templates that take all skills leave it out, and its author saved as a template
  ([Manage](manage.md)) leaves it out unless you tick it.
- An Agent rewrites only skills it wrote, whole, and only while nobody else has them. A skill
  you switched on for another Agent, or named in a template, is yours to change from then on:
  its author is refused and told so, so that it never changes what another Agent is told.
- It cannot take a name another skill has, nor one that another Agent or a template still has
  attached after its skill was removed. Names that differ only by case are one name.
- A skill you detached from its author stays detached when it rewrites it.
- It holds one `SKILL.md` of plain text, its description on one line. Control characters and
  characters nobody sees are refused. Scripts the procedure needs stay in the Team's folder.

Under **Manage → Skills** each such skill says **Written by an Agent**, with the Agent, its Team
and when. From there, or with the CLI:

| | Web | CLI |
| --- | --- | --- |
| Read it | **Read and edit…** in the row's menu | `bazilion skill show <name>` |
| Change it | the same dialog, in the [Markdown editor](workspace.md#writing-markdown) | `bazilion skill set <name> --file <SKILL.md>` |
| Take it from an Agent | the switch in the Agent's Skills sheet | `bazilion agent skill rm <agent> <name>` |
| Delete it | **Remove…** | `bazilion skill rm <name>` |

A skill you edited is still its author's, who can go on rewriting it; a save from an editor
opened before its author's last rewrite is refused, and offers the new text. Deleting a skill
detaches it from every Agent. A skill outlives the Agent that wrote it, with that Agent's name.
`skill show` prints control characters escaped, so that no skill drives your terminal; `--raw`
prints the file byte for byte.

## The scan

Every skill is scanned when it is imported, written or edited, line by line, for mentions of
keys and private files, for instructions to send secrets somewhere, for text that tells a model
to drop its instructions, and for characters a reader does not see (zero-width and bidi marks,
tags, fillers). An import or an edit with findings needs
your yes (`--force`). A skill an Agent writes with findings is not saved, and the Agent is told
which lines; it can write it without them or tell you. The scan reads patterns: it is a
tripwire, not a judgement of what a skill does ([security](security.md)).

## Limits

- A skill's whole text is in every turn of every Agent that has it: long skills cost tokens.
- A skill cannot be shared with every Agent at once; you attach it Agent by Agent.
- A helper does not write skills; the Agent does, in its own turns.
- `bazilion uninstall` keeps the library but not who wrote what: after a reset every skill
  there counts as imported.
