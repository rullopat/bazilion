---
id: BAZ-123
title: "Finding your way in a long conversation: a timeline, and earlier messages a line each"
status: done
created: 2026-12-06
shipped: 2026-12-07
release: v0.83.0
---

# BAZ-123 — Finding your way in a long conversation

## Outcome

Asked for on 2026-12-06 with the way back down (0.82.0): "Maybe we can have a scrolling timeline
on the right side of the chat, toggable", and "I think visually we need to manage better the
messages that where before a compaction ... it needs to be handled both on frontend and daemon
side". Put in 0.83.0 on 2026-12-07.

## As built

- **Earlier messages, a line each.** A compacted conversation is given from its latest
  compaction on (`?part=latest` on `GET …/sessions/messages` and `GET …/conversations/:id`),
  with `earlier`: the parts before it (`earlierParts` in `runtime/pi/history.ts`), each with its
  positions and the times of its first and last message. The page draws one line per part and
  reads a part when asked (`GET …/conversations/:id/messages?from=&to=`), from where it is in
  the transcript when it is the conversation the daemon keeps an index of.
- **The page holds the latest part** (`components/chat/parts.ts`). Its own entries count from
  where that part starts; what the daemon is asked or told counts over the conversation. A part
  that is shown is a section of its own above it, so the way down, arrivals and the place kept
  read the latest part alone, and showing a part draws nothing below it again.
- **A part is checked before it is shown**: as many messages as it said, written when it said.
  Otherwise (the conversation was cut and written on) the conversation is loaded again.
- **A search result** shows every earlier part first, since it counts over the whole
  conversation, then goes to its message.
- **The timeline** (`components/chat/Timeline.tsx`) reads its marks from what the transcript
  drew (`data-mark`): your own messages, days, earlier parts, summaries. A mark stands where
  its element is in the page, over the whole height, so the rail and the scrollbar agree. New
  output below moves no mark: the rail is told the new height and draws nothing. The choice to
  hide it is a cookie (`bz_timeline`), so the first paint has it.

## Checks

`conversation-history.test.ts` (the latest part, the parts, a part read alone and its bytes,
the cut `done` frame), `chat-parts.test.ts`, and two browser tests: a conversation compacted
twice (lines, show and hide, messages coming in below, a turn, an edit, a search result, an
earlier conversation) and the timeline (marks, pointing, choosing, keyboard, hiding).

## Limits

- A compaction during a turn on screen adds its line where it happened; the messages before it
  stay on the page until the conversation is opened again.
- **Edit** needs your last message among those the conversation opened with: when a compaction
  kept nothing of yours, it is not offered.
- An earlier part of a conversation that is not the Agent's current one is read by reading that
  conversation whole.
- A task whose progress was reported before and after a compaction has a card in each part, the
  earlier one as it stood then. Notes of slash commands go when older messages are summarized.
- The terminal reads conversations whole, as before.
