---
id: BAZ-155
title: "Memory search on an index of Bazilion's own"
status: draft
created: 2026-12-30
release: later
---

# BAZ-155 — Memory search on an index of Bazilion's own

## Outcome

Team memory is searched in an index Bazilion keeps itself, in SQLite, with models that come from
your providers. qmd goes, and with it llama.cpp in Bazilion's process and the model files a home
downloads (0.3 GB to search by meaning, 2.2 GB to rerank too). Search gets better where it is
weakest: a question in other words than its note, one note among many alike, a line of a long note.

Measured on a made-up home (`pnpm eval:memory`: 255 notes, 134 questions with a known answer),
the right note comes first for 50% by words, 72% by meaning, 60% to 64% with qmd's three models
(it varies from run to run), and 90% with the same reranker asked plainly, in its own order. qmd
gives that order a quarter of the weight for the three notes that stood first before it, and
adds searches its expansion model writes.

## Scope

- **The index:** one file in the home, built from the notes, which stay the only truth. Notes
  are cut into pieces at headings, paragraphs and list lines. Words are found by SQLite's own
  full-text search (FTS5); each piece's vector is compared in the daemon, with no extension.
- **A search** goes by words and by meaning, made one list by rank. With a reranker the pieces
  found are put in its order, and a note stands where its best piece does. A hit shows the piece
  that matched: qmd shows a long note's first piece when none holds the question's words.
- **Models are your providers'.** Embeddings and Reranking are chosen in Setup like the other
  abilities: OpenAI, Mistral, the local servers and Gemini (only qmd refused its replies) embed;
  multi-gufo and llama.cpp's server rerank. A new embedding model embeds the notes again.
- **What Agents call stays** (`memory_search` with folders, `where` and line ranges), and so
  do the two settings' values: `reranked` then means the provider's reranker.
- **What goes:** `@tobilu/qmd` with node-llama-cpp, better-sqlite3, sqlite-vec and four
  tree-sitter grammars, and `models/` in the home.

**Not in this story:** conversations in the same search (BAZ-156); other wordings an Agent adds
to its search (a small model's, written from the questions alone, moved first place to 74%).

## To decide

- **A home with no provider that embeds:** by words (recommended, though that is the 50%
  against the 72%: Setup says what is missing, and a local server is one of the providers), or
  one small model kept in Bazilion's process, which keeps llama.cpp in the package.
- **Homes that search by meaning with the local model today** would search by words after the
  update until a provider embeds: with a notice, or with a release in between that asks. From
  1.0 a setting's values are promised to keep working, which `meaning` would not without one.
- **Nothing found:** every search shows its nearest notes, and the reranker's score does not
  tell: it was low for 6 of the 7 questions that nothing answers, and for 37 of the 134 others.

## Checks

- `pnpm eval:memory` takes the new index as one more way: no worse than today's by meaning in
  any column, and with a reranker no worse than the reranker's own order.
- The memory tests pass on it as they are. From the last release, the notes are found again, the
  old index and `models/` are gone, and nothing else in the home is touched.
- What the package installs, a search's time and the daemon's memory, before and after.
