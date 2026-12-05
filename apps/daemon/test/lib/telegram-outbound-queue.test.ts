// Outbound queue tests: one call at a time per chat, Telegram's pace for a group, 429s sent
// again after their retry_after, and verbose lines after everything else.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  _resetOutboundQueueForTest,
  dropWaitingOutbound,
  enqueueOutbound,
  OutboundDropped,
  outboundSent,
} from '../../src/lib/telegram/outbound-queue.ts'

const CHAT_A = -1003964430972
const CHAT_B = -1009999

function tooManyRequests(retryAfter: number): Error {
  return Object.assign(new Error(`Too Many Requests: retry after ${retryAfter}`), {
    error_code: 429,
    parameters: { retry_after: retryAfter },
  })
}

beforeEach(() => _resetOutboundQueueForTest({ paced: false }))
afterEach(() => {
  vi.useRealTimers()
  _resetOutboundQueueForTest()
})

describe('enqueueOutbound', () => {
  test('runs the function and returns its value', async () => {
    const result = await enqueueOutbound(CHAT_A, async () => 'hello')
    expect(result).toBe('hello')
  })

  test('serializes consecutive enqueues for the same chat', async () => {
    const order: string[] = []
    const a = enqueueOutbound(CHAT_A, async () => {
      order.push('a-start')
      await new Promise((r) => setTimeout(r, 10))
      order.push('a-end')
      return 'a'
    })
    const b = enqueueOutbound(CHAT_A, async () => {
      order.push('b-start')
      order.push('b-end')
      return 'b'
    })
    const [ra, rb] = await Promise.all([a, b])
    expect(ra).toBe('a')
    expect(rb).toBe('b')
    // b cannot start before a finishes.
    expect(order).toEqual(['a-start', 'a-end', 'b-start', 'b-end'])
  })

  test('different chats run in parallel (no cross-chat serialization)', async () => {
    const order: string[] = []
    const a = enqueueOutbound(CHAT_A, async () => {
      order.push('a-start')
      await new Promise((r) => setTimeout(r, 30))
      order.push('a-end')
    })
    const b = enqueueOutbound(CHAT_B, async () => {
      order.push('b-start')
      order.push('b-end')
    })
    await Promise.all([a, b])
    // B runs to completion while A is still sleeping.
    expect(order.indexOf('b-end')).toBeLessThan(order.indexOf('a-end'))
  })

  test('a failure in one task does not break the chain', async () => {
    const failing = enqueueOutbound(CHAT_A, async () => {
      throw new Error('boom')
    })
    await expect(failing).rejects.toThrow('boom')
    expect(await enqueueOutbound(CHAT_A, async () => 'survived')).toBe('survived')
  })

  test('non-429 errors bubble immediately (no retry)', async () => {
    let calls = 0
    await expect(
      enqueueOutbound(CHAT_A, async () => {
        calls += 1
        throw new Error('connection refused')
      }),
    ).rejects.toThrow('connection refused')
    expect(calls).toBe(1)
  })

  test('a call still waiting when the bot stops is dropped, never made', async () => {
    let calls = 0
    const first = enqueueOutbound(CHAT_A, () => new Promise((r) => setTimeout(r, 20)))
    const waiting = enqueueOutbound(CHAT_A, async () => {
      calls += 1
    })
    dropWaitingOutbound()
    await expect(waiting).rejects.toBeInstanceOf(OutboundDropped)
    await first
    await outboundSent()
    expect(calls).toBe(0)
  })
})

describe("Telegram's pace", () => {
  test('one message a second, and no more than 20 a minute in the group', async () => {
    vi.useFakeTimers()
    _resetOutboundQueueForTest()
    const sentAt: number[] = []
    const start = Date.now()
    for (let i = 0; i < 25; i++)
      void enqueueOutbound(CHAT_A, async () => {
        sentAt.push(Date.now() - start)
      })

    await vi.advanceTimersByTimeAsync(30_000)
    // One a second: the 20 the minute allows went out in the first 20 seconds, and no more.
    expect(sentAt).toHaveLength(20)
    for (const [i, at] of sentAt.entries()) expect(at).toBeGreaterThanOrEqual(i * 1_000)

    await vi.advanceTimersByTimeAsync(40_000)
    // The rest wait until the first sends of the minute have left the window.
    expect(sentAt).toHaveLength(25)
    expect(sentAt[20]).toBeGreaterThanOrEqual(60_000)
  })

  test('a 429 holds the chat for its retry_after, and the call goes again however often', async () => {
    vi.useFakeTimers()
    const start = Date.now()
    let attempts = 0
    const reply = enqueueOutbound(CHAT_A, async () => {
      attempts += 1
      // Telegram refuses twice: the reply must still go out, not be dropped.
      if (attempts <= 2) throw tooManyRequests(7)
      return Date.now() - start
    })
    let otherAt = -1
    const other = enqueueOutbound(CHAT_A, async () => {
      otherAt = Date.now() - start
    })

    await vi.advanceTimersByTimeAsync(6_000)
    expect(attempts).toBe(1)
    expect(otherAt).toBe(-1) // the whole chat waits, not only the refused call
    await vi.advanceTimersByTimeAsync(20_000)
    expect(attempts).toBe(3)
    expect(await reply).toBeGreaterThanOrEqual(14_000)
    await other
    expect(otherAt).toBeGreaterThanOrEqual(14_000)
  })

  test('replies, prompts and files go ahead of verbose lines', async () => {
    const order: string[] = []
    const gate = Promise.withResolvers<void>()
    const first = enqueueOutbound(CHAT_A, async () => {
      await gate.promise
      order.push('first')
    })
    const lines = [1, 2, 3].map((n) =>
      enqueueOutbound(CHAT_A, async () => order.push(`line ${n}`), { background: true }),
    )
    const reply = enqueueOutbound(CHAT_A, async () => order.push('reply'))
    gate.resolve()
    await Promise.all([first, reply, ...lines])
    expect(order).toEqual(['first', 'reply', 'line 1', 'line 2', 'line 3'])
  })

  test('verbose lines take at most an even share of the minute, so a reply gets a place soon', async () => {
    vi.useFakeTimers()
    _resetOutboundQueueForTest()
    const start = Date.now()
    const sent: Array<{ what: string; at: number }> = []
    for (let i = 0; i < 40; i++)
      void enqueueOutbound(
        CHAT_A,
        async () => {
          sent.push({ what: 'line', at: Date.now() - start })
        },
        { background: true },
      )
    await vi.advanceTimersByTimeAsync(90_000)
    const lines = sent.map((entry) => entry.at)
    // One every 60 s / 20 = 3 s: the group's budget is never used up by them alone.
    for (let i = 1; i < lines.length; i++)
      expect((lines[i] ?? 0) - (lines[i - 1] ?? 0)).toBeGreaterThanOrEqual(3_000)

    const asked = Date.now() - start
    void enqueueOutbound(CHAT_A, async () => {
      sent.push({ what: 'reply', at: Date.now() - start })
    })
    await vi.advanceTimersByTimeAsync(3_000)
    const reply = sent.find((entry) => entry.what === 'reply')
    expect(reply?.at).toBeLessThanOrEqual(asked + 3_000)
  })
})
