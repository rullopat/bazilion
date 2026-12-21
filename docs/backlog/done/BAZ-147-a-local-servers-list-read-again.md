---
id: BAZ-147
title: "A local server's list of models read again"
status: done
created: 2026-12-21
release: v0.98.0
---

# BAZ-147 — A local server's list of models read again

## Outcome

LM Studio, Ollama and llama.cpp list the models they have now, and that changes while Bazilion
runs: a model is downloaded, loaded or removed. Their list was read when a provider's models were
chosen and when Chat models opened, so a change meant closing and opening the dialog, and a model
the server no longer had stayed in Chat without a word. A local server's list can now be asked
again where it is shown, and what changed is said.

## Scope

- **Refresh in a local server's settings**, beside **Choose models**: the server is asked again,
  and the settings say what it lists that is not in Chat ("The server also lists 2 models that
  are not in Chat: …"), or that everything it lists is in Chat. Nothing answering at its address
  is said with the address.
- **Refresh on each local server's part of Chat models**: its list is read again, the ticks kept.
- **A chosen model the server no longer lists** stays chosen and in Chat, marked "No longer listed
  by the server", until it is taken out; Bazilion does not take it out on its own.
- **`bazilion provider models <id>`** asks the server each time, and marks such a model under
  "in use" ("not listed by the server now").
- The catalog route says it (`notListed` on a chosen model), so both clients read the same.

## Limits

- Nothing asks a server on its own: a list is read when it is shown and when Refresh is pressed.
- A hosted provider's list comes from Pi's catalog and has no Refresh.
