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

- **An edge allows any message, or answers only** (`answers_only` on `team_policy_edges` and
  `team_template_edges`, `answersOnly` on the wire, said only where it is so). Migration 014
  makes both tables anew, since the column stands before their own constraints, and keeps every
  edge as one for any message; it adds an index on `messages.reply_to`.
- **The rule** (`core/team-policy/authorization.ts`): `messageReach` says what policy lets one
  Agent write another (any message, answers, nothing), and `mayMessage` takes the message it
  answers. Along answers only a message is allowed as the first reply to a message its
  recipient sent the sender; without `reply_to` it is refused with the latest message that
  waits, and an answered message gives no further say. It is asked in the transaction that
  stores the message (`lib/communication.ts`), so two answers at once are one after the other.
- **Between Teams** an edge for answers only on either side (`sender -> outside`,
  `outside -> recipient`) leaves the sender answers only. An open Team does not use its
  teammates' edges, of either kind.
- **The Agent is told** (`lib/team-host.ts`, `runtime/session/prompt.ts`): its teammates and
  the Agents of other Teams it can only answer are listed apart, with how an answer is sent.
- **CLI**: `team policy allow <team> <from> <to> --answers-only`; without the switch the edge
  is for any message again. `team policy show` and `team-template show` say what each edge may
  send; a template, a Team made from one, a Team saved as one and an exported file keep it.
- **Web** (`components/connections/PairInspector.tsx`): under a connected direction, a tick
  "… only answers …", which says when there is nothing to answer because the other end cannot
  write first. The map draws an open arrowhead for answers only; the table shows it in the cell
  and selects the pair a cell changed; the side panel names the members that only answer.

## Checks

`team-authorization.test.ts` (the rule, between Teams, what an edit refuses), `team-host.test.ts`
(what a turn is told), `team-templates.test.ts` (templates, a Team made and saved, over HTTP),
`migrations.test.ts` (every edge kept, the index used), the CLI's `team-policy.test.ts`, the
web's `team-policy.test.ts`, and in the browser a connection made one for answers only, saved,
and found to refuse a first message.

## Limits

- One answer for each message: an Agent that acknowledged a task cannot report on it later
  until it is written to again. It is told so, and to say in its answer what it still owes.
- A message that was never answered can be answered at any later time.
- Nothing warns when a template or the CLI leaves answers only without a way to be asked; the
  Connections view does.
