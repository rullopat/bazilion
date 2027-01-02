---
id: BAZ-168
title: "Connecting a llama-swap server takes all of it"
status: done
created: 2027-01-02
release: v0.108.0
---

# BAZ-168 — Connecting a llama-swap server takes all of it

## Outcome

A llama-swap server lists a model for nearly every line of **Setup → What Agents can do**, and
connecting it used to add one chat model and leave every other line to be chosen by hand, one
page at a time. Now connecting it takes all of it: every chat model is in Chat, and every line
that had no model has the server's, each shown with a tick before anything is saved.

## As built

- **Every chat name is ticked**: the chat models, the other names the server gives them and its
  selectors. The name a connection starts with (`chat`) is first, so the test asks that one and a
  first run's Default template starts with it.
- **Each line without a model gets the server's**, for the ten abilities and for memory search:
  the name its stack gives that use (`image`, `video`, `music`, `speech`, `speech-design`,
  `speech-clone`, `transcribe`, `svg`, `decide`, `guard`, `embed`, `rerank`), else the first model
  listed for it. A name counts only on a model the listing says is for that use: it chooses
  among the models of a kind, and never says what a model is.
- **Nothing that was chosen is changed**: a line with a model of another account, a saved
  **None** or a value in the daemon's environment is not offered. Memory search is one tick, and
  is set to **By meaning, reranked** only where how notes are found was never chosen.
- **Shown before it is saved**: the connect form lists the lines with a tick each, and what was
  taken is said when it is connected. Looking stores nothing.
- **A server connected before** says on its page, after **Refresh**, what it lists that is not in
  use yet, and **Add everything** saves the ticked chat names and lines together.
- `bazilion provider connect llama-swap` takes all of it on a first connection and prints what
  it set (`--models` names the chat models, `--no-abilities` leaves the other settings);
  `bazilion provider models llama-swap --all` takes what a connected server lists since, and
  the plain command ends with what is not in use yet.
- The connection and the models route take the settings with the models and store them in one
  transaction, and refuse any setting that is not this server's model for an ability or for
  memory search.

**Not in this story:** fallbacks and the Speech voice, which stay as they are; other local
servers, whose lists do not say what a model is for; choosing another model of a kind in the
connect form (the line's own page does).

## Limits

- Where a server has several models of a kind and gives none the stack's name, the first it
  lists is taken, which is the first by name: the tick shows which, and its page changes it.
- `provider connect` fills nothing when it connects a server again: `provider models --all` does.
- A chat model with a small window is ticked too; an Agent's instructions may not fit it.

## Checks

- `apps/daemon/test/routes/llama-swap.test.ts`, `apps/daemon/test/lib/llama-swap.test.ts`: what a
  server would fill and what it leaves, connecting with it, what is refused, what is added later.
- `apps/cli/test/provider-connect.test.ts`: a connection with everything, `--no-abilities`, `--all`.
- `apps/web/test/abilities.test.ts`, `e2e/web-setup.e2e.test.ts`: the form's ticks, what is saved,
  and **Add everything** on a connected server's page.
