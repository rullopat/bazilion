// A compacted conversation as its page holds it: the latest part, with the earlier parts told of
// and read when asked for (BAZ-123). Positions are the conversation's own wherever the daemon is
// asked, and the page's own messages start at `start`.

import type { CompactionMark, EarlierPart, ProviderMessage } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import { projectMessages } from '../src/components/chat/entries.ts'
import {
  countOf,
  fits,
  isPart,
  lastOf,
  opened,
  summariesAfter,
  taken,
} from '../src/components/chat/parts.ts'

const message = (n: number): ProviderMessage => ({
  role: n % 2 ? 'assistant' : 'user',
  content: `m${n}`,
  at: 1_000 + n,
})
const run = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => message(from + index))
const part = (from: number, to: number): EarlierPart => ({
  from,
  to,
  firstAt: 1_000 + from,
  lastAt: 1_000 + to - 1,
})
const mark = (index: number): CompactionMark => ({
  index,
  summary: `up to ${index}`,
  tokensBefore: 9_000,
  at: 5_000 + index,
})

test('a conversation opens whole, or from its latest compaction on', () => {
  expect(opened({ messages: run(0, 4) })).toEqual({ start: 0, messages: run(0, 4), earlier: [] })
  const latest = opened({ messages: run(8, 12), earlier: [part(0, 4), part(4, 8)] })
  expect(latest.start).toBe(8)
  // The daemon counts over the conversation: the page says how many it holds up to its last.
  expect(countOf(latest)).toBe(12)
  expect(countOf(opened({ messages: [] }))).toBe(0)
})

test('what follows the messages on screen is joined to them where the daemon says', () => {
  const held = opened({ messages: run(8, 12), earlier: [part(0, 4), part(4, 8)] })
  // Two more messages, after the twelve the page said it has.
  const more = taken(held, { messages: run(12, 14), from: 12 })
  expect(more).toEqual({ ...held, messages: run(8, 14) })
  // Nothing more: the page holds what it held.
  expect(taken(held, { messages: [], from: 12 }).messages).toEqual(run(8, 12))
})

test('the daemon is told the last message the page has, also when its latest part is empty', () => {
  const held = opened({ messages: run(8, 12), earlier: [part(0, 4), part(4, 8)] })
  expect(lastOf(held)).toEqual({ count: 12, at: 1_011 })
  // The only message of the latest part is being replaced, or the compaction kept nothing: the
  // last message the page knows of is the one its earlier parts end with.
  expect(lastOf({ ...held, messages: [] })).toEqual({ count: 8, at: 1_007 })
  // Nothing at all: there is no message to name.
  expect(lastOf(opened({ messages: [] }))).toEqual({ count: 0, at: undefined })
})

test("the parts a page was told of fit while the conversation's summaries start where they end", () => {
  const held = opened({ messages: run(8, 12), earlier: [part(0, 4), part(4, 8)] })
  expect(fits(held, [mark(4), mark(8)])).toBe(true)
  // Summarized again during a turn: the new summary starts among the page's own messages.
  expect(fits(held, [mark(4), mark(8), mark(10)])).toBe(true)
  // An edit of the last message took the latest compaction away.
  expect(fits(held, [mark(4)])).toBe(false)
  // And the next one starts elsewhere, before the page's own messages.
  expect(fits(held, [mark(4), mark(6)])).toBe(false)
  expect(fits(held, [mark(4), mark(6), mark(8)])).toBe(false)
  // A page that holds the conversation whole draws every summary itself.
  expect(fits(opened({ messages: run(0, 12) }), [mark(4), mark(8)])).toBe(true)
  expect(fits(opened({ messages: run(0, 12) }), [])).toBe(true)
})

test('a conversation sent without a place takes the place of what the page holds', () => {
  const held = opened({ messages: run(8, 12), earlier: [part(0, 4), part(4, 8)] })
  // Compacted again: three parts, and the latest starts further on.
  const again = taken(held, {
    messages: run(10, 14),
    earlier: [part(0, 4), part(4, 8), part(8, 10)],
  })
  expect(again.start).toBe(10)
  expect(again.earlier).toHaveLength(3)
  // Whole (a new conversation, or one never compacted): no earlier part is left.
  expect(taken(held, { messages: run(0, 2) })).toEqual({
    start: 0,
    messages: run(0, 2),
    earlier: [],
  })
})

test("the dividers of the latest part stand at the conversation's own positions", () => {
  const kinds = (entries: ReturnType<typeof projectMessages>) =>
    entries.map((entry) =>
      entry.type === 'compacted' ? `summary ${entry.mark.index}` : entry.type,
    )
  // Held from the eighth message: the summary that starts there stands first; earlier ones are
  // not the page's to draw, and one in the middle stands at its message.
  expect(kinds(projectMessages(run(8, 12), [mark(4), mark(8), mark(10)], 8))).toEqual([
    'summary 8',
    'user',
    'assistant',
    'summary 10',
    'user',
    'assistant',
  ])
  // A compaction that kept nothing: after everything.
  expect(kinds(projectMessages(run(8, 10), [mark(10)], 8))).toEqual([
    'user',
    'assistant',
    'summary 10',
  ])
  // Whole, as before.
  expect(kinds(projectMessages(run(0, 2), [mark(2)]))).toEqual(['user', 'assistant', 'summary 2'])
})

test('an earlier part that is shown ends with the summary that replaced it', () => {
  const held = { start: 8 }
  const marks = [mark(4), mark(8)]
  expect(summariesAfter(part(0, 4), held, marks)).toEqual([mark(4)])
  // The summary where the latest part starts is drawn with that part.
  expect(summariesAfter(part(4, 8), held, marks)).toEqual([])
})

test('messages are a part only when they are as many and written when it says', () => {
  expect(isPart(part(4, 8), run(4, 8))).toBe(true)
  // The conversation was cut and written on since: other messages at those positions.
  expect(isPart(part(4, 8), run(4, 7))).toBe(false)
  expect(isPart(part(4, 8), [...run(4, 7), { ...message(7), at: 9 }])).toBe(false)
  expect(isPart(part(4, 8), [{ ...message(4), at: 9 }, ...run(5, 8)])).toBe(false)
  // Messages from before times were kept have none, and their part says none.
  const untimed = run(0, 2).map(({ at: _at, ...rest }) => rest)
  expect(isPart({ from: 0, to: 2 }, untimed)).toBe(true)
})
