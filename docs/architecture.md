# Architecture

Bazilion is a local, single-user multi-agent application. One daemon owns all state, credentials
and the LLM/tool stack; the CLI and the web UI are clients of its HTTP API. Each Agent turn runs
in a short-lived worker process that drives the embedded Pi agent engine.

## Processes

```text
CLI (@bazilion/client) ── bearer token ──────────────────┐
                                                         ▼
Browser ── session + CSRF cookies ── web UI ──────── daemon ─── SQLite + files
                                     :22945           :22946
                                                         │
                                       ┌─────────────────┴──────────────┐
                                       ▼                                ▼
                                turn workers                  browser and MCP processes
                          (stdin / stdout / Node IPC)        (live across turns)
```

Both listeners bind loopback unless `BAZILION_DAEMON_HOST` or `BAZILION_HOST` says otherwise, which
the daemon warns about. Remote access goes through the web UI behind Tailscale Serve
([private gateway](private-gateway.md)), at one HTTPS address that Bazilion is given. The web server decides
for each request whether it came by that address or by this computer's own, tells the daemon,
forwards the browser's session cookie of that address and never turns it into a bearer token.

| Location | Holds |
| --- | --- |
| `apps/daemon/src/core/` | SQLite schema and wrapper, repositories, domain operations, paths, config and secrets, the provider table |
| `apps/daemon/src/lib/` | Turn preparation and running, auth middleware, scheduler, and one module or directory per feature (browser, MCP, Telegram, Git review, …) |
| `apps/daemon/src/routes/` | HTTP routes |
| `apps/daemon/src/runtime/` | Pi session and system prompt, provider runtime, ChatGPT OAuth, tool definitions, shell, memory backend, worker process and IPC |
| `apps/cli/` | The `bazilion` CLI, the daemon and dashboard launchers, the offline `backup restore` and `uninstall` |
| `apps/web/` | TanStack Start web UI and its same-origin gateway to the daemon |
| `packages/api-types/` | HTTP and IPC wire types, with no dependencies |
| `packages/client/` | The fetch-based HTTP client used by the CLI and the web server |

Only the daemon imports daemon code at runtime. The CLI's offline commands import a few daemon
helpers (pidfile, schema), and CLI tests reach into the daemon for setup.

## State

```text
~/.bazilion/                  # or $BAZILION_HOME
  bazilion.db                 # every record, settings, encrypted secrets, tokens
  auth.json                   # bootstrap token; the CLI's remote target after `bazilion login`
  daemon.pid                  # PID of the running daemon
  daemon.port                 # its port: the CLI sends its token there, and nowhere else
  agents/<id>/                # SOUL.md ROLE.md IDENTITY.md [BOOTSTRAP.md], sessions/, uploads/,
                              # [requests/]
  teams/<slug>/               # Team workspace (a directory, or a symlink to a project)
  memory/<team>/              # a Team's memory notes; memory/.search.sqlite searches them all,
                              # and what each Agent's conversations said
  results/<id>                # saved results; results/incoming/ holds deliveries being copied
  profiles/<id>/              # Agent templates
  skills/<name>/              # SKILL.md and helper files
  browsers/<agent-id>/        # managed browser profile (cookies, logins)
```

| Data | Lives in | Written by |
| --- | --- | --- |
| Agent documents | `agents/<id>/` | Copied from the Agent template at spawn; the Agent edits them with `home_write` and `home_edit`. `BOOTSTRAP.md` is read-only to it and removed by `bootstrap_done` |
| Agent template documents | `profiles/<id>/` | You; existing Agents keep their own copies |
| About you | `about_you` | You (Setup → You and your devices, `bazilion about-you`); Agents through `user_md_get` / `user_md_write` with an etag ([About you](about-you.md)) |
| A Team's notes about you | `teams.user_md` | You (the Team's sheet, `bazilion team about-you`); its Agents through the same tools, part `team` |
| Skills | `skills/<name>/`; who wrote one in `skill_meta` | Imports; an Agent's `skill_write` for a skill of its own; your edits under Manage → Skills ([skills](skills.md)) |
| Team memory | `memory/<team>/`, in the home, never in the Team's folder | `memory_*` tools, the Team's memory sheet in the web workspace, `bazilion memory`; the home's search index (`memory/.search.sqlite`) is made again from them and from the conversations' files, folder descriptions are in `memory_folders` |
| Conversations | `agents/<id>/sessions/<id>.jsonl` | Pi; the database keeps titles and which one is active |
| Uploaded files | `agents/<id>/uploads/` | The daemon, for non-image attachments |
| Requests to the model | `agents/<id>/requests/<conversation-id>/` | The worker, while [Developer tools](developer-tools.md) record them; left out of backups |
| Background jobs; pictures, videos and sounds being made | `agents/<id>/jobs/`, `agents/<id>/media/` | The daemon, so that a restart can still tell the Agent how they ended |
| Saved results | `results/<id>`, recorded in `agent_results` | `deliver_file`, `canvas`, `image_generate`, video, sound and speech |
| Messages, triggers, queue, policy, tokens, sessions | SQLite | The daemon |
| The turns that run, and what Agents asked you | `running_turns`, `waiting_asks` | The daemon, so that a start goes on with a turn a stop cut short and what waits for you is still there |
| Credentials | `secrets` (encrypted) | `/config`, `bazilion config set`, ChatGPT sign-in |
| Browser profiles | `browsers/<agent-id>/` | The browser; left out of backups |

Pi's session JSONL is the only transcript: there is no runs or events table. Agent documents live
outside the Team tree; the Team's own `AGENTS.md` files are read separately as
[repository instructions](coding-environments.md#repository-instructions).

The database uses `node:sqlite` with WAL and foreign keys; transactions are explicit
`BEGIN`/`COMMIT`/`ROLLBACK`. Only the daemon opens it while it runs: it writes `daemon.pid` first,
and a second daemon, `backup restore` and `uninstall` refuse a home whose pidfile names a live
process.

`apps/daemon/src/core/db/schema.sql` is the whole schema: an empty database gets it in one
transaction, with the latest schema version in `PRAGMA user_version`. An older database is brought
to it by `apps/daemon/src/core/db/migrations/` (`NNN-name.sql` turns version NNN - 1 into NNN;
`001-baseline.sql` is the schema of 0.26.0 to 0.62.0). The daemon copies the database into
`upgrades/` first and applies the migrations in one transaction, which commits only when the result
matches `schema.sql` (comments and spacing aside). A newer or unknown database is refused
untouched. See [upgrades](upgrades.md).

## Authentication and secrets

On first start the daemon creates the home, the database and a bootstrap token, whose plaintext
it writes to `auth.json`. `bazilion.db` and `auth.json` are a pair: when only one of them exists,
or `auth.json` does not match the token row, the daemon refuses to start. The home is closed to
the other users of the computer (mode 700), `auth.json` and the database to all but you. The
bootstrap token cannot be revoked; it can be replaced (below).

- The CLI sends the bootstrap token (or a device token) as a bearer. Every token has full access;
  a device token expires only when created with an expiry.
- The browser logs in with any active token and receives a session cookie and a session-bound
  CSRF cookie; the token itself is not stored. A session ends after 30 days without use, or when
  its token is revoked. A browser that signs in again, with a token or a link, ends the session
  its cookie held: **Signed in**, on Setup → You and your devices, lists one per browser.
- A token (not a session) can ask `POST /api/auth/sign-in-link` for a one-time link,
  `GET /api/login/link?code=…`, that gives a browser such a session. The code is random, works
  once, for two minutes, while its token is active, and lives only in the daemon's memory
  (`lib/sign-in-links.ts`). `bazilion open` and `bazilion dashboard` open one
  ([installing](install.md#signing-in)), and not as the argument of a command
  (`apps/cli/src/sign-in.ts`): `osascript` reads it on a Mac, and on Linux the browser is
  started with the address of a hand-off (`hand-off.ts`) that answers once, and only a
  connection the kernel says is this user's; any other is closed unanswered. The link
  answers with a page that goes on to the workspace by itself, not with a redirect: sent to
  it from another site, a browser would hold the new session's cookie back from the page a
  redirect leads to.
- Without a token only `POST /api/login`, `GET /api/login/link` and a minimal `GET /api/health`
  answer. Until an
  enabled provider has a saved model and it has been said where commands run
  (`BAZILION_BASH_SANDBOX`, which a new home is asked and never assumes), the API answers 409
  except for configuration, auth, token, session and provider-test routes, and the web UI shows
  `/welcome`. The first working provider creates the `default` Agent template and the `default` Team.
  A home that already has Agents is past that question (`core/setup.ts`).
- The web gateway checks Host and Origin, drops forwarding headers it does not expect, caps
  request bodies (64 KiB without a credential, 64 MiB with one the daemon knows) and requires the
  CSRF header for writes made with a session.

Settings are environment-variable-shaped keys. Plain values (URLs, ids) are in `config`; secrets
are AES-256-GCM envelopes in `secrets`, with the key derived from the bootstrap token (PBKDF2).
Anyone who can read both the database and `auth.json` can decrypt them. The daemon's effective
environment is its process environment over stored secrets over stored config.

The bootstrap token can be replaced (**Setup → You and your devices**, `bazilion token replace`):
`auth.json` names the new token beside the old one, one transaction encrypts the secrets again, adds
the new token's row and revokes the old, and the file then names the new one alone. A daemon that
starts on a file naming both keeps the one the database holds. [Security](security.md) says what all
of this protects.

## Turns

Every turn, whatever started it (web or CLI chat, a follow-up, Telegram, a schedule or an inbox
wake), is prepared and run the same way: the daemon resolves the Agent and its conversation,
starts a worker, hands it the turn on stdin and streams its NDJSON frames back. The worker has no
database handle; messaging, results, questions, search, image generation, browser and MCP calls go
back to the daemon over Node IPC. Cancelling is keyed by Agent id. Details:
[agent engine](agent-engine.md).

A turn belongs to the daemon, not to the client that started it. Any number of readers follow it
while it runs (`GET /api/agents/:id/turn`: another page, a phone, `bazilion agent watch`), and a
message can be told to it (`POST /api/agents/:id/tell`), which the Agent reads after the step it
is at. A turn that a stop of the daemon cut short is written down, and the next start goes on
with it; what an Agent asked you waits as long as it takes, a restart included. A long
conversation's summary is made ahead of time, in the daemon, between two turns.

Provider tests, web search and image generation run in the daemon, which keeps their
credentials. The ChatGPT refresh token never leaves the daemon; a worker asks for a fresh access
token over IPC.

## Capabilities

- **Tools and skills.** Each turn gets an explicit tool list and Bazilion's own system prompt; Pi
  discovers no extensions, skills, prompt templates, prompt files or context files. Skills are
  prompt text: each attached `SKILL.md` body is added to the system prompt, and its scripts run
  through `bash`. An Agent writes skills for itself with `skill_write`; they are its own until you
  attach them elsewhere.
- **Shell.** With `BAZILION_BASH_SANDBOX=off` Pi's file tools and `bash` run on the
  host in the Team directory, unisolated. With `docker`, each command runs in a fresh
  network-less container, and the file tools reach only the folders mounted into it. Optional dangerous-command approval pauses flagged commands.
  See [coding](coding-environments.md).
- **Teams and messages.** An Agent belongs to one Team: its workspace, its notes about you, shared memory and
  policy. Agents message each other through the mailbox; [Team Policy](team-policy.md) limits who
  may message whom; an exchange whose Agents repeat themselves stops, and you can stop one.
- **Scheduling.** An in-process scheduler (5 s tick) fires interval and cron triggers and wakes
  Agents that have unread mail. Each run of a schedule happens at most once and is never retried.
- **Long-lived resources.** Browsers and MCP connections live in the daemon across turns and are
  reached from workers through IPC proxies. See [managed browser](browser-research.md) and
  [MCP](mcp.md).
- **Results.** Delivered files and generated images are stored in the database and survive the
  turn. See [results](results.md).
- **Code changes.** Tool output streams live; Git is read through one read-only capture for the
  Changes views. See [change review](change-review.md).
- **Activity.** `GET /api/activity` says, per Agent, whether a turn runs and what it is at (its
  model asked, loading, reading, thinking or writing, or the call that runs, with the model a
  call asks when it has one of its own), and what waits for you. What a running turn is at is
  kept in memory only ([agent engine](agent-engine.md#while-a-turn-runs)).
- **Live feed.** `GET /api/events` (server-sent events, `lib/live.ts`) pushes the activity feed
  and what is open in Attention when they change: the question and approval registries, turn
  start and end and acknowledgements signal at once (`lib/live-signal.ts`), what a working
  Agent is at has the activity alone looked at again, and a check every second catches the
  rest. How long a model has been waited for is sent as it is then and is no change by itself:
  a page counts the seconds on. It runs only while someone is connected. The
  [web workspace](workspace.md) reads it instead of polling.

## Not built

- A2A federation or any other remote-agent protocol. The HTTP API changes with each release
  ([compatibility](compatibility.md)); the CLI is what scripts rely on.
- Native mobile apps: phones use the web UI through the private gateway, on the home screen and
  with notifications ([phone and tablet](phone.md)).
- Windows beyond a beta. Bazilion is developed on Linux and tested on Linux and macOS (the Docker
  sandbox on Linux only); on Windows, in beta, it runs in a window of its own, with no background
  service and no update from Setup, and is checked on GitHub's Windows runners
  ([installing](install.md#windows-beta)).
