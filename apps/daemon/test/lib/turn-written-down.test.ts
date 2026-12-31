// A turn is written down while it runs (BAZ-162): from the moment its own message is in the
// conversation, with the tool calls it is at, until it ends, and past a stop of the daemon that
// cuts it short. The worker is a stand-in that yields the frames a turn would; the home, the
// Agents' registry and the turn itself are the daemon's own.

import type { ChatFrame, SessionEvent } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { stepDigest } from '../../src/core/cut-turns.ts'
import { createProfile, providerStateRepo, spawnAgent, webTokenRepo } from '../../src/core/index.ts'
import * as providerModels from '../../src/core/repos/providerModels.ts'
import * as runningTurns from '../../src/core/repos/runningTurns.ts'
import {
  _resetAgentTurnsForTest,
  registerAgent,
  stopAgentTurns,
  unregisterAgent,
} from '../../src/lib/agent-cancel.ts'
import { resolveConversationTarget } from '../../src/lib/conversation-target.ts'
import type { PreparedAgentTurn, TurnRequest } from '../../src/lib/turn-preparation.ts'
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
  agentId = newAgent()
})
afterEach(() => {
  _resetAgentTurnsForTest()
  spawnWorkerTurn.mockReset()
  env.cleanup()
})

function newAgent(): string {
  return spawnAgent(env.db, env.paths, { profileId: 'test', teamId: env.teamId }).id
}

const event = (event: SessionEvent): ChatFrame => ({ kind: 'event', event })
/** The turn's own message, saved in its conversation. */
const saved = event({ type: 'user_message', text: 'do it' })
const call = (id: string, command: string) =>
  event({ type: 'tool_call', id, name: 'bash', arguments: JSON.stringify({ command }) })
const result = (id: string) => event({ type: 'tool_result', id, name: 'bash', result: 'ok' })
const digest = (command: string) => stepDigest('bash', JSON.stringify({ command }))
const done = (also: { stopped?: true } = {}): ChatFrame => ({
  kind: 'done',
  messages: [
    { role: 'user', content: 'do it', at: 1 },
    { role: 'assistant', content: 'Done.', at: 2 },
  ],
  ...also,
})

type Origin =
  | { origin: 'http'; bashApprovalMode: 'interactive' | 'auto_deny' }
  | { origin: 'inbox' | 'wake'; claim: { controller: AbortController } }
  | {
      origin: 'helper'
      helper: { controller: AbortController; parentConversationId: string }
    }

const chat: Origin = { origin: 'http', bashApprovalMode: 'interactive' }

/**
 * A turn over `frames`. `at` is asked after each frame the turn gave, with how many it has given
 * so far: what is written down then is what a stop at that moment would leave.
 */
async function run(
  frames: ChatFrame[],
  at: (given: number, turn: PreparedAgentTurn) => void = () => {},
  request: Partial<TurnRequest> & { id?: string } = chat,
): Promise<string> {
  spawnWorkerTurn.mockImplementation(async function* () {
    for (const frame of frames) yield frame
  })
  const { prepareAgentTurn, runAgentTurn } = await import('../../src/lib/agent-turn.ts')
  const { id, ...rest } = request
  const turn = await prepareAgentTurn({
    attemptId: id ?? `turn-${Math.random()}`,
    agentId,
    message: 'do it',
    attachments: [],
    ...rest,
  } as TurnRequest)
  let given = 0
  for await (const _frame of runAgentTurn(turn)) at(++given, turn)
  return turn.request.attemptId
}

const written = () => runningTurns.list(env.db)

test('a turn is written down once its own message is saved, and no longer when it has ended', async () => {
  const seen: number[] = []
  const id = await run(
    [
      // Told before the message was saved: nothing of the turn is in its conversation yet.
      event({ type: 'told', id: 'told-1', message: { role: 'user', content: 'Also in blue.' } }),
      saved,
      event({ type: 'assistant_delta', delta: 'Done.' }),
      done(),
    ],
    (given, turn) => {
      seen.push(written().length)
      if (given === 2)
        expect(written()).toEqual([
          {
            id: turn.request.attemptId,
            agentId,
            conversationId: turn.conversation.id,
            kept: { origin: 'http', approvals: 'interactive' },
            resumed: false,
            progressed: false,
            steps: [],
            cutAt: [],
            startedAt: expect.any(Number),
          },
        ])
    },
  )
  expect(seen).toEqual([0, 1, 1, 1])
  expect(runningTurns.get(env.db, id)).toBeNull()
})

test('what the owner told the turn is not the message it is written down by', async () => {
  // Read by the Agent and saved: a message of the conversation, and not the turn's own.
  const told = event({ type: 'user_message', text: 'Also in blue.', told: 'told-1' })
  const seen: number[] = []
  await run([told, saved, done()], () => seen.push(written().length))
  expect(seen).toEqual([0, 1, 1])
})

test('the calls a turn is at are written down while they run', async () => {
  const seen: string[][] = []
  await run(
    [
      saved,
      call('call-1', 'make test'),
      call('call-2', 'make lint'),
      result('call-1'),
      event({ type: 'tool_error', id: 'call-2', name: 'bash', error: 'exit 1' }),
      call('call-3', 'make release'),
      result('call-3'),
      done(),
    ],
    () => seen.push(written()[0]?.steps ?? []),
  )
  expect(seen).toEqual([
    [],
    [digest('make test')],
    [digest('make test'), digest('make lint')],
    [digest('make lint')],
    [],
    [digest('make release')],
    [],
    [],
  ])
})

test('a turn the daemon’s stop cuts short stays written down, at the call it was cut at', async () => {
  const id = await run(
    [
      saved,
      call('call-1', 'systemctl --user restart bazilion'),
      // What a stopped call answers is not its end: it is the step the turn was cut at.
      event({ type: 'tool_error', id: 'call-1', name: 'bash', error: 'aborted' }),
      done({ stopped: true }),
    ],
    (given) => {
      if (given === 2) void stopAgentTurns()
    },
  )
  expect(runningTurns.get(env.db, id)).toMatchObject({
    resumed: false,
    steps: [digest('systemctl --user restart bazilion')],
    cutAt: [],
  })
})

test('a turn cut before its message was saved left nothing to go on with, and is not written down', async () => {
  let cut: PreparedAgentTurn | undefined
  await run(
    [
      event({ type: 'told', id: 'told-1', message: { role: 'user', content: 'Also in blue.' } }),
      done({ stopped: true }),
    ],
    (given, turn) => {
      cut = turn
      if (given === 1) void stopAgentTurns()
    },
  )
  expect(written()).toEqual([])
  // Cut all the same, for whoever started it: what it was for is not settled as stopped by the
  // owner, and the next start fails it as interrupted work.
  expect(cut?.halted).toBe('cut')
})

test('a turn the owner stops is no longer written down, whatever it was at', async () => {
  let stopped: PreparedAgentTurn | undefined
  const id = await run(
    [saved, call('call-1', 'make release'), done({ stopped: true })],
    (given, turn) => {
      stopped = turn
      if (given === 2) turn.controller.abort()
    },
  )
  expect(runningTurns.get(env.db, id)).toBeNull()
  expect(stopped?.halted).toBe('stopped')
})

test('a turn that said its last word before the stop reached it ended: nothing is left to go on with', async () => {
  let ended: PreparedAgentTurn | undefined
  const id = await run([saved, done()], (given, turn) => {
    ended = turn
    // The daemon stops as the worker is on its way out.
    if (given === 2) void stopAgentTurns()
  })
  expect(runningTurns.get(env.db, id)).toBeNull()
  expect(ended?.halted).toBeNull()
})

test('a turn that goes on with a cut one says so at once, and that it made a step when a call of its own ends', async () => {
  const conversationId = resolveConversationTarget(env.db, env.paths, agentId).id
  const kept = { origin: 'http', approvals: 'interactive' } as const
  // As a start found it: cut at a call, which is remembered.
  runningTurns.start(env.db, { id: 'turn-1', agentId, conversationId, kept, resumed: false })
  runningTurns.stepStarts(env.db, 'turn-1', digest('make release'))
  const cut = runningTurns.get(env.db, 'turn-1')
  if (!cut) throw new Error('the turn is written down')
  runningTurns.cut(env.db, cut, true)

  const seen: Array<Pick<runningTurns.RunningTurn, 'resumed' | 'progressed' | 'steps'>> = []
  const controller = new AbortController()
  registerAgent(agentId, controller)
  try {
    await run(
      [
        // It has no message of its own: it is told Bazilion's word about the cut.
        event({ type: 'assistant_delta', delta: 'Going on.' }),
        call('call-1', 'make test'),
        result('call-1'),
        call('call-2', 'make lint'),
        done({ stopped: true }),
      ],
      (given) => {
        const now = runningTurns.get(env.db, 'turn-1')
        if (!now) throw new Error('the turn is written down')
        seen.push({ resumed: now.resumed, progressed: now.progressed, steps: now.steps })
        if (given === 4) void stopAgentTurns()
      },
      { ...chat, id: 'turn-1', conversationId, resumes: { controller } },
    )
  } finally {
    unregisterAgent(agentId)
  }
  expect(seen).toEqual([
    { resumed: true, progressed: false, steps: [] },
    { resumed: true, progressed: false, steps: [digest('make test')] },
    { resumed: true, progressed: true, steps: [] },
    { resumed: true, progressed: true, steps: [digest('make lint')] },
    { resumed: true, progressed: true, steps: [digest('make lint')] },
  ])
  // Cut again, it is left as it is, with what it was cut at before.
  expect(runningTurns.get(env.db, 'turn-1')).toMatchObject({
    resumed: true,
    progressed: true,
    steps: [digest('make lint')],
    cutAt: [digest('make release')],
  })
})

test('a helper’s run and a turn on a teammate’s message are not written down: nothing goes on with them', async () => {
  const conversationId = resolveConversationTarget(env.db, env.paths, agentId).id
  const seen: number[] = []
  const count = () => seen.push(written().length)
  await run([saved, call('call-1', 'make test'), done()], count, {
    origin: 'inbox',
    claim: { controller: new AbortController() },
  })
  await run([saved, call('call-1', 'make test'), done()], count, {
    origin: 'helper',
    helper: { controller: new AbortController(), parentConversationId: conversationId },
  })
  expect(seen).toEqual([0, 0, 0, 0, 0, 0])
  // What the Agent goes on with by itself is: a job that ended, a result that came.
  await run([saved, done()], count, {
    origin: 'wake',
    claim: { controller: new AbortController() },
  })
  expect(seen.slice(6)).toEqual([1, 1])
  expect(written()).toEqual([])
})

test('an id that another Agent’s turn is written down under is left to that turn', async () => {
  const other = newAgent()
  const theirs = {
    id: 'turn-shared',
    agentId: other,
    conversationId: resolveConversationTarget(env.db, env.paths, other).id,
    kept: { origin: 'telegram', followUp: 'item-1' } as const,
    resumed: false,
  }
  expect(runningTurns.start(env.db, theirs)).toBe(true)
  runningTurns.stepStarts(env.db, 'turn-shared', digest('make release'))

  await run([saved, call('call-1', 'make test'), result('call-1'), done()], () => {}, {
    ...chat,
    id: 'turn-shared',
  })
  // Neither changed while this one ran nor removed when it ended.
  expect(written()).toMatchObject([
    { ...theirs, steps: [digest('make release')], progressed: false },
  ])
})
