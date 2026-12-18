---
id: BAZ-146
title: "Other agents through ACP, both ways"
status: draft
created: 2026-12-18
release: later
---

# BAZ-146 — Other agents through ACP, both ways

## Outcome

Asked for on 2026-12-18: "I would like to introduce ACP (agent client protocol) to be able to
have a bidi direction with other agents (like pi, claude code, codex, etc.) but I think it will be
after version 1.0 for sure".

ACP is a JSON-RPC protocol between a client and a coding agent that the client starts as a child
process. The client is usually an editor. Claude Code, Codex and Pi only ever take the agent's
side, so "both ways" is two parts:
- **Bazilion as the client.** An Agent hands a task to Claude Code, Codex, Pi or another ACP
  agent, and follows it as it follows a helper.
- **Bazilion as the agent.** An ACP editor, such as Zed or JetBrains, talks to a Bazilion Agent.

## Scope

- **Outside agents, under Setup → Tools and `bazilion config set`.** Each has a name and the
  command that starts it: `codex-acp`, Zed's adapter for Claude Code, the community's `pi-acp`.
  Each keeps its own login on this computer; Bazilion gives it none of its keys.
- **Agent tools shaped like the helpers'.** `outside_start {agent, task}` starts one on the Team's
  workspace (`session/new`). `outside_wait` shows what it does as live output (`session/update`)
  and returns its final answer. `outside_stop` sends `session/cancel`.
- **Its requests to Bazilion.** `session/request_permission` reaches you the way dangerous-command
  approval does. `fs/*` is answered inside the workspace only. `terminal/*` runs through
  Bazilion's own shell, so the sandbox and approval apply.
- **`bazilion acp [--agent <name>]`.** It speaks ACP over stdio and hands each prompt to the
  running daemon as a turn, as `bazilion agent chat` does. Steps go out as `session/update`,
  `ask_user` and dangerous commands as `session/request_permission`. `session/load` opens an
  earlier conversation, and `session/cancel` stops the turn.

**Not in this story:** another agent using Bazilion's Agents as tools (BAZ-137, MCP); counting an
outside agent's spending (it bills its own account; Bazilion shows only the usage it reports); and
agents on other machines (ACP starts its agent as a child process).

## To decide

- **Where an outside agent runs.** On the host its own login works, but its commands run outside
  the Docker sandbox unless it uses Bazilion's terminals. In the container it is sandboxed, but it
  needs its login there.
- **Who answers its permission requests:** always you, or the Team's policy first. And what
  happens when nobody is there, as in a schedule's run.
- **Which agents:** any command you name, or only those on ACP's list of agents.
- **`bazilion acp` from another machine** waits for BAZ-135's credentials.

## Checks

- A stand-in ACP agent, scripted like `e2e/model-server.ts`: started and followed, a permission
  request answered, stopped, a file outside the workspace refused.
- `bazilion acp` driven by ACP's TypeScript client against the stand-in model: a turn, a
  question, a cancel, a daemon that stops.
- Once by hand with Claude Code, Codex and Pi through their adapters.
