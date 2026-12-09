---
id: BAZ-129
title: "Files shown as what they are, in Files and in the chat"
status: done
created: 2026-12-08
shipped: 2026-12-09
release: v0.86.0
---

# BAZ-129 — Files shown as what they are, in Files and in the chat

## Outcome

Asked on 2026-12-08: "better previews in the file sections but also in the chat. For example, I
often don't see any preview of a SVG file, a movie, a PDF, or even a markdown." Before: a PDF was
Download alone, Markdown raw text, text over 256 KiB nothing, an SVG a word, a file you sent its
name, a path an Agent named a bare path, and a delivery over 25 MiB refused.

## Scope

- One viewer for every file, the same wherever it shows: a face for tiles, a full-size view with
  Download. Pictures (SVG too) as images; video and sound in a player, or a word that this
  browser cannot play it; PDF drawn by pdf.js; Markdown rendered, with Source; HTML in the sealed
  frame; text as text; anything else its kind and size.
- Files you send are tiles with the same faces. A path an Agent names in its reply, in its
  workspace or uploads, is a link to the viewer. No size decides what is shown.
- Not in it: Office documents, CSV as a table, highlighted code, editing, Telegram.

## As built

- **Results are files** in `results/<id>`, recorded in `agent_results` (schema 16,
  `016-results-in-files.sql` keeps every result; the start writes the old bytes out). No size limit.
  `deliver_file` copies a piece at a time into `results/incoming/`, which a start empties. A
  backup keeps a removed result's file until it is done; uninstall removes `results/`.
- **One route to show a file**, `/api/results/:id/file`, whole or in parts (`Range`), in place of
  `/preview`, `/media` and `/canvas`: pictures, video, sound and PDF as themselves, anything else
  as text or bytes, under a policy that forbids everything. `view_image` reads saved pictures up
  to 25 MiB, as before.
- **An Agent's files**, `/api/agents/:id/files[/content|/download]?path=`, found as its file tools
  find them (`runtime/agent-files.ts`: container paths, the coding folder, links followed, then
  contained). The history gives a sent file's note as `files` and the paths a reply names that are
  files as `named`; the page links them, and `?path=` opens the viewer.
- **The page**: `components/files/` (`FileFace`, `FileView`, `FileViewer`, `SentFileTile`).
  pdf.js 6.5.438 is loaded when a PDF shows, with one worker; a page is drawn while in sight and
  its canvas let go out of it. Text is read 256 KiB at a time (**Show more**), a tile only its
  start. A picture Markdown names, by a path or an address, shows its alt text. The `canvas`
  tool's SVG is a picture now, not a page.

## Checks

Daemon tests for results as files (migration, delivery in pieces, a stop, a backup, Team
deletion), the routes with `Range`, an Agent's files (workspace, uploads, container paths, a
linked project, a link out refused) and the history. Web tests of each face, the viewer and
links. Browser tests (`e2e/files.e2e.test.ts`): a delivered PDF paged and zoomed, an SVG whose
script does not run, Markdown with Source and a picture's words, an AVI this browser cannot play,
a PDF you send and edited, paths named in a reply, and 40 PDFs in Files drawn only in sight; axe
in the viewer. A 0.85.0 home with six results, opened by the build. Two reviews (daemon, web)
found 22 flaws, all fixed before release: among them a HEAD that held a file open, Edit dropping
sent files, old bytes left in the database's free pages, and pictures named by `srcset`.
