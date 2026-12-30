---
id: BAZ-155
title: "Memory search on an index of Bazilion's own"
status: done
created: 2026-12-30
release: v0.101.0
---

# BAZ-155 — Memory search on an index of Bazilion's own

## Outcome

Team memory is searched in an index Bazilion keeps itself, in SQLite, with models that come from
your providers. qmd is gone, with llama.cpp in Bazilion's process and the model files a home
downloaded. Search got better where it was weakest: one note among many alike, other words.

## As built

- **The index** (`src/runtime/memory/`): one file, `memory/.search.sqlite`, made from the notes,
  which stay the only truth. Words are found by SQLite's own full-text search (FTS5, in
  `node:sqlite`). Notes are cut into pieces at headings, paragraphs and list lines, and each
  piece's vector is compared in the daemon, with no extension.
- **A search by meaning** lists the notes nearest the question and those that hold its words,
  and counts each by both: how near it is among those listed, and how much of the question's
  words it holds. A reranker then reads the best pieces of the first 40 notes, and its order
  stands. A hit shows the piece that matched.
- **Models are your providers'** (`BAZILION_MEMORY_EMBEDDINGS`, `BAZILION_MEMORY_RERANKER`, as
  `provider:model`): OpenAI, Google Gemini, Mistral, LM Studio, Ollama, llama.cpp and multi-gufo
  embed; llama.cpp and multi-gufo rerank. Without an embedding model a search is by words, and
  Setup and `bazilion memory status` say what is missing. A note's text goes to the provider
  you named and to no other; another model embeds every note again.
- **At the update** the earlier index and model files go. A home that searched by meaning with
  them finds notes by their words until a model is named, and Attention says so.
- **What Agents call stays**, and the settings' values. `bazilion memory download` and
  `remove-models` went; `bazilion memory embed` embeds what waits after a failure.

## Measured

`pnpm eval:memory` on a made-up home (255 notes, 134 questions with a known answer): the right
note first, among the first three, among the ten shown, and a search's median time. The models
were an EmbeddingGemma and Qwen3 Reranker 0.6B both times, now a local server's.

| | 0.100.0, with qmd | now |
| --- | --- | --- |
| By words | 50%, 67%, 80%; 32 ms | 49%, 67%, 81%; 1 ms |
| By meaning | 72%, 87%, 96%; 42 ms | 78%, 93%, 99%; 10 ms |
| Reranked | 60%, 88%, 96%; 1.3 s | 90%, 97%, 99%; 0.16 s |

An install is 320 MB where it was 2,004 MB (`@tobilu/qmd`, node-llama-cpp, better-sqlite3,
sqlite-vec and the tree-sitter grammars went: 282 packages of 441 are left). The daemon holds
280 MB while it searches by meaning, where it held 1,532 MB and 519 MB of graphics memory. The
published 0.100.0, updated on a home it had searched by meaning, found its 255 notes again.

## Limits

- By meaning, a note that answers alone came first for 87% (qmd 89%), one among many for 63% (38%).
- Every search shows its nearest notes, also when nothing answers: a reranker's score was low
  for 6 of the 7 questions nothing answers, and for 38 of the 134 others, so it decides nothing.
- Not built: other wordings an Agent adds to its search (written from the question alone, they
  moved first place by two points); conversations in the same search (BAZ-156).
