---
id: BAZ-163
title: "Summaries made ahead of time"
status: done
created: 2026-12-31
release: v0.104.0
---

# BAZ-163 — Summaries made ahead of time

## Outcome

A conversation that fills the model's window is summarized, and the turn that got there waited
while its model wrote the summary: with a large window, minutes in which the Agent seemed to do
nothing, in the middle of the work. The summary can be written before it is needed. Now, once a
conversation's next turn is likely to fill the window, Bazilion has the summary made right
after the turn that brought it there, and the next turn starts from it.

## As built

- **When.** After each turn of an Agent's own that ran to its end, the daemon looks at how the
  conversation's turns filled the window since the latest summary: where the latest reply left
  it and how much the longest turn added. When one more such turn would get to where Pi
  compacts (`nearsCompaction`: Pi's own rule, with the window the turn would have) and nothing
  waits for the Agent, the summary is made at once.
- **The Agent is busy with it**, and says so: **Working: summarizing the conversation**. A
  message for it waits as behind a turn, and is read from the summary on. Stop ends the
  summary, and what waited starts.
- **Your changes come first.** Another conversation, a new one, an edit, an archive: none is
  refused for a summary. The change ends it and takes its place.
- **How.** Pi's own compaction, as `/compact` runs it, on a copy of the conversation held in
  memory. It joins the file whole, in one step, only while its Agent is still held for it.
- **A model on your own server** (LM Studio, Ollama, llama.cpp, llama-swap) answers one request
  after another: there a summary starts only while nothing else runs on that server and the
  model is still loaded, and gives way to whatever starts there.
- **One switch:** **Summarize ahead of time** under **Setup → System**, **Long conversations**;
  `bazilion config set BAZILION_SUMMARIES_AHEAD false`. On unless switched off; off, a
  conversation is summarized when a turn gets to the end of its window, as before.
- **Nothing kept, one attempt.** What is being written when Bazilion stops is given up, no
  update waits for it, and a summary that was ended is asked for again by the next turn's end.

**Not in this story:** a helper's conversation, and a model that reports no token counts, which
are summarized when a turn gets there.

## Limits

- A summary made ahead is made sooner, so a long conversation is summarized somewhat more
  often: up to about twice where one turn takes a large share of a small window. A conversation
  nobody goes on with is summarized once for nothing.
- A turn far longer than any before it can still fill the window first, and then waits for its
  own summary as before.
- Developer tools do not record the request, as they record no summary's.

## Checks

- `apps/daemon/test/runtime/compaction.test.ts`: when a summary is worth making.
  `apps/daemon/test/lib/summaries-ahead.test.ts`, `model-work.test.ts`, `agent-cancel.test.ts`:
  the Agent held, Stop, a change that takes its place, an own server, the switch, the stop.
- `apps/cli/test/summaries-ahead.test.ts`: a real daemon summarizes after a turn and the next
  turn goes on from the summary. `e2e/web-turns.e2e.test.ts`: the line in Setup and its switch.
