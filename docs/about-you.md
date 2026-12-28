# About you

What your Agents are told about you is in two parts, both in the instructions of every turn:

- **About you** belongs to the home: who you are, how you like to be addressed, your time zone,
  preferences that hold in all your work. The Agents of every Team read it.
- **A Team's own notes** hold what is true there only: your role in that Team, what the Team is
  for.

You write both, and so do your Agents as they learn about you: a fact about you goes to About
you, from whichever Team the Agent is in, and reaches the others at their next turn.

## Where

| | Web | CLI |
| --- | --- | --- |
| About you | **Setup → You and your devices**, **About you** | `bazilion about-you show\|set\|clear` |
| A Team's notes | the Team tab, **About you in this Team** | `bazilion team about-you show\|set\|clear <team>` |
| Whether a Team reads About you | the switch when the Team is made, and on that card | `bazilion team add <team> --no-about-you`, `bazilion team about-you read <team> [on\|off]` |

On the web both are written in the [Markdown editor](workspace.md#writing-markdown).
`set` takes `--text`, `--file` or `--from-stdin`. `show` prints control characters escaped, so
that a text an Agent wrote cannot drive your terminal; `show --raw` prints it byte for byte.
Its page lists the Teams with which of them read it.

## A Team that leaves About you out

Switch **Read About you** off for a Team that works for someone else: when you make it
(**Create a Team** asks, and so does the dialog that uses a Team template), or later on its
card. Its Agents are then told its own notes only, and can neither read nor change About you.
Nothing is deleted: switched on again, they read it again.

A Team template keeps the switch: saved from a Team, it is as that Team is, and its page has it.
A Team made from the template starts that way, unless you say otherwise for that one Team
(`bazilion team-template spawn <template> <team> --about-you` or `--no-about-you`). A template
replaced by a document that does not say (`team-template import`) keeps its switch.

## What Agents do

Agents read and rewrite the texts with `user_md_get` and `user_md_write`, naming the `part`:
`shared` (About you; USER.md to them) or `team`. A call that names none means About you, or the
Team's notes in a Team that leaves About you out, where one that names `shared` is refused. A
write must carry the etag of the text it started from, so two Agents never overwrite each other: the second is told to read again. The
web editor does the same against an Agent's write, and offers to load their version.

## Limits

- Each text holds at most 12,000 bytes, because both are in every turn.
- Everyone who can write About you writes all of it: an Agent of any Team that reads it can
  change or remove what another wrote. There is no history; a [backup](backup.md) has the text
  of its day.
- A Team template carries the notes and the switch for the Team it makes, not About you
  itself. A Team that exists keeps its own switch when a template adds Agents to it.

## Upgrading from before 0.70.0

Until 0.69.0 each Team had one USER.md. At the first start of 0.70.0, the Default Team's USER.md
becomes About you, and that Team's own notes start empty, so its Agents are told what they were
told before. The Default Team is the one whose ID is `default`, whatever it is called now. Every other Team keeps its text as its notes and reads About you beside them: lines
that both hold are then said twice until you or an Agent tidy them. A home without a Default
Team, or with an empty one, starts with an empty About you.
