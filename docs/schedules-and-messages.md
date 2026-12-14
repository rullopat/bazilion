# Schedules, messages and memory

What Agents do on their own: run on a schedule, message each other, and keep notes a Team shares.
On the web these are in the side panel: **Schedules** and **Mailbox** in an Agent's tab, **Shared
memory** in its Team's, and the exchanges going on in **Connections**. The same from a terminal:

## Schedules

A schedule wakes an Agent with a message: every so many seconds, at the minutes a cron expression
names, or once. It runs in the conversation that was active when it was added, or in the active
one once that one is gone. An Agent sets its own with its schedule tools ("remind me tomorrow at
nine"); you change or remove any of them. It knows the date and time from its messages: each one
it gets says when it was sent, on this computer's clock.

```sh
bazilion schedule add <agent> --every 3600 --message "Check the inbox"     # seconds
bazilion schedule add <agent> --cron "0 9 * * 1-5" --message "Plan the day"
bazilion schedule add <agent> --at "2026-12-24 18:00" --message "Send the greetings" --no-notify
bazilion schedule list <agent>              # each one, who set it, and when it runs next
bazilion schedule edit <id> --cron "30 8 * * 1-5"   # or --every, --at, --message
bazilion schedule disable <id>              # pause it; enable starts it again
bazilion schedule notify <id> off           # a quiet one: no notification when a run ends
bazilion schedule history <id> [--limit 20] # its runs, and why one failed
bazilion schedule rm <id>                   # asks first (--yes to skip)
```

A cron expression has five fields (minute, hour, day of the month, month, day of the week) and is
read on this computer's clock, as `--at` is. A run whose Agent is busy waits for it; a run is never
made twice, and one missed while Bazilion was stopped is not made up, except the last of an
interval or a one-time schedule, which runs at the next start. A run that fails shows in
[Attention](attention-notifications.md). By default your devices are notified when each run ends
([phone and tablet](phone.md)); a quiet schedule notifies nobody.

An Agent template can hold schedules too, which every Agent spawned from it starts with as its own
([Manage](manage.md)): only repeating ones, since a one-time schedule is tied to its date.
`bazilion agent-template schedule add <template> --cron "0 9 * * 1-5" --message "Plan the day"`
takes the same flags as `schedule add` but `--at`. An Agent saved as a template takes the
repeating schedules you set; one it set for itself only when you tick it, since it then reaches
each new Agent as yours.

## Messages between Agents

Agents of a Team message each other with their mailbox tools, as its
[policy](team-policy.md) allows, and an idle Agent with unread mail wakes to read it. A reply is
read in the conversation its question was sent from ([conversations](conversations.md)).

```sh
bazilion send <from-agent> <to-agent> "Can you check the figures?"   # as if <from> sent it
bazilion inbox list <agent> [--unread]      # what it received
bazilion inbox show <message-id>
bazilion inbox mark-read <message-id>       # it will not wake the Agent
bazilion team messages <team> [--limit 50]  # every message of a Team's Agents, newest first
```

An exchange is a message and everything sent because of it. It goes on as long as the work needs,
and stops when an Agent sends another the same message again (that one is not delivered) or when
you stop it:

```sh
bazilion team exchange list <team>          # those going on, with what each has used
bazilion team exchange stop <exchange-id>   # its turns stop; nothing in it is delivered
bazilion inbox stopped <agent>              # the exchanges it was in that were stopped
```

## Shared memory

Each Team has Markdown notes, which its Agents read, search and write with their memory tools.
Search finds notes by their words (BM25): those that hold every word of the search first, then
those that hold some of them, the rarer words counting more, so a question finds the notes that
answer it in its words. A word also finds longer words that start with it, "quotes" match a
phrase, and a word after `-` leaves out the notes that have it. They are kept in the home (`memory/<team>/`), not in
the Team's folder, so a project a Team works in never gets them in its Git repository, and every
backup holds them. Until 0.92.0 they were a `memory/` folder in the Team's folder: the first time
0.92.0 starts, it moves that into the home (each Team linked to one project gets the notes), and
leaves a folder that holds other files too where it is, with its notes copied. If a project's
repository tracked it, commit its removal. From then on a `memory/` folder in a Team's folder is
the project's own, and Bazilion leaves it alone.

```sh
bazilion memory list <team>
bazilion memory show <team> decisions.md
bazilion memory search <team> "launch date" [--limit 10]
bazilion memory write <team> decisions.md "We launch on the 3rd."
bazilion memory rm <team> decisions.md      # asks first (--yes to skip)
```

A note's key is its path among the Team's notes and ends in `.md`. The notes are plain files: edit them
with any editor too; search finds a change at its next look.
