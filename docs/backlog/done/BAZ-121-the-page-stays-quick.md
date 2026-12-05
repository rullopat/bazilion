---
id: BAZ-121
title: "The page stays quick with a lot in it"
status: done
created: 2026-12-05
shipped: 2026-12-05
release: v0.80.0
---

# BAZ-121 — The page stays quick with a lot in it

## Outcome

Asked for on 2026-12-05, after typing beside a long conversation (Markus, about 1,700 messages)
took over a tenth of a second a key: "a very thorough GUI performance test suite, that will test
all the parts of the applications that can accumulate a huge amount of data / collections of
objects to display, that will trigger a full re-render during interactions. After running this
performance test suites, of course we should follow up and squeeze as most performance as
possible."

## As built

- **The suite**, `pnpm test:perf` (`e2e/performance*.e2e.test.ts`, `e2e/perf.ts`, `e2e/large.ts`):
  a home grown large, and for each part of the page that shows a collection, the interactions done
  beside it. `perf.ts` counts in the page the components React draws (through its developer tools'
  hook) and the elements it makes again, inside a part of the page, and the Markdown parsed. An
  interaction that changes one item, or none, must draw fewer than the collection has items. The
  counts are the same on any computer; times are reported (`BAZILION_PERF_REPORT`). Each check
  fails on 0.79.0.
- **Activity** is a store as well as a context: a row reads its own Agent's state
  (`useAgentState`), a list that reloads when a turn ends reads that alone (`useTurnsEnded`), and
  a reading that changed nothing changes nothing.
- **Rows are memoized**, with stable callbacks; what a reload brings again unchanged keeps its
  objects (`lib/kept.ts`, `keepUnchanged`).
- **`WorkspaceLink`** for rows of long lists: drawn again when it changes, not at each
  navigation, and it preloads nothing (an Agent's row preloaded its whole conversation).
- **Fields beside long lists** keep their own drafts (the review note, a note's text, a follow-up
  being edited, a question's answer); dropdowns make their options once.
- The list's width moves the grid while dragged, and the page takes it once.
- **Reads that only grow**: `GET …/sessions/messages?after=N&at=` and a chat request's `known` send
  what follows the messages the page has (`from`), while they are still the first; the Team tab
  reads `GET …/memory/newest` instead of every note.
- A bot can be configured in a test with nothing reaching Telegram (`e2e/telegram-stand-in.mjs`).

## Measured (components drawn inside, 0.79.0 → now)

A key beside 242 messages 2,600 → 0; another Agent at work beside 144 in the list 3,964 → 55;
dragging the list's width 118,920 → 0; a 120-step turn 82,000 → 3,600; the review note 2,404 → 0
a key.

A turn run elsewhere beside 482 messages read them 2,941 times over; now 14.

## Limits

Arrow keys in a menu draw its items (Radix keeps the highlighted one where all read it): measured,
not asserted. The daemon still reads the whole conversation file to answer what follows. The Agent
tab reads its schedules, unread messages and secrets after each turn to count them.
