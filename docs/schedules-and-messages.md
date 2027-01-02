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
interval or a one-time schedule, which runs at the next start. A run that a stop of Bazilion cut
short goes on when it starts again ([upgrades](upgrades.md#what-a-stop-does-to-running-work)).
A run that fails shows in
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

Bazilion keeps an index of every Team's notes in the home (`memory/.search.sqlite`), made from
the notes (and from [what was said in conversations](#what-was-said-in-conversations)) and
made again whenever it is gone. Setup → What Agents can do, **Memory search** says how it is
searched (`BAZILION_MEMORY_SEARCH`):

- **By their words** (`keywords`): the notes that hold every word of the search first, then those
  that hold some of them, the rarer words counting more. A word also finds longer words that
  start with it.
- **By meaning** (`meaning`): also the notes that say it in other words ("the train leaves on
  Friday" for "when do we travel"), found by an embedding model.
- **By meaning, reranked** (`reranked`): a reranker then reads what was found and puts first the
  note that answers best. One more model to ask at every search.

The models are your providers': Bazilion runs none itself. Choose them on the same page, from
menus of the models your connected accounts have for it (`bazilion config set` takes one as
`provider:model`):

- **Embedding model** (`BAZILION_MEMORY_EMBEDDINGS`): of OpenAI, Google Gemini or Mistral with
  the key saved for them (`openai:text-embedding-3-small`), or of LM Studio, Ollama, llama.cpp
  (llama-server started with `--embeddings`) or llama-swap at their addresses
  (`ollama:embeddinggemma`, `llama-swap:embed`).
- **Reranker** (`BAZILION_MEMORY_RERANKER`): of llama-swap (`llama-swap:rerank`) or llama.cpp
  (llama-server started with `--reranking`).

Connecting a llama-swap server gives memory search what it has nothing for: the embedding
model, the reranker, and **By meaning, reranked** where how notes are found was never chosen
([connecting takes all of it](models-and-providers.md#connecting-takes-all-of-it)). A search you
set to **By their words** is given nothing, and one set to **By meaning** no reranker.
Disconnected, a search that was reranked with its two models is as before one was chosen.

A server whose list says what each model is for (llama-swap, where its configuration says it,
as multi-gufo's does) has in a menu the models that do it, each also under the other names
the server gives it. LM Studio, Ollama and llama.cpp do not say, so a menu has every model
they list, and one that cannot do it says so when it is asked. A menu with nothing in it names the providers to connect.

Each of the two has a **fallback** beside it (`BAZILION_MEMORY_EMBEDDINGS_FALLBACK`,
`BAZILION_MEMORY_RERANKER_FALLBACK`), asked when the first one's provider cannot answer a
search. Two models' vectors cannot be compared, so the embedding fallback embeds every note
too and keeps vectors of its own, ready when it is needed: each note's text goes to its
provider as well. A model's vectors stay for as long as it is named, as the model or as its
fallback, so the two can change places without a note being embedded again. Without a
fallback, or when it cannot answer either, notes are found by their words, or stay in the
order their words and meaning gave.

A home searches by meaning until you choose otherwise, and by words until an embedding model
is chosen: **How notes are found now**, under the settings, says which models the search asks,
how many notes still wait for each, and what the chosen search still needs. A note's text is
sent to the embedding model's provider once, and what a search finds to the reranker's; with a
local server both stay on this computer. Another embedding model embeds every note again. A
note written a moment ago is found by its words until it is embedded, and so is every note
while no provider answers: the card says why embedding failed and offers **Try again**
(`bazilion memory embed`), the next search tries again by itself, and the daemon's log says why
a search by meaning did, or that a fallback answered instead. Whatever the search, "quotes"
match a phrase and a word after `-` leaves out the notes that have it.

Until 0.100.0 the models ran in Bazilion's own process, from files it downloaded into `models/`
in the home. The first start of a later release removes them and the index they were for
([upgrades](upgrades.md#the-database)). A home that searched by meaning with them finds notes
by their words from then on, and **Attention** says so until you name a provider's embedding
model or choose **By their words**.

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
bazilion memory status         # how notes are found now, the models, and what is still needed
bazilion memory embed          # embeds the notes that wait, after a failure was put right
```

`--where` with a field named twice matches either value; a list field (`tags`) matches when it
holds the value. A note written from the CLI that starts with `---` goes after `--`:
`bazilion memory write <team> fence.md -- "$(cat fence.md)"`.

### What was said in conversations

The same index holds what each Agent's conversations said: every message written to the
Agent and every reply of its own, in all of its conversations (a schedule's runs, a helper's
and those with other Agents among them), a message at a time, under that Agent alone. What
tools were called with and what they printed stays out, and the credentials Bazilion keeps
are taken out. An Agent's `memory_search` then lists two groups: its Team's notes as before,
and under **Earlier in your conversations** the messages of its own conversations that
answer, each with its conversation and its number, from which `recall` reads on. Of the
conversation it is asked in, it lists what a [summary](conversations.md) has replaced: the
rest is still before the Agent. No other Agent is shown them, not one of the same Team
either; `bazilion memory search` and the Team's memory in the web UI show notes alone.

What a conversation said goes only to models on your own servers: LM Studio, Ollama,
llama.cpp or llama-swap, at the address you gave. With an embedding model of OpenAI, Google
Gemini or Mistral, notes are found as you chose and conversations by their words; with one
of each as model and fallback, conversations are embedded by the one on your server.
**Conversations** on the Memory search card and `bazilion memory status` say how many
messages the index holds, how an Agent finds its own, and which of the chosen models are not
sent them.

The index follows the conversations, whose files stay the only truth: the end of a turn adds
what was said in it, a conversation cut back at an earlier message loses what is no longer
in it, and a deleted Agent takes all of its own. An index that is made again reads every
conversation again, in the background, and a server of yours embeds them after the notes.
