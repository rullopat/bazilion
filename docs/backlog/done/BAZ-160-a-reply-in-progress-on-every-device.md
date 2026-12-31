---
id: BAZ-160
title: "A reply in progress, on every device"
status: done
created: 2026-12-31
release: v0.104.0
---

# BAZ-160 — A reply in progress, on every device

## Outcome

A turn was written on the page that started it, and nowhere else. Another tab, a phone picked up
halfway through, or any page while a schedule or a Telegram message ran a turn, showed what was
already saved and then waited: the reply appeared when it was whole, a step when it had ended. A
turn belongs to Bazilion, not to a page, so now every page that shows its conversation follows
it as it is written, wherever it started.

## As built

- **Readers of a running turn.** The daemon knows each Agent's running turn
  (`lib/running-turns.ts`) and takes any number of readers: `GET /api/agents/:id/turn`.
- **What a reader gets first:** what the conversation saved after the messages it says it
  shows, and what is on its way and in no saved message yet (`runtime/pi/live-tail.ts`): the
  reply as far as it is written, the steps that run with what each has printed so far, a
  summary being made, what was told to the turn and not read. Then every frame of the turn, to
  its last, as the page that started it has them.
- **In order.** The worker writes that first frame among the turn's own, so a reader knows which
  frames it already holds: nothing is missed, nothing shown twice.
- **Web:** a page joins a turn it did not start as soon as the Agent's queue names one for the
  conversation on screen, and joins again after a broken connection. **Stop**, the cards of what
  waits for you, and **Tell now** (BAZ-159) work from every page.
- **CLI:** `bazilion agent watch <agent> [--conversation <id>]` follows the running turn to its
  end from any terminal, and says when the Agent is not working.
- **A message as its readers see it.** A turn's `user_message` carries the message as the
  conversation shows it, for the pages that did not send it.

**Not in this story:** a helper's run, which is not the Agent's turn and is shown in the Helpers
sheet; the Telegram topic, which gets replies when they are whole, as before.

## Limits

- A reader that joins is given the reply so far in one piece, not word by word again.
- Nothing of a running turn is kept apart from its conversation: a page opened after the turn
  reads the conversation.
- `agent watch` prints what is on its way and what follows, not the steps that had already ended.

## Checks

- `apps/cli/test/running-turn.test.ts`: a second reader joins a running turn; a reader that says
  what it shows is sent what follows; the CLI follows a turn from another terminal.
- `e2e/web-turns.e2e.test.ts`: a reply being written is on a second page as far as it is
  written, and a turn started elsewhere is written on the open page, where Stop ends it.
