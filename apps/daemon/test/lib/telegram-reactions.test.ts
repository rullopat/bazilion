// "Bot saw it" reactions — the 👀 indicator on inbound user messages that
// clears once the agent's reply lands. They go through the group's outbound queue: without
// Telegram's pace here, except in the tests of the pace.

import type { Api } from 'grammy'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { BazilionDb } from '../../src/core/db/client.ts'
import type { Paths } from '../../src/core/paths.ts'
import { setTelegramLive } from '../../src/lib/telegram/live.ts'
import {
  _resetOutboundQueueForTest,
  dropWaitingOutbound,
  enqueueOutbound,
} from '../../src/lib/telegram/outbound-queue.ts'
import {
  _pendingCountForTest,
  _resetReactionsForTest,
  clearReactionsFor,
  reactSeen,
} from '../../src/lib/telegram/reactions.ts'

const CHAT_ID = -1003964430972

interface ReactionsApi {
  setMessageReaction(chatId: number, messageId: number, reaction: unknown): Promise<boolean>
}

function makeApi(): {
  api: ReactionsApi
  calls: { chatId: number; messageId: number; reaction: unknown }[]
} {
  const calls: { chatId: number; messageId: number; reaction: unknown }[] = []
  const api: ReactionsApi = {
    async setMessageReaction(chatId, messageId, reaction) {
      calls.push({ chatId, messageId, reaction })
      return true
    },
  }
  return { api, calls }
}

function useLive(api: ReactionsApi): void {
  setTelegramLive({
    api: api as unknown as Api,
    chatId: CHAT_ID,
    db: {} as BazilionDb,
    paths: {} as Paths,
  })
}

function tooManyRequests(retryAfter: number): Error {
  return Object.assign(new Error(`Too Many Requests: retry after ${retryAfter}`), {
    error_code: 429,
    parameters: { retry_after: retryAfter },
  })
}

beforeEach(() => {
  _resetReactionsForTest()
  _resetOutboundQueueForTest({ paced: false })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  setTelegramLive(null)
  _resetReactionsForTest()
  _resetOutboundQueueForTest()
})

describe('reactSeen / clearReactionsFor', () => {
  test('no-op while the bot is stopped', () => {
    reactSeen('a1', CHAT_ID, 100)
    expect(_pendingCountForTest('a1')).toBe(0)
  })

  test('react adds a pending entry; clear removes it', async () => {
    const { api, calls } = makeApi()
    useLive(api)

    reactSeen('a1', CHAT_ID, 100)
    expect(_pendingCountForTest('a1')).toBe(1)

    // Outbound queue is async — give it a microtask to drain the eyes call.
    await new Promise((r) => setTimeout(r, 5))
    expect(calls).toHaveLength(1)
    expect(calls[0]?.messageId).toBe(100)
    expect(calls[0]?.reaction).toEqual([{ type: 'emoji', emoji: '👀' }])

    clearReactionsFor('a1')
    expect(_pendingCountForTest('a1')).toBe(0)

    await new Promise((r) => setTimeout(r, 5))
    // The clear call ships an empty reaction array.
    expect(calls).toHaveLength(2)
    expect(calls[1]?.messageId).toBe(100)
    expect(calls[1]?.reaction).toEqual([])
  })

  test('multiple inbounds stack 👀s; clear drains them all', async () => {
    const { api, calls } = makeApi()
    useLive(api)

    reactSeen('a1', CHAT_ID, 100)
    reactSeen('a1', CHAT_ID, 101)
    reactSeen('a1', CHAT_ID, 102)
    expect(_pendingCountForTest('a1')).toBe(3)

    clearReactionsFor('a1')
    expect(_pendingCountForTest('a1')).toBe(0)

    await new Promise((r) => setTimeout(r, 20))
    // 3 react calls + 3 clear calls.
    const reactCalls = calls.filter(
      (c) => Array.isArray(c.reaction) && (c.reaction as unknown[]).length > 0,
    )
    const clearCalls = calls.filter(
      (c) => Array.isArray(c.reaction) && (c.reaction as unknown[]).length === 0,
    )
    expect(reactCalls.length).toBe(3)
    expect(clearCalls.length).toBe(3)
    // All three of the original message ids are in the clear set.
    expect(clearCalls.map((c) => c.messageId).sort()).toEqual([100, 101, 102])
  })

  test('different agents track reactions independently', () => {
    const { api } = makeApi()
    useLive(api)

    reactSeen('a1', CHAT_ID, 100)
    reactSeen('a2', CHAT_ID, 200)
    expect(_pendingCountForTest('a1')).toBe(1)
    expect(_pendingCountForTest('a2')).toBe(1)

    clearReactionsFor('a1')
    expect(_pendingCountForTest('a1')).toBe(0)
    expect(_pendingCountForTest('a2')).toBe(1) // unaffected
  })

  test('clearReactionsFor is a no-op when no pending exist', () => {
    const { api } = makeApi()
    useLive(api)
    // Heartbeat-triggered turn — no inbound to react to.
    clearReactionsFor('a1')
    expect(_pendingCountForTest('a1')).toBe(0)
  })
})

describe("reactions keep Telegram's pace", () => {
  /** Telegram's pace on a clock the test moves. */
  function paced(): void {
    vi.useFakeTimers()
    _resetOutboundQueueForTest()
  }

  test("a 👀 waits for the replies on their way, and for a verbose line's place after them", async () => {
    paced()
    const { api, calls } = makeApi()
    useLive(api)
    const sent: string[] = []
    void enqueueOutbound(CHAT_ID, async () => sent.push('part 1'))
    void enqueueOutbound(CHAT_ID, async () => sent.push('part 2'))

    reactSeen('a1', CHAT_ID, 100)
    expect(_pendingCountForTest('a1')).toBe(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual(['part 1', 'part 2'])
    expect(calls).toEqual([])
    // 60 s / 20 after the last message, as a verbose line.
    await vi.advanceTimersByTimeAsync(2_999)
    expect(calls).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(calls.map((call) => call.messageId)).toEqual([100])
  })

  test('a reply that comes while a 👀 waits goes first', async () => {
    paced()
    const { api, calls } = makeApi()
    useLive(api)
    const sent: string[] = []
    void enqueueOutbound(CHAT_ID, async () => sent.push('a line'))

    reactSeen('a1', CHAT_ID, 100)
    void enqueueOutbound(CHAT_ID, async () => sent.push(`reply after ${calls.length} reactions`))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual(['a line', 'reply after 0 reactions'])
    await vi.advanceTimersByTimeAsync(3_000)
    expect(calls).toHaveLength(1)
  })

  test("a reaction Telegram's flood control refuses is made again after its retry_after", async () => {
    paced()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const attempts: unknown[][] = []
    const start = Date.now()
    useLive({
      async setMessageReaction(_chatId, messageId, reaction) {
        attempts.push([Date.now() - start, messageId, reaction])
        if (attempts.length === 1) throw tooManyRequests(5)
        return true
      },
    })

    reactSeen('a1', CHAT_ID, 100)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(attempts).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    const seen = [{ type: 'emoji', emoji: '👀' }]
    expect(attempts).toEqual([
      [0, 100, seen],
      [5_000, 100, seen],
    ])
  })

  test('one still waiting when the bot stops is dropped, and one Telegram refuses is given up', async () => {
    paced()
    const calls: number[] = []
    useLive({
      async setMessageReaction(_chatId, messageId) {
        calls.push(messageId)
        throw new Error('Bad Request: message to react not found')
      },
    })
    void enqueueOutbound(CHAT_ID, async () => 'a reply')

    reactSeen('a1', CHAT_ID, 100)
    dropWaitingOutbound()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toEqual([])

    // Refused for another reason than the pace: not made again, and nobody is told.
    reactSeen('a1', CHAT_ID, 101)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toEqual([101])
  })
})
