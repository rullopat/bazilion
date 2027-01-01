# The web workspace

The web UI opens on one screen, the workspace (`/`): your Teams and their Agents on the left, the
open Agent's conversation in the middle, and everything about the work on the right. Agents and
Teams have no pages of their own: what used to be the Agent and Team pages is here.

## What is where

- **The top bar** has **Jump to** (⌘K on a Mac, Ctrl+K elsewhere), then three places:
  **Attention** with the number of open items ([attention](attention-notifications.md)),
  **Manage** for Agents, Teams, templates and skills ([manage](manage.md)), and **Setup** for
  models, tools and connections. The person icon at the end holds the theme (light, dark or the
  same as the computer), notifications on this device (see below) and **Log out**.
- **The overview** fills the middle while nothing is open: who is waiting for you, who is
  working, every Team with its members, the latest files from every Team, and the Agents that were
  active last. A Team opens from its name in the list (the arrow beside the name folds its Agents
  away and back), and its page shows its members with what each is doing, its views,
  **Today** (its day at a glance: hand-offs and replies between its Agents, files delivered,
  conversations worked in, questions and approvals waiting, newest first; `bazilion team today
  <team>` prints the same), its latest files and what its Agents said to each other lately. A
  Team without Agents says what a Team is for and offers **Add an Agent**; its views wait until
  it has Agents. The button at its top right shows or hides the side panel, as above a
  conversation.
- **The list on the left** shows every Team with its Agents: a Team is a band with its name in
  bold, its Agents the rows under it, each with its picture. The band of the Team in view has an
  outline, and is tinted, as an open Agent's row is, while the Team's own page is what is open.
  Under an Agent's name, one line says what it is doing: `Waiting for you: a question`, `Waiting for you: a command to approve`,
  `Working: writing theme.js` ([what it is at](#what-an-agent-is-doing)), `Follow-ups paused`,
  `2 new files` or `New activity`. An idle Agent has its name alone. A Team's header sums its Agents up (`1 waiting · 2 working`), or says how
  many there are (`4 Agents`) while none waits, works or has news. **New** spawns an Agent or a
  Team template, or registers a Team; the menu beside an Agent renames or archives it, and the
  menu beside a Team opens its **Team settings** in the side panel or deletes it, with the Agents
  it has, after saying what goes ([Teams](manage.md#teams)).
  Teams and their Agents are in your order: drag a Team by its name, or an Agent within its
  Team, or use **Move up** and **Move down** in the Team's and the Agent's menus. A new Team goes
  at the end, a new Agent at the end of its Team. The order is kept in Bazilion, so every browser,
  Manage and `bazilion team list` / `agent list` show it; `bazilion team order <team>…` and
  `bazilion agent order <team> <agent>…` set it from a terminal (those named first, the others
  after them as they were). Jump to keeps its own order. A grip shows on the row you point at.
  The handle on the list's right edge, a faint line with a grip at its middle, makes it wider or
  narrower (drag it, or the arrow keys when it has the focus; a double-click puts it back); the
  width is kept per browser. Unsent text is kept per Agent for the tab, a reload included.
- **The conversation** is the chat with the open Agent. Each message shows the time it was sent
  under it (point at it for the whole date), and a line before the first message of each day
  says **Today**, **Yesterday**, the weekday within the last week or the date, in your browser's
  language and time zone. Tool calls read as steps (`Ran`, `Read`, `Wrote` with the lines added
  and removed); click one for its input and output. A script the Agent ran is captioned with
  what its first line says it is for (**Ran the script** `Compare the three offers`), or with
  the tools it called when it says nothing (**Ran a script that called** `web_fetch ×3`);
  opened, it lists the calls it made, ✓ for each that worked, with what each worked on, before
  what it returned. A message to a
  teammate is a hand-off card with what that teammate is doing now, or `not sent` when the call
  failed. Files an Agent delivers show
  where they were delivered as what they are, and open in the [viewer](results.md#the-viewer); so
  do the files you send, and a path the Agent names in its reply is a link to that file. When a
  turn wrote files, **Review changes**
  opens their diff. A question from the Agent has one button per choice. While an Agent waits on
  you, its step and the line under the conversation say `waiting for you` in amber, as the list
  does; green and `working` mean it is working. **Edit**, under your last message, appears on
  hover and replaces that turn. With a Speech model chosen, the speaker under an Agent message
  reads it aloud; with a Transcription model, the microphone beside the paperclip dictates
  ([speech](speech.md)). A teammate's message that woke the Agent shows open: who wrote it, a
  request or a reply, and its text, with what Bazilion told the Agent folded under it. Going to another Agent and back opens the conversation where you
  left it (at the end if you were at the end), for as long as the page is open. When a
  conversation nears the model's window, older messages are summarized to make room. The
  conversation then opens at what was kept, under a line that says so (**Show the summary**
  shows what the Agent reads in place of the rest). What came before is one line for each time
  it happened: **Earlier messages**, from when to when, and how many. **Show them** reads them
  then and puts them under that line; **Hide them** takes them away again. The Agent can still
  search and reread them ([conversations](conversations.md)). While the Agent works on the
  conversation, **Send** is **Tell now**: the Agent reads what you send after the step it is
  at, and **Queue follow-up** beside it keeps the message for after the turn
  ([follow-up queue](follow-up-queue.md#tell-a-working-agent-now)). Beside the message box,
  before **Send**, a meter says how full the model's window is: its figures (`41k / 272k`; just
  the window until the first reply after a summary) over a bar as wide as they are, amber past
  80%. The figures are never cut. The box
  keeps the room to write in: where the row does not hold both (a phone, or a working Agent's
  three buttons beside an open side panel), the meter and the buttons go under the box. It is
  as tall as what is written in it needs at the width it has, up to a few lines, also when that
  width changes under a draft: a turn that starts or ends, the side panel, the window.
- **The bar above it** names the Agent, its Team and its model, and holds the conversation menu:
  read an earlier conversation, continue it, start a new one, rename one, and **Requests to the
  model** while Developer tools are on or the conversation has some recorded. It lists the newest
  conversations; **Show older** adds the next ones. An Agent that gave
  itself another name in its IDENTITY.md shows it too (`Trip Planner · Juniper`);
  the Agent tab offers to make it its name. Within a Team every Agent has its own name. In a
  narrow column (beside the list and the side panel, or on a phone) what does not fit on the
  bar's line goes to the next, in this order: the Agent and its Team, the model, then the
  conversation menu with the panel button; none of them is cut.
- **The side panel** has five tabs, the **Agent** tab only while an Agent is open. **Agent**: model and reasoning, saved as soon as you pick
  them with an **Undo**; the Team it belongs to; the ways into its SOUL.md, ROLE.md and IDENTITY.md
  (**Soul and identity**), schedules, mailbox,
  background jobs, helpers, skills, secrets, Telegram topic and browser, each saying what it holds
  (the counts come from `GET /api/agents/:id/counts`; a list is read when its sheet opens), and
  its requests to the model as the conversation menu has them. **Team**: members (left out beside a Team's own overview),
  About you in this Team (its own notes; [About you](about-you.md)), shared memory (its notes,
  and under **Folders** what each folder holds), settings,
  and the Team folder behind **Show the folder**.
  **Connections**: who may message whom and what they said lately. **Changes**: what the Team's
  workspace changed since a commit, shown only when the Team folder is a Git repository. **Files**:
  what its Agents delivered, by kind and by whom, with the same filters as the gallery. The panel
  remembers its last tab, and stays shown or hidden as you left it when you open another Agent or
  Team; the button at the top right of a conversation or a Team's page shows or hides it.
- **Three full-width views** take the place of the conversation, with the list folded to avatars:
  the Connections map ([Team Policy](team-policy.md)), Changes ([change review](change-review.md))
  and the Files gallery ([results](results.md)).
- **Sheets** open over the workspace for the deeper pages: an Agent's schedules, mailbox,
  jobs, helpers, skills, secrets, Telegram topic, browser and requests to the model; a Team's notes about you,
  memory and settings (its name, which **Rename** changes, its folder, its Telegram topic names,
  **Save as a Team template** and **Delete this Team**).
  They are built from the same cards and fields as Setup and Manage.

On a narrow screen the list, the conversation and the panel take turns: pick an Agent to see its
conversation, and open the panel from the bar. Below 1,280 pixels the panel covers the page like
a dialog: Escape closes it and the page behind it cannot be reached until then. Its tabs scroll
sideways, keeping the open one in view. Above the list,
**Waiting for you** names the Agents waiting on a question or a command, up to three, with a link
to Attention for the rest.

## Requests to the model

With **Developer tools** on (Setup → System, `BAZILION_RECORD_REQUESTS`), Bazilion records what
it sends the model, and **Requests to the model** in the conversation's menu (or the Agent tab)
shows it for the conversation on screen. One bar per request, oldest first, splits its prompt
tokens into those the provider read from its cache and those it processed again; a ▾ over a bar
marks a start that changed, or another model, after which nothing could come from the cache. A
turn whose first bar is processed whole lost the cache. Point at a bar, or move along them with
the arrow keys, for its figures; a click or Enter opens it. The list says each request's time,
model, prompt with its share from the cache, output, how long it took and to the first token,
and how it started (`Same start`, `Changed at tools › schedule_add › description`). The request
opened shows **Contents** (its tools, system prompt, messages and settings with their sizes,
each opening to its value, and what changed since the request before), **Change** (where its
start first differs from the request it was compared with, and the value there: the words both
share at its start and at its end, and between them what it was, struck through, and what it is
now, underlined) and **Body** (as sent, with **Copy** and **Download**). **Delete these
requests** removes them; the conversation stays. The sheet loads again when the Agent's turn
starts or ends. With Developer tools turned off, a conversation keeps what was recorded, and the
menu and the Agent tab still lead to it, to read and to delete, until it is deleted.

## Live

The workspace, the top bar's count, the tab title and Attention update as things happen: the
daemon pushes what every Agent is doing and what is open in Attention over one event stream
(`GET /api/events`), so a question shows the moment it is asked. One tab per browser holds the
stream and shares it with the others. While it cannot connect (an older proxy, a daemon
restarting) the pages ask every few seconds instead, and the stream is tried again.

What another source adds to the open conversation (a teammate's message, Telegram, a schedule, a
follow-up, the terminal, another tab) shows at once, and is marked for a few seconds. A turn
that another source started there is followed while it runs, the reply as it is written and
each step as it happens, as on the page that started it
([conversations](conversations.md#a-reply-in-progress-on-every-device)). A command or tool such
a turn wants approved shows its card here as it asks, and the card goes once it is answered
elsewhere or its turn is stopped. If you were at the end you
follow it; if you had scrolled up you stay where you are. Nothing you are writing changes: the draft
and its attachments stay, and an open **Edit** holds what arrives until you send or cancel it;
sending it then replaces nothing, the new messages show, and your text stays in the field.

At the end of a conversation you follow it: what comes in, a reply as it is written included,
keeps you there. You leave the end by going up more than a couple of lines, and nothing takes you
back down while you scroll up, also while a reply is written. What you open in the conversation
(an Agent's steps, a summary) stays where you opened it: when that puts the end out of view, you
have left it too.

Scrolled up, a round button over the end of the conversation takes you back down. It shows as
soon as the end is more than a couple of lines below you and stays until you are back there or
press it. When messages came in below you, whoever added them, it says how many
(**2 new messages ↓**) and goes to the first of them, and once more to the end. What counts as new is what arrived since you were last at the
end, in this page; sending a message takes you to the end.

At the right of a conversation, its **timeline** stands for all of it that is on the page: a
mark for each message of yours, a line where a day starts, a ring where earlier messages were
summarized, and a handle for what is in view. Point at a mark and it says when the message was
written and how it starts; click, and you are there. By keyboard, Tab reaches the timeline, the
arrow keys (and Home and End) go from mark to mark, and Enter goes to the one that has the
focus. An earlier conversation you are reading has its timeline too.

The timeline is the conversation's scroll bar, and the only one beside it: drag the handle, or
press the rail beside the handle and the marks, and the handle comes to the pointer. A press
that starts on a mark and leaves it drags the handle too. Held still, the handle keeps the
conversation where it is while a reply is written below. The wheel scrolls the conversation
over the timeline as over the text, and the keys and a finger scroll it as in any page.
**Timeline** in the conversation menu hides it and brings it back, for this browser. Hidden, and
on a phone, which does not show it, the conversation has the browser's own scroll bar. A
conversation that fits its view has neither marks nor handle.

The stream also carries a digest of the Teams, Agents and templates. When it changes, because a
Team or an Agent was added, renamed, moved or archived from the CLI, by an Agent or in another
tab, the page loads its lists again: nothing needs a reload.

**Notify me on this device**, in the person menu, turns on notifications for this browser, after
the browser asks you. When an Agent starts waiting for you, or ends a turn of a conversation with
you, and no Bazilion page has the focus on any device, a notification names the Agent and the
question, the command or the start of its reply; clicking it opens the conversation. They arrive
also while Bazilion is closed, sent through the browser's push service
([phone and tablet](phone.md#notifications) says what that means, and lists the devices).
Browsers offer notifications on `https://` addresses and on this computer (`127.0.0.1`,
`localhost`) only, and a browser that blocks them for the site is said so in the menu. A browser
without a push service is notified by an open tab instead, for what waits for you: these come
with the live updates, so none are shown while the stream is down.

Where the browser has no Web Locks (an `http://` address other than this computer), each tab has
its own stream while it is visible and lets go of it when hidden, so hidden tabs do not take up
the browser's few connections to the server. A stream ends within 20 seconds of its session being
signed out or expiring.

## The Agent in the workspace

An Agent can also act on the workspace (`screen`, `theme`, `progress`, `canvas`):

- **`screen`** opens a side-panel tab, a full-width view, or one of its sheets (schedules, jobs,
  helpers, …), or closes them, in the tabs that show its conversation; a tab showing something
  else is left alone. **`theme`** switches those tabs to light, dark or the computer's setting.
  The Agent is told when no browser was connected to see it.
- **`progress`** puts a card of steps in the conversation (to do, doing, done, failed, each with
  a line) for a long task; later calls update that card in place, so a task has one card. On
  Telegram the card is one message, edited.
- **`canvas`** shows a small HTML page in the chat, in the sealed frame of
  [results](results.md#the-viewer), or an SVG drawing as a picture, saved under Files.

## Jump to, and the keyboard

**Jump to** lists the Agents waiting for you first, then those working, then actions (a new
conversation with the open Agent, adding an Agent, switching the theme, the keyboard shortcuts),
the other Agents by when they were last active, recent conversations, Teams, the open Team's
views and the Manage and Setup pages. Type to narrow it down; Enter opens the one highlighted,
also when you press it before the lists have arrived. Three characters or more also search the
conversations: **In conversations**, last, lists the messages holding every word typed, and
opening one shows its conversation at that message, marked for a moment
([conversations](conversations.md#search)).

| Keys | |
| --- | --- |
| ⌘K or Ctrl+K | Jump to (in a [Markdown editor](#writing-markdown), a link) |
| `?` | The list of shortcuts |
| `/` | Write to the open Agent |
| ⌥↓ ⌥↑, or Alt+↓ Alt+↑ | The next or previous Agent in the list |
| ⌘. or Ctrl+. | Show or hide the side panel |
| ← or → | The previous or next file in the [file viewer](results.md#the-viewer) |

The keys without ⌘ or Ctrl wait while you type in a field or a list or menu is open.

## Writing Markdown

About you, a Team's notes, its memory notes, a skill's `SKILL.md` and an Agent template's files
are written in one editor. It edits the Markdown itself, so what is saved is what you typed:
nothing is rewritten on the way, which matters because Agents read these files as written.

- **The toolbar**: heading (`#`, then `##`, `###`, then plain text again), bold, italic,
  bulleted, numbered and check lists, link, quote and code (a block when the selection spans
  lines). Bold, italic, code, the lists and quote take their marks off when pressed again.
- **Keys**: ⌘B or Ctrl+B bold, ⌘I or Ctrl+I italic, ⌘K or Ctrl+K a link (there, not Jump to),
  ⌘F or Ctrl+F find and replace. Enter goes on with a list; Tab puts an item under the one
  above it and Shift+Tab takes it back; elsewhere Tab indents. **Escape then Tab** leaves the
  text. In a dialog the first Escape is the editor's and the next closes the dialog.
- **Pasting an address over selected words** makes them a link.
- **Write, Split and Preview**: the preview is drawn as messages are in the chat. Where there is
  no room for two columns (a phone, a narrow side panel), Split shows the text alone.
- **The outline** (its button beside Write) lists the headings; picking one goes to it.
- The editor grows with its text and the page scrolls; it never scrolls inside a small box.

Its code is fetched only by a page that shows it. Should it fail to load, a plain text box takes
its place, and the text can still be written and saved.

## The browser tab

The tab names the page, most specific first (`Mira · Launch — bazilion`, `Images · Setup —
bazilion`), and puts the number of things waiting for you in front (`(1) Quill · Launch —
bazilion`), so another tab tells you an Agent needs you.

## The address

Everything on screen is in the query string of `/`, so a link lands on the same screen:

| Parameter | |
| --- | --- |
| `agent` | The Agent whose conversation is open |
| `team` | The Team in view when no Agent is open |
| `panel` | `agent`, `team`, `connections`, `changes`, `files`, or `none` to hide the panel |
| `view` | `connections`, `changes` or `files`: a full-width view of the Team |
| `conversation` | An earlier conversation to read |
| `file`, `result`, `note` | The changed path, saved file or memory note that is selected |
| `shown`, `path` | The saved file, or the open Agent's file by its path, in the viewer |
| `section` | The open sheet: `soul`, `schedules`, `mailbox`, `jobs`, `helpers`, `skills`, `secrets`, `telegram`, `browser`, `requests`, `user-md`, `memory`, `settings` |

[Attention](attention-notifications.md) items link here, for example
`/?agent=<id>&section=schedules`. A link to an Agent that no longer exists says so above the
list and leaves the Agent out of the address, with what was about it (its conversation, tab and
sheet).

## What an Agent is doing

While an Agent works, the green line under its conversation (`Scout is working: …`) and the one
under its name in the list (`Working: …`) say what it is at, and change as it goes on:

| The line | What it means |
| --- | --- |
| `waiting for qwen4-35b, 12 s` | Its model was asked and has said nothing yet, for that long. |
| `loading qwen4-35b: loading weights, 45 s` | A llama-swap server loads the model first; the stage is the server's own word. |
| `reading 18k tokens, 45%, about 40 s left` | A llama.cpp or llama-swap server reads what it was sent: how much of it is new to it, how far it is, and how long the rest takes at that pace. |
| `thinking`, `writing its reply` | The model reasons, then writes. |
| `writing a script`, `writing the script “Compare the three offers”`, `writing a command`, `writing theme.js` | The model writes a call; a long file or script takes a while. |
| `running a command`, `running the script “Compare the three offers”, reading example.com` | The call runs; a script says which of its own calls it is at. |
| `drawing an image with gpt-image-2`, `loading qwen-image-2: loading weights` | A picture, music, a voice or a transcription asks a model of its own: that model, its fallback once that has stepped in, and its load on a llama-swap server. |
| `asking again after a failure (1 of 2)` | The provider failed and the request is made again. |
| `summarizing the conversation` | Older messages are summarized to make room. |

Under a conversation the line shows while the model is waited for, reads, thinks or writes a
call; while a step runs, the step itself says so, with what it prints. The list says all of it.

Every provider's model is waited for by name, with the seconds, and says when it thinks, writes
and calls. How far a request has been read is said by the servers that report it when asked:
llama.cpp's `llama-server` and llama-swap in front of it or of Gufo. LM Studio, Ollama and the
hosted providers say nothing before their first word, so the line stays at `waiting for …`
meanwhile. None of it costs a token or a request to a model: it is what the provider and the
server send anyway. An Agent is asked to start each script with a comment that says what it is
for, a few words it writes with the script; a script without one is captioned with what it
called.

`bazilion activity` prints the same (`working: reading 18k tokens, 45%, about 40 s left`), a
call by its tool's name (`working: bash pnpm test`, and
`working: codemode Compare the three offers > web_fetch https://example.com` for a script's own
call). In a terminal, `bazilion agent chat` and `bazilion agent watch` show it as a line that
the next output takes the place of; what is piped or kept in a file holds none of it.

## What "new" means

`2 new files` and `New activity` compare an Agent with what this browser last saw of it: opening
an Agent's conversation marks it seen. The markers live in the browser, not in the daemon, so
another browser has its own.

## Outside the browser

```sh
bazilion activity [--team <team>] [--json]     # every Agent's state, as the list shows it
bazilion team messages <team> [--limit 50]     # what a Team's Agents said to each other
```

`GET /api/activity` returns one entry per Agent that is not archived: whether a turn runs and
what it is at (`now`: its model asked, loading, reading, thinking or writing, or the call that
runs), how many questions and shell approvals wait, how many follow-ups wait and whether its
queue is paused, when its conversation last changed and how many files it has saved.
The web UI gets the same entries pushed over `GET /api/events` (see [Live](#live)) and reads
this route every three seconds only while that stream is down. A model that is waited for comes
with the seconds it has been waited for by then (`waited`); the stream sends nothing for a
second that passed, so a reader of it counts them on. `GET /api/teams/:id/messages?limit=100` lists the
messages a Team's Agents sent and received, newest first, and marks nothing read.
