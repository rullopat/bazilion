---
id: BAZ-122
title: "Quick with a lot in it, part two"
status: done
created: 2026-12-05
shipped: 2026-12-06
release: v0.81.0
---

# BAZ-122 — Quick with a lot in it, part two

## Outcome

Planned on 2026-12-05 for 0.81.0, the plan left open for more: "plan already 5 for 0.81.0 (but
leave the plan open for more features)". What [BAZ-121](BAZ-121-the-page-stays-quick.md) left in
its Limits, on the daemon's side of the same long conversations and busy Agents. The owner added
Pi 1.8.0 to the same release: "There is a new version of Pi agent, I want also that to be in
0.81.0 with BAZ-122".

## As built

- **What follows, read without the rest.** `runtime/pi/transcript-index.ts` keeps, for the
  conversation of each Agent the daemon last read whole, the file it came from (inode and size),
  the branch's last entry, where each shown message's line ends and when it was written, the
  compactions and the window's last reading. `GET …/sessions/messages?after=N&at=` brings it up
  to date with the lines appended since (each must be the child of the one before), checks that
  the Nth shown message was written at `at`, and parses only the lines after it. A file replaced
  (Pi writes a transcript again now and then), shrunk or gone on from an earlier entry is read
  again from its start, as is a conversation never read; the answer is the same either way.
- **The Agent tab counts without reading the lists.** `GET /api/agents/:id/counts` answers the
  schedules on and paused, the unread messages and the secrets; the tab asks for it after each
  turn, and the schedules, mailbox and secrets sheets read their lists when they open.
- **Pi 1.8.0**, with what it changes for Bazilion (see the changeset of that release).

## Measured

What follows one exchange added to a conversation of 600 messages (893 KB): 893,444 bytes of the
file read before, 1,166 now (the 583-byte exchange, read to bring the index up to date and to
answer). After a turn, the Agent tab of an Agent with 100 schedules, 60 unread messages and its
secrets: three lists read before (the schedules with their last runs), one answer of four numbers
now.

Checks: `conversation-history.test.ts` counts the bytes read; `performance-pages.e2e.test.ts`
records what the Agent tab asks for after a turn. Both fail on 0.80.0.

## Limits

The index is kept for one conversation per Agent, the one last read whole: a second tab showing
another conversation of the same Agent makes each read whole again, as before. The end of a turn
still builds the whole history in the worker, from the session it holds, before the daemon cuts
it to what follows.

## Not in it

Arrow keys in a Radix menu drawing its items: measured in BAZ-121, Radix's own behaviour.
