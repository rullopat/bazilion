---
"bazilion": minor
---

Team memory is searched by meaning (BAZ-142): a note that says it in other words is found too
("the train leaves on Friday" for "when do we travel"). Setup → Tools → **Memory search** chooses
how: by their words, by meaning, or by meaning, reranked, which also widens the question and puts
what is found in order. A home searches by meaning: its model (330 MB) downloads by itself into
`models/` in the home and runs on this computer; until it is there, notes are found by their
words, and the card shows how far the download is. The card says whether this computer has a
graphics processor the models can use, and offers reranking (1.9 GB more) where it does. Models
a search no longer uses stay until you remove them (`bazilion memory remove-models`). A
provider's embedding model can be named instead (OpenAI, Mistral, Ollama, LM Studio or
llama.cpp).

A search hit now says its line, where `memory_read` reads on (`from_line`, `lines`). A folder can
say what it holds, and every hit in it says so: `memory_folder` for Agents, **Folders** in the
Team's memory, `bazilion memory folder`. A search can keep to notes whose front matter matches:
`where` for Agents, `bazilion memory search --where status=open`. `bazilion memory status` shows
the downloads. One search index serves every Team (`memory/.index.sqlite`), held by the daemon,
and backups leave it and the models out.
