---
id: BAZ-093
title: "The rest of OpenClaw's tool list"
status: draft
created: 2026-11-27
release: later
---

# BAZ-093 — The rest of OpenClaw's tool list

## Outcome

When OpenClaw's tools were compared with Bazilion's (2026-11-26), these were judged not worth
doing yet. They stay here for later releases. Each one gets its own story when it is picked. The
ones marked **needs a decision** go against a standing decision in `AGENTS.md`.

## The list, in a suggested order

Video and music generation and the Agent in the workspace moved to 0.65.0, as BAZ-095 and
BAZ-097; tool search and Code Mode to 0.66.0, as BAZ-100; `x_search` to 0.67.0, as BAZ-107.
Nodes are part of BAZ-110 (other machines, phone and tablet), a draft of its own since 2026-11-29.

1. **Goals**: a lasting goal per conversation that the Agent keeps working on after each turn,
   until it is met or blocked. It overlaps the follow-up queue, so the story starts by deciding
   how the two meet.
2. **Tool rules per Agent and per kind of turn**: which tools an Agent gets (say, a researcher
   without commands), and which tools Telegram or schedule turns get. Rules per sender are left
   out, because there is one user (BAZ-109 would change that).
3. **`code_execution`**: Python on xAI's servers, with no access to local files. Useful only
   where commands are off.
4. **Plugins and gateway control**: the Agent adds an MCP server or a skill, or changes a
   setting. **Needs a decision:** today only you manage connections and settings.
5. **Elevated mode**: one turn that runs its commands on the host while Docker is on. **Needs a
   decision:** Docker applies to every kind of turn.

## Notes

- The order is a suggestion; what each release takes is picked when it is planned.
- Each item that adds a management feature ships in both the CLI and the web UI, like
  everything else.
