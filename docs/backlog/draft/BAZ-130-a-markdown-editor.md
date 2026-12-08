---
id: BAZ-130
title: "A Markdown editor wherever Markdown is written"
status: draft
created: 2026-12-08
release: v0.87.0
---

# BAZ-130 — A Markdown editor wherever Markdown is written

## Outcome

Asked on 2026-12-08: "I would like to have a good markdown editor for the sections where there is
one." Today every one of them is a plain text box in a monospaced font:
- About you (Setup);
- a Team's notes (the Team panel);
- a Team's memory notes;
- a skill's `SKILL.md` (Manage → Skills);
- an Agent template's `SOUL.md`, `IDENTITY.md` and `BOOTSTRAP.md`.

## Scope

- **One editor** (`components/ui/MarkdownEditor.tsx`) in all five places, built on CodeMirror 6.
  It edits the Markdown itself: what is saved is exactly what was typed.
- **Writing**:
  - headings, emphasis, lists, links and code highlighted as you type;
  - a toolbar (heading, bold, italic, bulleted, numbered and check lists, link, quote, code);
  - shortcuts: ⌘B, ⌘I, ⌘K for a link, ⌘F to find;
  - Enter continues a list, and Tab and Shift-Tab indent it;
  - a link pasted over selected words links them.
- **Seeing it**: Write, Split and Preview. The preview is drawn as chat messages and file
  previews are (BAZ-129). Split falls back to Write on a phone.
- **Long files**: an outline of the headings to jump to, and the editor grows with the page
  rather than scrolling inside a small box.
- **The same as the rest of the page**:
  - light and dark themes;
  - the Save bar and the unsaved-changes guard as today;
  - Escape then Tab leaves the editor, which the keyboard walk checks;
  - axe passes in both themes.
- **Loaded when needed**: the editor's code is fetched only by a page that shows one.

## Why not an editor that hides the Markdown

A WYSIWYG editor writes the Markdown back its own way: list markers, escapes and line breaks
change on every save. Agents read these files as written, and Changes shows every such edit, so
the source stays what is edited and the preview shows the result.

## Not in this story

- The chat's message box, schedule prompts and mailbox messages, which stay plain boxes.
- Editing an Agent's own `SOUL.md` from the web, which no page does today.
- Pictures pasted into a note.

## Checks

- Web tests: toolbar actions, list continuation, a link pasted over words, and the text unchanged
  by opening and saving.
- e2e in each of the five places: edit, preview, save and reload.
- axe in light and dark, and the keyboard walk.
- A perf check that typing in a long `SOUL.md` does not draw the page again.
