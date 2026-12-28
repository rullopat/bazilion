# bazilion

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Your own team of AI assistants, running on your computer.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workspace-dark.webp">
  <img src="docs/images/workspace.webp" alt="Bazilion in the browser: Teams of Agents on the left, a conversation with one of them in the middle, and the changes it made on the right.">
</picture>

Bazilion gives you AI assistants, called Agents, that live on your own computer. Each has a name,
a job and a memory. They look things up, write, make pictures, work to a timetable and tell your
phone when they have finished. You ask in plain words, as you would ask a person:

- “Every weekday at 9, look at what’s new on the sites I follow, and give me the five things worth
  my time.”
- “Twice a day, check whether this coffee machine is back in stock at these three shops, and at
  what price.”
- “Find out what our three competitors charge for delivery, and write it up as a one-page
  comparison I can send.”
- “Make a cover picture for this post, then read the post aloud.”
- “Before you send it, ask me which headline to use.”

It works with the AI account you already have: sign in with ChatGPT, use a key from Anthropic,
OpenAI, Google and many others, or a model that runs on your computer. It is free and open
source, on macOS and Linux, and on Windows in beta. [What it can do](https://bazilion.com/use-cases/) goes through
each case, and [Phone and tablet](docs/phone.md) shows how to add your phone.

## How it works

Bazilion is a local multi-agent runtime for one person. Agents run on
[Pi's coding agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) with the LLM
provider of your choice (a ChatGPT login, an API key for OpenAI, Anthropic, Google and many
others, or a local LM Studio or Ollama), work in Teams that share a workspace, memory and a
mailbox, run on schedules, and are reachable from a web UI, a CLI and Telegram. One daemon on your
machine owns all state in `~/.bazilion`.

## Quickstart

On macOS or Linux, with nothing installed first:

```sh
curl -fsSL https://bazilion.com/install.sh | bash
```

It brings its own Node.js and installs Bazilion for your user only. On a Mac it also adds the
**Bazilion** app to Applications, keeps Bazilion running in the background from login on, and
opens it in your browser, signed in; on Linux with systemd it runs in the background too
([installing](docs/install.md)). On Windows, in beta, in PowerShell:

```powershell
powershell -c "irm https://bazilion.com/install.ps1 | iex"
```

With Node.js `^26.12.1` already installed, npm works too:

```sh
npm install -g bazilion         # or run each command below as `npx bazilion …`
bazilion dashboard
```

`dashboard` starts the daemon on `127.0.0.1:22946` and the web UI on `127.0.0.1:22945` and opens
your browser, signed in with a one-time link. On first start the daemon creates `~/.bazilion`
(or `$BAZILION_HOME`) with its database and a bootstrap token in `auth.json`; `bazilion open`
signs a browser in again, and another device signs in with a token
(`bazilion token show-local` prints this one). The CLI reads it by itself.

Until first run is done, every page leads to its screen: choose a provider, sign in with ChatGPT or
paste an API key (or pick a model server running on this computer), and press **Connect and test**.
Bazilion asks the model for a short reply, then creates a `default` Agent template and a `default`
Team. It then asks where your Agents run commands, on this computer or in a Docker container, and
chooses neither for you ([security](docs/security.md) says what each leaves an Agent able to reach).
**Start chatting** opens your first Agent. Below it, the same screen suggests [Bazilion's extension
for Chrome](docs/browser-research.md#your-running-browser), for Agents to work in your Chrome too:
optional, and kept under **Setup → What Agents can do**, **Browser**.

The same from a second terminal:

```sh
bazilion provider connect anthropic       # asks for the key, tests it, switches it on
bazilion provider chatgpt login           # or a ChatGPT plan: sign in,
bazilion provider connect openai-codex    # then connect it (`openai-codex` is its id)
bazilion config set BAZILION_BASH_SANDBOX docker    # or off: commands on this computer, as you

bazilion agent spawn --template default --name first
bazilion agent chat <agent-id> --message "say hi"
```

See [models and providers](docs/models-and-providers.md).

`bazilion serve` starts only the daemon. Developed on Linux; every change is tested on Linux and
macOS, except the Docker sandbox, which is tested on Linux only. Windows is in beta
([installing](docs/install.md#windows-beta)), checked on GitHub's Windows runners.

## Concepts

- **Agent template**: `SOUL.md` (who the Agent is), `ROLE.md` (what it does and its rules),
  `IDENTITY.md`, an optional
  first-run `BOOTSTRAP.md`, a default model and skills.
- **Agent**: spawned from an Agent template into a Team. Its own documents and its conversation
  transcripts (Pi session files) live in `~/.bazilion/agents/<id>/`.
- **Team**: a workspace directory (or a link to an existing project), its own notes about you, a
  shared memory and a [policy](docs/team-policy.md) for who may message whom. Every Agent belongs
  to one Team. **Team templates** spawn a whole Team at once.
- **About you**: what the Agents of every Team are told about you, written once
  ([About you](docs/about-you.md)); a Team adds its own notes, or leaves About you out.
- **Skill**: an OpenClaw-style `SKILL.md` whose text is added to the prompt of the Agents it is
  attached to; its scripts run through `bash`. Skills are imported, or written by an Agent for
  itself when it has worked out how to do something ([skills](docs/skills.md)); both are scanned
  for suspicious text.
- **Memory**: Team-shared Markdown notes searched by their words or by meaning (qmd, with models
  that run on your computer), through the `memory_*` tools.
- **Mailbox**: Agents message each other (`send_message`, `read_inbox`, `wait_for_reply`,
  `withdraw_message`), with files; an idle Agent with mail waiting wakes up, a request in a
  conversation of its own, and each message says whether it is waiting, being worked on,
  answered or failed; a failed one can be tried again. A message an Agent repeats is refused,
  and you can stop an exchange.
- **Schedule**: an interval, a cron expression or a moment that wakes an Agent with a stored
  message ([schedules, messages and memory](docs/schedules-and-messages.md)).
- **Coding**: Agents run `bash` and file tools in the Team directory, on the host or in a Docker
  sandbox, guided by the repository's `AGENTS.md` files. See [coding](docs/coding-environments.md)
  and [change review](docs/change-review.md).
- **Tools**: web search and fetch, a managed browser per Agent, MCP servers, image generation,
  and `deliver_file` for [saved results](docs/results.md).
- **Around a chat**: [conversations](docs/conversations.md), a
  [follow-up queue](docs/follow-up-queue.md), [questions](docs/questions.md) the Agent asks you,
  and **Attention** for what needs you.

## CLI

Most commands talk to the daemon over HTTP; `serve` and `dashboard` start it, and
`backup restore`, `uninstall`, `token show-local` and `completion` work without it. Run
`bazilion --help` for the list and `bazilion <command> --help` for options.

| Area | Commands |
| --- | --- |
| Setup | `serve`, `dashboard`, `open`, `app`, `service`, `chrome-extension`, `doctor`, `update`, `backup`, `uninstall`, `completion` |
| Catalog | `agent-template`, `team`, `team-template`, `about-you`, `skill`, `provider`, `config`, `speech`, `mcp` |
| Agents | `agent`, `activity`, `attention`, `usage`, `conversation`, `queue`, `question`, `result`, `memory`, `send`, `inbox`, `schedule`, `job`, `approval` |
| Integrations | `telegram`, `notification` |
| Remote | `login`, `logout`, `token`, `session` |

A flag a command does not take is refused, as are a flag without its value, words beyond a
command's arguments (quote text with spaces), a missing argument and an unknown command, with
exit status 2. A command that deletes for good asks first on a terminal; `--yes` answers
for it, and without a terminal it needs `--yes`. `--force` overrides a safety check (a skill's
scan findings, a restore over a home that is not empty). Exit status: 0 done, 1 failed, 2 the
command line or the request was wrong, 3 a conflict (the Agent is busy), 4 not signed in.

`bazilion agent chat <id> --message "…"` runs one turn and streams it (also from piped stdin, with
`--image` and `--file` attachments); the web UI is the conversational client.

## Web UI

The home screen is one [workspace](docs/workspace.md): Teams and their Agents on the left, each
with what it is doing right now; the open Agent's conversation in the middle; and a side panel
with the Agent's settings, its Team, who may message whom (**Connections**), what changed in the
workspace (**Changes**) and what was delivered (**Files**). Connections, Changes and Files also
open across the whole width, as a map, a side-by-side diff and a gallery. With nothing open, an
overview says who is waiting for you, who is working, and what was delivered last. **Jump to**
(Ctrl+K, ⌘K on a Mac) opens any Agent, Team, conversation or page by name, waiting Agents first,
and runs the common actions; `?` lists the keyboard shortcuts.

The top bar has three places. **Attention** counts what needs you, an Agent's question or a
command to approve first. **Manage** holds the housekeeping pages, under one tab bar: Agents
(grouped by Team), Teams, Agent templates, Team templates and Skills ([manage](docs/manage.md)).
**Setup** (`/config`) is the configuration, on four pages of one line per thing, each opening
everything about it. **What Agents can do**: chat, web search, the browser, commands, images, video,
sound and speech, each with the model or service that does it, its fallback, and what a template or
an Agent has of its own ([models](docs/models-and-providers.md), [tools](docs/tools.md)). **Accounts
and apps**: the accounts that give models, the [apps](docs/mcp.md) your Agents work in and the web
services, each with whether it works. **You and your devices**: About you, Telegram, notifications,
and what is signed in. **System**: the version it runs, health and backups.
**Attention** lists what needs you.
The web UI and the CLI offer the same management features. On a phone or tablet Bazilion goes on
the home screen and notifies you while it is closed ([phone and tablet](docs/phone.md)).

## Configuration

Settings are environment-variable-shaped keys. Set them under **Setup** or with
`bazilion config set <KEY> <value>` (secrets are stored encrypted, other values in plain text;
leave the value out to type it without it being shown, or pipe it in), or in the daemon's own
environment, which wins. A value is checked before it is stored. The ones you
are most likely to change:

| Key | Default | |
| --- | --- | --- |
| `BAZILION_BASH_SANDBOX` | asked at first run | `docker` runs each `bash` command in a fresh network-less container, `off` on this computer as you ([coding](docs/coding-environments.md)) |
| `BAZILION_BASH_APPROVAL` | `off` | `ask` pauses flagged shell commands until you allow them; `review` asks a review model first |
| `BAZILION_WEB_SEARCH` | `auto` | `brave`, `searxng`, `native` or `off` ([web research](docs/web-research.md)) |
| `BAZILION_IMAGE_MODEL` | `off` | the image model and account ([image generation](docs/image-generation.md)) |
| `BAZILION_BROWSER_ENABLED` | `true` | the managed browser ([browser](docs/browser-research.md)) |
| `BAZILION_UPDATE_CHECK` | `true` | looks for a newer release when it starts and once a day ([upgrades](docs/upgrades.md)) |
| `BAZILION_BACKUP_SCHEDULE` | `off` | `daily` or `weekly`: Bazilion backs itself up into `BAZILION_BACKUP_DIR` ([backup](docs/backup.md#on-a-schedule)) |
| `BAZILION_PUBLIC_ORIGIN` | none | the HTTPS address other devices open Bazilion at, through Tailscale Serve ([private gateway](docs/private-gateway.md)) |
| `BAZILION_RECORD_REQUESTS` | `false` | Developer tools: each request sent to the model is kept with its conversation ([developer tools](docs/developer-tools.md)) |

Read only from the process environment: `BAZILION_HOME` (the home directory),
`BAZILION_DAEMON_HOST` and `BAZILION_DAEMON_PORT` (the daemon, `127.0.0.1:22946`), `BAZILION_HOST`
and `BAZILION_PORT` (the web UI, `127.0.0.1:22945`; `bazilion dashboard` sets all four from its
flags), `BAZILION_SCHEDULER=off` (no schedules or inbox wakes) and, for a CLI talking to another
daemon, `BAZILION_SERVER` and `BAZILION_TOKEN`.

ChatGPT sign-in: `bazilion provider chatgpt login` runs the browser flow on `localhost:1455`
(`--device-code` works headless or remote), then `bazilion provider connect openai-codex`; in the
web UI, press **Add** on **Setup → Accounts and apps** and choose ChatGPT. Credentials are stored
encrypted and refreshed by the daemon.

Telegram, MCP servers and remote access each have a guide: [Telegram](docs/telegram.md),
[MCP](docs/mcp.md), [private gateway](docs/private-gateway.md). What Bazilion protects, what it
does not, and what to do when a token or a key leaked (`bazilion token replace` for the one in
`auth.json`) is in [security](docs/security.md).

## Backup and reset

```sh
bazilion backup create --recipient age1…     # online backup, encrypted to an age key
bazilion backup restore <file> [--identity key.txt] [--force]    # with the daemon stopped
bazilion uninstall [--yes] [--all]           # reset the home; --all also removes skills
```

Bazilion says when a newer release is out and updates itself from **Setup → System**, or with
`bazilion update`; a release that does not start is replaced by the one before. An upgrade keeps
the home: the daemon copies the database aside, then migrates it to the new release when it
starts ([upgrades](docs/upgrades.md), [backup](docs/backup.md)).

## Development

```sh
git clone https://github.com/rullopat/bazilion && cd bazilion
mise install                                  # Node 26.12.1 and pnpm 12.15.0 from mise.toml
pnpm install
pnpm tsx apps/cli/src/index.ts serve          # the daemon from source, no build step
cd apps/web && pnpm dev                       # the web UI on http://127.0.0.1:22945
```

From a checkout every `bazilion <cmd>` is `pnpm tsx apps/cli/src/index.ts <cmd>`. Before a
change is done: `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build`; `pnpm test:docker`
runs the Docker sandbox tests (it needs Docker and a pulled `debian:bookworm-slim`). Before a
release, `pnpm build` and then `pnpm check:real` call each LLM provider and paid tool once with
the keys in your environment (the variable names of the settings) and say which work; `--list`
shows what it would call, `--only` narrows it, and music and video run only when named. After
switching Node versions, run `pnpm rebuild better-sqlite3` (or `pnpm install --force`) so native
modules match.

The repository holds three apps (`apps/daemon`, `apps/cli`, `apps/web`) and two internal
packages (`packages/api-types`, `packages/client`); only the `bazilion` CLI package is published.
Start with the [documentation index](docs/README.md), [architecture](docs/architecture.md) and
[agent engine](docs/agent-engine.md); [AGENTS.md](AGENTS.md) has the conventions for coding agents.

## License

[MIT](LICENSE)
