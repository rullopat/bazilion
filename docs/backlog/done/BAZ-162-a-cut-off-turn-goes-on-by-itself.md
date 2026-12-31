---
id: BAZ-162
title: "A cut-off turn goes on by itself"
status: done
created: 2026-12-31
release: v0.104.0
---

# BAZ-162 — A cut-off turn goes on by itself

## Outcome

Stopping Bazilion ended every turn that ran: a restart of the service, the installer run again,
the computer going off. The conversation kept what was saved, but the work stopped there. A
follow-up was marked failed and its queue paused, a schedule's run failed, and a chat's turn
simply ended, until somebody noticed and asked again. Now the next start goes on with the turns
the stop cut short, and says so to the Agent.

## As built

- **Written down while it runs.** A turn of a chat, of a follow-up (the web's, a terminal's,
  Telegram's), of a schedule's run or of a wake is a row in `running_turns` (schema 23) from the
  moment its message is saved to its end. A stop leaves the row, and its follow-up or run.
- **Gone on with at the start.** Before the scheduler and the queue start, each turn found is
  held, as a running turn holds its Agent, and a turn with the same id goes on in the same
  conversation. Its end is the end of the follow-up or of the run.
- **The Agent is told what happened,** in place of a message: Bazilion was stopped while it
  worked and has started again; nothing the conversation holds was lost, but the step it was at
  did not finish, so what it had done may be there and its result is not; check what the
  unfinished step left before doing it again, and carry on; and whether somebody still waits
  for what they asked. The conversation shows it as an update, **Bazilion started again**.
- **What waited for you first.** A turn cut while it waited for you goes on when you have
  answered, told what you decided; a command you allowed is run again without asking twice
  (BAZ-161).
- **Never twice at the same place.** A turn that went on once and is cut again before a tool
  call of its own ended, or at the tool call it was cut at before, is not taken up again:
  whatever stops Bazilion may be its doing. Its follow-up or run then fails as interrupted, as
  before. One that waits for you is kept all the same: it does nothing until you answer.
- **Shown like any turn.** Pages and `bazilion agent watch` follow it (BAZ-160), a Telegram
  message's reply comes to its topic, and its end notifies your devices as the first would have.

**Not in this story:** a helper, which ends with the stop as before; a turn on a teammate's
message, whose mail is given to the Agent again at the start, as before.

## Limits

- A step that was cut is not undone and not finished: a command half run stays half run. The
  Agent is told to look before it does it again, and what it then does is the model's.
- A turn that goes on asks as the first could: a chat's can put a card to you again, a queued
  follow-up's cannot, and both ask for approval as before.
- A backup holds no running turn: a home restored from one goes on with none.
- A turn cut before its message was saved, or begun before 0.104.0, ends as it did before.

## Checks

- `apps/cli/test/turns-that-last.test.ts`, `daemon-shutdown-turn.test.ts`: a follow-up cut by
  the stop goes on, with a real worker too; one cut twice before a step of its own does not.
- `apps/daemon/test/core/cut-turns.test.ts`, `test/lib/cut-turns.test.ts` and
  `test/lib/turn-written-down.test.ts`: what is written down, kept, held, told and ended;
  `apps/daemon/test/lib/scheduler.test.ts` for a schedule's run.
