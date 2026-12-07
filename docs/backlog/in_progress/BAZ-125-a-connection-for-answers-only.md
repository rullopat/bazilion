---
id: BAZ-125
title: "A connection for answers only"
status: in_progress
created: 2026-12-07
release: v0.84.0
---

# BAZ-125 — A connection for answers only

## Outcome

Asked on 2026-12-07: "I think I can configure a communication biderectional now, but I think I
cannot configure it in a master and slave mode, where the master asks and the slave answers
only." A connection between two Agents was for any message or absent, so the Agent that was
asked could either not answer at all or write whenever it liked. A connection can now let its
sender only answer. Added to 0.84.0 the same day.

## As built

- **An edge allows any message, or answers only.** `team_policy_edges.answers_only_since` is
  when it became so (null: any message); `team_template_edges.answers_only` says only that it
  is. `answersOnly` on the wire, said only where it is so. Migration 014 makes both tables anew
  and keeps every edge as one for any message; it adds an index on `messages.reply_to`.
- **The rule** (`core/team-policy/authorization.ts`): `messageReach` says what policy lets one
  Agent write another, `mayMessage` takes the message it answers. Along answers only a message
  is allowed as the first reply to a message its recipient sent the sender since the edge
  became so, and that asked for a reply. Without `reply_to` it is refused with the latest
  message that waits. Asked in the transaction that stores the message.
- **In both modes.** An edge for answers only holds between teammates of an open Team too.
  Between Teams one on either side leaves the sender answers only, since the later of the two.
  A save keeps the moment of an edge that stays for answers only.
- **Both Agents are told** (`lib/team-host.ts`, `runtime/session/prompt.ts`,
  `lib/scheduler.ts`): the one that only answers in its instructions and in the wake prompt
  (its reply is its one message: the result, not an acknowledgement); the one that asks sees
  the other marked "can only answer you".
- **CLI**: `team policy allow <team> <from> <to> --answers-only`, `--no-answers-only` for any
  message again; with neither, an edge there is stays as it is. It checks what the daemon
  stored. `show` says what each edge may send; templates and their files keep it.
- **Web**: a tick "… only answers …" under each direction a message can go, which says when
  there is nothing to answer. An open arrowhead on the map, the kind in the table's cell, and
  the members that only answer in the side panel, also in a Team where everyone can message.

## Checks

`team-authorization.test.ts` (the rule: one answer, messages from before, no reply asked, an
answer given elsewhere, both modes, between Teams), `team-host.test.ts` and `scheduler.test.ts`
(what both Agents are told), `team-templates.test.ts`, `migrations.test.ts` (every edge kept),
the CLI's and the web's `team-policy.test.ts`, and in the browser a connection made one for
answers only, saved, and found to refuse a first message. An independent review found the
first rule let old messages be answered; the points above about "since" came from it.

## Limits

- One answer for each message: an Agent that acknowledged a task cannot report on it later
  until it is written to again. Both Agents are told so.
- A message that was never answered can be answered at any later time.
- A page of the web UI from before 0.84.0, left open, saves connections without their kind.
- Nothing warns when a template or the CLI leaves answers only without a way to be asked; the
  Connections view does.
