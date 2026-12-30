---
id: BAZ-156
title: "What a conversation said earlier, in the memory search"
status: draft
created: 2026-12-30
release: later
---

# BAZ-156 — What a conversation said earlier, in the memory search

## Outcome

After a compaction an Agent reads a summary in place of the earlier messages. They are still in
the conversation's file, and `recall` searches and rereads them (BAZ-082), but only when the
Agent thinks of it: the summary says nothing about them, and a search finds a message only when
every word of it is in that one message. With this story a memory search also looks into what
the Agent's conversations said earlier, and `recall` is easier to reach and to hit with.

It builds on Bazilion's own index (BAZ-155): qmd reads files from a folder and refuses large
ones, so conversations would have to be written out a second time for it.

## Scope

- **Beside the summary** an Agent is told how many messages it replaces and that `recall`
  searches them: one sentence, said once per compaction.
- **`recall` ranks:** messages that hold every word come first, then those that hold some, as
  memory's search by words does. A question written as a sentence finds something.
- **Conversations in the index.** When a conversation is compacted, what you and the Agent
  wrote in the summarized part goes into the index, a piece per message, under that Agent
  alone. Tool calls and what tools printed stay out: they are most of a conversation's text,
  and `recall` finds exact things in them.
- **`memory_search` shows two groups:** the Team's notes as now, and "earlier in your
  conversations", each hit with its conversation and message number, from which `recall` reads
  on. Only the Agent whose conversations they are is shown them.
- **Kept in step:** a conversation cut back or deleted takes its pieces with it, and an Agent
  that is deleted takes all of its own.
- **`recall` stays** for reading messages in order, for tool output, and for exact words.

**Not in this story:** a search before every reply that puts what it found into the request
(it costs a delay on each reply); notes that fade with age.

## To decide

- **Who embeds them.** With a provider's embedding model, what you and your Agents wrote goes
  to that provider, which today is true of notes alone. Either Setup says so where the model is
  chosen, or conversations are found by words unless the model runs on this computer.
- **Conversations not yet compacted**, the Agent's other ones included: indexed from their
  first message, or only what a summary replaced (recommended: the rest is still read
  whole by the turn it belongs to).
- **Secrets.** What is known to be one is taken out of job logs (BAZ-106): the same before a
  message is indexed, or nothing, since the index stays in the home like the conversation.

## Checks

- The evaluation gains made-up conversations with compactions, and questions whose answer is in
  a summarized part: found by `memory_search`, and by `recall` with a sentence.
- A conversation cut back, deleted, and an Agent deleted leave no piece behind; another Agent
  of the same Team finds none of them.
- The stand-in model's requests show the sentence beside a summary, once.
