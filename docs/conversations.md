# Conversations

Each Agent writes to one active conversation at a time and keeps the earlier ones. Starting a new
conversation gives the Agent an empty history; old conversations and their saved files stay
available to read, rename and continue.

A conversation starts as `Conversation N` and takes its name from the first message you send in
it (the first line, 60 characters at most), unless you named it yourself.

- **Web:** the menu at the top right of the chat lists the Agent's conversations, the newest
  first; **Show older** at its end adds the next ones. Pick an earlier one to read it; **Continue
  this conversation** makes it the active one. The menu also starts a **New conversation**,
  renames the one on screen, and shows its
  [requests to the model](workspace.md#requests-to-the-model) while Developer tools are on or
  it has some recorded. `/new` in the composer starts a new conversation as that item does;
  what you type after it (`/new Plan the launch`) waits in the field for the new conversation.
  A saved file in **Files** links to the conversation it came from.
- **CLI:**

  ```sh
  bazilion conversation list <agent> [--json]
  bazilion conversation show <agent> <conversation-id> [--json]
  bazilion conversation new <agent> [--title "Next task"]
  bazilion conversation rename <agent> <conversation-id> "Weekly report"
  bazilion conversation select <agent> <conversation-id>      # continue an earlier one
  bazilion conversation requests list <agent> <conversation-id> # its requests to the model
  ```

  `conversation requests` also has `show` and `rm` ([Developer tools](developer-tools.md)).

What reaches an Agent goes to its active conversation: a message in the chat, the CLI or its
Telegram topic ([one topic, many conversations](telegram.md#one-topic-many-conversations)).
Four things go to a conversation of their own: a schedule runs where it was set, a follow-up
where it was sent, a reply from another Agent where the question was sent from, also when you
have moved on to another conversation since, and a request from another Agent in a conversation
it opens, titled "From <sender>: <its first line>", where the rest of that exchange goes too
([messages between Agents](schedules-and-messages.md#messages-between-agents)). Such a
conversation is marked in the menu, and opening one does not make it the active one.

Starting or switching a conversation is refused while the Agent is running a turn; try again
when it finishes. A helper's conversation cannot be continued while the helper still works in
it: two writers of one conversation would each lose what the other wrote.

A conversation's pictures (screenshots, photos you send, what an Agent looks at) are kept in it
whole, however many there are: the page loads each one when it comes into view, so a long
conversation full of them opens as quickly as one without. Follow-ups that are already queued
keep the conversation they were sent to. A conversation whose history file is missing or
unreadable cannot be continued.

If the active conversation's history file is missing or unreadable, the chat says so; start a new
conversation to continue. Nothing recreates or replaces a missing history.

Editing the last message in the web chat is refused when the Agent has switched to another
conversation since the page loaded; reload and try again. **Edit** borrows the composer: what you
had typed comes back when you cancel the edit or send it, and text you leave unsent waits in the
composer while you look at another Agent, for as long as the page is open.

A reply you stop with **Stop** ends with `Stopped.`. A reply the model's provider refused (a
usage limit reached, a key refused, the provider down) says which provider and model did not
reply and what the provider said, the same way for every provider, with the way to choose
another model for the Agent; send your message again to retry. In a conversation another Agent's
request opened, there is no message of yours to send: **Try again** gives that request to the
Agent once more ([Messages between Agents](schedules-and-messages.md#messages-between-agents)).
The terminal, Telegram and the
notification on your devices say it in one line: `ChatGPT (gpt-6.2-sol) did not reply: …`. A
refusal the Agent got past by asking again (Pi retries a passing failure twice) is said nowhere.

A turn that a stop of Bazilion cut short (a restart, an update, the computer going off) goes on
by itself when Bazilion has started again. The conversation shows it as an update, **Bazilion
started again**, which opens to what the Agent was told: that the step it was at did not
finish, and to check what it left before carrying on
([agent engine](agent-engine.md#what-a-start-goes-on-with)).

With a [fallback model](models-and-providers.md#the-fallback-model), a refused reply is answered
instead: a note says who did not reply and why, who answered in its place, and that the next
message goes to the Agent's own model again; each reply the fallback wrote carries its name. When
the fallback fails too, the failure names both. The terminal prints `[fallback: …]` and Telegram
one line.

A conversation that nears the model's [window](models-and-providers.md#context-windows) is
summarized: older messages become one summary the Agent reads in their place, and the last
20,000 tokens or so stay as they are. Bazilion has the summary made
[ahead of time](#summaries-ahead-of-time), between two turns; a turn that gets to the
end of the window first makes it itself, and waits meanwhile. It
stays one conversation, with its files and follow-ups; the summarized messages stay in its file.
On the page it opens at what was kept, under a line with **Show the summary** (a turn summarized
while it ran opens one part earlier, with the message that asked for it, so that you can still
edit it; one summarized more than once opens at what the latest summary kept); what came before
is one line for each summary, **Earlier messages**, and **Show them** reads those messages then
([the workspace](workspace.md)). Search finds them, and a result opens the conversation on its
message with the earlier ones shown. The Agent can
reread them too: beside a summary it is told how many messages the summary stands for and that
they stay saved. When the summary leaves out a detail it needs, such as an exact value, a link or
your own words, it searches and reads them with `recall`, a step that shows as **Searched older
messages for …** or **Reread older messages**. A search lists the messages that hold every word
first, then those that hold some of them, the rarer words counting more, so a question written
as a sentence finds something too. The same tool searches the Agent's other
conversations, every message of them, and reads one, when you refer to something said or found
there; it never sees another Agent's conversations. The Agent's memory search finds what its
conversations said as well, beside its Team's notes: every message of its other
conversations, and of this one what a summary replaced
([what was said in conversations](schedules-and-messages.md#what-was-said-in-conversations)).
`/compact` does the same at once, and what
you type after it (`/compact keep the budget figures`) tells the summary what to keep, as
`bazilion agent chat-compact --instructions` does. The meter beside the message box, before
**Send**, says how full the window is (`41k / 272k`), and
`bazilion agent chat-context <agent>` prints the same figure. A reply the full window would have
cut short is redone after the summary.

## A reply in progress, on every device

A turn runs in Bazilion, not in the page that started it. Every page that shows its conversation
follows it as it goes on: the one that sent the message, another tab, your phone, a page opened
halfway through; and whatever started the turn, a message of yours, a terminal, Telegram, a
schedule, a follow-up or something the Agent had left running.

A page that comes to a turn already running is given what was saved since the messages it shows,
and what is on its way: the reply as far as it is written, the steps that run with what each has
printed so far and those that have ended beside them, a summary being made, a command or a
question that waits for you, and what you told the Agent that it has not read yet. From there it
has every word and step as the page that started the turn has them, to the turn's end.
**Stop**, the card of a command or a question that waits, and
[**Tell now**](follow-up-queue.md#tell-a-working-agent-now) work from any of them. A page whose
connection broke joins the turn again.

In a terminal, `bazilion agent watch <agent>` follows the Agent's running turn to its end
(`--conversation <id>` for a turn of another conversation than the active one). It says since
when the Agent has been working and prints what is on its way, then the reply and the steps as
they come: a message of yours is a line that starts with `>`, one told to the turn is
`[told, waiting for the current step: …]` and then `[told: …]` once the Agent has read it, a
command that waits is printed with `bazilion approval allow|deny <id>`, and a question with
`bazilion question list <agent>`. When no turn runs there it says so and ends.
`bazilion agent chat` streams the turn it starts, as before. On a terminal both say
[what the model is at](workspace.md#what-an-agent-is-doing) meanwhile (`… reading 18k tokens,
45%, about 40 s left`), on a line that the next output takes the place of.

A turn can say nothing for a long while: it waits for you, or runs a command that prints
nothing. Its stream is kept open meanwhile, on a page and in a terminal alike. A device whose
session you revoke under **Setup → From other devices** stops reading the turn at once; the turn
itself goes on.

A helper's run is not followed this way: it is not the Agent's turn, and the Agent's **Helpers**
sheet says where each one is.

## Summaries ahead of time

A turn that gets to the end of the window waits while its model writes the summary: minutes,
with a large window on a model of your own, in the middle of the work. So Bazilion has the
summary made before that turn, right after the one that brought the conversation near.

After each turn that ran to its end it looks at how the conversation's turns have filled the
window since its latest summary, which the model says with every reply. When one more turn as
long as the longest of them would reach the point where the conversation is summarized, and
nothing waits for the Agent (a follow-up, a schedule's run, a teammate's message), the summary
is made now, the way `/compact` makes one. The Agent shows as **Working: summarizing the
conversation** meanwhile, and the next turn starts from the summary. The page shows it as any
other summary, and what it stands for stays in the conversation: for you, for `recall` and for
the memory search.

- **A message you send meanwhile waits**, as it would behind a turn, and is read once the
  summary is there. That wait is the one its turn would have had in its middle.
- **Stop ends it**, and what waited behind it starts. A change you make to the Agent or its
  conversation (another conversation, a new one, an edit of your last message, an archive) is
  not held up by it either: the change ends the summary and takes its place.
- **A model on your own server** (LM Studio, Ollama, llama.cpp, llama-swap) answers one request
  after another. There a summary starts only while nothing else runs on that server (no turn, no
  helper, no other summary), and only with the model the turn left loaded: no model is loaded
  for a summary. It gives way to whatever starts on that server.
- **A summary that was ended is not started again by itself**: the conversation's next turn asks
  for it when it ends. None is made after a turn that failed, that you stopped, or that the
  fallback model answered.
- **What it costs.** A summary made ahead is made sooner than a turn would have made it, so a
  long conversation is summarized somewhat more often: up to about twice as often where a single
  turn takes a large share of a small window. A conversation nobody goes on with is summarized
  once for nothing, and so is the work of a summary that was ended.
- An update does not wait for it, and nothing of it is kept in the home: what is being made when
  Bazilion stops is given up.
- A conversation whose model reports no token counts, and a helper's, are summarized only when a
  turn gets to the end of the window.

**Summarize ahead of time**, under **Setup → System**, **Long conversations**, switches it off,
as `bazilion config set BAZILION_SUMMARIES_AHEAD false` does: a conversation is then summarized
when a turn gets there, and that turn waits meanwhile. Switched off while a summary is being
made, that one is ended. It is on unless you switch it off.

## Search

Search finds the messages, yours and the Agents' replies, that hold every word you give, in
every Agent's conversations, newest first. It looks at what a conversation shows, as it reads,
summarized messages included: tool output and a link's address are not searched. A stored credential is never found, and is
taken out of what a result shows.

- **Web:** type three characters or more in **Jump to** (⌘K or Ctrl+K). **In conversations**
  lists the messages found; opening one shows its conversation at that message, marked for a
  moment.
- **CLI:** `bazilion conversation search "launch email" [--agent <id or name>] [--limit 20]
  [--json]` prints each message's Agent, conversation and time, the text around the words, and
  the command that shows the whole conversation.

## API

| Route | |
| --- | --- |
| `GET /api/conversations/search?q=launch%20email[&agent=<id>][&limit=20]` | Messages holding every word, newest first (at most 50); `truncated` when more matched |
| `GET /api/agents/:id/conversations?limit=20&offset=0` | Newest first, with `selectedId` (the active one) and each one's `usage` ([usage](usage.md)) |
| `POST /api/agents/:id/conversations` | `{title?}`: start a conversation and make it active |
| `GET /api/agents/:id/conversations/:conversationId` | Its messages (409 when its history is unreadable) |
| `PATCH /api/agents/:id/conversations/:conversationId` | `{title}`: 1–200 characters |
| `POST /api/agents/:id/conversations/:conversationId/select` | Make it the active one (409 while a turn runs or when its history is unreadable) |
| `GET`, `DELETE /api/agents/:id/conversations/:conversationId/requests` | The requests sent to the model, while [Developer tools](developer-tools.md) record them |
| `GET /api/agents/:id/turn[?conversation=<id>][&after=N&at=<time>][&live=only]` | The Agent's running turn, a line each (NDJSON): first `joined`, with the turn, the messages saved after the first N the reader shows and what is on its way (`live`), then the turn's frames to its last. 204 when no turn of that conversation runs (the active one without `conversation`); `live=only` leaves the saved messages out |
| `POST /api/agents/:id/tell` | A message for the turn that runs ([follow-up queue](follow-up-queue.md#tell-a-working-agent-now)) |

The transcript of each conversation is Pi's session file `agents/<id>/sessions/<conversation-id>.jsonl`;
the database keeps titles and which conversation is active. Backups include both. The requests
[Developer tools](developer-tools.md) record are in `agents/<id>/requests/<conversation-id>/`,
which backups leave out.
