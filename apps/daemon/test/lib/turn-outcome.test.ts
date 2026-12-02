import type { ChatFrame } from '@bazilion/api-types'
import { describe, expect, test } from 'vitest'
import { followTurn, turnFrameFailure } from '../../src/lib/turn-outcome.ts'

describe('turnFrameFailure', () => {
  test.each([
    [{ kind: 'event', event: { type: 'error', error: 'provider failed' } }, 'provider failed'],
    [{ kind: 'fatal', error: 'worker crashed' }, 'worker crashed'],
  ] satisfies Array<[ChatFrame, string]>)('classifies %s as a turn failure', (frame, error) => {
    expect(turnFrameFailure(frame)).toBe(error)
  })

  test.each([
    { kind: 'done', messages: [] },
    {
      kind: 'event',
      event: { type: 'tool_error', id: 'call-1', name: 'bash', error: 'exit 1' },
    },
  ] satisfies ChatFrame[])('does not classify %s as a turn failure', (frame) => {
    expect(turnFrameFailure(frame)).toBeNull()
  })
})

describe('followTurn', () => {
  const error = (text: string): ChatFrame => ({
    kind: 'event',
    event: { type: 'error', error: text },
  })
  const done = (stopped?: 'failed'): ChatFrame => ({
    kind: 'done',
    messages: [
      { role: 'user', content: 'go', at: 1 },
      { role: 'assistant', content: 'ok', ...(stopped ? { stopped } : {}), at: 2 },
    ],
  })
  const follow = (frames: ChatFrame[]) => {
    const outcome = followTurn()
    for (const frame of frames) outcome.see(frame)
    return outcome.failure
  }

  test('a refused request that Pi made again is not how the turn ended', () => {
    expect(follow([error('529 overloaded'), done()])).toBeNull()
    expect(follow([error('529'), error('529 again'), done()])).toBeNull()
  })

  test('a turn that failed failed of the last thing that went wrong', () => {
    expect(follow([error('first'), error('last'), done('failed')])).toBe('last')
    expect(follow([error('no reply at all'), { kind: 'done', messages: [] }])).toBe(
      'no reply at all',
    )
    expect(follow([error('refused'), { kind: 'fatal', error: 'the worker died' }])).toBe(
      'the worker died',
    )
  })

  test('a turn with nothing wrong has no failure', () => {
    expect(follow([done()])).toBeNull()
    expect(follow([])).toBeNull()
  })
})
