---
id: BAZ-167
title: "More kinds of models: voices made, pictures as SVG, decisions, moderation"
status: done
created: 2027-01-01
release: v0.107.0
---

# BAZ-167 — More kinds of models

## Outcome

A llama-swap server set up by multi-gufo serves models Bazilion had no use for: speech models
that make a voice from a description or from a recording, one that writes a picture as SVG, and
small models that answer questions with a probability or rate a text as safe. Each kind now has
its line on **Setup → What Agents can do** and a tool, so every model such a server serves has a
place.

## As built

- **Five abilities**, each with a model, a fallback, and a choice of its own for a template or an
  Agent, as the others have: **Voice design**, **Voice cloning**, **Picture to SVG**,
  **Decisions**, **Moderation** (`voice-design`, `voice-cloning`, `svg`, `decisions`,
  `moderation`; `BAZILION_<VOICE_DESIGN|VOICE_CLONING|SVG|DECISIONS|MODERATION>_MODEL` and
  `…_FALLBACK_MODEL`). No hosted account gives them.
- **Sorted by what the server's list says**, never by a name: a speech model by the voices it
  lists (a named one, `voice-design`) and by whether it takes a recording (`reference_audio`), so
  one model can be under Speech, Voice design and Voice cloning; a text model and a decision
  model by their `task`. multi-gufo 0.9.0 lists these.
- **`speak`** takes its voice by name, in words (`describe`) or from a WAV recording (`like`,
  with `like_text` for what is said in it), and declares only the ways that have a model: with a
  speech model alone it is declared word for word as before.
- **`picture_to_svg`** saves the drawing as a result; **`decide`** asks yes-or-no, choice and
  score questions (and the others a model lists) about a text or pictures; **`moderate`** rates a
  text, alone or as a reply.
- **A line shows once there is a model for it**: while no connected server lists one and none is
  chosen, Setup, a template and an Agent do not list the ability.
- `bazilion provider models llama-swap` and the account's page name every setting that takes a
  model, one row for each.

**Not in this story:** connecting a server that fills every setting in by itself (BAZ-168);
converting a recording (the Agent does, with a command); moderation run by Bazilion itself over
what Agents read or write; a model that finds personal data.

## Limits

- A recording is taken as WAV only, as the servers take it; its length is the model's to refuse.
- A server whose list says nothing of a decision model's task, or of recordings, offers neither
  (multi-gufo before 0.9.0): only Voice design is read from its voices.
- Which questions a decision model takes is known from the list alone; without that part it is
  asked whatever the Agent sends.

## Checks

- `apps/daemon/test/lib/more-kinds-of-models.test.ts`: sorting, each request as the server takes
  it, the tools a turn gets, a recording that is no WAV refused before any request, the fallback.
- `apps/daemon/test/routes/llama-swap.test.ts`, `apps/cli/test/provider-connect.test.ts`: what is
  offered from the listing, and the rows a terminal prints.
- `apps/daemon/test/core/migrations.test.ts`: a home's choices stay, and the five are accepted.
- `e2e/web-setup.e2e.test.ts`: the five lines appear with the server, each with its menu.
