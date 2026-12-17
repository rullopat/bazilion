---
id: BAZ-145
title: "A conversation kept cached for an hour, and no account name in what is sent"
status: done
created: 2026-12-17
release: v0.97.0
---

# BAZ-145 — A conversation kept cached for an hour, and no account name in what is sent

## Outcome

Reading the whole prompt for BAZ-144 left two points to weigh: what makes a provider read a
conversation again at full price, and what the prompt says about the computer. On 2026-12-17 the
owner asked for both ("sometimes I use Claude API tokens as backup so it can be useful to hit cache
more often. If it would work for all models, even better"). The prompt itself was already the same
from one request to the next; what was lost was time, since Claude forgets a conversation five
minutes after its last request and people often take longer than that to answer.

## Scope

- **An hour where a request can ask for it** (`runtime/pi/prompt-cache.ts`, `hourCache` in
  `core/providers.ts`): Claude through Anthropic, Bedrock, OpenRouter, the Vercel and Cloudflare
  gateways and Radius, and Kimi K3 through Moonshot AI. The turns the owner starts ask for it, and
  any other that goes on with what the model answered less than an hour ago. While something is
  still cached its lifetime stays as it is: from five minutes to an hour, all is written again.
- **The conversation named** where a provider documents a field for it and Pi does not send it
  (`namesConversation`): Moonshot AI, Kimi Coding, Together AI, Cerebras and the Vercel gateway.
- **Folders told from `~`** (`core/home-path.ts`): in the prompt, in what tools say of themselves,
  about jobs and to the command review model. The file tools, files named in replies, Changes and
  command approval with its saved rules read `~` back; the prompt says where nothing does (quotes,
  a script's code, an MCP tool).
- **The context report** counts what a chat turn sends: each part once, every tool with its
  description, and the project's `AGENTS.md`.
- With it, the timeline's handle held at the end follows new text that comes before the hand moves.

## Found on the way

- The Vercel gateway with its optional address set as Setup shows it (ending in `/v1`) asked for
  `/v1/v1/messages`, and every request failed.
- A file in a folder that starts with a dot, named in a reply, was not shown as a file.

## Limits

- The other providers have no such choice: they keep what they were sent for a time of their own.
  A ChatGPT sign-in takes none either.
- Bedrock gives Claude Sonnet 4.5 and Opus 4.1 five minutes only.
- A whole path still reaches the model in what a command prints and in where a file was saved (one
  the owner sent, a download, a long web page).
- A Claude or GPT conversation begun before 0.97.0 keeps its old start, followed by the new one:
  about 11,500 characters more until it is compacted.
- Checked against stand-ins that answer as the providers document, not with the services' own keys.
