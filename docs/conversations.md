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

With a [fallback model](models-and-providers.md#the-fallback-model), a refused reply is answered
instead: a note says who did not reply and why, who answered in its place, and that the next
message goes to the Agent's own model again; each reply the fallback wrote carries its name. When
the fallback fails too, the failure names both. The terminal prints `[fallback: …]` and Telegram
one line.

A conversation that nears the model's [window](models-and-providers.md#context-windows) is summarized during a turn: older messages become
one summary the Agent reads in their place, and the last 20,000 tokens or so stay as they are. It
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

The transcript of each conversation is Pi's session file `agents/<id>/sessions/<conversation-id>.jsonl`;
the database keeps titles and which conversation is active. Backups include both. The requests
[Developer tools](developer-tools.md) record are in `agents/<id>/requests/<conversation-id>/`,
which backups leave out.
