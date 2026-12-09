---
id: BAZ-139
title: "A viewer that fills the screen, from one file to the next"
status: done
created: 2026-12-09
release: v0.88.0
---

# BAZ-139 — A viewer that fills the screen, from one file to the next

## Outcome

Asked on 2026-12-09: "a kind of full screen (or almost full screen) mode for viewing documents,
with zoom and possibility to go to next and previous", useful for every file and most for PDFs.
Next and previous move between files, and a PDF keeps its pages (the owner's choice). Today the
viewer is a dialog of at most 72rem by 75% of the window, only a PDF zooms, and Files shows the
chosen file in a narrow pane alone.

Also reported the same day: Markdown's **Source** button says Source whether the text is shown
rendered or as its source (since 0.86.0). Fixed in the same release.

## Scope

- **One viewer over the page, as large as the window**, with a bar: the file's name, kind and
  size, where it is among the files ("3 of 12"), **Previous** and **Next**, **Full screen** (the
  browser's, where it has one), **Download** and **Close**.
- **Next and previous move between files**, with the buttons and ← →:
  - in a conversation, through the files it shows, in order: delivered files, files you sent and
    the files a reply names;
  - in Files, through the gallery as it is filtered.
  A PDF pages inside, as now.
- **Zoom** for pictures, PDF and text: out, in, and back to fitting the window.
- **Opened from** every file in the chat (a delivered picture too, which opened Files) and from
  Files (**View** beside Download on the chosen file). Its address names the file, so Back closes
  it and a reload keeps it.
- **Markdown says how it is shown**: **Preview | Source**, the one on marked.
- Not in it: video and sound zoom (their players have their own full screen), slideshows,
  rotation, Telegram.

## Checks

- Browser tests: a conversation with a picture, a PDF and a named Markdown file paged through
  with Next, Previous and ← →, from the first to the last; Files paged through as filtered;
  zoom in and out on a picture and on text; Preview | Source; Back closes the viewer; axe light
  and dark, and the keyboard reaches every control.
- On a phone the bar wraps and the file keeps the rest of the screen.
