---
id: BAZ-151
title: "Requests between Agents: a state, a conversation of their own, files, a cancel"
status: done
created: 2026-12-23
release: v0.99.0
---

# BAZ-151 — Requests between Agents

## Outcome

Part of BAZ-112. Messages between Agents take what fits from A2A, the protocol of BAZ-150. Each
request has a state, gets a conversation of its own, carries files and can be withdrawn. Today an
Agent that asks another learns nothing until a reply comes. A request lands in the recipient's
chat with you, text is all it carries, and only you can stop it. This goes in before 1.0, so that
`send`, `inbox` and `team exchange` are settled before the compatibility promise holds. With it,
BAZ-152 moves an Agent's role to ROLE.md and gives each Agent a card its teammates look up.

## Scope

- **A state the daemon keeps.** Each message is waiting, being worked on, answered, ended
  without an answer, failed (with the reason), withdrawn or stopped. It is kept in the
  database, so a restart keeps it, and no Agent writes it.
  - `send_message` says what the recipient is doing ("busy; it reads this when its turn
    ends") instead of always "reads it now".
  - `wait_for_reply` returns at the next change of state, and stops with the turn. It no longer
    gives up after a fixed 30 seconds.
  - A failed turn of the recipient reaches the sender, in the conversation it asked from, as a
    reply does.
- **A conversation of its own.** The first message of an exchange to an Agent opens a
  conversation on it, titled by its sender ("From Ada: …"). Later messages of that exchange go
  there; a reply still goes where its question was asked. Conversations say where they came
  from, so the list marks these. The request must say what is needed, since the recipient does
  not see your chat.
- **Files.** `send_message` takes `files`, copied as `deliver_file` copies them, into the
  recipient's uploads, also across Teams. The message names them, and the Mailbox and
  `bazilion inbox show` list them.
- **Withdrawn by its sender.** `withdraw_message`: unread, it is never delivered; being worked
  on, the turn in its conversation stops. You still stop a whole exchange.
- **You see the states.** `bazilion inbox list`, `bazilion team exchange list`, the Mailbox and
  Connections' **Going on now** show each request's state.
- **Fixed on the way.** The daemon takes the sender from the turn, not from the worker. A message
  to be read quietly is not told "you MUST reply". An unknown `reply_to` is refused with its
  reason. `bazilion inbox stopped` lists as many as its help says.
- A schema change with its migration; existing messages count as answered or ended.

## Decided

- **An exchange that repeats a message:** the code stays: the repeat is refused and not
  delivered, its sender is told, and the exchange goes on. The guide now says so.

## Checks

- Unit: each state and its change, restart, withdraw, files across Teams, the conversation of an
  exchange, the sender taken from the turn.
- CLI: `inbox list` and `team exchange list` with states, files in `inbox show`.
- Browser: a request's state in the Mailbox and **Going on now**, and its conversation marked.
