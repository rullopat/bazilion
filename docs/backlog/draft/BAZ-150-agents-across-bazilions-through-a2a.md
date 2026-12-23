---
id: BAZ-150
title: "Agents across Bazilions through A2A"
status: draft
created: 2026-12-23
release: later
---

# BAZ-150 — Agents across Bazilions through A2A

## Outcome

On a server for several people, each person has a Bazilion of their own (BAZ-109's "a Bazilion
each", run from one place by BAZ-138). Their Agents hand tasks to each other's Agents. They use
[A2A](https://a2a-protocol.org/), the Agent2Agent protocol (Linux Foundation, Apache-2.0,
version 1.0), which any other A2A agent speaks too. This settles BAZ-110's "installs talking" in
favour of an open protocol. It comes after 1.0.

A2A runs over HTTPS. An agent describes itself in an Agent Card (skills, address, how to sign
in) and works on each message as a task (`SendMessage`, `SendStreamingMessage`, `GetTask`,
`CancelTask`, `SubscribeToTask`): working, input required, completed or failed, with artifacts.
A caller never sees its steps.

## Scope

- **Agents offered.** An Agent is reachable only once you offer it (off by default; a schema
  change with its migration). Its card gives its name, a description you write, and its skills.
- **A task is a turn.** Each caller and A2A context (`contextId`) gets a conversation of its own,
  as a Telegram topic does. The reply is the task's message, and the files the Agent delivers
  are its artifacts. Commands are approved by you, as for every turn, never by the caller.
- **Callers' credentials.** `bazilion a2a peer add <name>` and Setup → Access give each peer a
  bearer token, named, listed with its last use and revocable. What a peer may ask is the Team's
  policy, as for Agent-to-Agent messages (BAZ-016); what it started is marked with its name.
- **Agents as callers.** `bazilion a2a agent add <card URL>` and Setup → Tools add an A2A agent
  with its token. BAZ-146's `outside_start`, `outside_wait` and `outside_stop` take it as well:
  they send the message, follow the stream, cancel the task, and keep its artifacts as results.
- **Reached** at the private gateway's HTTPS address (`BAZILION_PUBLIC_ORIGIN`), as A2A requires
  in production. Funnel stays refused.
- **The library:** `@a2a-js/sdk` (Apache-2.0) for both sides, if it speaks version 1.0.

**Not in this story:** several people in one Bazilion (BAZ-109); agents started on this computer
(ACP, BAZ-146, BAZ-149); push notifications to callers not connected; a directory of agents.

## To decide

- **One card per Agent, or one per Bazilion** with a `tenant` per Agent. The well-known path
  (`/.well-known/agent-card.json`) holds one card per address.
- **Who answers an Agent's questions** during a task: the caller (input required) or you.
- **Sign-in on a shared server:** tokens per peer, or the organisation's OpenID Connect, which A2A
  also describes, so that a person's Agent is known as theirs.
- **Who hands out the peers:** each person by hand, or BAZ-138's central software.
- **The promise:** whether Bazilion's A2A side joins `docs/compatibility.md` with `/api/v1`
  (BAZ-135).

## Checks

- Two scratch Bazilions on free ports with the stand-in model, one Agent offered. The other's
  Agent sends it a task and gets the reply and a file. A cancel works; a revoked token, and an
  Agent not offered, are refused.
- The SDK's client against Bazilion's side, and Bazilion against an A2A project sample agent.
