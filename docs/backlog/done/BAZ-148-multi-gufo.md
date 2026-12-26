---
id: BAZ-148
title: "multi-gufo, a local server for chat and media"
status: done
created: 2026-12-21
release: v0.98.0
---

# BAZ-148 — multi-gufo, a local server for chat and media

## Outcome

multi-gufo runs Gufo's models behind llama-swap at one address: chat, pictures, speech,
transcription, video, music and sound, embeddings. Connected as llama.cpp, Bazilion saw every one
of them as a chat model, and the media abilities could not use any. multi-gufo is now a provider
of its own: its chat models are offered in Chat, and each of its other models under the ability
for what it makes, without a key and without a bill.

## Scope

- **A provider of its own** (`MULTI_GUFO_URL`, `127.0.0.1:9931` by default, and a key only when
  llama-swap asks for one), found under **On this computer** and told apart from llama.cpp at the
  same address by what its listing says.
- **Models sorted by what the listing says** they take and make (`core/multi-gufo.ts`), never by
  their names: Chat gets the chat models, the one named or aliased `chat` first; each media
  chooser offers `multi-gufo:<model>` for the models it lists for that ability.
- **Each call at the route the listing gives** (`lib/multi-gufo.ts`): pictures and edits, speech
  with the voices the server names, transcription with times, video and music as jobs asked
  about until done, sound effects at the music model's second route.
- **A model loading first** is said under the tool's call when llama-swap says it is not loaded
  (`/running`); no client time limit, the turn's stop ends a request.
- **Its other models** are listed in its settings and by `bazilion provider models multi-gufo`,
  with the setting that takes each; the settings accept `multi-gufo:<model>` from both clients.
- **Memory search by meaning** can use its embedding model.
- Disconnecting it clears the media settings that chose its models.

## Limits

- Making a voice from words or from a recording is left for later: such models are not offered.
- Its frame upscaling and safety verdicts are not used.
- The media choosers ask the server when they open; a server that is away shows only the model
  already chosen, and says why.
- Speech is WAV, which Telegram shows as a file, not a voice note.
- The listing gives every music model a route for sound effects; a model that makes none (YuE)
  refuses there, and the Agent is told in the server's words.
- A music or sound job runs after its request has been answered, so llama-swap sees the model
  idle and may swap it out for another, which loses the job; the Agent is told it was not found
  (mostlygeek/llama-swap#1252). Video does not: from 0.99.3 it goes to llama-swap's `/v1/videos`
  (multi-gufo 0.3.0 on), which keeps the model loaded until the video is downloaded.
- Checked against a stand-in that answers as multi-gufo and Gufo document, in the unit, CLI and
  browser suites.
