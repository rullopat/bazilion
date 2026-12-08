---
id: BAZ-129
title: "Files shown as what they are, in Files and in the chat"
status: draft
created: 2026-12-08
release: v0.86.0
---

# BAZ-129 — Files shown as what they are, in Files and in the chat

## Outcome

Asked on 2026-12-08: "better previews in the file sections but also in the chat. For example, I
often don't see any preview of a SVG file, a movie, a PDF, or even a markdown."

Today PNG, JPEG, GIF and WebP pictures up to 10 MiB show as pictures; a video is a still in Files
and plays in the chat; HTML and SVG play in the chat's sealed frame. But a PDF is only Download;
Markdown is raw text behind **Preview**, and text over 256 KiB shows nothing; an SVG is a word in
Files' grid; a file you send that is not a picture is its name alone; a file an Agent names in its
reply without delivering it is a bare path; and a delivery over 25 MiB is refused, so a longer
video never arrives.

## Scope

- **One viewer for every file**, the same wherever a file shows: a face for tiles and a full-size
  view with Download.
  - **Pictures**, SVG included, drawn as an image, which runs nothing.
  - **Video and sound** in a player. A format this browser cannot play says so and offers
    Download, instead of an empty player.
  - **PDF**: pages drawn in the page by pdf.js, with its scripting off and no network. A tile
    shows the first page; the viewer pages and zooms.
  - **Markdown** rendered as chat messages are (marked and DOMPurify), with a **Source** switch.
    Pictures it names by a relative path are not fetched: their alt text shows instead.
  - **HTML** in the sealed frame, as today.
  - **Text, code, JSON and CSV** as text, as today.
  - **Anything else**: its kind, its size and Download.
- **Files you send** in the chat are tiles with the same faces, and can be downloaded again.
- **A path an Agent names** in its reply, inside its workspace or uploads, becomes a link that
  opens the file in the viewer. The daemon reads it as the Agent's file tools do: contained, and
  a link that leads out goes nowhere.
- **No size decides what is shown.** A large file is read in parts, as video already is, and a
  tile asks only for the start it shows. `deliver_file` has no size limit: the worker copies
  the file into the home a piece at a time, as `browser_upload` does, instead of sending it in
  one message.

## Not in this story

- Office documents (Word, Excel, PowerPoint), which need converters.
- CSV drawn as a table, and highlighted code.
- Editing a file from the viewer.
- Telegram, which already sends the file itself.

## Checks

- Web tests for each face and the viewer. Daemon tests for reading in parts, a workspace path,
  an uploads path, a link out of them refused, and a large delivery copied a piece at a time.
- e2e: a delivered PDF, SVG and Markdown file, a video this browser cannot play, a PDF you send,
  a path named in a reply. A perf check that many PDFs in Files draw only the pages in sight.
