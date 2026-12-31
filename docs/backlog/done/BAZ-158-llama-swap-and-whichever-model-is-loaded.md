---
id: BAZ-158
title: "llama-swap by its name, and a model that is whichever one is loaded"
status: done
created: 2026-12-31
release: v0.103.0
---

# BAZ-158 — llama-swap by its name, and a model that is whichever one is loaded

## Outcome

Two changes to the local server that serves many models behind one address (BAZ-148).

**It is called what it is.** Bazilion reads llama-swap's list of models and sends llama-swap
every request; multi-gufo writes its configuration for Gufo's models and answers nothing
itself. So the provider is `llama-swap`, and one set up by hand is the same provider.

**An Agent can name the smallest model it needs, not one model.** Loading a model takes from
seconds to minutes, and where memory is short another is unloaded first. A selector of
llama-swap is a name for several models, chosen among at each request: one that lists a small
model before larger ones is answered by a larger one that is already loaded.

## As built

- **The provider is `llama-swap`**: `bazilion provider connect llama-swap`, `LLAMA_SWAP_URL`,
  `LLAMA_SWAP_API_KEY`, models as `llama-swap:<name>`. Migration 022 moves what a home holds
  under the old names: address, key, chat models, last test, and the model and fallback of
  every Agent, template, Team template and ability. Its address stays the one multi-gufo uses.
- **Old conversations stay its own**: their replies name the provider as it was called, and the
  provider is still known by that name (`formerPiNames`), so Usage counts them as before.
- **Told by its list**: a list whose entries carry llama-swap's own details is llama-swap's,
  whether or not it says what its models are for; one that says nothing lists chat models.
- **A selector is a chat model** when every model it names is a chat model of the same list:
  in Setup's chat models, every model menu and `bazilion provider models llama-swap`, with its
  name, its description and the models behind it. Its window is the smallest of theirs, it
  reads pictures only when all do, and it has the reasoning levels they share; sharing none,
  no level is sent. A turn reads all of it from the list, and loads nothing to know it.
- **Which model answered** is on each reply for which the server names another model than the
  one asked, as it does for a selector, live and when the conversation is opened later.
- **No minimum or maximum setting in Bazilion**: the sizes are the server's selectors. A
  maximum is a selector that ends at a size.

**Not in this story:** selectors of embedding, reranking or media models; LM Studio and
Ollama, which have nothing like one.

## Limits

- A conversation must fit the smallest model a selector stands for.
- The model can change from one request to the next, inside a turn too; the one that takes
  over reads the whole conversation again. Bazilion keeps no conversation on one model.
- A selector whose models share no reasoning level leaves each at its own default.
- A variable under an old name in the daemon's environment is no longer read.

## Checks

- `test/core/migrations.test.ts`: a home of 0.102.0 with the old names in every place.
- `e2e/web-setup.e2e.test.ts`: a selector chosen in Setup, and the reply that names its model.
- A real llama-swap with stand-in models: an Agent on a selector is answered by the loaded
  model, the reply names it, and a conversation saved under the old name goes on.
