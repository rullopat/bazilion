# Documentation

Start with the [README](../README.md): install, first run and the CLI.
[Installing](install.md) covers the one-line installer, the Bazilion app on macOS and signing in.

## How it works

- [Architecture](architecture.md): processes, state on disk, authentication and secrets
- [Agent engine](agent-engine.md): how a turn runs, the worker, tools, Pi and the scheduler

## Running Bazilion

- [Models and providers](models-and-providers.md): connect a provider, choose the models Agents
  use, and read what its state means
- [Tools](tools.md): web search, the page reader, the browser and commands on one page, each card
  saved whole
- [Security](security.md): what Bazilion protects, what it does not, and what to do after a leak
- [Private gateway](private-gateway.md): reach the web UI from other devices over Tailscale
- [Phone and tablet](phone.md): Bazilion on a home screen, and notifications while it is closed
- [Backup, restore and reset](backup.md)
- [Installing](install.md) and [upgrades](upgrades.md)
- [Compatibility](compatibility.md): what every 1.x release keeps working, and what may change
- [What grows in a home](growth-and-retention.md)
- [Developer tools](developer-tools.md): the requests sent to the model, and where each starts
  differently from the one before

## Working with Agents

- [The web workspace](workspace.md): what is where on the home screen, and its address
- [Manage](manage.md): the pages for Agents, Teams, Agent and Team templates, and skills
- [Usage and cost](usage.md): tokens and money per day, Team, Agent, model and conversation
- [Conversations](conversations.md), the [follow-up queue](follow-up-queue.md) and
  [questions](questions.md)
- [Schedules, messages and memory](schedules-and-messages.md): what Agents do on their own, from
  a terminal
- [About you](about-you.md): what every Team's Agents are told about you, and a Team's own notes
- [Skills](skills.md): imported ones, and those Agents write for themselves
- [Team Policy and Team templates](team-policy.md)
- [Coding](coding-environments.md): shell, Docker sandbox, repository instructions
- [Change review and live tool output](change-review.md)
- [Results](results.md), [image generation](image-generation.md), [video and sound](video-and-sound.md)
  and [speech](speech.md): voices, Read aloud, dictation and transcripts
- [More kinds of models](more-kinds-of-models.md): a voice described or cloned, a picture as SVG,
  decisions and moderation, on a model server of your own
- [Web research](web-research.md), the [managed browser](browser-research.md) and [MCP](mcp.md)
- [Telegram](telegram.md) and [Attention notifications](attention-notifications.md)

## Product work

[User stories](backlog/README.md) record what each shipped feature does and what it leaves out.
[`examples/`](../examples/) holds a sample content Team and a Docker image for coding.
