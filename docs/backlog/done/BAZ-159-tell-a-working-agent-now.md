---
id: BAZ-159
title: "Tell a working Agent something now"
status: done
created: 2026-12-31
release: v0.104.0
---

# BAZ-159 — Tell a working Agent something now

## Outcome

A turn can take a long while, and what you think of meanwhile ("use the second file", "skip the
tests for now") had to wait for its end as a follow-up, when the work it would have changed was
done. Now a message sent while the Agent works on that conversation joins the work: the Agent
reads it after the step it is at, and goes on with it in mind.

## As built

- **Web:** while the Agent works on the conversation on screen, **Send** is **Tell now** and
  Enter tells; **Queue follow-up** beside it keeps the message for after the turn. A told
  message shows at the end of the conversation, on every page that shows the turn, with a line
  saying when the Agent reads it; once read, it is a message like any other, where it was read.
- **CLI:** `bazilion agent tell <agent> --message … [--file …] [--image …] [--conversation <id>]`
  says whether the turn took it or it was queued; `--json` prints the answer itself.
- **After the step, not in the middle of it.** The worker hands the message to Pi's `steer`:
  the reply in progress and the tool calls it made end first, then the message goes to the
  model with the next request. Nothing is cut short.
- **Like any message of yours:** pictures to the model, other files saved for the Agent's
  tools, audio with its words when a Transcription model is chosen.
- **A follow-up when the turn ends first.** A turn that takes no more (its run is over, or it
  was stopped) leaves the message a follow-up: at once when it says so, and when it ends for
  one it had taken and not read. **Stop** then pauses the queue, as for follow-ups that wait.
- **One conversation.** Only a turn of the conversation the message is for is told. While the
  Agent works in another one, the message is queued, and the button says so.
- `POST /api/agents/:id/tell`; the turn's events `told`, then `user_message` with the same id.

**Not in this story:** telling from a Telegram topic, whose messages go to the queue; telling a
helper, which is not the Agent's turn.

## Limits

- A message told during a step that takes ten minutes is read in ten minutes. To interrupt,
  press **Stop**.
- What a told message changes is the model's to decide: it reads it as your next message.
- Until the Agent has read it, a told message's pictures are counted on the page, not drawn.
- A message its turn never read is queued when the turn ends, however full the queue is then:
  you were told it was taken, so it is kept. Until then the running Bazilion holds it: one that
  ends without stopping (a power cut, a kill) loses it.
- An Agent held without a turn that runs (one that waits for your answer after a restart, a
  compaction) is not told: **Send** is **Queue follow-up** then.

## Checks

- `apps/cli/test/running-turn.test.ts`: told while a step runs and read after it; told to a
  turn that is stopped first; told while no turn runs; told from another terminal.
- `e2e/web-turns.e2e.test.ts`: sent while the Agent works, it waits in sight, is read after a
  step, and is no follow-up.
