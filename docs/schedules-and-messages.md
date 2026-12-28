# Schedules, messages and memory

What Agents do on their own: run on a schedule, message each other, and keep notes a Team shares.
On the web these are in the side panel: **Schedules** and **Mailbox** in an Agent's tab, **Shared
memory** in its Team's, and the exchanges going on in **Connections**. The same from a terminal:

## Schedules

A schedule wakes an Agent with a message: every so many seconds, at the minutes a cron expression
names, or once. It runs in the conversation that was active when it was added, or in the active
one once that one is gone. An Agent sets its own with its schedule tools ("remind me tomorrow at
nine"); when you only say that a task comes back ("every Monday I need the report"), it offers one
and sets it once you say yes. You change or remove any of them. It knows the date and time from its messages: each one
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
[Attention](attention-notifications.md), where **Try again** runs it once more now, in the
conversation it ran in. By default your devices are notified when each run ends
([phone and tablet](phone.md)); a quiet schedule notifies nobody.

An Agent template can hold schedules too, which every Agent spawned from it starts with as its own
([Manage](manage.md)): only repeating ones, since a one-time schedule is tied to its date.
`bazilion agent-template schedule add <template> --cron "0 9 * * 1-5" --message "Plan the day"`
takes the same flags as `schedule add` but `--at`. An Agent saved as a template takes the
repeating schedules you set; one it set for itself only when you tick it, since it then reaches
each new Agent as yours.

## Messages between Agents

Agents of a Team message each other with their mailbox tools, as its
[policy](team-policy.md) allows, and an idle Agent with mail waiting wakes to read it. A request
opens a conversation of its own on the Agent that gets it, titled after its sender and its first
line ("From Ada: Can you check the figures?"), where the rest of that exchange goes too; the
conversation you have open stays as it is. A reply is read in the conversation its question was
sent from ([conversations](conversations.md)).

Each message says where it is:

| State | What it means |
| --- | --- |
| Waiting (unread) | Its recipient has not taken it yet |
| Being worked on | A turn of its recipient has it |
| Answered | Its recipient replied to its sender |
| Read | That turn ended without an answer, or none was asked |
| Failed | That turn failed; its sender is told why, in the conversation it asked from, and that you can try it again |
| Withdrawn | Its sender took it back |
| Stopped | You stopped its exchange, or the turn working on it |

A failed message can be tried again: **Try again** on the failure in the conversation it opened,
or on the message in the recipient's Mailbox, or `bazilion inbox retry <message-id>`. It waits
again as if it had just come, and its recipient takes it in that same conversation, where the
steps of the failed turn are; choose another model for the Agent first when its model is what
failed. The sender is not told to send it again itself, and the answer, when it comes, wakes it
where it asked. Bazilion's word that it failed goes with the retry while the sender has not read
it, and an exchange you stopped is not tried again.

A message being worked on when Bazilion stops is waiting again at the next start. An Agent waits
for what it asked with `wait_for_reply`, which returns as soon as something changes (an answer, a
failure, a state), and takes back a message with `withdraw_message`: one still waiting is never
delivered, and the turn working on one is stopped. It can send files with a message, which the
recipient gets as copies in its own folder (`uploads/messages/<message-id>/`), and read another
Agent's card (`agent_card`: its role, and its identity when they are in one Team) before it
writes. A quiet message (`wake: false`) wakes nobody: the recipient's next turn reads it, and is
never asked to answer it.

```sh
bazilion send <from-agent> <to-agent> "Can you check the figures?"   # as if <from> sent it
bazilion inbox list <agent> [--unread]      # what it received, and where each one is
bazilion inbox show <message-id>            # its text, state and files
bazilion inbox mark-read <message-id>       # it will not wake the Agent
bazilion inbox retry <message-id>           # a failed one waits again, as if it had just come
bazilion team messages <team> [--limit 50]  # every message of a Team's Agents, newest first
```

An exchange is a message and everything sent because of it. It goes on as long as the work needs.
A message its sender already sent the same Agent in the exchange is refused and not delivered,
and the sender is told so; the exchange goes on. You can stop one:

```sh
bazilion team exchange list <team>          # those going on, what is open in each, what it used
bazilion team exchange stop <exchange-id>   # its turns stop; nothing in it is delivered
bazilion inbox stopped <agent>              # the exchanges it was in that were stopped
```

## Shared memory

Each Team has Markdown notes, which its Agents read, search and write with their memory tools.
They are kept in the home (`memory/<team>/`), not in the Team's folder, so a project a Team works
in never gets them in its Git repository, and every backup holds them. Until 0.92.0 they were a `memory/` folder in the Team's folder: the first time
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

### How notes are found

Setup → What Agents can do, **Memory search** says how (`BAZILION_MEMORY_SEARCH`):

- **By their words** (`keywords`): the notes that hold every word of the search first, then those
  that hold some of them, the rarer words counting more. A word also finds longer words that
  start with it.
- **By meaning** (`meaning`): also the notes that say it in other words ("the train leaves on
  Friday" for "when do we travel"), found by an embedding model of about 330 MB.
- **By meaning, reranked** (`reranked`): two more models (about 1.9 GB) widen the question with
  other wordings and put what is found in order of how well it answers. Quick with a graphics
  processor; on a computer without one a search can take many seconds.

A home searches by meaning until you choose otherwise. Its model downloads by itself into
`models/` in the home, once; **How notes are found now**, under the card, shows how far, and
offers **Try again** when a download failed. Until it is there, notes are found by their words.
The card also says whether this computer has a graphics processor the models can use (Apple's
Metal, CUDA or Vulkan): with one it offers **Turn on reranking**; without one, reranking would
take tens of seconds a search, and the card says so. Models a search no longer uses (the
reranker's, once reranking is off) stay until you **Remove them**; choosing **By their words**
removes every model. Whatever the search, "quotes" match a phrase and a word after `-` leaves out
the notes that have it, and a note written a moment ago is found by its words before its meaning
is embedded.

The models run on this computer, and the notes never leave it. Under **Advanced**, the card can
name a provider's embedding model instead (`BAZILION_MEMORY_EMBEDDINGS`, as `provider:model`):
OpenAI or Mistral with the key saved for them, or Ollama, LM Studio or llama.cpp
at their addresses (llama-server started with `--embeddings`), or multi-gufo's embedding model
(`multi-gufo:embed`, as its settings say). The notes are then sent to it to
be embedded, and the reranker and query expansion still run here. Another embedding model embeds
every note again. Until it has, and while a provider does not answer, notes are found by their
words: the card says why embedding failed, and the daemon's log why a search by meaning did.

Each search hit says the line it was found on, with the lines around it from the note's text
(never its front matter); an Agent reads on from there (`memory_read` with `from_line` and
`lines`) rather than the whole note. A folder can say what it holds (`recipes/`: dishes we
cooked and liked), and every hit in it says so too: Agents set it with `memory_folder`, you
under **Folders** in the Team's memory, or with the CLI. A note can start with front matter,
and a search can keep to the notes whose fields match:

```markdown
---
status: open
tags: [garden, tools]
---
# Fix the gate latch
```

```sh
bazilion memory search <team> "gate" --where status=open [--where tags=tools]
bazilion memory folder set <team> recipes/ "Dishes we cooked and liked"
bazilion memory folder list <team>
bazilion memory folder remove <team> recipes/
bazilion memory status         # how notes are found now, the models, and what this computer has
bazilion memory download       # downloads again what failed
bazilion memory remove-models  # removes the models not in use (asks first; --yes)
```

`--where` with a field named twice matches either value; a list field (`tags`) matches when it
holds the value. A note written from the CLI that starts with `---` goes after `--`:
`bazilion memory write <team> fence.md -- "$(cat fence.md)"`.
