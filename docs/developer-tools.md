# Developer tools: the requests sent to the model

While **Developer tools** are on, each request a turn hands the provider is kept with its
conversation, so you can read how the prompt reaches the model: its tools, system prompt,
messages and settings, and where it starts differently from the request before it. That start
is what a provider's prompt cache reuses: a request whose tools or system prompt changed at the
top is processed whole again, at the full price and, on a local server, at full length.

Turn them on under **Setup → System**, **Developer tools**, or with
`bazilion config set BAZILION_RECORD_REQUESTS true`. They are off by default: the record takes
about as much room again as the conversations themselves. Turning them off keeps what was
recorded, which stays to read and to delete in the web UI and the CLI.

## What is recorded

For each request: the body as Bazilion finally hands it to the provider's client, after Pi's own
changes, then the answer's HTTP status (when the client reports one; the status of a failed
attempt the client tried again is not kept on an answer that came), its tokens (processed, read
from the cache, written to it, out), how it stopped or its error, the time to the first streamed
token and the time it ended. A request the provider's client sends again before an answer comes
is a request of its own, ended with "Sent again before an answer came"; one whose turn was
stopped or ended without an answer has none.

Credentials Bazilion knows (its settings' keys and tokens, the Agent's own secrets, a ChatGPT
token, also one refreshed during the turn) are replaced by `[REDACTED]` before anything is kept.
Anything else the conversation holds is kept as the provider got it.

Not recorded: the request that summarizes a conversation when it nears the model's window
(during a turn, ahead of time or with `/compact`), the review model's verdict on a command, and
the requests of
image, video, speech and search tools. A helper's requests are recorded in its own conversation.

## Where

`agents/<agent-id>/requests/<conversation-id>/` in the home, for its owner alone:
`requests.jsonl`, one line per request sent and one per answer, and `parts/`, where each message,
tool, system block and setting is kept once, under the hash of its JSON, whatever number of
requests carry it. Backups leave these folders out. Deleting an Agent deletes them with it.

## Reading them

**Requests**, a sheet of the conversation in the web UI, shows one bar per request: prompt
tokens read from the cache, tokens processed, and where the start changed. Under the bars is the
list, and one request in detail: its tools, system prompt, messages and settings with their
sizes, each marked the same as in the request before, added at the end, or changed; where the
start first differs, with the value before and now; and the body as sent, to copy or download.

A request's start is compared with the previous request of the conversation in the order its
provider reads the prompt. Anthropic documents its cache as tools, then the system prompt, then
the messages, and Bedrock follows it for Claude; every other API is taken in the order the usual
chat templates of OpenAI-compatible servers (llama.cpp, vLLM, Ollama) render it: the system
prompt, then the tools, then the messages. Where a server's template renders another order, the
place found is a guess. The share kept is an estimate in any case: it counts characters of JSON,
not the provider's tokens.

- **first**: nothing earlier is recorded in this conversation.
- **same start**: the previous request is this one's start, unchanged; this one adds to it.
- **changed at tools › schedule_add › description**: the first place that differs, and the share
  of the prompt before it, which a cache can still reuse. What follows cannot come from the cache.
  An item gone from the end of the tools, the system prompt or the messages is a change at that
  item; only messages added at the end keep the start the same. The place and the values before
  and now are as they were sent.
- **another model**: another provider or model than the request before.

Cache markers that move with every request without changing the prompt (Anthropic's
`cache_control`, Bedrock's `cachePoint`) are not a change. Settings (the model, limits,
reasoning) are not part of the start; a setting that changed is marked so.

From a terminal:

```sh
bazilion conversation requests list <agent> <conversation-id> [--json]
bazilion conversation requests show <agent> <conversation-id> <n> [--json | --body]
bazilion conversation requests rm <agent> <conversation-id> [--yes]
```

`list` lists them: number, time (UTC), model, prompt tokens with the share read from the cache,
output tokens, duration and start. `show` shows one: its answer, its start, its items with their
sizes and status, and the value before and now where the start changed. `--body` prints the body
alone, as JSON, pictures whole; elsewhere a picture's data is a note of its type and size. `rm`
removes the conversation's recorded requests, and asks first; a turn recording meanwhile goes on
in a new folder, its requests numbered from 1.

## API

| Route | |
| --- | --- |
| `GET /api/agents/:id/conversations/:conversationId/requests` | `recording` (the setting now) and every recorded request, oldest first |
| `GET /api/agents/:id/conversations/:conversationId/requests/:n[?images=true]` | One request: its summary, body, items and the change at its start |
| `DELETE /api/agents/:id/conversations/:conversationId/requests` | Remove them; `deleted` says how many there were |
