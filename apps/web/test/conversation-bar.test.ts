import type { Conversation, ConversationListResponse } from '@bazilion/api-types'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { WindowMeter, windowLabel } from '../src/components/chat/WindowMeter.tsx'
import { addPage, listedConversations, renamedIn } from '../src/lib/conversation-pages.ts'

test('the window meter writes its figures whole, in the one unit of every token count', () => {
  expect(windowLabel({ tokens: 41_000, window: 272_000 })).toBe('41k / 272k')
  expect(windowLabel({ tokens: 812, window: 32_768 })).toBe('812 / 33k')
  expect(windowLabel({ tokens: 1_234, window: 1_048_576 })).toBe('1.2k / 1M')
  // After a summary, until the next reply: only the window.
  expect(windowLabel({ tokens: null, window: 32_768 })).toBe('33k window')
  expect(windowLabel({ tokens: 5_000, window: null })).toBe('5k')
  expect(windowLabel({ tokens: null, window: null })).toBeNull()
  expect(windowLabel(null)).toBeNull()

  const html = renderToStaticMarkup(
    createElement(WindowMeter, { context: { tokens: 230_000, window: 272_000 } }),
  )
  // Never cut short: nothing in it truncates, and it does not shrink.
  expect(html).not.toContain('truncate')
  expect(html).toContain('shrink-0')
  expect(html).toContain('whitespace-nowrap')
  expect(html).toContain('role="meter"')
  expect(html).toContain('aria-valuetext="230k / 272k tokens"')
  // Past 80% it turns amber.
  expect(html).toContain('bg-warning')
  expect(
    renderToStaticMarkup(createElement(WindowMeter, { context: { tokens: null, window: null } })),
  ).toBe('')
})

const conversation = (id: string): Conversation => ({
  id,
  agentId: 'dev',
  title: id,
  createdAt: 0,
  updatedAt: 0,
})

const page = (
  ids: string[],
  total: number,
): Pick<ConversationListResponse, 'conversations' | 'usage' | 'total'> => ({
  conversations: ids.map(conversation),
  usage: Object.fromEntries(
    ids.map((id) => [
      id,
      { calls: 1, totalTokens: 1, cost: 0, estimated: false, planTokens: 0, localTokens: 0 },
    ]),
  ),
  total,
})

test('Show older adds the next page under the newest, each conversation once', () => {
  const ids = (listed: { conversations: Conversation[] }) =>
    listed.conversations.map((entry) => entry.id)
  const newest = page(['c5', 'c4'], 5)
  expect(ids(listedConversations(newest, null))).toEqual(['c5', 'c4'])
  expect(listedConversations(undefined, null)).toEqual({ conversations: [], usage: {}, total: 0 })

  // The next page, read from where the list ends.
  const older = addPage(null, page(['c3', 'c2'], 5))
  const listed = listedConversations(newest, older)
  expect(ids(listed)).toEqual(['c5', 'c4', 'c3', 'c2'])
  expect(listed.total).toBe(5)
  expect(Object.keys(listed.usage)).toEqual(['c3', 'c2', 'c5', 'c4'])

  // A conversation started meanwhile shifts the pages: what was listed already is not twice.
  const shifted = addPage(older, page(['c2', 'c1'], 6))
  expect(ids(shifted)).toEqual(['c3', 'c2', 'c1'])
  const reread = listedConversations(page(['c6', 'c5', 'c4'], 6), shifted)
  expect(ids(reread)).toEqual(['c6', 'c5', 'c4', 'c3', 'c2', 'c1'])
  expect(reread.total).toBe(6)
})

test('an older conversation renamed keeps its new title in what was loaded', () => {
  const older = addPage(null, page(['c3', 'c2'], 5))
  const renamed = renamedIn(older, 'c2', 'Launch notes')
  expect(renamed.conversations.map((entry) => entry.title)).toEqual(['c3', 'Launch notes'])
  expect(older.conversations[1]?.title).toBe('c2')
})
