---
id: BAZ-142
title: "Team memory searched by meaning, with qmd's whole pipeline"
status: draft
created: 2026-12-14
release: 0.94.0
---

# BAZ-142 — Team memory searched by meaning, with qmd's whole pipeline

## Outcome

Asked for on 2026-12-14, before 1.0: "it really affects the basic functionality of the app and
it was an oversight". Bazilion used four calls of qmd (index, reindex, keyword search, snippets).
0.93.0 makes keyword search find notes for a question (notes with some of its words follow those
with all of them); a note that answers in other words ("version 2 on Friday" for "release
date") is still not found. Here memory is searched by meaning too, as qmd is made to.

## What the owner chose

- **Embeddings from a local model, a provider's optional.** qmd's small embedding model is
  downloaded once into the home and runs on the computer, so notes never leave it and every home
  has it, whatever its provider (Anthropic and the ChatGPT subscription have no embeddings).
  Setup can name a provider's embedding model instead (OpenAI, Gemini, Mistral, Ollama, LM
  Studio, llama.cpp: qmd's remote embeddings, an OpenAI-compatible `/v1/embeddings`).
- **qmd's full pipeline:** its query expansion and reranker models as well (about 1.7 GB more),
  not only embeddings: keywords and meaning fused, then reranked.
- **Folder descriptions** (qmd contexts): a line for a folder of notes (`decisions/`: what the
  Team decided), returned with each hit in it; set by Agents, in the web UI and the CLI.
- **Part of a long note:** `memory_read` takes a range of lines, so an Agent reads where a hit is.
- **Front matter filters:** notes with YAML front matter (`status: open`) searched with a filter
  on those fields.
- **Its own release,** 0.94.0, a candidate tried on the owner's home before 1.0.

## To settle while building

- Models run in the daemon, which lives on, not in each turn's worker; a worker asks over RPC.
- When models download (Setup, with progress, or the first search) and where (`models/` in the
  home, left out of backups, removed by uninstall); until they are there, search is by keywords.
- Notes are embedded when written; changing the embedding model embeds them all again.
- What a search costs in time and memory on a small Linux machine, measured, not guessed.
- `pnpm check:real` calls a provider's embedding model.
