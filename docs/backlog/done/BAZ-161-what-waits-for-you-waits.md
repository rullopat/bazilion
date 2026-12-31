---
id: BAZ-161
title: "What waits for you waits as long as it takes"
status: done
created: 2026-12-31
release: v0.104.0
---

# BAZ-161 — What waits for you waits as long as it takes

## Outcome

An Agent that needed you had five minutes of you. A command or a tool that asked first was
denied after that, a question went unanswered, and a restart of Bazilion ended every card, with
the actions and secret requests that had no time limit of their own. Whoever was away for
lunch came back to an Agent that had been refused. Now what an Agent asks you waits until you
answer it or stop its turn, and a restart or an update loses none of it.

## As built

- **No clock.** A command or a tool to allow, and a card of questions, wait as long as it takes.
  The cards say so, `bazilion approval list` and `bazilion question list` say since when each
  waits, and Attention lists the one that has waited longest first.
- **Kept in the home.** Each is written to `waiting_asks` (schema 23) when it is asked and
  removed when it is answered or its turn is stopped. One that cannot be written waits in the
  daemon's memory, as all of them did before.
- **Through a restart.** A start puts back what waited. A card or an approval belongs to a turn
  the stop cut short: that turn holds its Agent again, and goes on once you have answered, told
  what it asked and what you decided (BAZ-162). An action and a secret request hold no turn:
  they wait with the Agent free, and your answer starts its next turn, as before.
- **Allowed after a restart, run once.** The command or call has not run. The turn that goes on
  is told to do it again exactly as it was, and that one call of that turn asks nobody twice.
- **An update does not wait for you.** A turn that only waits for your answer is not among the
  turns an update waits for: its answer goes on with it afterwards.
- **In a terminal chat** the question's prompt ends when the card is answered elsewhere or its
  turn ends, and says so.
- A notification about something that waits is kept a day for a device that is off.

**Not in this story:** turns nobody can answer (a schedule, a teammate's message) refuse a
dangerous command or a tool that asks first at once, as before.

## Limits

- An Agent held by a card or an approval nobody answers runs nothing else: its follow-ups and
  schedules wait behind it until you answer or press **Stop**.
- In the Agent's Telegram topic the stop replaces the buttons with a line that says Bazilion
  was stopped, and what still waits is posted again once Bazilion has started.
- A backup holds nothing that waits: a home restored from one asks none of it again.
- A card or an approval that ran out before 0.104.0 stays in its conversation as it ended.

## Checks

- `apps/cli/test/turns-that-last.test.ts`: a command, a question and an action wait through a
  restart; allowed, refused and stopped afterwards.
- `apps/daemon/test/lib/bash-approval.test.ts`, `questions.test.ts`, `cut-turns.test.ts`, and
  `apps/daemon/test/core/cut-turns.test.ts` for the table.
- `apps/daemon/test/lib/telegram-waiting.test.ts`: asked again in the topic after a start;
  `apps/daemon/test/lib/backup.test.ts`: a backup holds nothing that waits.
- `e2e/web-turns.e2e.test.ts`: a command still asked after a restart, allowed, goes on.
