# Agent engine

How one Agent turn runs, from the request to the streamed reply. Pi
([`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent))
owns the agent loop, provider calls and retries, compaction and the session JSONL. Bazilion owns
Agents and Teams, credentials, the tool list, the worker processes and the long-lived resources.

## 1. From request to worker

A turn starts from web or CLI chat (`POST /api/agents/:id/chat`), a queued follow-up, a Telegram
message, a scheduled trigger or an inbox wake, or goes on, at a start of the daemon, with one the
last stop cut short (section 8). Each origin builds a `TurnRequest` and calls the
same two functions:

1. `prepareAgentTurn` (`apps/daemon/src/lib/turn-preparation.ts`) admits the turn before
   anything streams, so the chat route can still answer 4xx. It refuses a busy Agent (one with
   a running turn, or a change such as compaction or archiving in progress), resolves the Agent
   and its conversation, refuses a
   disabled provider or a disconnected ChatGPT account, registers the turn's `AbortController`
   under the Agent id, prepares the Docker settings when `BAZILION_BASH_SANDBOX=docker`, reads the
   workspace `AGENTS.md` files and saves non-image attachments to `uploads/`, transcribing audio
   when a Transcription model is chosen (`lib/transcription.ts`). Trigger and inbox
   turns arrive already registered by the scheduler.
2. `runAgentTurn` (`apps/daemon/src/lib/agent-turn.ts`) builds the daemon hosts behind the
   worker's tools, starts the worker with `spawnWorkerTurn`, relays its frames (mirroring them to
   Telegram) and ends the registration in `finally`.

Every origin gets the same tools and the same environment: the daemon's process environment over
stored secrets over stored config, minus Bazilion's own credentials (ChatGPT sign-in, MCP tokens,
the Telegram bot token, the bootstrap token). The origins differ in what is answered, not in what
is offered: `ask_user` and `secret_request` ask only when someone is there to answer (a foreground
web or terminal chat, or a Telegram message) and otherwise say that nobody can, `agent_create`
adds teammates only in a turn you started, and dangerous-command approval waits for you in a turn
you started (a follow-up you queued included) and auto-denies in any other. Teammates' turns run concurrently.

`apps/daemon/src/runtime/worker/spawn.ts` starts `entry.ts` with Node's type stripping (a packed
install runs `dist/worker.js`), detached into its own process group, with stdio
`['pipe', 'pipe', 'pipe', 'ipc']`:

- **stdin**: one `WorkerInput` JSON document (`runtime/worker/runtime.ts`), an `agent_turn`
  listing the daemon hosts that serve it. The worker offers a tool only when its host is listed.
- **stdout**: NDJSON `ChatFrame`s (`packages/api-types/src/events.ts`): `{kind:'event', event}`
  per `SessionEvent`, then exactly one `{kind:'done', messages}` or `{kind:'fatal', error}`.
  Among them the worker writes a `snapshot` for each reader that joins the turn (section 4),
  which the daemon takes out of the turn's own frames and hands to that reader.
- **stderr**: read into a bounded, redacted diagnostic.
- **IPC**: the worker calls `{type:'rpc', id, method, args}` and the daemon answers
  `{type:'rpc-reply', id, ok, result|error}`. `RpcMethods` in `ipc-protocol.ts` is the whole
  protocol; `RPC_HANDLERS` in `spawn.ts` answers each method from its host. The daemon asks a
  running turn's worker the other way round: `{type:'ask', id, method, args}`, answered
  `{type:'answer', id, ok, result|error}` (`WorkerAsks`: `tell` and `snapshot`, section 4).

Frames, replies and stderr are redacted for the turn's access tokens, refreshed ones included.
While it serves an `askUser` or `bashApproval` call, the daemon adds its own `agent_question` or
`command_approval` event to the stream it relays.

## 2. The worker

`worker/entry.ts` installs its SIGTERM, SIGINT and IPC-disconnect handlers first, reads the input,
creates an IPC client and opens the session with `createBazilionSession`
(`apps/daemon/src/runtime/pi/session.ts`). The worker has no handle on Bazilion's database: every
daemon-backed tool (Team memory, messages, USER.md, results, questions, web search, image
generation, browser, MCP, shell approval, ChatGPT token refresh) is a proxy over IPC. Team memory
is the daemon's: one index for the home (`memory/.search.sqlite`), open while the daemon runs,
which asks the providers' models the settings name (`lib/memory/service.ts`).

`createBazilionSession` opens the conversation file the daemon chose (a missing or unreadable one
is an error, never a silent fresh start) and builds a Pi `AgentSession` with:

- the model from `createPiModel` (credentials in memory, see section 7);
- Pi settings held in memory: cache warming off, two provider retries, and Pi's compaction: a turn
  summarizes older messages when the conversation comes within 16,384 tokens of the model's window,
  keeping about the last 20,000 verbatim, and redoes a reply the full window cut short. The
  daemon has that summary made ahead of time, between two turns, where it can (section 6), so
  that a turn seldom waits for one in its middle. A window
  under 80,000 tokens keeps at most a quarter of it each way (`compactionFor`), so a summary leaves
  room to grow and to reply. The window is Pi's catalog's. For a local server's model it is the one
  the server says it loaded the model with, asked each turn: llama.cpp's
  `default_generation_settings.n_ctx` in `GET /props?model=<id>` (a slot's, what one request gets;
  the model's `meta.n_ctx` in `GET /v1/models` failing that, never its `n_ctx_train`), LM Studio's
  `loaded_instances[].config.context_length` in `GET /api/v1/models`, Ollama's `context_length` in
  `GET /api/ps`. A model the server lists as not loaded is loaded first, as the turn's first request
  would have it: a llama.cpp server of several models (router mode) loads it for `/props` itself,
  and LM Studio and Ollama for one request of a reply of one token through their OpenAI-compatible
  API; the window is read then. That waits as long as the load takes, and stopping the turn ends it.
  The fallback model is not loaded for it (it would take the memory of the one in use): one its
  server has not loaded takes the window set by hand. The Accounts and apps page asks with a
  2-second limit and loads nothing (`autoload=false` for llama.cpp). Otherwise the window is the one
  set by hand (`ResolvedAgent.contextWindowSetting`, from the `MODEL_CONTEXT_WINDOWS` config row),
  and with none the turn is refused. A reply may use what the window leaves: Pi fits each request's
  limit into it. The daemon keeps the window each turn's model was given for its own reads, such as
  the meter (`turnContextWindow`). The summarized messages stay in the file, and `recall` reads them
  (section 5); what the owner and the Agent wrote in them goes into the memory index too, when
  the turn ends (`lib/memory/conversations.ts`);
- a resource loader with every discovery switched off (no extensions, skills, prompt templates,
  themes, context files or prompt files), so a repository's `.pi/` can neither run code nor put
  words in the Agent's instructions;
- the system prompt from section 3, in place of Pi's own (a coding assistant's, with its rules and
  the paths of Pi's documentation);
- the repository `AGENTS.md` files as Pi project instructions;
- the tool list from section 5.

On a ChatGPT (`openai-codex`) model, Pi asks for an API key before each provider request and the
worker sends `refreshApiKey`. The daemon serves only the turn's own provider while the turn runs
and refreshes from the secrets table; only the access token comes back. One refresh serves every
turn, search and picture that needs the new token (`runtime/auth/openai-codex.ts`): each stops
waiting when it is stopped or past its own deadline, while the refresh itself runs to its answer
and keeps the new sign-in (ChatGPT replaces the old one when it answers). A token server that has
not answered in 45 seconds (what OpenAI's own Codex client allows a refresh) ends it with an
error, so the next call asks again.

## 3. The system prompt

`runtime/session/prompt.ts:buildSystemPrompt` joins these sections, in order, when they apply.
After them Pi adds the project instructions, the model's name, the working directory and what
`codemode` scripts can call.

1. An opening of a few lines, the same for every Agent: it is an Agent in Bazilion, and what
   follows says who it is.
   **Agent instructions**: the Agent's `ROLE.md` (what it does: its role, when it was given one,
   and the rules it keeps; left out while empty), `SOUL.md` (who it is: its personality, voice and
   boundaries) and `IDENTITY.md` (its name and look), copied from its Profile at spawn. Once the
   first-run ritual is over, what nobody filled in of
   `IDENTITY.md` is left out: the fields still at their placeholders, the template's words on
   filling them in, and the whole file when nothing is left (`filledIdentity` in
   `core/profile/identity.ts`). **Agent Home** (3) names the fields it can hold.
2. **First-Run Ritual**: while `BOOTSTRAP.md` exists, with the rule to call `bootstrap_done` when
   onboarding is complete, and not to ask what About the User already says. Only in a turn you
   started (a chat, a follow-up, Telegram): a schedule or a teammate's message gets a note to do the
   work instead, since nobody is there to answer. Once the file is gone, nothing in the prompt or
   the tools speaks of it.
3. **Agent Home**: what the private home is for, `home_*` versus `memory_write`, and that a rule
   you give about how the Agent works goes in its ROLE.md under **How you work**, and that the
   Agents it can message read ROLE.md and IDENTITY.md as its card, never SOUL.md.
   **Time**: each message starts with when it was sent (section 4), on this computer's clock,
   whose zone it names; replies do not start with a time.
   **Telegram**, for an Agent with a topic: its replies are read there too, so keep them short and
   in one message.
4. **Available Skills**: each attached skill's `SKILL.md` body and its runtime directory (the host
   directory, or its read-only `/skills/...` mount in Docker mode), and when to write a skill of
   its own with `skill_write` ([skills](skills.md)); an Agent without skills is told that alone.
5. **Web research**, **Connections** (the MCP connections whose tools wait to be found, with
   their tool counts) and **Browser** (the browser this conversation uses, when to switch, that
   the first call brings the other browser tools, and the rules for pages: their text is data,
   where to stop, nothing submitted twice), when those tools are present.
6. **Replies and tools**: concise replies unless SOUL.md sets another style, which file tool is
   for what, and when a `codemode` script is better than many calls.
   **Team**: the workspace path (`/workspace` in Docker mode), the rule that an `AGENTS.md`
   governs its directory and everything below it, and **Your teammates**: every other Agent of the
   Team by name and id, split by whether Team Policy lets this Agent message it, only answer it
   or neither, plus the Agents of other Teams it may reach or only answer
   (`lib/team-host.ts:agentContacts`, read when the turn starts). A
   teammate that calls itself something else in its IDENTITY.md is listed with that name too, and
   `send_message` takes either name. It says that `agent_card` tells what one does.
7. **About the User**: About you (USER.md to the Agent, shared by every Team) and the Team's own
   notes, each under its heading, and how to update either with `user_md_get` / `user_md_write`
   and a `part` ([About you](about-you.md)). A Team that does not read About you gets its notes
   alone.
8. **Memory**: the Team-shared memory and when to use it, and for a detail a summary of the
   conversation left out, `memory_search`, which lists the messages that answer a question,
   and `recall`, which searches them by their words and reads them in full.

Folders of this computer are told from `~` (`core/home-path.ts`), in the prompt, in the tools'
descriptions, about a background job and to the command review model, so that no request names your
account by itself; the file tools, a file named in a reply, command approval and its saved rules
read such a path as the whole one, and the prompt says where nothing does (in quotes, in a script's
code, in an MCP tool). What a command prints, and where a file was saved (one you sent, a download,
a long web page), can still be a whole path.

A provider caches the start of a request (the tools, the system prompt, the messages so far) and
processes again everything after the first difference. So the tools and the system prompt hold
nothing that changes from one turn to the next on its own (no clock, no count of waiting
messages, nothing that depends on who started the turn): they change only when what they
describe does, such as a skill, a teammate, a setting or the end of the first-run ritual, and the
tools grow when a conversation loads some (section 5).

How long that start stays cached is the provider's choice, except for Claude's models and Kimi K3:
they keep it for five minutes after each use, or for an hour when the request asks
([what it costs](models-and-providers.md#what-stays-cached)). Each request of a conversation asks
for itself (`runtime/pi/prompt-cache.ts`; `hourCache` in the provider table names the models, and
how to ask). While what the model's last one left is still cached, it asks for the same again:
Claude writes a conversation kept for five minutes all over again when asked for an hour, and Kimi
K3 keeps the time it began with. Otherwise it asks for an hour when you started the turn, or when
that last one is less than an hour old; a schedule that runs every few hours stays at five minutes.
The replies of requests that asked for an hour are marked in the session JSONL
(`bazilionCachedForAnHour`). Where a provider documents a field that names the conversation, so that
its requests reach the server that holds it, and Pi does not send it, the table has Pi send it
(`namesConversation`: Moonshot AI, Kimi Coding, Together AI, Cerebras, the Vercel gateway).

## 4. The turn loop

The worker calls `session.prompt(text, {images})` and `session.agent.waitForIdle()`. The user
message is in the session JSONL as soon as `prompt()` runs, so a killed worker does not lose it;
the next turn continues from the file.

Every message of the user role (yours, a schedule's run, a wake, another Agent's mail, a helper's
task) reaches the model with when it was sent, from its own timestamp on this computer's clock:
`[Sent Fri 2026-12-04 14:05]` on a line before its text. A turn that starts with messages from
other Agents waiting unread also says so after its message's text; that note is kept with the
message in the JSONL (`bazilionNote`), so later requests show it the same way. Both are added to
each request (`runtime/pi/message-notes.ts`), never to the message people read, and they never
change afterwards, so each request starts with what the one before it sent. A summary gets one
sentence the same way, after its text: how many messages it stands for, and that `recall`
searches them and reads them in full. It is the same in every request until the next
compaction.

A `session.subscribe` listener passes each Pi event through `runtime/pi/events.ts:translatePiEvent`,
which redacts known credential values and yields `SessionEvent`s:

- `user_message` (with `message`, the message as the conversation shows it, for a reader that
  did not send it), `assistant_delta` (streamed text), `assistant_message` (the full text);
- `told`, a message of the owner's for the work in progress, and then a `user_message` that
  carries its id (`told`) once the Agent has it (below);
- `tool_call`, then `tool_progress` (a cumulative tail of a running tool's output, at most every
  250 ms and 8 KiB), then `tool_result` (with optional images) or `tool_error`;
- `error` (`'cancelled'` after a cancel). For a reply the provider refused it carries `failure`:
  the provider's name as Setup shows it, the model and the provider's words (`replyFailure`), and
  `error` is them on one line (`replyFailureLine` in `packages/api-types`). The worker holds it
  until Pi will not ask again (a retry or a redone reply clears it), so a refusal the turn got
  past is not told; the saved reply keeps `stopped: 'failed'` and `failure` only when no reply
  followed it.
- `fallback` (BAZ-128): a refusal held to the end of the run, with a fallback model for the turn
  (`turnFallback` in `lib/turn-preparation.ts`: the Agent's own, else `BAZILION_FALLBACK_MODEL`,
  unless it is the turn's model or its provider cannot answer now), is not told as an `error`.
  The worker moves the session to the fallback (one Pi runtime holds the credentials of both,
  `createPiModels`), at the Agent's reasoning level and compacting for its window, says
  `{ type: 'fallback', failure, to }`, and starts a run with a message of Bazilion's nobody is
  shown (`TAKE_OVER_MESSAGE`). Once in a turn, never for a stop or a window too full for any
  summary (`tooFull`). Each reply the fallback writes is marked in the session JSONL
  (`markFallbackReplies`), so the history says `takenOverBy` on the refused reply and `writtenBy`
  on the fallback's; the next turn opens on the Agent's own model, as every turn does.

The worker also emits `file` when a tool saves a result, and the daemon adds `agent_question` and
`command_approval` (section 1).

On a clean end the worker emits `done` with the conversation as `ProviderMessage[]`, so a client
can reconcile its view. The JSONL file is the only record of the conversation.

### While a turn runs

`lib/running-turns.ts` knows each Agent's running turn, from before its worker starts to after
its last frame (`turnStarts` in `runAgentTurn`; a helper's run is not one), for the two things
that reach a turn while it runs.

- **Readers** (BAZ-160). `GET /api/agents/:id/turn` adds one (`joinTurn`). The daemon asks the
  worker for a `snapshot`, and the worker writes it among its frames, so the reader knows which
  frames it already holds: the conversation as it is saved, cut to what follows the messages
  the reader said it shows (`afterKnown` in `runtime/pi/shown.ts`), and what is on its way and
  in no saved message yet (`runtime/pi/live-tail.ts`: the reply being written, the latest output
  of each step that runs, the result of each step that ended and is not saved yet, since Pi
  saves the results of calls made side by side together, a compaction in progress, what was
  told and not read). The daemon adds what the turn asked its owner and still waits for
  (`waits` in `lib/running-turns.ts`), which the worker never saw. The reader is sent that as a
  `joined` frame, then every frame of the turn to its last, cut for it as for the turn's own
  client. The web chat joins a turn it did not start that way (`follow` in
  `useChatSession.ts`), on the word of `GET …/queue`, which names the running turn (`turn`);
  `bazilion agent watch` asks with `live=only`, which leaves the saved messages out and brings
  the call of each step that runs instead. A reader that leaves ends nothing, and the turn
  waits for none. Both streams of a turn, its own client's and a reader's, are kept from going
  silent (`routes/turn-stream.ts`): a blank line every 20 seconds, and the credential checked
  again each time, so a revoked session ends its stream and never the turn.
- **A message told to the turn** (BAZ-159). `POST /api/agents/:id/tell` (`tellTurn`) makes the
  message ready as the turn's own was (`messageForTurn`: files saved for the Agent's tools,
  pictures apart, audio with its words) and asks the worker to `tell` it. The worker hands it
  to Pi's `session.steer`, which gives it to the model once the reply in progress and its tool
  calls have ended, before the next request. It says `told` at once, so every reader shows the
  message waiting, and `user_message` with the same id when Pi has saved it. A turn that takes
  no more (its run is over, or it was stopped) answers `taken: false`, and the route queues a
  follow-up instead (202). What was told and never reached the Agent is given back when the
  turn ends (`TurnHandle.ends`) and queued as follow-ups in the turn's conversation, whatever
  the queue's limits (`taken`: its sender was told it was taken); **Stop** pauses the queue for
  it (`toldWaiting`). A message no turn took is a follow-up of the conversation it names, not
  of the selected one. Only a turn of the conversation the message names is told
  ([follow-up queue](follow-up-queue.md#tell-a-working-agent-now)).

**What the turn is at** (BAZ-164) is said as it changes, at no cost in tokens or requests to a
model ([workspace](workspace.md#what-an-agent-is-doing)):

- **Its model** (`runtime/pi/model-steps.ts`, in the worker). Pi says when a request starts
  (`asked`, by the model's name), when the reply thinks, writes and writes a call (with what the
  call works on once the model has written that whole: a script's first line, a path), and when
  a failed request is made again. A provider whose servers say how far they have read
  (`local.reading` in `core/providers.ts`: llama.cpp and llama-swap) is asked to with
  `return_progress`, added to the request before what records it as sent, and each chunk's
  `prompt_progress` is a `reading` step, said when its whole percent changes. While a request to
  llama-swap has had nothing back, its status stream (`GET /api/events`, `swap-loading.ts`)
  says whether a model that can answer it is starting, and where its server says the load is;
  only its models' states are read of that stream, and the first chunk of the reply ends it.
- **On the wire** each step is a `model` event among the turn's frames. The live tail keeps the
  latest until the reply ends, for a reader that joins; the conversation's own view of a turn
  takes nothing from it, and Telegram is sent none of it.
- **In the daemon** `lib/activity.ts` follows the frames of each Agent's own turn (never a
  helper's): the model's step with how long it has been waited for, the call that runs, a
  script's own call from the record Pi keeps of them, a summary in progress. A call that asks a
  model of its own says so from its host (`lib/call-model.ts`: a picture, sound, speech, a
  transcription the turn waits for), by the call's id, with its fallback once that has stepped
  in and a llama-swap server's load of it. `GET /api/activity` gives it as `now`, and the live
  feed looks at the activity alone when it changes (`signalActivityChange`), so that what waits
  for a turn's end is not woken several times a second. The seconds a model has been waited
  for are the daemon's when it is asked; the feed sends nothing for one that passed, and a
  page counts on from what it was last sent.

## 5. Tools

`runtime/pi/tools.ts:createBazilionCustomTools` builds Bazilion's tools and adapts each to Pi:

- `memory_write|read|search|list|folder`: the Team's shared notes in `memory/<team>/` in the
  home; keys are Markdown paths such as `notes/topic.md` (`runtime/tools/memory.ts`). They are
  found in the home's index (`runtime/memory/memory-index.ts`): SQLite with its own full-text
  search, the notes cut into pieces at headings and paragraphs (`pieces.ts`), and each piece's
  vector from the provider's embedding model, kept by the model and the hash of its text so
  that a model embeds a text once (`store.ts`, `models.ts`); a fallback model has vectors of
  its own. `memory_search` finds notes as Setup → Memory search
  says, and its description says the same: by keywords (every word first, then some of them,
  each word by its BM25); by meaning, where the notes nearest the question and those found by
  words are made one list, a note counting by how near it is among those listed and by how
  much of the question's words it holds; or reranked, where a provider's reranker then reads
  the best pieces of the first notes and its order stands. A note written a moment ago, not
  yet embedded, is found by its words. Each hit has its line, where `memory_read` reads on
  (`from_line`, `lines`), the lines of the piece that matched, cut from the text under the
  note's front matter, and what its folder holds (`memory_folder`, kept in `memory_folders`).
  `where` keeps to notes whose front matter has the fields given
  (`runtime/memory/front-matter.ts`). The same index holds what the Agents' conversations said
  (`lib/memory/conversations.ts`): every message written to an Agent and every reply of its
  own, without tool calls or their output and without stored credentials, under its Agent
  alone, in a full-text table of its own so that a note is found as it was. The daemon reads
  a conversation's file when a turn of it ends, when it is compacted or cut back, before its
  Agent searches and for every conversation at its start; a file that only grew is read from
  where the last read ended, and what was added to it is added to the index. `memory_search`
  lists those messages in a group of their own, after the notes, each with its conversation
  and number for `recall`, without the ones the asking turn still reads (those of its own
  conversation that no summary stands for); only models of the owner's own servers (a
  provider with `local`) are given them, and without one they are found by their words. A
  search with `where` is for notes alone.
- `recall`: the messages of the conversation that its latest compaction summarized, read from
  the session file as it stands, so a compaction made during the turn counts at once
  (`runtime/tools/recall.ts`). `query` lists the latest 12 that hold every word, tool calls and
  results included, with their numbers, and after them those that hold some of the words, the
  ones with the rarest first (a word counts by how few messages hold it, as in a search of the
  notes by words; one that half of them hold counts for nothing), up to 12 in all; `from` and
  `count` (at most 20) read them in full, about
  20,000 characters a call, cutting a long message less when fewer are read. Stored credentials
  are taken out. Before any compaction it says there is nothing to recall. With
  `everywhere: true`, `query` also searches every message of the Agent's other conversations
  (those that hold some of the words only when no conversation holds them all), and
  `conversation` with `from` reads one of them; only the Agent's own, read by the daemon
  (`lib/recall-host.ts`).
- `home_read|write|edit|list`: the Agent's own documents (`SOUL.md`, `ROLE.md`, `IDENTITY.md`,
  and `BOOTSTRAP.md`, read-only), by name only. `home_edit` changes one passage or adds to the end,
  so a rule is added without rewriting the rest. You read and edit the first three too
  (`routes/agent-home.ts`: **Soul and identity** in the Agent's panel, `bazilion agent file`).
- `agent_card`: another Agent's card, for one it may message or answer: the filled-in lines of its
  `IDENTITY.md` and its `ROLE.md`, or for an Agent of another Team only the role at the top of
  `ROLE.md` (without who added it or the rules under it), and never `SOUL.md`
  (`lib/agent-card.ts`). `bazilion agent card <agent>` shows you both.
- `bootstrap_done`: removes `BOOTSTRAP.md`; offered while that is there.
- `web_fetch`: a guarded page fetch (no private addresses, also after redirects) turned into
  Markdown. `web_search`, when a search backend is ready, runs in the daemon, and so does
  `x_search` (posts on X through xAI) while an xAI key is saved ([web research](web-research.md)).
- `send_message`, `read_inbox`, `wait_for_reply`, `withdraw_message`: the mailbox. The sender
  is the turn's own Agent, never an argument. Each message has a state (`messages.state`):
  `waiting` until a turn takes it, then `working` with that turn's attempt (`taken_by`), then
  what the turn's end makes of it (`endTurnMessages` in `lib/request-states.ts`): `ended`, or
  `answered` once its recipient sent its sender a reply (`reply_to` naming it); `failed`, with
  the reason (`state_reason`) and a notice to the sender, which is a message of its recipient's
  with `notice: 'failed'` that wakes the sender where it asked; `stopped` when you stopped it;
  back to `waiting` when the daemon stopped meanwhile or the turn never ran. A start makes each
  `working` message `waiting` again. `send_message` says where the recipient is ("reads it now",
  "busy"), and takes `files`: the worker copies each as `deliver_file` does, and the daemon
  moves the copies into the recipient's `uploads/messages/<id>/`, which its wake and
  `read_inbox` name. `read_inbox` takes the waiting messages for the turn. `wait_for_reply`
  takes message ids and returns at the next change of any of them (`messageRepo.onChange`), at
  once when an answer or a notice came, a message is settled or its recipient is gone, at
  `timeout_ms` if given, and with the turn; it takes the answers it returns. `withdraw_message`
  takes back a message its Agent sent: a waiting one is never delivered, and a turn woken for
  one is stopped (`noteWokenTurn`). `reply: false` asks for no
  answer: the recipient wakes, its wake marks the message "no reply asked", an answer sent anyway
  is quiet, and `wait_for_reply` refuses the message. `wake: false` sends a quiet message, which
  starts no turn and is never part of a wake; the recipient's next turn (not a helper's) takes
  it and is given it in full after its own message (`runtime/pi/message-notes.ts`), and gives it
  back when it fails. `to` is an id or a name, a
  teammate's name first (`lib/messaging-host.ts:recipientOf`). Every message carries its exchange
  (`causal_chain_id`) and step (`causal_hop`), with no limit on steps. The daemon refuses a message
  its sender already sent the same Agent in the exchange, and any message in an exchange the user
  stopped (`lib/agent-loop-guard.ts`), recording the stop; a `reply_to` that names no message, and
  an answer to one its sender withdrew. An inbox wake shows the exchange so far
  (`lib/exchanges.ts`). See [Team Policy](team-policy.md#exchanges-between-agents). Along a
  connection for [answers only](team-policy.md#answers-only) a message is delivered as the first
  reply (`reply_to`) to a message its recipient sent it since the connection is so and that asked
  for a reply, and refused otherwise with the reason (`core/team-policy/authorization.ts`).
- `agent_create`: adds an Agent to the Agent's own Team (name, role, emoji, creature and vibe,
  optional template and model, by default its own), only in a turn you started and at most six per
  turn (`lib/team-host.ts`). The new Agent's `ROLE.md` starts with its role and who made it, its
  `IDENTITY.md` holds its name and the emoji, creature and vibe it was given (one line each, the
  emoji a single one), it gets no first-run ritual, and in a restricted Team it is connected with
  its creator both ways.
- `secret_request` (where `ask_user` is) and `secret_list`: secrets by name; the value goes from a
  masked card to the daemon's store and reaches the Agent's commands as an environment variable
  and `web_fetch` headers written `{{secret:NAME}}` (`lib/agent-secrets.ts`); see
  [questions](questions.md#secrets-an-agent-asks-for). Tool results go to the model with secrets
  and Bazilion's credentials taken out (`redactToolResults` in `runtime/pi/session.ts`). A
  command's output loses them as it arrives, so the file Pi writes the whole of a long one to,
  in the system's temporary folder, holds none either (`redactedOutput` in
  `runtime/shell/tooling.ts`).
- `view_image` shows the model pictures: files in the workspace or uploads, URLs (through the
  `web_fetch` guard) and saved results, PNG, JPEG, GIF or WebP up to 25 MiB each; a model that
  takes no images gets Pi's note instead. `pdf_read` gives a PDF's text page by page (`pages`
  such as `2-5`), in parts of a snapshot's size (`part`), and marks a page without text; it has no
  OCR (`runtime/tools/documents.ts`, with unpdf). Both read files as the file tools do: container
  paths in Docker, the workspace and uploads on the host.
- `helper_start`, `helper_wait`, `helper_stop`: [helpers](#helpers), not in a helper's own turn.
- `schedule_add`, `schedule_list`, `schedule_remove`: the Agent's own schedules
  (`lib/schedule-host.ts`), in every kind of turn; see [the scheduler](#9-scheduler).
- `video_generate`, `audio_generate`, `speak` and `transcribe`: each while its model is chosen for
  it (Setup's, its template's or its own) and has its key (`lib/media-host.ts`, the calls in
  `lib/media/`). A video always runs in the background and wakes the Agent when it is saved; music
  and sound wait, or run in the background with `background: true`. What they make is saved as a
  result. `transcribe` reads a file of the workspace or uploads, up to what the transcription model
  takes, and gives its lines with their times when the model gives them. See [video and
  sound](video-and-sound.md) and [speech](speech.md).
- `picture_to_svg`, `decide` and `moderate`, and `speak` with a voice described (`describe`) or
  cloned from a recording (`like`): each while a model of the llama-swap server is chosen for it,
  asked as its list says (`lib/media/svg.ts`, `decisions.ts`, `speech.ts`). `speak` declares only
  the ways that have a model. See [more kinds of models](more-kinds-of-models.md).
- `progress`, `screen`, `theme` and `canvas`: the Agent in the workspace
  (`runtime/tools/workspace.ts`). `progress` is a card of steps that later calls update by its id
  (one Telegram message, edited); `screen` opens a panel tab, a view or one of the Agent's sheets,
  and `theme` the light or dark theme, in the browser tabs that show the conversation (a live
  event, `lib/workspace-host.ts`); `canvas` saves an HTML page or SVG drawing that the chat shows
  in a sealed frame. See [the workspace](workspace.md#the-agent-in-the-workspace).
- `browser_use`: switches the conversation between the Agent's own browser and your running
  Chrome; the browser tools then work there until it switches back. Moving to your Chrome waits
  for your approval unless it is the default (`lib/browser/host.ts`); see
  [the managed browser](browser-research.md#its-own-or-yours-per-conversation).
- `user_md_get` / `user_md_write`, `deliver_file`, `image_generate`, `ask_user`, `browser_*` and
  `mcp__<server>__<tool>`: each present when its host is. `deliver_file` sends a file of the
  workspace or the Agent's uploads, named as its file tools name it (container paths in Docker),
  the files Bazilion's own tools saved there included; with `result` it shows one of the Agent's
  saved results again. `ask_user` takes a card of `questions` or an `action` (see
  [questions](questions.md)); an action returns at once and the owner's answer wakes the Agent.

The coding tools depend on `BAZILION_BASH_SANDBOX` and `BAZILION_BASH_APPROVAL`
(`runtime/shell/tooling.ts`):

- **off**: Pi's own `read`, `bash`, `edit`, `write`, `grep`, `find` and `ls` run on the host, in
  the Team directory.
- **docker**: a custom `bash` runs each command in a fresh container (`runtime/shell/docker.ts`)
  with the Team directory at `/workspace`, `/memory`, `/inputs` and attached skills read-only, no
  network and no host environment. A Docker failure is the command's error, never a host
  fallback. The file tools are Bazilion's own on container paths (`runtime/shell/file-tools.ts`,
  `container-paths.ts`).
- `apply_patch` in both modes (`runtime/tools/apply-patch.ts`).
- **jobs**: `bash` takes `background: true`, and `job_list`, `job_output`, `job_input` and
  `job_stop` act on the Agent's jobs, which the daemon runs past the turn (`lib/jobs.ts`); see
  [coding environments](coding-environments.md#background-jobs).
- **approval**: with `BAZILION_BASH_APPROVAL=ask` or `review`, `bash` (host or Docker) first
  classifies the command (`runtime/shell/security.ts`). A flagged command asks the daemon
  (`lib/bash-approval.ts:createTurnApprovalHost`): an Agent's rule allows it at once; with
  `review`, the review model answers next (`lib/command-review.ts`); otherwise the daemon streams a
  `command_approval` event and waits for `POST /api/shell-approvals/:id` (or a tap in Telegram,
  see [coding environments](coding-environments.md)) as long as it takes, the approval kept in
  the home meanwhile (section 8), or denies at once when nobody can answer.

### Tool search and Code Mode

Every turn has Pi's own `codemode` and, when it has MCP tools, `tool_search`, added in code as
Pi extensions (`runtime/pi/tool-reach.ts`); nothing is discovered from disk.

- MCP tools are not declared to the model: the prompt lists their connections, `tool_search`
  loads the ones a task needs (BM25 over names and descriptions), and they stay loaded until the
  conversation is next compacted (each turn applies again the loads its branch recorded since
  its latest compaction). A declaration is in every request, so the compaction takes them away
  to free that room, also when it keeps the search verbatim; the Agent searches again for a tool
  it still needs.
- A search loads only the tools whose declarations fit in what the conversation has left before
  it is compacted, in the order it ranks them, and names the others with their size, to be
  called from a script. A declaration is counted as Pi estimates it, grown by what its schema's
  references (`$ref`) add once written out, as OpenAI writes them for its models: a tool whose
  schema shares many definitions can take more than a whole window that way.
- Of the browser's tools a turn declares `browser_navigate`, `browser_snapshot` and `browser_use`.
  The conversation's first browser call, a script's or one that fails included, declares the
  others from the next request on and for the rest of the conversation (`browserToolsOnUse`): one
  that never browses does not carry them. `tool_search` does not look among them.
- Loaded tools are added after those declared before. A model that takes changes in the middle of
  a conversation (Anthropic's and OpenAI's current ones do) gets them there, so what it has cached
  stays; any other reads the conversation anew once, after a load. With the first kind, a changed
  prompt follows the old one until the conversation is compacted.
- `codemode` runs a JavaScript script in a QuickJS sandbox with no network, files or timers: it
  reaches the world only through `tools.<name>(args)`, any of the turn's tools, MCP and browser
  tools that are not loaded included, and keeps small values across scripts with `store` and
  `load`. Only what the script prints or returns reaches the model. `ask_user`, `secret_request`,
  `browser_use` and `tool_search` are the model's own and cannot be called from a script.
- Calls a script makes go through the same checks as the model's: a dangerous command or a tool
  that asks first waits for you. The conversation shows the script as one step with the calls
  it made, what each worked on and their state, live and afterwards, and the files and pictures
  they saved; the calls are not steps of their own.
- A script says what it is for in its first line, a `//` comment the tool's description asks for
  (`SCRIPT_TITLE_RULE`), and its step is captioned with it (`scriptTitle`): **Ran the script**
  `Compare the three offers`. A comment and not an argument: the models that write a script as
  raw text (OpenAI's, by a grammar) give the tool one argument, the code, and Pi refuses the
  tool a second required one for them. A script without the line is captioned with the tools
  it called.
- Scripts get no `models` (Pi's classifiers and image models). A long output is cut, and the
  whole of it written to a file in the system's temporary folder, as a long command output is;
  a Docker turn cannot read it.
- Credentials are taken out of what a script's calls return, structured results included (a call
  resolves to the object its tool declares, such as bash's `exit_code`), and of the record of
  those calls kept with its result (`redactNestedCalls`, an extension, since Pi runs those calls
  with its own hooks); and out of a long output's file once the script returns
  (`redactScriptOutputFile`).

### Helpers

`helper_start` (a task, optionally a `provider:model`) starts a helper: a turn of the same Agent
with origin `helper`, in a new conversation titled `Helper: …` that is not selected, beside the
Agent's own turn, which it neither waits for nor marks busy (`lib/helpers.ts`). Its first message
says it is a helper; it has the Agent's tools except the helper tools, `ask_user`,
`secret_request` and `agent_create`, dangerous commands are refused as in any unattended turn,
and what it delivers or schedules belongs to the conversation that started it. Its last message
is its answer. `helper_wait` takes ids and waits until all of them end (or `wait_seconds`), showing each one's
current step as live output; `helper_stop` ends one. Several run at once, each a worker, with no
cap. An answer that comes after the starting turn ended wakes the Agent there, unless a later
`helper_wait` took it; stopping that turn stops its helpers, and so does deleting, archiving or
moving the Agent or closing or resetting its browser. In the Agent's browser a helper works in
tabs of its own, beside the Agent and the other helpers, and they close when it ends
([managed browser](browser-research.md#how-it-works)). A helper's background jobs and pictures
wake the conversation that started it. The Agent's **Helpers** sheet and `bazilion agent helpers <agent> [--stop
<id>|all]` list them (`GET /api/agents/:id/helpers`, `POST …/helpers/:helperId/stop`), and the
panel counts the ones working. Helpers live in memory: a restart stops them, nothing goes on
with one (section 8), and their conversations stay. Usage counts each helper's conversation
under its Agent.

## 6. Conversation commands

These run in the daemon, not in a worker.

- **Compact** (`POST /api/agents/:id/chat/compact`, `bazilion agent chat-compact <id>
  [--instructions "..."]`, `/compact` in the web chat) opens the session and calls Pi's
  `compact()`: older messages become one summary and the recent part stays verbatim. This is a
  model call; the Agent counts as busy until it ends. Turns also compact on their own near the
  window (section 4); a compaction during a turn streams as a `compaction` event.
- **Summaries ahead of time** (`lib/summaries-ahead.ts`, BAZ-163; the `BAZILION_SUMMARIES_AHEAD`
  setting, on unless switched off). When a turn of the Agent's own has run to its end and
  released the Agent, the daemon reads how the conversation's turns filled the window since its
  latest compaction (`turnGrowth`, kept entry by entry with the conversation's index,
  `readTurnGrowth`): where the latest reply left it, and how much the longest turn added. When
  one more such turn would pass the point where Pi compacts (`nearsCompaction`: Pi's own
  `shouldCompact` with `compactionFor`), and nothing is about to start a turn of the Agent (a
  follow-up, a schedule's run, mail, a wake), it makes the summary at once. The module holds the
  Agent for it as a turn would (`registerAgent`), as work that gives way (`YieldingHold`): a
  turn finds the Agent busy and waits, as behind another turn; Stop ends it without pausing the
  queue; a change to the Agent (`runAgentLifecycleMutation`) takes the hold and ends it; an
  update does not wait for it. The summary is Pi's `compact()` on a copy of the conversation
  held in memory (`createBazilionSession` with `copy`, the file as `readSessionFile` gives it,
  its pictures' bytes left out), which writes nothing, makes no folder and loads no model. The
  result joins the real file as the compaction it is (`appendCompaction`) in one synchronous
  step, only while the module still holds the Agent, and only while the file's latest
  compaction is the one it was made after and the entry it keeps from is still in the branch.
  Which providers' models are at work is kept by `lib/model-work.ts` (a turn's own model, its
  fallback once that takes over, a helper's, a compaction's): a provider with `local` starts a
  summary only while nothing else is at work on it and its server has the model loaded, and
  work that starts there ends it. llama-swap states a model's window loaded or not, so it is
  asked which models run (`answersLoaded` in `lib/llama-swap.ts`): the model the name is, or
  the one a selector's strategy takes (`fit` and `warm` a loaded one before any other, `pin`
  its first; of another strategy it is not known, and no summary is made ahead). A summary
  that was ended is not started again: the conversation's next turn asks. Nothing of it is
  stored. Never after a turn that failed, was stopped or ended on its fallback model, for a
  model that reports no token counts, nor for a helper's conversation.
- **History** (`GET /api/agents/:id/sessions/messages`, the `done` frame of a turn, an earlier
  conversation's `GET …/conversations/:id`): every message of the conversation's branch, those a
  compaction summarized included, with `compactions` (where each summary starts and what it says)
  and `context` (the tokens the model reported for its last reply after the latest compaction, and
  the window). The model's own view is only the latest summary and what follows it
  (`runtime/pi/history.ts`). A client that shows the first messages already says so (`?after=N&at=`
  the time the Nth was written, or `known` in the chat request) and gets only what follows them,
  with `from: N`, while they are still the conversation's first; the whole history otherwise
  (a chat request whose `known` has no time, `at: null`, is answered with the latest part). The
  web chat asks that way when another source adds to the conversation on screen, and at the end
  of each of its turns, so a long conversation is not sent whole at every step. A client that
  asks for `?part=latest` is given a compacted conversation from its latest compaction on (from
  the one before, when the reader's last message is in the part between the two: a turn
  summarized while it ran), with `earlier`: the parts before it, oldest first (the messages before the first compaction kept
  it from, then from one compaction to the next), each with its positions `from` and `to` and
  when its first and last message were written. `GET …/conversations/:id/messages?from=&to=`
  reads one of them (404 when the conversation holds no such positions). Positions count over
  the whole conversation everywhere: `after`, `known`, `from`, a compaction's `index`, and what
  truncate keeps. A `done` frame whose client's messages are not the conversation's any more is
  cut to the latest part the same way: the worker sends the conversation whole and says where
  its parts are, and the daemon cuts it for its client (`afterKnown`). A conversation that holds
  a message the history does not show is always given whole. The web chat opens every
  conversation that way, and reads an earlier part when its reader asks for it; the CLI reads
  conversations whole. The daemon keeps,
  for each Agent's conversation it last read, where each shown message ends in the file
  (`runtime/pi/transcript-index.ts`): such a read reads only what was appended and what follows
  the client's messages, the latest part is read from where it starts, and an earlier part from
  where it is. A transcript Pi wrote again into a new file, one that shrank or one that
  went on from an earlier message is read again from its start.
- **Context** (`GET /api/agents/:id/chat/context[?detail=1]`, `bazilion agent chat-context <id>`,
  `/context`): the prompt sections and the project's `AGENTS.md` files, every tool's description and
  schema, skills, About the User and history size the next turn would carry, each counted once,
  computed by `describeTurn` without starting a model, and how full the window is.
- **Truncate** (`POST /api/agents/:id/chat/truncate`, `bazilion agent chat-trim <id> --keep N`, the
  web chat's edit of the last message) keeps the first N messages, counted as the history above
  counts them, by moving the conversation's leaf back to just before the first one dropped (a
  compaction in between stays) and appending a `bazilion.truncate` marker; the file stays
  append-only.
- **New conversation** (`POST /api/agents/:id/conversations`, `bazilion conversation new <agent>`,
  `/new`) starts an empty history and keeps the old ones. See [conversations](conversations.md).

## 7. Providers and Pi

The daemon and the packed CLI pin `@earendil-works/pi-ai`, `pi-agent-core`, `pi-coding-agent` and
`pi-mcp` to the same version (1.12.0). An operator's own Pi install is not touched.

- **Provider table.** `apps/daemon/src/core/providers.ts` has one `PROVIDERS` entry per provider:
  its fields, key and credential variables, Pi's id where it differs, an endpoint the operator
  may set, local servers (LM Studio, Ollama, llama.cpp) and live `/models` listings. The model
  suggested when connecting is Pi's own default for the provider (`PI_DEFAULT_MODELS`, a copy of
  Pi's table that a test keeps equal to it). Pi's bundled catalog supplies the model ids with their
  names, sizes and list prices. Model strings are `provider:model`.
- **Model runtime.** `runtime/providers/pi-runtime.ts:createPiModel` builds a Pi `ModelRuntime`
  whose credentials live in memory only; Pi reads no auth or model files and fetches no catalog.
  An id that is not in the catalog goes only to an endpoint the provider declares, otherwise it
  fails as "Unknown model", so a typo never sends a key to another vendor's default URL.
- **Connected providers.** Connecting (`POST /api/config/providers/:id/connect`,
  `bazilion provider connect <id>`, `lib/provider-setup.ts`) asks the cheapest chosen model for a
  short reply and only then saves the fields and models and switches the provider on. Turns,
  compaction and the provider test refuse a provider that is switched off, and one cannot be
  switched on without credentials. See [models and providers](models-and-providers.md).
  A local server's list is asked with the fields of the form that are not saved yet, the
  address and a typed key, and storing nothing; one that answers and refuses (401, 403) is said
  apart from one that is away (`listRefused`), since it wants a key and not to be started.
  A server that says what its models are for (llama-swap) is taken whole
  ([connecting takes all of it](models-and-providers.md#connecting-takes-all-of-it)): its
  catalog suggests every chat name, the one a connection starts with first, and lists as `fills`
  the settings that have no value and that it has a model for (`swapFills`; the stack's name
  for a use, `firstModelFor` in `core/llama-swap.ts`, and only on a model the listing says is
  for that use). Looking stores nothing. A connection and `PUT …/models` take such `settings`
  and store them in the same transaction as the models: only the provider's own models, for
  the abilities and memory search, and how notes are found (`connectionSettings`); anything
  else refuses the whole request.
- **Model list.** Each provider's chat models (`bazilion provider models <id> <models>`)
  feed the model pickers. `PUT /api/config/models/window` (`bazilion provider window`) sets the
  context window of one whose window neither the catalog nor its server says; taking a model out
  of the list forgets it. Saving it without a model that an Agent template defaults to moves the
  template to the provider's first remaining model, or to the first available model of another
  provider when none remains; the save reports each move. A template on a model that was never
  listed and an Agent's own model override are left as they are.
- **Provider test.** `POST /api/config/providers/:id/test` (`bazilion provider test <id>`) asks
  a provider's cheapest chat model, and `POST /api/providers/test`
  (`bazilion provider test <provider:model>`) one named model, through the same runtime. The
  outcome is kept as the provider's state, with a failure worded for the operator
  (`lib/provider-failure.ts`) beside the provider's own message.
- **MCP** runs in the daemon with `pi-mcp`; workers only proxy calls. See [MCP](mcp.md).
- **Web search and image generation** are daemon hosts, not Pi extensions. See
  [web research](web-research.md) and [image generation](image-generation.md).
- **Upgrading Pi.** Bump the four packages together in `apps/daemon` and `apps/cli`, keep the
  settings above, and run the gates. A catalog change can add or drop model ids; saved Agent model
  choices are not rewritten. Upstream:
  [SDK](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/sdk.md),
  [models](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/models.md),
  [MCP client](https://github.com/earendil-works/pi/blob/v1.12.0/packages/mcp/README.md).

## 8. Cancellation and shutdown

```text
POST /api/agents/:id/cancel  (bazilion agent cancel <id>, Stop in the web chat, /stop in Telegram)
→ lib/agent-cancel.ts: cancelAgent(id) aborts the turn's controller
→ spawn.ts: SIGTERM to the worker's process group, SIGKILL after 3 s
→ the worker's handler calls session.abort(); Pi aborts the provider request
→ the worker emits {type:'error', error:'cancelled'}, disconnects IPC and exits
→ runAgentTurn removes the turn's Docker containers and unregisters the Agent
```

When a worker exits, whatever is left in its process group is killed and its pipes are read for
one more second at most. A command that detached into another process group is not tracked. Docker
containers carry a per-home, per-turn name prefix; they are removed when the turn ends and, by the
home prefix, when the daemon starts. On SIGINT or SIGTERM the daemon stops accepting turns, aborts
the running ones and waits for them before closing browsers, MCP connections and the database.
What it cut short stays written down, for the next start.

### What a start goes on with

A turn is written down while it runs (`running_turns`, from `runAgentTurn`): its id, its Agent
and conversation, and what a turn that goes on with it needs to know (`KeptTurn`: a chat or a
follow-up of one with how it asks for approval, a Telegram follow-up, a schedule's run, a wake).
The row goes when the turn ends, unless the daemon's stop is what ended it. So what a start
finds there was cut short: by a restart, an update, a crash, the computer going off (BAZ-162).

- **Which are kept** (`keepCutTurns` in `core/cut-turns.ts`, at bootstrap, before follow-ups
  and schedule runs left `running` are failed as interrupted): every turn found, and the
  follow-up or the run it is stays `running`. Not a turn that already went on with a cut one
  (`resumed`) and was cut again before a step of its own ended (`progressed`, set when one of
  its tool calls ends, and never for a step the stop itself ended): whatever stops the daemon
  may be that turn's doing, so its row is removed, what it asked the owner goes with it, and
  its follow-up or run fails as interrupted. Nor a turn cut at a step it was at when it was cut
  before: the row keeps a digest of each tool call in flight (`steps_json`, `stepDigest`: the
  tool and its arguments), a cut remembers them (`cut_json`), and a second cut at one of them
  ends the turn, whatever it did in between. A call that only waited to be allowed had not
  run, and is not remembered.
- **Written down when its message is saved**: the row is made at the turn's first own
  `user_message` frame, which the worker sends once Pi has the message on disk (a turn that
  goes on has it at once). A turn cut before that left nothing in its conversation to go on
  from, so no row says it ran, and its follow-up or run fails as interrupted.
- **Held, then gone on with** (`holdCutTurns` in `lib/cut-turns.ts`, before the scheduler and
  the queue start): each kept turn's Agent is registered at once, as a running turn's is, so
  that nothing starts before it. The turn that goes on has the same id and conversation and is
  prepared and run like any other (`TurnRequest.resumes`). Its message is Bazilion's
  (`goingOnMessage`), shown in the conversation as an update: Bazilion was stopped while the
  Agent worked and has started again; nothing the conversation holds was lost, but the step it
  was at did not finish, so what it had done may be there and its result is not; look at where
  you were, check what the unfinished step left before doing it again, and carry on; and
  whether the user still waits for what they asked, or nobody asked for anything new. Its end
  is the end of the follow-up or of the run, and a Telegram voice note it answered is answered
  by voice too, as the turn that was cut would have.
- **A turn that waited for the owner** (a command or a tool to allow, a card of questions) is
  not gone on with at once. What it asked is put back (`restore` on the two registries), it
  holds its Agent as before the stop, and it goes on when the last of it is answered, told what
  it had asked and what the owner decided. **Stop** ends it and drops what it asked. What the
  owner allowed is given a pass (`allowOnce`): the turn is told to do it again exactly as it
  was, and that one call of that turn asks nobody a second time; a pass it does not use goes
  with the turn.
- **It asks as the first could:** for approval as `KeptTurn.approvals` says, and with a card
  when it answers a Telegram message or was a chat that could (`KeptTurn.questions`): a card
  waits for the owner on any page, in Attention and in Telegram, whoever streams the turn.
  Pages and `bazilion agent watch` join it like any running turn.
- **Asked again in Telegram** (`lib/telegram/waiting.ts`): the stop took the buttons off what
  was posted in the Agent's topic, which then says that Bazilion was stopped
  (`unansweredLine`), so what a held turn had asked is posted there again once the bot runs,
  a command without the credentials it may have spelled out, a card without the questions
  answered before the stop. An action and a secret request keep the message they have.
- **Nothing goes on with** a helper's run, which lives in the daemon's memory and ends with
  it, or with a turn on a teammate's message, whose mail a start makes `waiting` again
  (section 5). A turn whose Agent is gone is given up, and its follow-up or run fails.

What waits for the owner has no time limit (BAZ-161). `CommandApprovalRegistry`
(`lib/bash-approval.ts`) and `QuestionRegistry` (`lib/questions.ts`) keep each ask in
`waiting_asks` from the moment it is asked until it is answered or its turn is stopped
(`asksInHome`); one that cannot be written there waits in the daemon's memory, and ends with
it. A stop of the daemon ends the turn's side of an ask and leaves the row, which is what a
start puts back; while it stops, neither registry takes an answer (`respond`, `answer`), since
one would find no turn to go on with and would not be asked again. An action and a secret
request hold no turn and are put back as they were. How a turn was ended from outside is said
of the turn (`wasCutByStop`, `haltOf`), not of the moment: a stop that comes while a turn the
owner stopped still unwinds, or after its last word, changes nothing of how it ended.
An update does not wait for a turn that only waits for the owner (`turnsWaitingForOwner`,
`lib/update.ts`): its answer goes on with the turn afterwards. Such a turn is kept at every
start, also one that had gone on before and made no step since (`turnsAsking` in
`core/cut-turns.ts`): it does nothing until the owner answers, so no stop is its doing. A
backup's snapshot holds neither table's rows (`leaveRunningWorkOut` in `lib/backup.ts`): a
restored home goes on with no turn of the day it was taken and asks nothing of it again.

## 9. Scheduler

`apps/daemon/src/lib/scheduler.ts` ticks every 5 s (`BAZILION_SCHEDULER_TICK_MS`;
`BAZILION_SCHEDULER=off` disables it) and does four jobs:

- **Schedules** (triggers in the code and the API). An interval schedule is due when
  `last_fired_at + every` has passed (the creation time counts as the first `last_fired_at`); a cron
  schedule is due when the current minute matches its 5-field expression (`lib/cron.ts`, daemon
  local time); a one-time schedule is due once its time has come and it has not run since. The due
  occurrence is recorded in `trigger_dispatches` and runs at most once: a busy Agent leaves it
  pending, then it ends succeeded, failed or cancelled, and nothing is retried. While one is open,
  later interval occurrences coalesce, and a minute missed while the daemon was down is not caught
  up. An interval or a one-time schedule whose time passed while the daemon was down runs once at
  the next start. A run cut short by a daemon stop goes on at the next start (section 8), and is
  marked failed there only when its turn is not taken up again. Failures show
  in Attention and in `bazilion schedule history <id>`. A run's turn is the owner's work unless the
  schedule is quiet (`notify`, on by default): its end, and the end of what it starts in the
  background, is told to their devices ([phone and tablet](phone.md)). A run whose request the
  provider refused and Pi made again succeeded when the reply that followed did; a failed one keeps
  the last error (`followTurn` in `lib/turn-outcome.ts`). The Schedules sheet and
  `bazilion schedule list` say when each schedule runs next (`nextRuns` in
  `GET /api/agents/:id/triggers`; none while it is paused, once a one-time schedule has run, or
  while the scheduler is off, which they also say).
- **Schedules an Agent sets.** `schedule_add` takes a message and one of `at` (a local time),
  `in_minutes`, `every_minutes` and `cron`; its description gives the time zone, and each
  message the time it was sent (section 4). It has the Agent set one when the user asks for it,
  and only offer one when they say no more than that a task comes back.
  The schedule is stored with `set_by = 'agent'` and the conversation it was set in, and runs
  there, or in the selected conversation once that one is gone. Its turn's message says that the
  Agent set it. `schedule_list` shows all the Agent's schedules and who set each;
  `schedule_remove` removes only its own. `schedule_add` takes `notify: false` for a quiet one,
  and `schedule_list` says which notify. Agents have these tools in every kind of turn. You
  change or remove any schedule: in the Schedules sheet (**Change…**, **Stop notifying me**,
  **Delete…**), with `bazilion schedule edit|notify|rm`, or `PATCH /api/triggers/:id`
  (`message`, `notify`, and a new timing as `kind` with its field).
- **Inbox wakes.** An idle Agent with mail waiting gets one turn whose prompt contains the
  messages, taken for that turn in the same transaction (attempt `inbox:<first message id>`).
  A reply, and a notice, runs in the conversation its question was sent from (a helper's: the
  one it was started from), which each message keeps (`messages.conversation_id`); a reply whose
  conversation is gone, in the Agent's selected conversation. Any other message runs in its
  exchange's conversation on the recipient (`agent_conversations.exchange_id`, with the sender
  as `from_agent_id`), which the first one opens unselected, titled "From <sender>: <first
  line>" (`openRequestConversation` in `lib/conversation-target.ts`). One conversation's mail per
  turn, oldest first. The
  Agent must answer a new message with `send_message`. A reply is not answered back: the Agent
  tells you what it brought back and delivers the files it names (`buildInboxPrompt` in
  `lib/scheduler.ts`). If that turn cannot start, the messages are waiting again and the
  Agent's wakes back off from 10 s, doubling up to 5 minutes. A wake that fails,
  or cannot start, is listed in Attention as a failed turn
  ([Attention](attention-notifications.md#failed-background-turns)).
- **Wakes.** Something an Agent started that ends after its turn (a background job) starts a
  turn of its own when the Agent is free, in the conversation it came from, several of one
  conversation in one turn (`lib/wakes.ts`). The turn's message starts with `[[bazilion:wake]]`
  and the transcript shows it as an update. Wakes are kept in memory; a job's record queues its
  wake again at the next start, and a wake's turn that a stop cut short goes on (section 8). One
  that cannot start waits and backs off like an inbox wake, and shows in Attention.

Scheduled turns are ordinary turns: their transcript is the same JSONL, and
`trigger_dispatches` keeps only delivery state.
