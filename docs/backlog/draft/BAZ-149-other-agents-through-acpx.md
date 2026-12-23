---
id: BAZ-149
title: "Other agents through acpx, a ready-made ACP client"
status: draft
created: 2026-12-23
release: later
---

# BAZ-149 — Other agents through acpx, a ready-made ACP client

## Outcome

[acpx](https://acpx.sh/) is a headless client for ACP, the Agent Client Protocol (MIT,
`github.com/openclaw/acpx`). Bazilion would use it instead of an ACP client of its own, to build
the "Bazilion as the client" half of BAZ-146: an Agent hands a task to Claude Code, Codex, Pi,
Gemini CLI, OpenCode or another agent on acpx's list. It comes after 1.0, with BAZ-146.

acpx knows about thirty agents and the adapter command that starts each one. It keeps a session
across turns, queues prompts, cancels and steers. Its `acpx/runtime` export (`createAcpRuntime`)
runs inside another program, which tells it where sessions are kept, answers each permission
request (`onPermissionRequest`), may launch the agent's process (`launchProcess`), names the
environment variables an agent never gets, and turns ACP's file and terminal callbacks on or off.

## Scope

- **acpx in the daemon.** `acpx/runtime` is a dependency of the daemon, pinned and in the
  shrinkwrap. Its sessions are kept in the home, so backups take them, not in `~/.acpx`.
- **Outside agents under Setup → Tools and `bazilion config set`.** Each is picked from acpx's
  list (its `agent-registry` export), or is a command you give. Each keeps its own login on this
  computer. Bazilion's credentials are kept out of its environment, as `toolEnvironment` does.
- **BAZ-146's tools on the runtime.** `outside_start`, `outside_wait` and `outside_stop` drive one
  acpx session per task on the Team's workspace; its updates show as live output.
- **Permission requests** go through `onPermissionRequest`. They reach you as dangerous-command
  approval does: in the conversation, in the Telegram topic or with `bazilion approval`. With
  nobody there, as in a schedule's run, a request is denied, as acpx's default
  `--non-interactive-permissions deny` does.
- **Files and terminals.** ACP's file callbacks are answered inside the workspace only.
  Terminals are off, or go through Bazilion's shell so that the sandbox and approval apply. acpx
  says neither callback is an OS sandbox: what the agent does with its own tools is outside both.

**Not in this story:** Bazilion as the agent (`bazilion acp`, BAZ-146); acpx's flows
(`acpx flow run`) and `compare`.

## To decide

- **acpx is an alpha** (0.27.2 on 2026-12-22). Pin it and update it as Pi is updated, and decide
  what happens when its runtime API changes.
- **The runtime or the `acpx` command.** An Agent with a shell can run `acpx` itself, but then its
  flags decide permissions and Bazilion's approval does not apply; only the runtime lets it answer.
- **Where the agent runs**, as in BAZ-146. `launchProcess` could start it in the Docker sandbox,
  but its login is not there.
- **Windows.** There, acpx needs each named agent's `argv` in its config.

## Checks

- A stand-in ACP agent, scripted like `e2e/model-server.ts`, given to the runtime as a command:
  a task followed to its answer, a permission request answered and one denied with nobody there,
  a file outside the workspace refused, a stop, and none of Bazilion's credentials in its
  environment.
- Once by hand with Claude Code, Codex and Pi.
