---
id: BAZ-157
title: "A menu and a fallback for every model Agents' tools use"
status: done
created: 2026-12-30
release: v0.102.0
---

# BAZ-157 — A menu and a fallback for every model Agents' tools use

## Outcome

Wherever a connected account's model does something for Agents, it is chosen the same way:
from a menu of the models your accounts have for it, with a fallback beside it. Chat,
pictures, video, music, speech, transcription and web search had both. Memory search took its
two models as typed text and had no fallback, as did the model that searches X; the review
model had a menu and no fallback.

## As built

- **Memory search** (Setup → What Agents can do): **Embedding model** and **Reranker** are
  menus of what the connected accounts have, each with its fallback beside it, saved with the
  form's one Save. A reranker is chosen in the same form as **By meaning, reranked**, before
  anything is saved. The card below says which models are asked and how many notes wait.
- **What a menu holds**: a hosted provider's embedding models once its key is saved; of a local
  server whose list says what each model is for (multi-gufo), the ones that embed or rerank,
  also under the other names it gives them; of one that does not say (LM Studio, Ollama,
  llama.cpp), every model it lists. An empty menu names the providers to connect.
- **A fallback** (`BAZILION_MEMORY_EMBEDDINGS_FALLBACK`, `BAZILION_MEMORY_RERANKER_FALLBACK`) is
  asked when the first model's provider cannot answer a search. The index keeps vectors by the
  model that made them: the embedding fallback embeds every note too, and the two can change
  places with nothing embedded again. Without one that answers, a search is by words, or keeps
  the order words and meaning gave.
- **The review model** (Commands) has a fallback (`BAZILION_COMMAND_REVIEW_FALLBACK_MODEL`),
  asked when the review model cannot be reached. An answer that cannot be read passes the
  command to you, as before; so do two models that cannot be reached, and the card names both.
- **The model that searches X** (Web search, More settings) is a menu of xAI's models, which
  starts on the default, with a fallback (`BAZILION_X_SEARCH_FALLBACK_MODEL`) asked when xAI
  cannot take a search with it; a search it refuses is not asked again.
- **A setting that is a provider's model** is a kind of its own (`model` in `services.ts`):
  `bazilion config set` checks it as Setup does, `bazilion config list` says which models your
  accounts have, and `bazilion memory status` shows the fallbacks.
- **At the update** the memory index is made again from the notes, and a home that searches by
  meaning embeds every note once more.

## Measured

`pnpm eval:memory` gives what it gave before the change: the right note first, among the
first three and among the ten shown for 49%, 67% and 81% of the questions by words, 78%, 93%
and 99% by meaning, 90%, 97% and 99% reranked.

## Limits

- An embedding fallback costs what the model costs: every note is sent to both providers.
- LM Studio, Ollama and llama.cpp do not say which of their models embed or rerank, so their
  menus hold every model they list.
- One embedding model and one reranker for the home, not one per Agent: the index is one, and
  a vector belongs to the model that made it.
- The menu for X lists every model the bundled catalog has for xAI: which of them xAI lets
  search, it says when one is asked.
