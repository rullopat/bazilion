---
id: BAZ-122
title: "Quick with a lot in it, part two"
status: draft
created: 2026-12-05
release: v0.81.0
---

# BAZ-122 — Quick with a lot in it, part two

## Outcome

Planned on 2026-12-05 for 0.81.0, the plan left open for more: "plan already 5 for 0.81.0 (but
leave the plan open for more features)". What [BAZ-121](../in_progress/BAZ-121-the-page-stays-quick.md)
left in its Limits, on the daemon's side of the same long conversations and busy Agents.

## What it takes

1. **What follows, read without the rest.** `GET …/sessions/messages?after=N&at=` and a chat
   request's `known` send only what follows the messages the page has, but the daemon still
   parses the whole conversation file to find them (`knownStart` in
   `apps/daemon/src/routes/agent-chat.ts`). With a few thousand messages that is the larger part
   of every refresh. Read from where the page's messages end instead: remember, per conversation
   file, where in the file the Nth shown message ends while the file only grows, and start there;
   anything else (a compaction, a rewrite, a file that shrank) reads it whole as today.
2. **The Agent tab counts without reading the lists.** After each turn the tab reads the Agent's
   schedules, unread messages and secrets to count them (`AgentPanel.tsx`). One route answers the
   counts (`GET /api/agents/:id/counts` or a field of an existing answer), and the lists are read
   when their section opens.

Each part gets checks in `pnpm test:perf` (or a daemon test that counts what is read) that fail
on 0.80.0 and pass after.

## Open

The plan of 0.81.0 is left open for more: what else goes in is decided when it is picked.

## Not in it

Arrow keys in a Radix menu drawing its items: measured in BAZ-121, Radix's own behaviour.
