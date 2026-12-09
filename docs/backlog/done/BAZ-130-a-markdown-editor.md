---
id: BAZ-130
title: "A Markdown editor wherever Markdown is written"
status: done
created: 2026-12-08
shipped: 2026-12-09
release: v0.87.0
---

# BAZ-130 — A Markdown editor wherever Markdown is written

## Outcome

Asked on 2026-12-08: "I would like to have a good markdown editor for the sections where there is
one." Before, each was a plain text box in a monospaced font: About you, a Team's notes, its
memory notes, a skill's `SKILL.md` and an Agent template's `SOUL.md`, `IDENTITY.md` and
`BOOTSTRAP.md`.

## Scope

- **One editor** in all five places, on CodeMirror 6, editing the Markdown itself: what is saved
  is what was typed.
- **Writing**: highlighting as you type; a toolbar (heading, bold, italic, bulleted, numbered and
  check lists, link, quote, code); ⌘B, ⌘I, ⌘K for a link, ⌘F to find; Enter continues a list,
  Tab and Shift-Tab indent it; a link pasted over selected words links them.
- **Seeing it**: Write, Split and Preview, drawn as chat messages are; Split is Write on a phone.
  An outline of the headings; the editor grows with the page.
- **As the rest of the page**: both themes, the Save bar and the unsaved-changes guard, Escape
  then Tab leaves it, axe passes. Its code is fetched only by a page that shows one.

## Why not an editor that hides the Markdown

A WYSIWYG editor writes the Markdown back its own way (list markers, escapes, line breaks) on
every save. Agents read these files as written, so the source is what is edited.

Not in this story: the chat's box, schedule prompts and mailbox messages; an Agent's own
`SOUL.md`, which no page edits; pictures pasted into a note.

## As built

- `ui/MarkdownEditor.tsx`: the toolbar (one Tab stop, arrows along it), Write, Split and
  Preview, and the outline, read when it opens. CodeMirror (`ui/markdown-editor/`) is fetched by
  `import()` in the browser alone: 351 KB, 114 KB gzipped, GitHub's Markdown without
  `markdown()`, which brings HTML, CSS and JavaScript along. A failed load is said in the console
  and leaves a plain text box.
- The commands work on the text alone (`commands.ts`). Tab puts a list item under the one above,
  at its text; elsewhere it indents. Escape frees Tab until another key (`escape.ts`); a dialog
  or the panel over the page closes on the next one. ⌘K there is a link, not Jump to.

## Checks

Web tests of every command, list continuation and the outline. Browser tests
(`e2e/markdown-editor.e2e.test.ts`): toolbar, keys, a pasted link, Preview, Split on a phone,
the outline, find, ⌘K, Escape then Tab, and the code fetched only there; the five places edited,
saved and read again; axe light and dark, and About you in the keyboard walk. A perf check:
typing in a long `SOUL.md` draws nothing of the template's models and skills.
A review found eight flaws, all fixed before release: among them bold that never came off over
several lines, a heading button that took a checkbox, nested lists flattened when made numbered,
and Find left open by Escape in a dialog.
