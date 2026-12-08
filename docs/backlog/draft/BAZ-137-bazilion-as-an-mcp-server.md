---
id: BAZ-137
title: "Bazilion as an MCP server"
status: draft
created: 2026-12-08
release: later
---

# BAZ-137 — Bazilion as an MCP server

## Outcome

Part of BAZ-134 (asked for on 2026-12-08). Bazilion reaches other software as an MCP client
today. Serving MCP too lets other agents and agent-shaped software use Bazilion's Agents as
tools:
- a customer's own assistant;
- Claude Code;
- another Bazilion.

They do so without code written for Bazilion.

## Scope

- **Over HTTP** at `/mcp` (MCP's streamable HTTP), with a credential of BAZ-135.
- **Over stdio** with `bazilion mcp serve`, for a client on the same computer, through the
  running daemon.
- **Tools:**
  - `list_agents`: names, roles and Teams;
  - `ask_agent {agent, message, conversation?, wait?}`: the reply's text and its files, or a
    conversation id to read later;
  - `read_conversation`;
  - `list_files` and `get_file`;
  - `answer_question`, for an Agent waiting on a question.
- **Whose work:** a conversation started this way is marked with the credential's name. It
  tells you only when the credential is set to.
- **Under the promise** with `/api/v1`: the tools and their fields.

## Not in this story

- Bazilion's management as MCP tools (making Agents, changing Setup), which other software does
  through `/api/v1`.
- MCP resources and prompts. Tools are what clients use.

## Checks

- MCP conformance tests with the SDK's client over HTTP and stdio.
- A turn asked and answered through `ask_agent` against the stand-in model.
- A refused credential.
