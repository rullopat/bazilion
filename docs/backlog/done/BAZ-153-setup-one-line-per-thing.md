---
id: BAZ-153
title: Setup with one line per thing, and models per ability
status: done
created: 2026-12-28
release: v0.99.4
---

# BAZ-153 — Setup with one line per thing, and models per ability

## Outcome

Setup had grown to seven tabs, where one thing could be in three places: a connected app at the
bottom of a page that began with a form for a new one, an account in a card, a sheet and a
chooser. It is four pages of one line per thing. A line opens everything about that thing, how to
remove it included. Pictures, video, sound and speech get what chat has: a default, a fallback, and
a choice of its own for any template or Agent. An app that lost its sign-in says so and is signed in
again from Bazilion.

## Scope

- **Four pages.** What Agents can do (`/config`), Accounts and apps, You and your devices, System.
  `?open=` opens a line. What can be added is behind one **Add**, which searches providers, apps
  and web services together. Old addresses are gone; settings and CLI commands keep their names.
- **A model and a fallback per ability** (images, video, music and sound, transcription, speech),
  in Setup, on a template and on an Agent, each following the one above until chosen, **None**
  included (`ability_models`, schema 20). `bazilion agent edit` and `agent-template` take
  `--ability` and `--ability-fallback`.
- **When the fallback steps in:** the provider cannot take the request (a limit, credit, a sign-in,
  an outage). Never when it refuses what was asked for, and never once something was started. The
  Agent is told which one did it. Web search has a second backend the same way, for every Agent.
- **How an app is.** Working, signed out or failing, with its account and tools; looked at when it
  is used and when its page opens, never on a timer. A signed-out one is in Attention too.
- **Signing in** the server's own way: a code, an address or a link; `bazilion mcp sign-in`.
- **Changing an app:** its name, command or address, on its page and with `bazilion mcp set`. Tools
  whose full name is longer than models take are counted, with the hint that a shorter name keeps
  them.

## As built

- Which models can be chosen is not a list to keep: it is what the connected accounts give.
- How an app is lives in the daemon's memory (`lib/mcp/status.ts`).
- `lib/media/fallback.ts` decides whether a refusal lets the fallback in.

## Limits

- Google Workspace's server cannot say whether it is signed in: Bazilion takes your word, until a
  call says otherwise.
- The voice is chosen for the default speech model; another one speaks in its first voice.
- Web search is one choice for every Agent.
