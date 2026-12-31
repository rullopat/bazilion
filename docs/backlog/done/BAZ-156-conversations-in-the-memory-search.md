---
id: BAZ-156
title: "What was said in conversations, in the memory search"
status: done
created: 2026-12-30
release: v0.102.0
---

# BAZ-156 — What was said in conversations, in the memory search

## Outcome

An Agent knew what its Team's notes said and what its conversation still held. What it had
said in another conversation, or before a summary, it found only when it thought of `recall`
and hit every word. Now a memory search also looks into everything the Agent's conversations
said, and `recall` is easier to reach and to hit with.

## As built

- **Conversations in the index.** Every message written to an Agent and every reply of its
  own is in the memory index, from all of its conversations (a schedule's runs, a helper's and
  those with other Agents among them), a message at a time, under that Agent alone: without
  tool calls and what tools printed, and without the credentials Bazilion keeps.
- **`memory_search` lists two groups:** the Team's notes as before, then **Earlier in your
  conversations**, each message with its conversation and number, from which `recall` reads
  on. Of the conversation it is asked in, it lists what a summary replaced: the rest is still
  before the Agent. Only the Agent whose conversations they are is shown them; a search with
  `where` is for notes alone, and so are `bazilion memory search` and the Team's memory in
  the web UI.
- **Only your own servers read them.** A conversation goes to an embedding model or a
  reranker of LM Studio, Ollama, llama.cpp or multi-gufo, never to a hosted one: with OpenAI,
  Google Gemini or Mistral, notes are found as chosen and conversations by their words.
  **Conversations** on the Memory search card and `bazilion memory status` say which.
- **Kept in step.** The daemon reads a conversation's file when a turn of it ends, when it is
  compacted or cut back, before its Agent searches, and every conversation at its start; a
  file that only grew is read from where the last read ended. A conversation cut back loses
  what is no longer in it, and a deleted Agent takes all of its own.
- **Beside a summary** the Agent reads one sentence: how many messages the summary stands
  for, that they stay saved, and that `recall` searches and reads them.
- **`recall` ranks.** The messages that hold every word come first, then those that hold some
  of them, the rarer words counting more, and a search takes a whole sentence. Across the
  Agent's other conversations (`everywhere`) the second group is listed when no conversation
  holds every word.

## Measured

`pnpm eval:memory` gained three made-up Agents, each with three conversations the questions
are about among ten ordinary ones (2,146 messages), and 36 questions whose right message is
known. That message is first, and among the ten shown, for 44% and 61% of them by words, 78%
and 92% by meaning, 83% and 94% reranked. `recall`, asked each question as the sentence it
is, lists the message for 92% (first for 42%); before, a sentence found none. The notes are
found as before: 49%, 67% and 81% by words.

## Limits

- What tools printed is not in the index: `recall` reads it, in the conversation it is in.
- A search by meaning lists the nearest messages whether or not one answers, as it does notes.
- With a hosted embedding model, conversations are found by their words: sending them there
  is not offered.
