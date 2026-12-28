# BAZ-154: Local models see pictures

Status: done (0.99.5)

## Outcome

A picture you attach, or a screenshot an Agent takes, reaches a local model that can read it. When a
model cannot, the conversation says so instead of leaving the picture out without a word.

## Before

A model outside Pi's catalog was declared as one that reads text only. Pi then puts a line of text in
place of each picture, so no model of a local server ever saw one, whatever its server said.

## As built

- What a local server says of a model is its window and whether it reads pictures
  (`localServerModel` in `src/runtime/providers/pi-runtime.ts`), asked at each turn:
  - multi-gufo: `architecture.input_modalities` in its listing, loaded or not;
  - llama.cpp: `modalities.vision` in `/props`, else `input_modalities` in its listing;
  - LM Studio: `capabilities.vision` in `/api/v1/models`;
  - Ollama: `capabilities` of `/api/show`, which loads nothing.
- Setup's rows, the model menus and `bazilion provider models` say it.
- A message whose pictures were not given to its model keeps which model that was
  (`src/runtime/pi/unread-pictures.ts`): the conversation says it live and when opened again, and
  the terminal and Telegram say it during the turn.

## Limits

- A server that does not say what a model reads (an older one) is taken to read text only.
- A model the catalog does not know on a hosted provider's endpoint reads text only.
- Pi sends chat models text and pictures: no sound and no video.
