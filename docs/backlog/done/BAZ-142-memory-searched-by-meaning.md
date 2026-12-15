---
id: BAZ-142
title: "Team memory searched by meaning, with qmd's whole pipeline"
status: done
created: 2026-12-14
release: v0.94.0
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
  Setup can name a provider's embedding model instead (OpenAI, Mistral, Ollama, LM Studio,
  llama.cpp: qmd's remote embeddings, an OpenAI-compatible `/v1/embeddings`).
- **qmd's full pipeline:** its query expansion and reranker models as well (about 1.7 GB more),
  not only embeddings: keywords and meaning fused, then reranked.
- **Folder descriptions** (qmd contexts): a line for a folder of notes (`decisions/`: what the
  Team decided), returned with each hit in it; set by Agents, in the web UI and the CLI.
- **Part of a long note** (`memory_read` takes lines) and **front matter filters** (`status: open`).
- **Its own release,** 0.94.0, a candidate tried on the owner's home before 1.0.

## How it was settled

- **The daemon holds the index**, one for the home (`memory/.index.sqlite`, a qmd collection per
  Team), so the models load once, not in every turn's worker; a worker asks over RPC
  (`memoryHost`). Each Team's index from before is removed at start.
- **Measured** on 2026-12-14 with four questions: every one found the right note first. On a Mac
  with Metal the whole pipeline answers in 1.2–1.9 s, 2.5 GB of memory; on a Linux container of 2
  CPUs and 4 GB without a graphics processor in 16–33 s (once 122 s), 4.3 GB, while meaning
  without the reranker takes 1.5 s and about 1 GB. So reranking is the owner's to turn on
  (2026-12-15): every home starts by meaning, and Setup proposes reranking where qmd finds a
  graphics processor (Metal, CUDA, Vulkan) and says it would be slow where it finds none.
- **Models download by themselves** from Hugging Face into `models/` (resumed, checked as GGUF),
  with progress and **Try again**. One a search no longer uses stays until the owner removes it
  (asked on 2026-12-15); by their words removes them all, and is the search till they come.
- **Notes are embedded in the background** after every write and at start; the notes that hold
  a search's words follow those found by meaning, so one written a moment ago is found. Another
  embedding model embeds every note again; a failed search by meaning falls back to words.
- **A provider's key** reaches qmd as `BAZILION_MEMORY_EMBEDDINGS_KEY`, kept from tools.
- **Folder descriptions** are kept in `memory_folders` (schema 18) and given to qmd as contexts,
  which it would lose when its index opens again. **Front matter** becomes qmd's metadata through
  a processor that keeps the note's lines in place, so a hit's line is the note's.

## Limits

- A hit found by meaning points at the start of the part of the note the model read, which in a
  short note is its first line.
- On a computer without a graphics processor, reranked can take many seconds a search.
- Not Gemini: its replies leave out the first vector's `index`, which qmd requires.
