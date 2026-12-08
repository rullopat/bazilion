---
id: BAZ-127
title: "Setup → Models by what Agents can do"
status: draft
created: 2026-12-08
release: v0.85.0
---

# BAZ-127 — Setup → Models by what Agents can do

## Outcome

Asked on 2026-12-08: "the models configuration UX seems quite off, on the top there is the model
list but the configuration of the models is at the bottom, it's quite confusing", then "some
providers give different abilities, both in input (text, images, etc.) and in particular in
output … overhaul this configuration section so that it's more clear." The mock
(https://claude.ai/artifact/BqnuwP9dVRXLo3Z8sHHHzo): "looks fantastic! … I want this implemented
before the 1.0 release for sure."

## Scope

- **What your Agents can do**, first on the page: one line per ability (Chat, Fallback, Images,
  Video, Music and sound, Speech, Transcription, Command review). It names the model and the
  account, or says Off and which accounts could give it. Chat and Fallback can differ per
  Agent, so their lines show how the Agents are spread across models (a bar, one row per model,
  "12 Agents" opening the list of their names). The other lines are one choice for every Agent.
- **Change / Turn on** opens one chooser per ability. It lists every way there is, including
  those of accounts not connected. Choosing one of those connects the account first, then comes
  back with it chosen.
- **Accounts**, one card each: its state and settings (today's provider sheet); a **Gives** row,
  with filled chips for what is in use from it and outlined ones for what it could do; and its
  chat models, each with what it reads (text, pictures, or "not known" outside the catalog),
  reasoning, window and who uses it. This replaces the Chat models card at the top and the
  Providers card at the bottom.
- **What another account would add**: when abilities are off, the accounts that would turn on
  the most, worked out from the route tables.
- **Add a provider**, filtered by what you need. Opened from an ability, it starts on that one.
- **The CLI.** `bazilion provider list` gains a column for what each account gives, and
  `bazilion config list` shows each ability with its model.

## How

- `GET /api/config/models` and the provider entries gain what each provider gives and who uses
  each chat model: Agent ids and names, as fallback too. Both are worked out from `PROVIDERS` and
  the route tables (`media-routes.ts`, `image-generation-config.ts`, `transcription-config.ts`),
  never from a second list.
- The page is built from `components/ui/` parts. The cards in `components/setup/ModelsCards.tsx`
  become the chooser's contents.

## Not in this story

- Choosing media models per Agent: they stay one choice for every Agent.
- Saying by hand that a model outside the catalog reads pictures. It is shown as "not known" and
  treated as text only, as today.

## Checks

Web tests for each ability line (on, off, spread), the chooser and the Gives chips; an e2e walk
in light and dark, with axe and the keyboard walk; the page's pictures taken again on Linux CI.
