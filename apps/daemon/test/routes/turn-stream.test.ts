// A turn's stream is kept from going silent while its reader may read it (BAZ-160): a blank line
// at each period, and the end of the reader's stream, not of the turn, once its session or token
// is revoked. The worker is a stand-in that says what the test lets it.

import type { ChatFrame, TurnFrame } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp } from '../../src/app.ts'
import { createProfile, providerStateRepo, spawnAgent, webTokenRepo } from '../../src/core/index.ts'
import * as providerModels from '../../src/core/repos/providerModels.ts'
import { _resetAgentTurnsForTest, isActiveAgent } from '../../src/lib/agent-cancel.ts'
import { runningTurn } from '../../src/lib/running-turns.ts'
import { _setTurnKeepaliveForTest, keepAwake } from '../../src/routes/turn-stream.ts'
import type { AskWorker } from '../../src/runtime/worker/ipc-protocol.ts'
import type { SnapshotFrame } from '../../src/runtime/worker/runtime.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
let token: string
let agentId: string
const spawnWorkerTurn = vi.hoisted(() => vi.fn())
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: token }),
}))
vi.mock('../../src/runtime/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/runtime/index.ts')>()),
  spawnWorkerTurn,
}))
vi.mock('../../src/lib/push/notifier.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/push/notifier.ts')>()),
  notifyTurnEnd: () => {},
}))

beforeEach(() => {
  env = makeTestEnv()
  token = webTokenRepo.create(env.db, 'test', { kind: 'bootstrap' }).token
  providerStateRepo.setEnabled(env.db, 'lmstudio', true)
  providerModels.replace(env.db, 'lmstudio', ['test'])
  createProfile(env.db, env.paths, { id: 'test', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'test', teamId: env.teamId }).id
})
afterEach(() => {
  _setTurnKeepaliveForTest(20_000)
  _resetAgentTurnsForTest()
  spawnWorkerTurn.mockReset()
  vi.useRealTimers()
  env.cleanup()
})

/** A stream's controller that keeps what is written to it. */
function sink() {
  const written: string[] = []
  let closed = false
  const controller = {
    enqueue(chunk: Uint8Array) {
      if (closed) throw new TypeError('Invalid state: Controller is already closed')
      written.push(new TextDecoder().decode(chunk))
    },
  } as ReadableStreamDefaultController<Uint8Array>
  return {
    controller,
    written,
    close() {
      closed = true
    },
  }
}

test('a blank line goes out at each period while the reader may read, and no longer once the keeping ends', () => {
  vi.useFakeTimers()
  _setTurnKeepaliveForTest(1_000)
  const { controller, written } = sink()
  const revoked = vi.fn()
  const asleep = keepAwake(controller, () => true, revoked)
  expect(written).toEqual([])
  vi.advanceTimersByTime(999)
  expect(written).toEqual([])
  vi.advanceTimersByTime(1)
  expect(written).toEqual(['\n'])
  vi.advanceTimersByTime(3_000)
  // What an NDJSON reader skips, and nothing else.
  expect(written).toEqual(['\n', '\n', '\n', '\n'])

  asleep()
  vi.advanceTimersByTime(10_000)
  expect(written).toHaveLength(4)
  expect(revoked).not.toHaveBeenCalled()
})

test('a reader that may read no more is told so once, and is written nothing further', () => {
  vi.useFakeTimers()
  _setTurnKeepaliveForTest(1_000)
  const { controller, written } = sink()
  let valid = true
  const revoked = vi.fn()
  keepAwake(controller, () => valid, revoked)
  vi.advanceTimersByTime(2_000)
  expect(written).toHaveLength(2)

  valid = false
  vi.advanceTimersByTime(1_000)
  expect(revoked).toHaveBeenCalledTimes(1)
  // Allowed again later changes nothing: its stream was ended.
  valid = true
  vi.advanceTimersByTime(10_000)
  expect(revoked).toHaveBeenCalledTimes(1)
  expect(written).toHaveLength(2)
})

test('a reader that left is kept awake no longer', () => {
  vi.useFakeTimers()
  _setTurnKeepaliveForTest(1_000)
  const { controller, written, close } = sink()
  const stillValid = vi.fn(() => true)
  keepAwake(controller, stillValid, () => {})
  vi.advanceTimersByTime(1_000)
  close()
  vi.advanceTimersByTime(1_000)
  const asked = stillValid.mock.calls.length
  vi.advanceTimersByTime(10_000)
  expect(written).toEqual(['\n'])
  expect(stillValid).toHaveBeenCalledTimes(asked)
})

/** What a stream wrote so far, a line at a time, blank ones included. */
function reading(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('no body')
  const lines: string[] = []
  let ended = false
  const done = (async () => {
    const decoder = new TextDecoder()
    let pending = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      pending += decoder.decode(value, { stream: true })
      const parts = pending.split('\n')
      pending = parts.pop() ?? ''
      lines.push(...parts)
    }
    ended = true
  })()
  return {
    lines,
    done,
    ended: () => ended,
    frames: <Frame>() =>
      lines.filter((line) => line.trim()).map((line) => JSON.parse(line) as Frame),
  }
}

const done: ChatFrame = {
  kind: 'done',
  messages: [
    { role: 'user', content: 'do it', at: 1 },
    { role: 'assistant', content: 'Done.', at: 2 },
  ],
}

/** A worker that starts its reply and ends the turn when the test lets it. */
function heldWorker() {
  let finish!: () => void
  const finished = new Promise<void>((resolve) => {
    finish = resolve
  })
  spawnWorkerTurn.mockImplementation(async function* (
    _input: unknown,
    options: {
      onWorker?: (ask: AskWorker) => void
      onSnapshot?: (frame: SnapshotFrame) => void
    },
  ) {
    // It answers a reader that joins with the conversation as it is saved: nothing yet.
    const ask = (async (method: string, args: { id: string }) => {
      if (method === 'snapshot')
        options.onSnapshot?.({ kind: 'snapshot', id: args.id, shown: null, messages: [], live: [] })
      return method === 'snapshot' ? null : { taken: false }
    }) as AskWorker
    options.onWorker?.(ask)
    yield { kind: 'event', event: { type: 'assistant_delta', delta: 'Working' } } as ChatFrame
    await finished
    yield done
  })
  return { finish }
}

const bearer = (value: string) => ({ authorization: `Bearer ${value}` })

function startTurn(headers: Record<string, string>) {
  return createApp().request(`/api/agents/${agentId}/chat`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'do it' }),
  })
}

test('a turn that says nothing keeps its own reader’s stream awake, and a revoked token ends that stream alone', async () => {
  _setTurnKeepaliveForTest(20)
  const worker = heldWorker()
  const device = webTokenRepo.create(env.db, 'laptop')
  const response = await startTurn(bearer(device.token))
  expect(response.status).toBe(200)
  const stream = reading(response)

  // The first line flushes the headers; the others come while the turn is silent.
  await vi.waitFor(() =>
    expect(stream.lines.filter((line) => line === '').length).toBeGreaterThan(3),
  )
  expect(stream.frames<ChatFrame>()).toEqual([
    { kind: 'event', event: { type: 'assistant_delta', delta: 'Working' } },
  ])

  webTokenRepo.revoke(env.db, device.meta.id)
  await stream.done
  // Its reader is gone and the turn is not: it is the daemon's.
  expect(stream.frames<ChatFrame>()).toHaveLength(1)
  expect(isActiveAgent(agentId)).toBe(true)
  expect(runningTurn(agentId)).not.toBeNull()

  worker.finish()
  await vi.waitFor(() => expect(isActiveAgent(agentId)).toBe(false))
})

test('a reader that joined a turn is kept awake too, and leaves alone when its token is revoked', async () => {
  _setTurnKeepaliveForTest(20)
  const worker = heldWorker()
  const own = reading(await startTurn(bearer(token)))
  await vi.waitFor(() => expect(own.frames<ChatFrame>()).toHaveLength(1))

  const device = webTokenRepo.create(env.db, 'phone')
  const joined = await createApp().request(`/api/agents/${agentId}/turn`, {
    headers: bearer(device.token),
  })
  expect(joined.status).toBe(200)
  const stream = reading(joined)
  await vi.waitFor(() =>
    expect(stream.frames<TurnFrame>().map((frame) => frame.kind)).toEqual(['joined']),
  )
  const blank = () => stream.lines.filter((line) => line === '').length
  const before = blank()
  await vi.waitFor(() => expect(blank()).toBeGreaterThan(before + 3))

  webTokenRepo.revoke(env.db, device.meta.id)
  await stream.done
  expect(stream.frames<TurnFrame>().map((frame) => frame.kind)).toEqual(['joined'])
  // The turn and its own reader go on.
  expect(own.ended()).toBe(false)
  expect(runningTurn(agentId)).not.toBeNull()

  worker.finish()
  await own.done
  expect(own.frames<ChatFrame>().at(-1)).toMatchObject({ kind: 'done' })
  await vi.waitFor(() => expect(isActiveAgent(agentId)).toBe(false))
})
