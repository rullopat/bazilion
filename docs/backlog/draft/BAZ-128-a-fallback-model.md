---
id: BAZ-128
title: "A fallback model when a provider refuses a reply"
status: draft
created: 2026-12-08
release: v0.85.0
---

# BAZ-128 — A fallback model when a provider refuses a reply

## Outcome

Asked on 2026-12-08, after ChatGPT's weekly allowance ran out and every Agent on it stopped (0.84.2
made the failure say why): "I would also like to configure a generic fallback provider/model and
to be configurable per agent as well if needed." A turn the provider refuses is answered by
another model instead of failing.

## Scope

- **One fallback for the home** (`BAZILION_FALLBACK_MODEL`, a chat model or `off`), set on
  Setup → Models and with `bazilion config set`. It is not set until the owner chooses one.
- **Per Agent** (`agents.fallback_model`, schema 15 with its migration): the Agent tab's Model
  section and `bazilion agent edit --fallback-model <provider:model|off|"">`. An empty value means
  Setup's again; `off` means this Agent has none.
- **When it steps in**: only for a reply the provider refused, once Pi will not ask again (the
  held refusal of 0.84.2). It never steps in for a stop, a cancel, or a window too full for any
  summary. It steps in once per turn, never in a chain, and not when it is the model that
  refused. The next turn starts on the Agent's own model.
- **What the owner sees**:
  - In the conversation, a note: "ChatGPT (GPT-6.2 Sol) did not reply: <reason>. Fireworks AI
    (auto) answered instead." The reply is marked with the model that wrote it.
  - When both fail, the failure names both.
  - On Telegram, the same note as one line.
- **The chooser warns**:
  - when the fallback reads less than the Agent's model: "reads text only: pictures in the
    conversation are left out when it answers";
  - when it is on the same account as the model it stands in for, since a usage limit stops
    both.

## How

- `prepareAgentTurn` resolves the fallback with the model and hands the worker its credentials
  too. The worker switches the session's model and asks again. Pi records the model change in
  the session JSONL, which stays the only transcript.
- The note is drawn from the refused reply and the next one's provider and model, so nothing
  new is stored for it.
- A template sets no fallback: the owner asked for Setup and per Agent.

## Not in this story

- Falling back for images, video, music, speech or transcription.
- A list of several fallbacks tried in turn.
- Choosing the fallback automatically.

## Checks

Chat tests against the stand-in model server: a 402 answered by the fallback, both refusing, a
stop never retried, the next turn back on the own model, an Agent with `off`. The migration test
and its hash, an e2e test of the note, and the release's `after-publish` checks.
