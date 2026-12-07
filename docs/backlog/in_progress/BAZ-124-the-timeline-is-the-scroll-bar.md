---
id: BAZ-124
title: "The timeline is the conversation's scroll bar"
status: in_progress
created: 2026-12-07
release: v0.84.0
---

# BAZ-124 — The timeline is the conversation's scroll bar

## Outcome

Asked on 2026-12-07, after 0.83.1: "the timeline bar looks great, just from a UX point of view
it looks weird, because we have the usual scrollbar plus the timeline that looks like a scrollbar
but isn't. Is it possible to have just one?" One bar beside a conversation: the timeline, which
now does what a scroll bar does. Put in 0.84.0 the same day.

## As built

- **The browser's bar is not drawn** on a conversation whose timeline shows (`scrollbar-none` in
  `styles.css`, set by the pane with the timeline's own breakpoint). The wheel, the keys, a
  finger and a selection scroll the conversation as before. With the timeline hidden, and on a
  phone, the browser's bar is there again, so a conversation is never without one.
- **The band is a handle** (`components/chat/Timeline.tsx`, the numbers in
  `lib/timeline-bar.ts`). It is as long as the view's share of the conversation and never
  shorter than 24 px; it has gone as much of its way along the rail as the view has of its own,
  as a scroll bar's does, so what is in view is always under it and it reaches both ends.
- **A press on the rail** is one of three things, decided by what is under the pointer and not
  by a distance or a time: on a mark and let go there, a choice of the mark; on the handle, or
  off a mark it started on, a drag; beside both, the handle comes to the pointer by its middle
  and is dragged from there. The rail holds the pointer while it is pressed, and takes neither
  the focus nor a selection.
- **Pointing** says what a mark is when the pointer is on it, no longer the nearest mark from
  anywhere on the rail: what is shown is what a press would choose.
- **The wheel over the rail** scrolls the conversation.
- **Following the end** is left to what the conversation hears of every scroll
  (`lib/transcript-scroll.ts`), as with the browser's bar. One thing the rail says itself: taken
  while the round button is on its way to the end, the reader is where they are, not at the end.

## Checks

`timeline-bar.test.ts` (the handle's way and the conversation's, a handle kept longer than its
share, a rail its handle fills, the mark under a pointer). In the browser: no bar of the
browser's with the timeline and one without it or on a phone; the handle's length and place; a
press beside it; a drag, past the end of the rail too; a mark under the handle chosen or left;
the wheel; the shortest handle in a low window; and, while a reply is written, a drag up that is
not taken back down and a press on the way to the end that stays where it was put (which fails
without the line that says so).

## Limits

- Not a control of its own for a screen reader or the keyboard: the marks are, and the keys
  scroll the conversation itself.
- One turn of a mouse wheel over the rail moves the conversation at once, not eased as over the
  text.
- A press on the handle while the round button is on its way does not stop it; a move does.
- Not tried with a finger on a tablet, where the rail takes the touch instead of the page.
