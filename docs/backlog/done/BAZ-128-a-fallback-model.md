---
id: BAZ-128
title: "A fallback model when a provider refuses a reply"
status: done
created: 2026-12-08
shipped: 2026-12-08
release: v0.85.0
---

# BAZ-128 — A fallback model when a provider refuses a reply

## Outcome

Asked on 2026-12-08, after ChatGPT's weekly allowance ran out and every Agent on it stopped:
"I would also like to configure a generic fallback provider/model and to be configurable per
agent as well if needed." A turn the provider refuses is answered by another model instead.

## As built

- **Settings**: `BAZILION_FALLBACK_MODEL` (empty: none), under Fallback on the Models page.
  Per Agent, `agents.fallback_model` (schema 15, `015-agent-fallback-model.sql`): NULL for
  Setup's, `off` for none, or a model; the Agent tab, or `bazilion agent edit
  --fallback-model` (`""` for Setup's). `core/fallback.ts` reads both.
- **The turn**: `turnFallback` leaves out a fallback that is the turn's own model, or whose
  provider cannot answer now (off, its key gone); a ChatGPT sign-in only the fallback needs and
  that cannot be refreshed costs the fallback, not the turn. One Pi runtime holds both models'
  credentials (`createPiModels`); a fallback whose window nothing says is left out. After the
  run, the worker takes a held refusal over unless the turn was stopped or the window is too
  full for any summary (`tooFull`): the session moves to the fallback at the Agent's reasoning
  level, and one more run starts with a message of Bazilion's nobody is shown
  (`TAKE_OVER_MESSAGE`). Unlike the draft's "nothing new is stored", that message stays in the
  session: the model has to be told it answers in the other's place. `{ type: 'fallback' }` is
  told with the fallback's first reply, so a stop before it leaves the refusal as it was.
- **The transcript**: each reply the fallback writes is marked (`markFallbackReplies`), so the
  history gives the refused reply `takenOverBy` and the fallback's `writtenBy`, as the live
  events do. The next turn opens on the Agent's own model, as every turn does.
- **What the owner sees**: a note saying who did not reply and why, who answered instead, and
  that the next message goes to the Agent's model again; a chip on the fallback's replies; a
  failure naming both when the fallback fails too; `[fallback: …]` in the terminal, a line on
  Telegram.

## Checks

CLI tests against two stand-in servers (LM Studio, Ollama): the fallback answers (the meter
keeps the Agent's window), both refuse, an Agent with `off`, an Agent's own over Setup's, the
next turn on the own model. A ChatGPT refresh refused for a fallback alone; web tests of the
entries live and loaded; a browser test of the note in light and dark with axe; the migration
test with its hash. A review of the daemon side found five flaws, all fixed before release.
