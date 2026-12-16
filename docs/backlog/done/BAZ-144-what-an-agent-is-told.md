---
id: BAZ-144
title: "What an Agent is told is Bazilion's, and what it needs"
status: done
created: 2026-12-17
release: v0.96.0
---

# BAZ-144 — What an Agent is told is Bazilion's, and what it needs

## Outcome

On 2026-12-17 the owner asked for the exact prompt a new Agent's first request carries, and the
one after its first-run ritual. Reading it showed four things that did not belong there, and they
asked for all four in the next candidate: Pi's opening ("You are a coding assistant running inside
pi"), its rules and the paths of its documentation stood before SOUL.md; the twenty browser tools
went with every request, also of an Agent that never browses; the ritual was still spoken of once
it was over; and an IDENTITY.md nobody had filled in was sent with its placeholders, which the
file itself says are skipped.

## Scope

- **The prompt is Bazilion's from its first word** (`runtime/session/prompt.ts`): an opening that
  says what an Agent is, then SOUL.md. A section of its own keeps Pi's rules on concise replies
  (unless SOUL.md sets another style), paths, the file tools and scripts. Pi still adds the
  project's instructions, the model's name and the folder.
- **Browser tools wait** (`runtime/pi/tool-reach.ts`): a conversation starts with
  `browser_navigate`, `browser_snapshot` and `browser_use`. Its first browser call, a script's or
  one that fails included, brings the others for the rest of it, after the tools declared before.
  The rules for pages are in the prompt from the start; how to work one is in the tools.
- **The ritual ends whole**: `bootstrap_done` and every mention of BOOTSTRAP.md are there while
  the file is.
- **IDENTITY.md says what is filled in** (`filledIdentity`), or nothing; the prompt names the
  fields it can hold. While the ritual is there the Agent sees the file whole, to fill it in.
- The context report counts the same prompt, and the browser tools once a conversation has them.

Measured on a new home, in characters of prompt and tools: 64,100 before and 53,300 now during the
ritual, 61,200 and 49,400 after it, and 57,700 once the browser is used.

## Found on the way

With commands on the host, a project's `.pi/SYSTEM.md` took the place of the prompt's first
words: Pi looks for that file when it is given no prompt, whatever else is switched off. It is
given one now.

## Limits

- A model that takes no additions in the middle of a conversation (Google's, Mistral's, local
  ones, and older ones of Anthropic's and OpenAI's) reads it anew once, when the tools come.
- With the models that do, a conversation begun before 0.96.0 keeps its old start, followed by the
  changes: about 14,000 characters more (24,000 if it first browses after the update) until it is
  compacted, which helps once it has had a turn on 0.96.0 (a summary keeps the prompt of the last
  turn before it).
- Left for the next candidate to weigh: the prompt is one piece to Pi, so a change to any part
  sends it whole again, and each request names the time zone and the Team folder's path.
