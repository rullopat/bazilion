# AGENTS.md

Guidance for coding agents in this repository; Claude Code reads it through `CLAUDE.md`.
Bazilion is a local, single-user multi-agent runtime: one daemon, a CLI and a web UI. User-facing
docs start at `README.md` and `docs/README.md`.

## Commands

Node `^26.12.1` and pnpm 12.15.0, pinned in `mise.toml`; other Node versions are refused. If the
system Node differs, run through mise (`mise exec -- pnpm …`) or put its Node first:
`export PATH=$HOME/.local/share/mise/installs/node/26.12.1/bin:$PATH`.

```sh
pnpm install
pnpm typecheck                 # root tsc --noEmit, then the web app's typecheck
pnpm lint                      # biome check (pnpm format applies fixes)
pnpm test                      # vitest across the tree
pnpm test:docker               # the Docker sandbox suite (needs Docker and debian:bookworm-slim)
pnpm test:e2e                  # browser tests of the built package (pnpm build first; needs Chrome)
pnpm test:perf                 # the performance suite alone (BAZILION_PERF_REPORT=<file> for times)
pnpm check:real [--list]       # each provider and paid tool once, with the real keys in your env
pnpm eval:memory [--embed <provider:model>]  # how well memory search finds the right note
pnpm after-publish <from> <to> # the releases npm serves: one updates itself to the other
pnpm shrinkwrap [--fresh]      # the package tree the published package installs, written again
pnpm site-pictures <dir>       # the website's product pictures (pnpm build first; needs cwebp)
pnpm pictures:accept [run]     # take a CI run's differing pictures as the references (needs gh)
pnpm build                     # web build, then the CLI bundle
pnpm vitest run <file>         # one file; add -t 'name' for one test
pnpm tsx apps/cli/src/index.ts <command>   # the CLI from source; `serve` starts the daemon
cd apps/web && pnpm dev                    # the web UI on http://127.0.0.1:22945
```

There is no build step for development: `tsx` runs the TypeScript directly.

## Layout

- `apps/daemon`: Hono on `127.0.0.1:22946` (`BAZILION_DAEMON_HOST`/`_PORT`); the only process that
  opens `~/.bazilion` (`BAZILION_HOME`). `src/index.ts` writes the pidfile, bootstraps the home
  (`src/lib/ctx.ts`), starts the scheduler, Telegram and the queue pump, then serves `src/app.ts`,
  which mounts `src/routes/` behind `src/lib/middleware-auth.ts`.
  - `src/core/`: the schema (`db/schema.sql`, `db/migrations/`), repositories, domain operations
    (agents, teams, profiles, skills), paths, secrets, `services.ts` (the `/config` fields) and
    `providers.ts` (one entry per LLM provider).
  - `src/lib/`: turn preparation and running (`turn-preparation.ts`, `agent-turn.ts`),
    `scheduler.ts`, auth, and one module or directory per feature (browser, MCP, Telegram, …).
  - `src/runtime/`: `pi/` (Pi session, event translation, tool adapter), `session/` (the system
    prompt), `providers/` (Pi model runtime), `auth/` (ChatGPT OAuth), `tools/`, `shell/` (host
    and Docker bash, approval), `memory/` (the search index of Team notes), `worker/` (the
    per-turn process and its IPC).
- `apps/cli`: the citty CLI (`src/index.ts`, `src/commands/`); its tsup build bundles the daemon,
  the worker and the web UI into the published `bazilion` package. The package carries
  `npm-shrinkwrap.json`, which npm installs it from (installs and updates alike): change a
  dependency of the CLI, then run `pnpm shrinkwrap` (`apps/cli/test/shrinkwrap.test.ts` refuses
  one out of step, and the pack smoke test checks what npm installed). `src/web-server.ts`
  serves the web UI there, and prints whatever fails in it: a forwarded answer the daemon broke
  off by stopping is no failure of its own, so it cuts the browser's answer and says nothing.
  `bazilion dashboard` starts
  the daemon and the web server and carries updates out (`src/update.ts`); `src/mac-app.ts` and
  `src/linux-service.ts` make the background service. On macOS and Linux a one-time sign-in
  link is not the argument of a command, which every user of the computer reads
  (`src/sign-in.ts`): keep it so. On Linux the browser gets it from a hand-off
  (`src/hand-off.ts`) that lets in only a connection the kernel says is this user's, settled
  before a byte of it is read: keep that, and let nothing but its user's visit, its link's
  end or its caller end it, since its port is anyone's afterwards. The web UI's plain address,
  opened where the daemon gave no link, goes by the hand-off too, for as long as a link would
  work (`SIGN_IN_LINK_MS`): a browser that asks is what tells a command that opened one (and
  may be the browser itself, running on) from one that could open none. After an update by hand the CLI can be newer than
  the daemon still running, until that restarts. A command whose new field such a daemon would
  drop without a word, leaving more allowed than was asked for, checks what was saved, puts
  back what was there and says to update (`team policy allow --answers-only`). That is a
  refusal, not a way of working with the older daemon: nothing else is kept for one.
- `apps/web`: TanStack Start and React. `src/start.ts` checks Host/Origin and CSRF for every
  request; `src/routes/api/$.ts` forwards `/api/*` to the daemon and caps request bodies (64 KiB
  without a credential, 64 MiB with one the daemon knows, which it asks before it takes the
  body); while the daemon is away it answers 502 in the
  daemon's kind of error, which is not the 503 of an address nobody can vouch for
  (`src/start.ts`): keep the two apart. `src/lib/daemon-client.ts` is server-only.
  Every response says which build of the web UI answered, and an open page of another build
  offers a reload (`src/lib/build.ts`); it believes only an answer the browser may not keep
  (`no-store`), since a kept one names the build that answered when it was kept.
  `src/routes/index.tsx` is the workspace (list, conversation, side panel, full-width views);
  what it shows is its query string (`src/lib/workspace.ts`). Agents and Teams have no pages of
  their own: their parts are panel tabs (`src/components/panel/`) and sheets
  (`src/components/workspace/Sheets.tsx`).
  A page holds a compacted conversation from its latest compaction on
  (`src/components/chat/parts.ts`), and reads an earlier part when its reader asks for it. The
  daemon gives it from the compaction before when the reader's last message is in the part
  between the two (`partsNotGiven`), since that message is the one they edit: one part and no
  more, because a turn compacted several times is as long as the conversation. What
  the daemon is asked or told counts over the whole conversation (`known`, `from`, what truncate
  keeps, a compaction's `index`); the page's own entries count from where its part starts. An
  earlier part that is shown is a section of its own above that part, so what counts or places
  messages (the way down, arrivals, the place kept) reads the latest part alone
  (`TAIL_MESSAGE`): keep the two apart. A page whose parts are no longer the conversation's
  (`fits`) opens it again. The timeline (`src/components/chat/Timeline.tsx`) reads
  its marks from what the transcript drew (`data-mark`), and draws nothing again while output
  grows below them.
- `packages/api-types` (wire types; no dependencies, no `node:` imports) and `packages/client`
  (fetch client used by the CLI and the web server): private workspace packages.
- `docs/` holds the guides and `docs/backlog/` the user stories.

## How it fits together

Paths in this section are relative to `apps/daemon/`.

- The daemon owns the database, secrets, scheduler, browsers and MCP connections. Each turn runs
  in a fresh worker process with no database handle: it reads a `WorkerInput` on stdin, writes
  NDJSON `ChatFrame`s to stdout and calls daemon hosts over Node IPC (`RpcMethods` in
  `src/runtime/worker/ipc-protocol.ts`, answered by `RPC_HANDLERS` in `spawn.ts`).
- Every turn origin (web or CLI chat, follow-up, Telegram, trigger, inbox wake) goes through
  `prepareAgentTurn` then `runAgentTurn` and gets the same tools; only `ask_user` and
  dangerous-command approval depend on someone being there to answer.
- Pi owns the loop, provider calls and the session JSONL, which is the only transcript (no runs
  or events tables). `src/runtime/pi/session.ts` builds sessions with in-memory credentials and
  settings and with Pi's resource discovery off; keep it that way. What an Agent is told is
  Bazilion's from its first word (`src/runtime/session/prompt.ts`), in place of Pi's own prompt:
  Pi is given it as `systemPrompt`, with an empty `appendSystemPrompt`, because without either it
  looks for `SYSTEM.md` or `APPEND_SYSTEM.md` in a project's `.pi/`. Every request carries the
  prompt and the declared tools, so put nothing there that the turn's Agent has no use for, and
  nothing that changes from one message to the next, which a provider's cache needs to find again;
  nor a whole path of this computer, which names the owner's account: an Agent is told its folders
  from `~` (`tildePath` in `src/core/home-path.ts`), and what takes a path from it reads `~`
  (`expandTilde`). How long a provider keeps a conversation cached is asked for request by request
  (`src/runtime/pi/prompt-cache.ts`), and only of the models the provider table names
  (`hourCache`): Pi's `cacheRetention: 'long'` sends others a field of OpenAI's.
- A turn is the daemon's, not its client's (`src/lib/running-turns.ts`: each Agent's own running
  turn, never a helper's run). Readers join it while it runs (`GET /api/agents/:id/turn`,
  `bazilion agent watch`, the web chat on the word of `GET …/queue`, which names the turn): the
  daemon asks the worker for a `snapshot`, and the worker writes it among the turn's frames, so
  that a reader knows which frames it already holds. Keep it there: nothing else says what a
  reader missed. A snapshot is what the conversation saved after what the reader shows
  (`afterKnown` in `src/runtime/pi/shown.ts`) and what is in no saved message yet
  (`src/runtime/pi/live-tail.ts`); an event whose state no saved message holds belongs in that
  tail, or a reader that joins late never has it. A message is told to a running turn
  (`POST /api/agents/:id/tell`, `bazilion agent tell`, the web's **Tell now**): the worker hands
  it to Pi's `steer`, so the Agent reads it after the step it is at. Both are asked of the
  worker by the daemon (`WorkerAsks` in `src/runtime/worker/ipc-protocol.ts`), the other way
  round from `RpcMethods`. Only a turn of the message's own conversation is told, and what a
  turn took and never read becomes a follow-up in that conversation when it ends
  (`TurnHandle.ends`), whatever the queue's limits (`taken`), since its sender was told it was
  taken: keep both, so that a told message does not end with its turn and is never read in
  another conversation.
- What a working Agent is at is said while it is at it (`ActivityNow` in
  `packages/api-types/src/working.ts`, `docs/workspace.md`), from what Pi, the provider and its
  server send anyway: it costs no token and no request to a model, so keep it that way. The
  worker says each change as a `model` event among the turn's frames
  (`src/runtime/pi/model-steps.ts`: asked, loading, reading, thinking, writing, calling, again).
  A server that says how far it has read a request is asked to in the request itself
  (`local.reading` in the provider table: llama.cpp's `return_progress`), added before what
  records the request as sent; a load is read from llama-swap's status stream
  (`src/runtime/pi/swap-loading.ts`), its models' states alone and only while a request has had
  nothing back: its `inflight` part holds other requests' headers, so never print or keep it.
  The daemon follows the frames of each Agent's own turn, never a helper's (`noteTurnFrame` in
  `src/lib/activity.ts`), and gives what it is at as `now`, with how long a model has been
  waited for counted by its own clock; a call that asks a model of its own says which from its
  host (`askingModel` in `src/lib/call-model.ts`), for a call the turn waits for and no other.
  A change has the live feed look at the activity alone (`signalActivityChange`), since it
  comes several times a second; a second that passed while a model is waited for is no change
  to send, and a page counts it on (`waitedOn` in the web's `lib/activity.tsx`). A script is
  captioned with its first `//` line (`scriptTitle`), asked for in the tool's description
  (`SCRIPT_TITLE_RULE` in `src/runtime/pi/tool-reach.ts`) and never as a second argument: a
  model that writes the script as raw text gives `codemode` the code alone, and Pi refuses the
  tool another required field for it.
- What an Agent asks the owner waits until it is answered or its turn is stopped, with no time
  limit: a command or a tool to allow (`CommandApprovalRegistry` in `src/lib/bash-approval.ts`),
  a card of questions, an action and a secret request (`QuestionRegistry` in
  `src/lib/questions.ts`). Add no clock to any of them. Each is kept in the home meanwhile
  (`AskStore`; `asksInHome` writes `waiting_asks`), and one that cannot be written there waits in
  the daemon's memory and does not fail its turn. Its two ends are told apart by `isStopping()`:
  a stop of the daemon ends the turn's side of an ask and leaves the row for the next start, a
  Stop by the owner removes it. A start puts back (`restore`) what a turn it goes on with had
  asked, and the actions and secret requests, which hold no turn; it sends no frame for them.
  The stop took the buttons off what a turn had posted in its Agent's Telegram topic, so that
  is posted there again once the bot runs (`src/lib/telegram/waiting.ts`), while an action and
  a secret request keep the message they have. Attention lists what waits by how long it has
  waited. A backup holds none of it, nor the turns written down (`leaveRunningWorkOut` in
  `src/lib/backup.ts`): work in progress is the running daemon's, not a restored home's.
- A turn is written down while it runs (`running_turns`, by `runAgentTurn`; `KeptTurn` in
  `src/core/repos/runningTurns.ts` is all that a turn going on with it needs), from the moment
  its own message is saved in its conversation, so a row that a start finds is a turn the last
  stop cut short with something to go on with. A helper's run is not written down, since a
  stop ends it for good, nor a turn on a teammate's message, whose mail a start gives again: a
  new origin of turns says in `keptOf` (`src/lib/agent-turn.ts`) which it is. `keepCutTurns`
  (`src/core/cut-turns.ts`) runs at bootstrap, before follow-ups and schedule runs left
  `running` are failed as interrupted, and names those that stay open; `holdCutTurns`
  (`src/lib/cut-turns.ts`) runs before the scheduler and the queue pump, holds each turn's Agent
  as a running turn does, and goes on with it under the same id in the same conversation, told
  Bazilion's word about the cut (`goingOnMessage`) in place of a message. One that waited for
  the owner goes on when the last thing it asked is answered, and Stop ends it meanwhile. Keep
  these: a turn that already went on and is cut again before a step of its own ended (`resumed`
  without `progressed`), or cut at the tool call it was cut at before (`steps_json` against
  `cut_json`, each call by its `stepDigest` and never by its text), is never taken up again,
  since whatever stops the daemon may be its doing, unless it waits for the owner, which does
  nothing until they answer; what the owner allowed while its turn was away passes once, for
  that turn and exactly that command or call (`allowOnce`, `takePass`), and an unused pass
  goes with the turn; and the daemon's stop leaves the row, the follow-up or the run, and what
  was asked as they are, so nothing that ends a turn may settle them while `isStopping()`, and
  nothing is answered then. How a turn was ended is said once, when it has unwound
  (`PreparedAgentTurn.halted`, `haltOf`): whoever settles its work asks that, not the clock.
- A long conversation's summary is made ahead of time (`src/lib/summaries-ahead.ts`; the
  `BAZILION_SUMMARIES_AHEAD` setting, on unless switched off): right after a turn of an Agent's own
  that ran to its end, when one more as long as the longest since the latest compaction would get to
  where Pi compacts (`nearsCompaction` in `src/runtime/pi/compaction.ts`, from the token counts the
  conversation's index keeps: a model that reports none gets no summary ahead) and nothing is about
  to start a turn of the Agent. The module holds the Agent for it as a turn does, as work that gives
  way (`YieldingHold` in `src/lib/agent-cancel.ts`): a turn finds the Agent busy and waits; Stop
  ends the summary; a change of the owner's (`runAgentLifecycleMutation`) takes the hold and ends
  it; an update does not wait for it. Pi's own `compact()` writes it on a copy of the conversation
  held in memory (`copy` in `createBazilionSession`), which touches no file, makes no folder and
  loads no model. It is appended to the real file in one synchronous step, only while the module
  still holds the Agent (`ownsActiveAgent`), and only when the file's latest compaction is still the
  one the summary was made after and the entry it keeps from is still in the branch. Keep these: a
  summary never writes a conversation anything else may be writing, and what was given up writes
  nothing. Which providers' models are at work is said where the work starts (`modelWorkStarts` in
  `src/lib/model-work.ts`: a turn or helper, its fallback once that takes over, a compaction): a
  provider with `local` starts a summary only while nothing else is at work on it and its server has
  the model loaded (llama-swap, whose list states a window loaded or not, is asked which models run:
  `answersLoaded`), and work that starts there ends it. A summary that was ended is never started
  again by itself: the conversation's next turn asks. Nothing of it is kept in the home.
- Only the daemon imports daemon code at runtime. Exceptions: the CLI's offline commands
  (`backup restore`, `uninstall`), its updater and client, which read `daemon.pid` and
  `daemon.port` (`src/lib/daemon-liveness.ts`), its handling of the processes it starts and the
  browser it opens on Windows (`src/lib/process-tree.ts`, `src/lib/windows-opener.ts`), and the
  CLI tests. `daemon.pid` holds the PID
  alone, as scripts that read it expect.
- `src/core/db/schema.sql` is the whole schema, which a fresh home gets. Every change to it comes
  with a migration, `src/core/db/migrations/NNN-name.sql`, numbered after the last one, that turns
  the previous version into it; `001-baseline.sql` is frozen (the schema of 0.26.0 to 0.62.0).
  `test/core/migrations.test.ts` checks that the migrations give exactly `schema.sql`, and pins
  each shipped migration by hash (add one there when its release ships). At startup
  the daemon copies the database into `upgrades/`, migrates it in one transaction and refuses a
  newer or unknown schema untouched. A home holds real work: never make a change that needs a
  reset.
- `bazilion.db` and `auth.json` are a pair: the bootstrap token in `auth.json` seeds secret
  encryption. It cannot be revoked, only replaced (`src/lib/bootstrap-token.ts`): `auth.json`
  names the new token beside the old, one transaction encrypts the secrets again and swaps the
  token rows, then the file names the new one alone; a start on a file that names both keeps the
  one the database holds. Code that holds the old token goes on reading the secrets
  (`passwordReplaced` in `src/core/repos/secrets.ts`), so never compare or cache a secret store
  by its password. Whatever else writes `auth.json` reads it at the moment of writing, never
  before a wait (`bazilion login`), and a backup takes the file with its snapshot and checks the
  two against each other (`src/lib/backup.ts`). Effective settings: process env over secrets
  over config.
- First run settles two things before the first Agent (`src/core/setup.ts`): a provider with a
  model, and where commands run (`BAZILION_BASH_SANDBOX`), which a new home is asked and never
  assumes. Until then the API answers only the Setup routes, and Telegram's `/spawn` refuses.
  The answer is stored and cannot be cleared (`asked` in `src/core/services.ts`), because a
  missing value falls back to the host; a start stores a place named in the daemon's
  environment, and `off` for a home from before 0.69.0 that has Agents. A test home that needs
  the rest stores the setting, as `apps/cli/test/server-fixture.ts` does.
- What Agents are told about the owner is in two parts (`src/lib/user-md-host.ts`,
  `docs/about-you.md`): About you, one text for the home (`about_you`), and each Team's own
  notes (`teams.user_md`); a Team with `reads_about_you` off is told its notes alone.
  `user_md_get` and `user_md_write` take a `part`, and a call without one means the shared
  part (the Team's notes where the shared one is left out), because the files of Agents in
  existing homes name none. A turn's host answers for the Agent's own Team only.
- Team memory is searched in an index of Bazilion's own (`src/runtime/memory/`,
  `src/lib/memory/service.ts`, `docs/schedules-and-messages.md`): one SQLite file in the home
  (`node:sqlite`, FTS5), made from the notes, which stay the only truth, so nothing in it is
  migrated: a file of another form is made again. The models are the providers' (`embeddings`
  and `reranking` in `src/core/providers.ts`): Bazilion runs none in its own process, and
  searching brings no model runtime and no native addon into the package, so keep both out of
  it. A note's text goes to the provider whose model the owner named, and to no other: a
  search without a usable model is by words, never by a model nobody chose. A vector is kept
  by the model that made it and the hash of the text it is of: the vectors of a model no
  longer named go, and so do those of a name another model answers under. Each of the two
  models can have a fallback, asked when the first cannot answer; an embedding fallback embeds
  every note too, since two models' vectors are not compared. What changes how notes are found
  is measured with `pnpm eval:memory` before and after. The same index holds what each Agent's
  conversations said, every message of them (`src/lib/memory/conversations.ts`): made from
  the conversations' files, which stay the only truth, a message at a time, without tool
  calls, their output or stored credentials. It is told from a note by `said` and by whose it
  is, an Agent's and not a Team's, and only that Agent's `memory_search` is shown it, in a
  group apart from the notes: keep it so, a Team's memory is everybody's in it and a
  conversation is not. A turn is not shown what it still reads: of its own conversation
  (`recall`'s, a helper's own), only what a summary stands for. Its words are in a table of
  their own, since how much a word counts goes by the texts beside it and a note must be
  found as it was. What a conversation said goes only to a model on the owner's own server
  (a provider with `local`), never to a hosted one on the strength of a setting made for
  notes: without one it is found by its words.
- An Agent writes skills for itself (`skill_write`, `src/core/skills/write.ts`,
  `docs/skills.md`): one `SKILL.md` in the library all Agents share, scanned, recorded in
  `skill_meta` as its author's and attached to it alone, with nobody asked first. Only its
  author rewrites it, and only while no other Agent or template has it; templates that take
  all skills leave it out; it is never written under a name another Agent or a template
  points at, compared without case: keep all of these, they are what stops one misled Agent
  from steering the others.
- An Agent and a Team are deleted by `src/lib/deletion.ts`, whichever route asks. An Agent is
  held while it goes, as a turn holds it, so one that is working is refused with nothing
  touched; its helpers and background jobs stop first, and what the home keeps about it outside
  the database (the search index, its browser) goes after its rows. A Team goes with exactly
  the Agents its owner was shown, the archived ones too (`agents` of `DELETE /api/teams/:id`,
  which `teamDeleteAgents` in `src/core/team/delete.ts` compares again at the moment of
  deleting): keep it so, an Agent that joined since is never deleted unseen. All of them are
  held before anything of any is stopped (`holdingAll`), and their rows go in one transaction
  with the Team's, the folders set aside first and put back when it fails: a Team goes whole or
  stays whole.
- The owner's devices are notified while Bazilion is closed (`src/lib/push/`, `docs/phone.md`):
  a browser subscribes with this home's key (kept with the secrets, never in a tool
  environment) under its session (`push_subscriptions`, gone with the session), and the daemon
  encrypts each notification for it (`encrypt.ts`, checked against RFC 8291's own example) and
  hands it to the browser's push service through the fetch guard. `notifier.ts` decides when:
  an Agent that starts waiting, and the end of a turn of a conversation with the owner or of a
  schedule's run, unless the schedule is quiet (`agent_triggers.notify`; `tellsTheOwner` in
  `src/lib/agent-turn.ts`); never while a page has the focus on any device
  (`src/lib/presence.ts`, which pages feed over `POST /api/presence`): what is held back then
  is sent once nobody looks. Whose work a turn is travels with what it starts: `forOwner` on a
  job, a helper, a picture, a `Wake`, and the ids of the messages it sent
  (`src/lib/owner-work.ts`), so that the turn their end starts tells the owner too, and one a
  quiet schedule or another Agent started does not. Whatever queues a wake says whose work it is. The service worker
  (`apps/web/public/sw.js`) shows every push it gets and does nothing else: no cache, no
  fetch handler. The packaged web server serves the files of `apps/web/public` by name
  (`apps/cli/src/web-server.ts`): add a new one there.
- Bazilion has two addresses (`packages/api-types/src/public-origin.ts`,
  `docs/private-gateway.md`): the computer's own on loopback, and one HTTPS origin for other
  devices, which a private gateway (Tailscale Serve) serves. That one is `BAZILION_PUBLIC_ORIGIN`
  in the daemon's environment, else the stored setting of that name, so that the Bazilion app and
  the services have it (`src/lib/public-origin.ts`). The web server decides for each request
  which address it came by (`apps/web/src/lib/address.ts`): the public one when the request
  names its host, which it asks the daemon each time (`GET /api/gateway/address`, open to all:
  it answers yes or no), and the computer's own for a loopback host that carries no header of a
  proxy. What a gateway forwards always carries one, whatever host the device named: that rule
  is what stops another device from passing as this computer, so keep it. What came in through
  Tailscale Funnel (Serve marks it) is let in at neither. The web server tells
  the daemon which address it was (`ADDRESS_HEADER`, removed from what a client sends), and the
  daemon names the cookies by it: `__Host-` ones for the public address, which takes no others.
- Scheduled backups (`src/lib/scheduled-backup.ts`, `docs/backup.md`): the daemon writes the archive
  of `GET /api/backup` into `BAZILION_BACKUP_DIR` when `BAZILION_BACKUP_SCHEDULE` says so. The
  folder is the record: a backup is due when it holds no
  `bazilion-scheduled-<UTC time>.tar.gz[.age]` or its newest is a period old, so there is no table
  and no stored last run, and pruning touches that name pattern only. What the settings refuse together (a folder in the
  home or in a project a Team links to, a schedule without a folder) is checked on the settings as
  they would be after the write (`src/lib/backup-settings.ts`), by all three field routes.
  `createBackupArchive` keeps an `error` listener for the archive's whole life: tar raises one for
  every file it cannot read, also when nobody reads the archive, and an unheard one ends the daemon.
  Whoever reads an archive to its end asks `backupArchiveFailure` before keeping it.
- Updating (`docs/upgrades.md`): the daemon knows which release is out and waits for running
  turns (`src/lib/update.ts`), all but one that only waits for the owner
  (`turnsWaitingForOwner`), whose answer goes on with it afterwards, then writes `update.json`
  in the home and exits with
  `UPDATE_EXIT_CODE`. The `bazilion dashboard` that started it has npm install the release
  beside the running one, swaps them, starts it and puts the previous release (and the database
  from before an upgrade) back when it does not answer. That code runs while its own package is
  not at its place, so it must not load anything late. A dashboard started that way hands the
  next update request up instead of handling it (`BAZILION_SUPERVISED`). An update is over only
  when the new release has answered or the previous one is back: stopped or cut short before
  that, the next `bazilion dashboard` goes on with it (`unfinishedUpdate`). A release started
  that way is a process group of its own, stopped and ended as one, and ends at once when the
  dashboard that watches it is gone (it holds the other end of its input). The dashboard that
  carried an update out keeps running the code of the release it was until the service next
  starts, so a mistake there outlives the release that fixes it.
- How each connected app (MCP server) is lives in the daemon's memory (`src/lib/mcp/status.ts`): it
  is asked when an Agent uses it and when its page opens, never on a timer, since a server can run
  and still be signed out of its service. Signing in goes the server's own way, over a connection
  kept open meanwhile.
- Agent fetches go through `src/runtime/tools/web-ssrf.ts`, browser traffic through
  `src/lib/browser/proxy.ts`. Bazilion's own credentials are removed from worker, shell and MCP
  environments (`toolEnvironment` in `src/runtime/shell/security.ts`).
- The owner's Chrome is reached through Bazilion's extension (`src/lib/browser/chrome-extension/`,
  plain JavaScript checked against `chrome-api.ts`), which the daemon writes into the home with
  its address and a key kept with the secrets (`extension-files.ts`). It connects to
  `/chrome-extension` on the daemon's port, and each side proves the key before anything else
  (`extension-link.ts`); `extension-relay.ts` turns its tabs into a browser Playwright connects
  to. It drives only the tabs it opened for an Agent and those they opened: keep it that way, and
  keep the proof both ways, since whoever it obeys drives the owner's logins. Those tabs close
  whenever Bazilion is done with them, at its stop and when the extension loses it too, since
  nothing would close them later; only those the owner takes with Cancel stay.
- Inside an Agent's one browser, its own turns and each helper work in tabs of their own, a lane
  each (`src/lib/browser/pool.ts`), with their own snapshot, logs and downloads; calls queue per
  lane, and a hung or stopped call closes its lane's tabs, not the browser. A turn never lists,
  reads or acts on another lane's tabs: keep it that way.
- An Agent's own browser is driven over a pipe (`--remote-debugging-pipe`) and opens no
  debugging port. Playwright reaches the pipe through `src/lib/browser/cdp-bridge.ts`: a
  WebSocket server on loopback, one per browser, that lets in one client on a secret path. The
  address holds the secret: keep it out of arguments, environment variables, files, logs and
  error messages.
- A page is given files by `browser_upload` (`src/runtime/tools/browser.ts`, `upload` in
  `src/lib/browser/pool.ts`). A browser handed a path reads the file when the page sends it, so
  it is never handed a path the Agent can still change: the worker copies each file as the
  file tools read it (`copyFile` of the shell tooling, `copyContainedFile`) into a folder of
  `browsers/uploads/` in the home, which no sandbox mounts, and the daemon takes only such
  copies, keeps them while the page is open and empties the folder when it starts. Keep it
  that way: a link swapped in for the file must lead nowhere. The copy is made a piece at a
  time, so that the worker hears its stop meanwhile (a video takes a while); a folder is named
  after the worker's PID, and what an ended worker left without handing it on is removed when
  it is gone (`removeUploadsLeftBy`). How a browser takes the copies
  is said where it is connected (`AgentBrowser.takesFiles`). The Agent's own reads them by
  their path. The owner's Chrome can too (Chrome lets an extension name a file as long as the
  extension may read files), but a tab the owner takes with Cancel on Chrome's debugging bar
  stays open without Bazilion, and the copies go then: so a page there is sent the files
  whole where Playwright sends that much, and only larger ones, and a drop, go by path. One at
  a debugging address is sent them whole or not at all. A drop is Chrome's own drag events
  with those paths (`dropFiles`), and a file dialog that an Agent's click or key opens is
  caught while that action lasts (`catchingFileDialog`), never for longer: a dialog the owner
  opens in that tab is theirs. A function handed to a page names no function inside it: run
  from source, tsx wraps a named one in a helper the page does not have.
- In a source checkout the worker runs under Node's type stripping, so code it reaches must be
  erasable TypeScript: no enums, no parameter properties.

The home (`~/.bazilion`, or `BAZILION_HOME`):

```text
bazilion.db  auth.json  daemon.pid  daemon.port
agents/<id>/        SOUL.md ROLE.md IDENTITY.md [BOOTSTRAP.md] sessions/ uploads/ [requests/]
chrome-extension/   Bazilion's extension for Chrome, and its connection.json
teams/<slug>/       the Team workspace (or a symlink to a project)
memory/<team>/      the Team's memory notes: never in its workspace, a project
memory/.search.sqlite  the daemon's search index of every Team's notes and of what the Agents'
                    conversations said, made again from them
results/<id>        saved results (`agent_results` records them); incoming/ holds deliveries
                    being copied, which a start removes
profiles/<id>/  skills/<name>/  browsers/<agent-id>/
browsers/uploads/   copies of files on their way to a page (browser_upload)
```

## Adding things

Daemon paths are again relative to `apps/daemon/`.

- A management feature: a route in `src/routes/`, its types in `packages/api-types`, a CLI
  command in `apps/cli/src/commands/` and a web page or component; both clients call the same
  route.
- A setting: a field in `src/core/services.ts` with its `input` (a choice, a switch, a number,
  text, or a provider's model, which Setup offers from a menu of what the connected accounts
  have, with `behind` on the one that is its fallback); a provider: an entry in
  `src/core/providers.ts`. A tool's field then shows on its page
  under Setup → What Agents can do, a web service's key (its choice in `web-services.ts` of the web
  app) and a provider under Accounts and apps, and all are accepted by
  `bazilion config set`, with the same check in both.
- A media model: a route in `src/core/image-generation-config.ts`, `media-routes.ts` or
  `transcription-config.ts`. Setup, templates and Agents choose from it by themselves
  (`src/core/ability-models.ts`); a provider call that refuses throws `refusal`
  (`src/lib/media/fallback.ts`), which decides whether the fallback steps in. An ability only a
  llama-swap server does (`docs/more-kinds-of-models.md`) has no route: its models are those the
  server's list says are of its kind (`modelKind`, `offeredFor` in `src/core/llama-swap.ts`),
  never those of a name, and one model can be offered for several settings (`settingsFor`). A
  turn gets one host for each ability whose model is ready (`MediaHosts` in
  `src/runtime/worker/ipc-protocol.ts`), and a tool declares only the parameters whose host the
  turn has (`speak`): with a speech model alone it is declared word for word as it was, since
  every request carries it.
- Connecting a llama-swap server takes all of it (`docs/models-and-providers.md`): its catalog
  suggests every name its list says is for chat, the one a connection starts with first, since
  the first ticked is the one asked for a reply and a first run's default; and lists as `fills`
  each setting that has no value and that it has a model for (`swapFills` in
  `src/lib/provider-setup.ts`). A new setting that takes a server's model gets its stack's name
  in `STACK_NAMES` (`src/core/llama-swap.ts`): a name only chooses among the models the listing
  says are for that use. Keep these: a setting with any value is never offered, a saved `off`
  included, and one saved under an empty variable of the daemon's environment (`savedWith`),
  since that was the owner's choice; looking at a catalog stores nothing; a model the
  listing says nothing of (`assumed`) is offered for chat and never taken unasked; and what a
  connection or an `add` of `PUT …/models` stores beside the provider's own is only what the
  server's list and the home would give at that moment, each line whole (`refuseUnoffered`,
  asked again inside the transaction that stores it): a request made from an older list stores
  nothing, so it never replaces a choice made since. `add` puts names after the ones in Chat
  and removes none.
- An Agent tool: a handler in `src/runtime/tools/`, added in `src/runtime/pi/tools.ts`. When it
  needs the daemon (the database, credentials, a long-lived resource), add a host in `src/lib/`,
  an RPC method and the worker-side proxy. A browser tool waits for a conversation's first browser
  call, which brings them all (`browserToolsOnUse` in `src/runtime/pi/tool-reach.ts`); only those
  in `DECLARED_FIRST` (`src/runtime/tools/browser.ts`) are declared from the start.
- A table or column: edit `src/core/db/schema.sql`, add the migration that makes the same change
  (keeping every row; a rebuilt table recreates its indexes), and update its repository in
  `src/core/repos/`.

## Tests

- A pull request merges once the CI workflow is green on it. It runs on every pull request to
  main, each check a job of its own, all side by side, the long ones in parts: lint and typecheck;
  the unit tests on Linux and Windows; the browser tests on Linux (with the picture comparison);
  the Docker sandbox on Linux; and the packed CLI and the installer on Linux, and on Windows when
  something they are about has changed. GitHub's Windows runner is the only Windows a change is
  tried on. macOS has a workflow of its own (`mac.yml`: the unit tests and the installer),
  which the Release workflow asks for beside CI on the version pull request, when something it is
  about has changed since the last release. GitHub often has no Mac, so no release waits for it: a
  job no Mac took is asked for again by itself (`mac-again.yml`), and what it finds is mended in the
  next release. Say so when a release that changes the installer, the Mac app, the service or
  updating goes out without its result.
  `scripts/platform-checks.mjs` decides what has changed for a system, by the paths it lists and by
  the code that names the system: list there a file that matters to one and does not name it. By
  hand, on a branch, everything runs: `gh workflow run ci.yml --ref <branch>`, and `mac.yml` for a
  change to the Mac app, the service, the installer, processes or paths, with `-f browser=true` for
  the browser tests too. The Release workflow also runs typecheck and the unit suite on Linux at every
  push to main.
- `vitest.setup.ts` gives every test file a throwaway `BAZILION_HOME` under a temporary root that
  is removed after the run, and keeps the daemons tests boot from asking the npm registry for
  releases. Never point a test or a manual run at the real `~/.bazilion`; use a scratch home and
  a free port when you start a daemon by hand.
- CLI tests boot the real daemon from source on a free port. One that opens the home's database
  beside it waits for the daemon's writes, because a transaction takes the write at its start
  (`BEGIN IMMEDIATE` in `apps/daemon/src/core/db/client.ts`): begun as a read, it would be
  refused at once.
- Opt-in suite: `BAZILION_TEST_DOCKER=1` (Docker sandbox). On a Mac, Docker's VM mounts only the
  folders shared with it, which the system's temporary folder is not: run the suite with `TMPDIR`
  set to a folder in the checkout.
- `scripts/install.sh` is the one-line installer that bazilion.com serves, `scripts/install.ps1`
  its Windows counterpart (copy either to the website when it changes).
  `bash scripts/install-check.sh <packed .tgz>` runs it in a scratch HOME and checks the result,
  the Bazilion app on macOS included; CI runs it on Linux, and where it is needed on
  macOS before a release and, as `scripts/install-check.ps1`, on Windows. On a Mac you use, set `SKIP_OPENING_APP=1`: the app
  opens your browser, and its 127.0.0.1 session cookie would replace the one of your own
  Bazilion. It also updates the install as **Update now** does, against a stand-in registry
  (`scripts/release-registry.mjs`) that offers the same package under the next version numbers
  (`scripts/repack-release.sh`): one release that works, one that does not start, and a slow one
  during whose start Bazilion is stopped and started again. Under a service it also ends the
  daemon alone, which must bring Bazilion back, and after an update it kills the process that
  watches Bazilion, which must take Bazilion with it. Unit tests do not reach a dashboard started
  by another one: this check is what does.
- `e2e/` drives the built package in Chrome on a scratch home against a stand-in model server
  (`model-server.ts`, scripted per conversation), with the Paperboat demo (`demo.ts`); the
  instance has a stand-in registry too (`instance.release` says which release is the latest). A test
  fails on any page error, console error or failed request. Every page also passes axe-core's
  WCAG 2.1 A/AA rules, light and dark, in a window and at a phone's width (`accessibility.ts`:
  what a narrow page shows as an icon alone still needs its name), and a keyboard walk. The web
  UI's tests are in files by subject (`web-*.e2e.test.ts`), each with a Bazilion of its own
  (`startWeb` in `web.ts`): a test counts on no other file, and a file passes alone. CI shares
  the files out by the seconds `vitest.e2e.config.ts` gives them: add a new one there.
  `scripts/site-pictures.ts` uses the same harness for the website's pictures.
- `e2e/performance*.e2e.test.ts` grow a home large (`e2e/large.ts`) and check that what is done
  beside a long collection (a key typed, another Agent at work, a choice) does not draw the
  collection again: `e2e/perf.ts` counts in the page the components React draws and the elements
  it makes again inside a part of the page, and each test expects fewer than the collection has
  items. Keep a new list that way: rows memoized with stable callbacks, an Agent's state read
  with `useAgentState` (lib/activity.tsx) rather than the whole feed, rows linked with
  `WorkspaceLink`, and a field's draft kept beside the field, not above the list. A bot can be
  configured there without reaching Telegram: `e2e/telegram-stand-in.mjs`, loaded into the
  instance with `NODE_OPTIONS=--import`, answers the Bot API in the daemon itself.
- `e2e/pictures.e2e.test.ts` compares pictures of the web UI with `e2e/pictures/*.png`. Fonts
  render per system, so it runs in CI on Linux only (`BAZILION_PICTURES=compare|update|off` to
  choose): ask for that run when a change alters how the web UI looks. A failed CI run uploads what it saw, with diffs, as the `pictures` artifact; after
  looking at them, `pnpm pictures:accept [run id]` takes them as the new references. Never take
  references on macOS.
- `pnpm check:real` (`scripts/real-check.ts`) is the only thing run against the real services:
  before a release, with the keys in the environment under the settings' names.
  Each provider answers one turn in a scratch Bazilion of the built package (`e2e/instance.ts`)
  whose environment holds the keys, so none is saved; each paid tool is called through its
  adapter; music and video only with `--only`. ChatGPT is never checked (its sign-in is in a
  home's database). Every line goes through `redact`; `scripts/real-check/plan.test.ts` tests it.
- `pnpm eval:memory` (`scripts/memory-eval.ts`) measures memory search: a made-up home
  (`scripts/memory-eval/notes/` and generated reports, minutes and logs) is searched with
  questions whose right notes are known, each way of searching there is, and it prints how often
  the right note is first, among the first three and among the ten shown, and how long a search
  takes. The same for what three made-up Agents' conversations said
  (`scripts/memory-eval/conversations.ts`: a few the questions are about, among ordinary
  days), with questions whose right message is known, and
  for `recall` asked each of those as the sentence it is. By words runs anywhere; by meaning
  runs when `--embed` names a provider's embedding
  model and reranked when `--rerank` names a reranker too, as the settings name them
  (`provider:model`), reached as the environment says, and the made-up notes, conversations
  and questions are sent to them, whatever the provider. It fails nothing: run it before and
  after a change to how memory or a conversation is searched,
  and compare. A change to the notes, the conversations, the questions or the models changes
  every number, so say so with it.
- `pnpm after-publish <from> <to> [checks.mjs]` (`scripts/after-publish.mjs`) is run once a
  release is on npm, on the packages npm serves; the registry is all it reaches outside this
  computer. npm says the new release has a shrinkwrap, and it passes the pack smoke test. The
  previous one, a dashboard on free
  ports with a scratch home and a stand-in model, updates itself to it as **Update now** does,
  installing the tree the shrinkwrap names; the new one then answers a turn and prints nothing for readers that leave or for a daemon
  that stops, and the previous release opens the home again when the schema is the same.
  `checks.mjs` is what that one release says it does: written for it, and not kept here; its
  `before` export runs on the previous release before the update, for what the update carries over,
  and its `prepare` export on the scratch home before the previous release first starts. 0.94.0
  to 0.100.0 download an embedding model at a home's first start: `prepare` can put the model in
  `models/` first, and without it a run from one of them searches memory by words, so that the
  registry stays all the run reaches.

## Conventions

- Biome: single quotes, no semicolons, trailing commas, 2-space indent, 100 columns. It covers
  `apps/web` too, except the generated `apps/web/src/routeTree.gen.ts`, which only the web build
  writes.
- TypeScript is strict, with `noUncheckedIndexedAccess` and `verbatimModuleSyntax`; relative
  imports end in `.ts` (`apps/web` uses extensionless Vite imports).
- Web: use the shared `<Button>` (`apps/web/src/components/Button.tsx`). Corners come in one
  family, which `apps/web/src/styles.css` names: `rounded-lg` for a box on the page's background
  (a box inside another gets the smaller corner by itself), `rounded-md` for what is inside one,
  `rounded-full` for what names an Agent, a Team or a place to go to;
  `apps/web/test/corners.test.ts` refuses any other. Setup, Manage and Attention pages are built
  from the parts in `apps/web/src/components/ui/`: `parts.tsx` (the card, its rows and lists, row
  menus, empty states, notices, facts, check lists, chips) and `form.tsx` (fields, choice cards, a
  saved key, switch rows, the Save bar and its status words), not from markup of their own. A
  Setup page is a list of lines that open (`OpenList`, `OpenRow`), what a line opens is a
  `ConfigDetail` at `?open=<id>` with everything about that one thing, its Delete included, and
  what can be added is behind the page's one Add button.
- Docs are short operator guides of current behaviour; update them with the code. Stories in
  `docs/backlog/` stay at 25–60 lines. Do not commit test evidence, release journals or build
  output.

## Standing decisions

- Build features directly for one local user, without admission, lease, receipt, evidence or
  qualification ceremony.
- The compatibility promise (`docs/compatibility.md`, from 1.0): the home, CLI commands with
  their flags, setting names and values, the files Agents read and write, backups, Linux and
  macOS keep working through 1.x; a change that would break one waits for 2.0. Everything else,
  the HTTP API and `--json` output included, changes directly: no legacy paths, compatibility
  shims, feature flags for cutover or deprecation periods. Database migrations keep every
  home.
- Every management feature ships in both the CLI and the web UI.
- Linux first; macOS runs plain host execution, and its unit suite and installer run on
  GitHub's Macs before a release that changes something they are about, and hold none up. Windows is a beta from 0.95.0, native (not WSL), outside the
  compatibility promise: Bazilion runs in a window there, with no background service and no
  update from Setup, and Agents' commands run in Git for Windows' bash, never in Docker (not
  offered there: `services.ts`, `resolveShellSecurityConfig`). A child process is
  started in the tree of the one that starts it (`OWN_TREE` in `src/lib/process-tree.ts`), so
  that Windows ends it with its parent, and a tree is ended with `taskkill /T`; a process that
  must be asked to stop is started with an IPC channel and asked over it (`askToStop`,
  `onAskedToStop`), since Windows has no signals to ask with. Never close such a channel from
  the parent's side to ask: Node then never says that the child has closed. Names Windows keeps
  for itself are refused there only (`src/core/windows-names.ts`), and a linked Team is a
  junction, removed alone (`src/core/team/slot.ts`).
- Docker is the only sandbox (`BAZILION_BASH_SANDBOX=off|docker`) and applies to every kind of
  turn.
- Removed in the November 2026 cleanup and not to be reintroduced unless asked for: review
  packets, specialist verification, publication to a code host, the native Bubblewrap sandbox, the
  separate protected turn surface, the communication approval queue, workspace leases and
  recovery, `coding_*` tools with receipts, logs and snapshots, macOS process adapters, pairing
  codes and token scopes, and release-qualification scaffolding.
- Only the `bazilion` package is published to npm.
