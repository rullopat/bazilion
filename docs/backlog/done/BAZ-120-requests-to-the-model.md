---
id: BAZ-120
title: "Developer tools: the requests sent to the model"
status: done
created: 2026-12-04
shipped: 2026-12-04
release: v0.79.0
---

# BAZ-120 — Developer tools: the requests sent to the model

## Outcome

Asked for on 2026-12-04, after issue #178 (the `schedule_add` description held the minute, so
every turn's first request changed in its tools and the provider's prompt cache was lost: about
70 s a turn on llama.cpp at 50–70k tokens, and the full input price on cloud providers): "a nice
GUI that we would probably call developer / debug / advanced (maybe you decide?) where we can see
in details how the prompt is sent to the inference engine."

## As built

The fix for #178 itself (the time moves from the tools to each message) shipped in 0.78.0.

- **Developer tools**, a card on Setup → System and `BAZILION_RECORD_REQUESTS`, off by default.
  While on, the worker wraps Pi's `onPayload` and `onResponse` (`runtime/pi/request-recorder.ts`)
  and writes each request, its status, usage and timing beside the conversation:
  `requests.jsonl` and `parts/<sha256>.json`, each part kept once, private to the owner, with the
  credentials Bazilion knows redacted first (`request-store.ts`).
- The daemon reads them (`lib/model-requests/`): the list incrementally, one request whole with
  the first difference from the request before, in the order its API reads the prompt
  (`compare.ts`); a delete moves the folder aside before removing it, so a turn recording
  meanwhile starts a new one.
- **Requests to the model**, in the conversation menu while recording is on or there are some: a
  wide sheet with the bars (cache read, processed, a mark where the start changed), the list, and
  one request in detail (items with sizes and status, the change with a word diff, the body to
  copy or download). `bazilion conversation requests list|show|rm`.
- Backups leave `agents/*/requests` out.

## Decided (not asked)

- The name: **Developer tools**, as Chrome and macOS call such views; "debug" suggests something
  broken and "advanced" says nothing about what is inside.
- Recording is off by default: it keeps about as much again as the conversations themselves.
- The order a start is compared in depends on the API: tools, system prompt, messages for
  Anthropic and Bedrock (Anthropic's documented cache order); system prompt, tools, messages for
  the rest, as the usual chat templates of OpenAI-compatible servers render them.
- The commands are `conversation requests list`, `show` and `rm`, as the CLI's other lists are.

## Limits

- Not recorded: compaction summaries, the command review's verdict, and media and search tools.
- The share of a start that was kept counts JSON characters, not the provider's tokens; on a
  server whose template orders the prompt otherwise, the place found is a guess.
