import type { Conversation } from '@bazilion/api-types'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { WindowMeter, windowLabel } from '../src/components/chat/WindowMeter.tsx'
import {
  CONVERSATION_PAGE,
  type ConversationList,
  LIST_LIMIT,
  readNewest,
} from '../src/lib/conversation-pages.ts'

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
  // The figures are over the bar, which has no width of its own: it takes theirs.
  expect(html).toContain('flex-col')
  expect(html.indexOf('>230k / 272k<')).toBeGreaterThan(0)
  expect(html.indexOf('>230k / 272k<')).toBeLessThan(html.indexOf('bg-frost'))
  expect(html).not.toMatch(/[" ]w-\d/)
  expect(
    renderToStaticMarkup(createElement(WindowMeter, { context: { tokens: null, window: null } })),
  ).toBe('')
})

/**
 * An Agent's conversations as the route lists them: newest first, `limit` at most (and never more
 * than the route takes), from `offset`. `start` adds one, as the menu, `/new` or a helper does.
 */
function agentConversations(count: number) {
  let made = 0
  const all: Conversation[] = []
  const start = () => {
    made += 1
    all.unshift({
      id: `c${made}`,
      agentId: 'dev',
      title: `c${made}`,
      createdAt: made,
      updatedAt: made,
      fromAgentId: null,
      exchangeId: null,
    })
  }
  for (let n = 0; n < count; n++) start()
  const reads: Array<[number, number]> = []
  const read = async (limit: number, offset: number): Promise<ConversationList> => {
    expect(limit).toBeGreaterThanOrEqual(1)
    expect(limit).toBeLessThanOrEqual(LIST_LIMIT)
    reads.push([limit, offset])
    const conversations = all.slice(offset, offset + limit)
    return {
      conversations,
      usage: Object.fromEntries(
        conversations.map((entry) => [
          entry.id,
          { calls: 1, totalTokens: 1, cost: 0, estimated: false, planTokens: 0, localTokens: 0 },
        ]),
      ),
      total: all.length,
      selectedId: all[0]?.id ?? null,
    }
  }
  return { all, start, read, reads }
}

const ids = (list: ConversationList) => list.conversations.map((entry) => entry.id)

test('Show older adds a full page, and a conversation started later hides none of them', async () => {
  const agent = agentConversations(45)
  let shown = CONVERSATION_PAGE
  let list = await readNewest(shown, agent.read)
  expect(ids(list)).toEqual(agent.all.slice(0, 20).map((entry) => entry.id))
  expect(list.total - list.conversations.length).toBe(25)

  // Show older: the newest 40.
  shown = list.conversations.length + CONVERSATION_PAGE
  list = await readNewest(shown, agent.read)
  expect(ids(list)).toEqual(agent.all.slice(0, 40).map((entry) => entry.id))
  expect(ids(list).at(-1)).toBe('c6')

  // Three conversations start: the next read (the menu opening, a turn's end) is the newest 40
  // again, so c6 to c8 move under Show older instead of falling between two pages.
  agent.start()
  agent.start()
  agent.start()
  list = await readNewest(shown, agent.read)
  expect(ids(list)).toHaveLength(40)
  expect(ids(list)[0]).toBe('c48')
  expect(ids(list).at(-1)).toBe('c9')
  expect(list.total - list.conversations.length).toBe(8)
  expect(list.selectedId).toBe('c48')

  // Show older again: every conversation, each once, newest first.
  shown = list.conversations.length + CONVERSATION_PAGE
  list = await readNewest(shown, agent.read)
  expect(ids(list)).toEqual(agent.all.map((entry) => entry.id))
  expect(new Set(ids(list)).size).toBe(48)
  expect(list.total - list.conversations.length).toBe(0)
  expect(Object.keys(list.usage)).toHaveLength(48)
})

test('more than the route lists at once is read in several answers, each conversation once', async () => {
  const agent = agentConversations(130)
  const list = await readNewest(120, agent.read)
  expect(agent.reads).toEqual([
    [100, 0],
    [20, 100],
  ])
  expect(ids(list)).toEqual(agent.all.slice(0, 120).map((entry) => entry.id))

  // A conversation started between two answers moves a row into the second one: it is listed
  // once, and the newest are all there.
  const racing = agentConversations(130)
  const read = async (limit: number, offset: number) => {
    if (offset > 0) racing.start()
    return racing.read(limit, offset)
  }
  const raced = await readNewest(120, read)
  expect(new Set(ids(raced)).size).toBe(raced.conversations.length)
  expect(ids(raced)).toEqual(
    racing.all
      .slice(1, 121)
      .map((entry) => entry.id)
      .slice(0, raced.conversations.length),
  )
  // Nothing is asked for past the end.
  const few = agentConversations(30)
  await readNewest(220, few.read)
  expect(few.reads).toEqual([[100, 0]])
})
