// Who holds an Agent (lib/agent-cancel.ts): a turn, a change that counts as one, or work nobody
// asked for, which gives way to the owner's changes. And how a turn was ended from outside.

import { afterEach, expect, test } from 'vitest'
import {
  _resetAgentTurnsForTest,
  activeTurnCount,
  cancelAgent,
  haltOfSignal,
  isActiveAgent,
  isAgentTurnActiveError,
  isShuttingDownError,
  ownsActiveAgent,
  registerAgent,
  releaseAgent,
  runAgentLifecycleMutation,
  stopAgentTurns,
  unregisterAgent,
  wasCutByStop,
  yieldingHold,
  yieldingHoldCount,
} from '../../src/lib/agent-cancel.ts'

afterEach(() => _resetAgentTurnsForTest())

const HOLD = { busy: 'summarizing its conversation' }

/** What registering refuses with. */
function refusal(run: () => void): unknown {
  try {
    run()
  } catch (error) {
    return error
  }
  return undefined
}

test('a turn finds an Agent held by work that gives way busy, with what it is busy with', () => {
  const hold = new AbortController()
  registerAgent('a1', hold, { hold: HOLD })
  expect(yieldingHold('a1')).toEqual(HOLD)
  expect(yieldingHoldCount()).toBe(1)
  expect(activeTurnCount()).toBe(1)
  const refused = refusal(() => registerAgent('a1', new AbortController()))
  expect(isAgentTurnActiveError(refused, 'a1')).toBe(true)
  expect((refused as Error).message).toBe('The Agent is busy summarizing its conversation.')
  // The work goes on: a turn waits behind it.
  expect(hold.signal.aborted).toBe(false)
  expect(ownsActiveAgent('a1', hold)).toBe(true)
  // A turn's own hold says nothing of the kind.
  registerAgent('a2', new AbortController())
  expect(yieldingHold('a2')).toBeUndefined()
  expect(yieldingHoldCount()).toBe(1)
  expect((refusal(() => registerAgent('a2', new AbortController())) as Error).message).toBe(
    'The Agent is busy with another turn.',
  )
})

test('a change of the owner’s takes the place of work that gives way, and of nothing else', async () => {
  const hold = new AbortController()
  registerAgent('a1', hold, { hold: HOLD })
  // What gave way hears it with the Agent already the change's: its release lets go of nothing.
  let seen: { owns: boolean; held: boolean } | undefined
  hold.signal.addEventListener('abort', () => {
    seen = { owns: ownsActiveAgent('a1', hold), held: isActiveAgent('a1') }
    releaseAgent('a1', hold)
  })
  let during: boolean | undefined
  await runAgentLifecycleMutation('a1', () => {
    during = isActiveAgent('a1') && yieldingHold('a1') === undefined
  })
  expect(hold.signal.aborted).toBe(true)
  expect(seen).toEqual({ owns: false, held: true })
  expect(during).toBe(true)
  expect(isActiveAgent('a1')).toBe(false)

  // A turn is not taken over: the change is refused, as before.
  const turn = new AbortController()
  registerAgent('a1', turn)
  const refused = await runAgentLifecycleMutation('a1', () => {}).catch((error) => error)
  expect(isAgentTurnActiveError(refused, 'a1')).toBe(true)
  expect(turn.signal.aborted).toBe(false)
  // Nor is a change taken over by another change.
  unregisterAgent('a1')
  await runAgentLifecycleMutation('a1', async () => {
    const second = await runAgentLifecycleMutation('a1', () => {}).catch((error) => error)
    expect(isAgentTurnActiveError(second, 'a1')).toBe(true)
  })
})

test('letting go leaves an Agent alone that somebody else holds by now', () => {
  const first = new AbortController()
  registerAgent('a1', first)
  unregisterAgent('a1')
  const second = new AbortController()
  registerAgent('a1', second)
  releaseAgent('a1', first)
  expect(ownsActiveAgent('a1', second)).toBe(true)
  releaseAgent('a1', second)
  expect(isActiveAgent('a1')).toBe(false)
})

test('a turn the daemon’s stop cut short is told from one its owner stopped a moment before', async () => {
  const stoppedByOwner = new AbortController()
  const running = new AbortController()
  const untouched = new AbortController()
  registerAgent('a1', stoppedByOwner)
  registerAgent('a2', running)
  expect(haltOfSignal(running.signal)).toBeNull()
  // Stop, and the turn still unwinds when the daemon stops.
  expect(cancelAgent('a1')).toBe(true)
  const stopped = stopAgentTurns()
  expect(haltOfSignal(stoppedByOwner.signal)).toBe('stopped')
  expect(wasCutByStop(stoppedByOwner.signal)).toBe(false)
  expect(haltOfSignal(running.signal)).toBe('cut')
  expect(wasCutByStop(running.signal)).toBe(true)
  // A turn that ended before the stop was never cut, whatever is asked later.
  expect(wasCutByStop(untouched.signal)).toBe(false)
  // Nothing is admitted from here on.
  expect(isShuttingDownError(refusal(() => registerAgent('a3', new AbortController())))).toBe(true)
  unregisterAgent('a1')
  unregisterAgent('a2')
  await stopped
})
