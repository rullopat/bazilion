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
  so what is in view is always under it and it reaches both ends.
- **A press on the bar** (the whole column, the air above and below the rail too) is one of
  three things, decided by what is under the pointer and not by a distance or a time: on a mark
  and let go there, a choice of the mark; on the handle, or off a mark it started on, a drag;
  beside both, the handle comes to the pointer by its middle and is dragged from there. The bar
  holds the pointer while it is pressed, and takes neither the focus nor a selection.
- **A drag counts from where it started**, as a scroll bar's does: a hand that holds still
  keeps the conversation still, whatever is written below. At the end, which the conversation
  follows, it counts from the end as it is now, so small moves up add up to leaving it.
- **Pointing** says what a mark is when the pointer is on it, no longer the nearest mark from
  anywhere on the rail: what is shown is what a press would choose.
- **The wheel over the bar** scrolls the conversation.
- **Following the end** hears every scroll (`lib/transcript-scroll.ts`), as with the browser's
  bar, and the rail writes it in one place only: going to a mark leaves the end, unless the
  mark comes no further up than the end is. The round button hears a press or the wheel on the
  timeline as on the conversation (in their row): taken on its way to the end, the reader is
  where they are, and a press on the handle stops the conversation there.

## Checks

`timeline-bar.test.ts` (the handle's way and the conversation's, a handle kept longer than its
share, a rail its handle fills, the mark under a pointer). In the browser: no bar of the
browser's with the timeline and one without it or on a phone; the handle's length and place;
pointing and a press beside the marks; a drag, past the end of the rail too; a mark under the
handle chosen or left; the wheel; the latest mark at the end; the shortest handle in a low
window. While a reply is written: the handle held at the end, dragged up, held by a hand that
trembles, and taken twice on the round button's way. Each of the five rules behind these was
switched off once, and its check failed.

## Limits

- Not a control of its own for a screen reader or the keyboard: the marks are, and the keys
  scroll the conversation itself.
- One turn of a mouse wheel over the bar moves the conversation at once, not eased as over the
  text.
- A drag held while a lot is written may find the bottom of the rail short of the new end:
  further down, or taken again, it gets there.
- Not tried with a finger on a tablet, where the bar takes the touch instead of the page.
