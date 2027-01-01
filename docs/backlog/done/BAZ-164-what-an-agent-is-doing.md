---
id: BAZ-164
title: "What an Agent is doing"
status: done
created: 2027-01-01
release: v0.105.0
---

# BAZ-164 — What an Agent is doing

## Outcome

A working Agent said **is working** and nothing more for most of a turn: all the while its model
was asked and had not said a word, which on a server of one's own is most of the time (the model
loads, then reads everything it was sent). And a script an Agent ran was one step, **Ran a
script**, whatever it was for. Now the line says what the Agent is at, as it changes, and a
script says what it is for.

## As built

- **The model.** Waited for by name, with the seconds; loading, on a llama-swap server, with the
  stage the server reports; reading what it was sent, on llama.cpp and llama-swap, with how much
  of it is new to the server, how far it is and about how long the rest takes; thinking;
  writing its reply; writing a call, by what the call is (a script by its first line, a file by
  its name); asking again after a failure.
- **The call that runs**, as before, and for a script the call it is making too. A call that
  asks a model of its own (a picture, music, a voice, a transcription) names it, its fallback
  once that has stepped in, and its load on a llama-swap server.
- **Where.** Under the conversation (`Scout is working: …`), under the Agent's name in the list
  and wherever an Agent's state shows; `bazilion activity`; a status line in `bazilion agent
  chat` and `agent watch` on a terminal. Under a conversation the line also shows while the
  model writes a call after a few words, which showed nowhere until the call was whole.
- **A script's caption.** The tool's description asks for a first line that says what the script
  is for (`// Compare the three offers`), and the step reads **Ran the script** `Compare the
  three offers`. A script without one is captioned with the tools it called (**Ran a script
  that called** `web_fetch ×3`), and each call in its list says what it worked on.
- **At no cost.** No model is asked anything for it: Pi says what a reply is at, the server
  says how far it has read in the stream it sends anyway (`return_progress`), and llama-swap's
  status stream says a load. The script's line is a few words the model writes with the script,
  not an argument: the models that write a script as raw text give the tool the code alone.

**Not in this story:** a caption for a `bash` command that holds a whole program; a request
that waits behind another Agent's on the same server.

## Limits

- LM Studio, Ollama and the hosted providers say nothing before a reply's first word: the line
  stays at `waiting for <model>, N s` there.
- How long a load still takes is not said: no server reports it, only the stage it is at.
- Whether a script starts with its line is the model's doing.
- A picture, a sound or a voice made in the background names no model: no turn waits for it.

## Checks

- `packages/api-types/test/working.test.ts`: the line's words, the percentage, the time left.
  `apps/daemon/test/runtime/model-steps.test.ts`, `swap-loading.test.ts`: real sessions on
  stand-ins for llama.cpp, LM Studio and llama-swap. `test/routes/activity.test.ts`,
  `test/lib/call-model.test.ts`: what the daemon gives. `apps/cli/test/chat-progress.test.ts`.
- `e2e/web-working.e2e.test.ts`: in a browser, a model waited for, a script written and run, a
  script without a first line, the percentage on llama.cpp, a load then a reading on llama-swap.
