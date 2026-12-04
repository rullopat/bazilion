---
id: BAZ-120
title: "Developer tools: the requests sent to the model"
status: in_progress
created: 2026-12-04
release: v0.79.0
---

# BAZ-120 — Developer tools: the requests sent to the model

## Outcome

Asked for on 2026-12-04, after issue #178 (the `schedule_add` description held the minute, so
every turn's first request changed in its tools and the provider's prompt cache was lost: about
70 s a turn on llama.cpp at 50–70k tokens, and the full input price on cloud providers): "a nice
GUI that we would probably call developer / debug / advanced (maybe you decide?) where we can see
in details how the prompt is sent to the inference engine."

## Scope

The fix for #178 itself (the time moves from the tools to each message) is in 0.78.0, as
asked on 2026-12-04.

- **Developer tools**, a card on Setup → System and `BAZILION_RECORD_REQUESTS`: off by default.
  While on, the worker records each request it hands the provider's client (Pi's `onPayload`),
  the answer's status, usage and timing, beside the conversation, each part kept once.
- **Requests**, a sheet of the conversation: one bar per request (prompt tokens read from the
  cache, processed, and where the start changed), the list, and one request in detail: its tools,
  system prompt, messages and settings with their sizes, what changed since the request before
  and where, and the body as sent, to copy or download.
- `bazilion conversation requests list`, `show` and `rm` show and delete the same.

## Decided (not asked)

- The name: **Developer tools**, as Chrome and macOS call such views; "debug" suggests something
  broken and "advanced" says nothing about what is inside.
- Recording is off by default: it keeps about as much again as the conversations themselves.
- The order a start is compared in depends on the API: tools, system prompt, messages for
  Anthropic and Bedrock (Anthropic's documented cache order); system prompt, tools, messages for
  the rest, as the usual chat templates of OpenAI-compatible servers render them.
- The commands are `conversation requests list`, `show` and `rm`, as the CLI's other lists are.
