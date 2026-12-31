// The turns written down while they run (BAZ-162) and what Agents asked the owner and still wait
// for (BAZ-161), as the home keeps them; and what a start makes of the turns it finds there.

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { keepCutTurns, stepDigest } from '../../src/core/cut-turns.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import type { KeptTurn } from '../../src/core/repos/runningTurns.ts'
import * as runningTurns from '../../src/core/repos/runningTurns.ts'
import * as triggerDispatchRepo from '../../src/core/repos/triggerDispatches.ts'
import * as triggerRepo from '../../src/core/repos/triggers.ts'
import * as queue from '../../src/core/repos/user-queue.ts'
import * as waitingAsks from '../../src/core/repos/waitingAsks.ts'
import { resolveConversationTarget } from '../../src/lib/conversation-target.ts'
import { makeTestEnv, type TestEnv } from './helpers.ts'

let env: TestEnv
let agentId: string
let conversationId: string

beforeEach(() => {
  env = makeTestEnv()
  createProfile(env.db, env.paths, { id: 'worker', defaultModel: 'lmstudio:test' })
  agentId = newAgent()
  conversationId = resolveConversationTarget(env.db, env.paths, agentId).id
})
afterEach(() => {
  vi.restoreAllMocks()
  env.cleanup()
})

function newAgent(): string {
  return spawnAgent(env.db, env.paths, { profileId: 'worker', teamId: env.teamId }).id
}

const CHAT: KeptTurn = { origin: 'http', approvals: 'interactive' }

/** Write a turn down as one that starts, or that goes on with a cut one. */
function writeDown(id: string, kept: KeptTurn = CHAT, also: { resumed?: boolean } = {}): void {
  runningTurns.start(env.db, {
    id,
    agentId,
    conversationId,
    kept,
    resumed: also.resumed ?? false,
  })
}

/** A follow-up of `agent` that runs: claimed, as its turn found it. */
function runningFollowUp(agent = agentId): string {
  const item = queue.add(env.db, {
    agentId: agent,
    conversationId: resolveConversationTarget(env.db, env.paths, agent).id,
    message: 'Carry on with the report.',
    attachments: [],
  })
  expect(queue.claim(env.db, agent)?.item.id).toBe(item.id)
  return item.id
}

/** A run of a schedule that has started. */
function runningDispatch(): string {
  const trigger = triggerRepo.insert(env.db, {
    agentId,
    kind: 'interval',
    intervalSec: 60,
    message: 'Check the inbox.',
  })
  const dispatch = triggerDispatchRepo.materialize(env.db, {
    conversationId,
    triggerId: trigger.id,
    agentId,
    scheduledAt: 1_000,
  })
  expect(triggerDispatchRepo.start(env.db, dispatch.id)).toBe(true)
  return dispatch.id
}

test('a turn is written down when it starts and found until it ends, the oldest first', () => {
  expect(runningTurns.list(env.db)).toEqual([])
  expect(runningTurns.get(env.db, 'turn-1')).toBeNull()

  // By when each started, not by the order they were written in.
  const clock = vi.spyOn(Date, 'now')
  clock.mockReturnValue(2_000)
  writeDown('turn-late', { origin: 'trigger', dispatch: 'run-1', forOwner: true })
  clock.mockReturnValue(1_000)
  writeDown('turn-early', { origin: 'telegram', followUp: 'item-1' })
  clock.mockRestore()

  expect(runningTurns.get(env.db, 'turn-late')).toEqual({
    id: 'turn-late',
    agentId,
    conversationId,
    kept: { origin: 'trigger', dispatch: 'run-1', forOwner: true },
    resumed: false,
    progressed: false,
    steps: [],
    cutAt: [],
    startedAt: 2_000,
  })
  expect(runningTurns.list(env.db).map((turn) => [turn.id, turn.startedAt])).toEqual([
    ['turn-early', 1_000],
    ['turn-late', 2_000],
  ])

  runningTurns.end(env.db, 'turn-early')
  expect(runningTurns.get(env.db, 'turn-early')).toBeNull()
  expect(runningTurns.list(env.db).map((turn) => turn.id)).toEqual(['turn-late'])
  // Ended twice, or never written down: nothing happens.
  runningTurns.end(env.db, 'turn-early')
  runningTurns.end(env.db, 'never-there')
  expect(runningTurns.list(env.db)).toHaveLength(1)
})

test('a turn that goes on with a cut one keeps its id and its start, with no step of its own yet', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000)
  writeDown('turn-1', { origin: 'http', approvals: 'interactive', followUp: 'item-1' })
  runningTurns.progressed(env.db, 'turn-1')
  expect(runningTurns.get(env.db, 'turn-1')).toMatchObject({ resumed: false, progressed: true })

  // The start after the stop: the same turn, written down again as one that goes on.
  clock.mockReturnValue(9_000)
  writeDown(
    'turn-1',
    { origin: 'http', approvals: 'auto_deny', followUp: 'item-1' },
    {
      resumed: true,
    },
  )
  clock.mockRestore()
  expect(runningTurns.list(env.db)).toEqual([
    {
      id: 'turn-1',
      agentId,
      conversationId,
      // What it is told to do now is what was written down last.
      kept: { origin: 'http', approvals: 'auto_deny', followUp: 'item-1' },
      resumed: true,
      // What the first one did is not a step of the one that goes on.
      progressed: false,
      steps: [],
      cutAt: [],
      startedAt: 1_000,
    },
  ])
})

test('an id that another Agent’s turn holds is left to that turn', () => {
  expect(
    runningTurns.start(env.db, {
      id: 'turn-1',
      agentId,
      conversationId,
      kept: CHAT,
      resumed: false,
    }),
  ).toBe(true)
  runningTurns.stepStarts(env.db, 'turn-1', 'step-a')
  const other = newAgent()
  const clash = {
    id: 'turn-1',
    agentId: other,
    conversationId: resolveConversationTarget(env.db, env.paths, other).id,
    kept: { origin: 'telegram', followUp: 'item-9' } as KeptTurn,
    resumed: true,
  }
  // Not written down: the row is the first turn's, and stays as it was.
  expect(runningTurns.start(env.db, clash)).toBe(false)
  expect(runningTurns.get(env.db, 'turn-1')).toMatchObject({
    agentId,
    kept: CHAT,
    resumed: false,
    steps: ['step-a'],
  })
  // Nor in another conversation of the same Agent.
  expect(runningTurns.start(env.db, { ...clash, agentId })).toBe(false)
})

test('the calls a turn is at are written down while they run, and what it was cut at stays', () => {
  writeDown('turn-1')
  runningTurns.stepStarts(env.db, 'turn-1', 'step-a')
  runningTurns.stepStarts(env.db, 'turn-1', 'step-b')
  // The same call made twice side by side is two steps.
  runningTurns.stepStarts(env.db, 'turn-1', 'step-a')
  expect(runningTurns.get(env.db, 'turn-1')?.steps).toEqual(['step-a', 'step-b', 'step-a'])
  runningTurns.stepEnds(env.db, 'turn-1', 'step-a')
  expect(runningTurns.get(env.db, 'turn-1')?.steps).toEqual(['step-b', 'step-a'])
  // Of a step that does not run, or of a turn that is not there: nothing.
  runningTurns.stepEnds(env.db, 'turn-1', 'step-z')
  runningTurns.stepStarts(env.db, 'never-there', 'step-a')
  runningTurns.stepEnds(env.db, 'never-there', 'step-a')
  expect(runningTurns.list(env.db).map((turn) => turn.steps)).toEqual([['step-b', 'step-a']])

  // A start goes on with it: nothing runs any more, and what ran is remembered, each once.
  const cut = runningTurns.get(env.db, 'turn-1')
  if (!cut) throw new Error('the turn is written down')
  runningTurns.cut(env.db, { ...cut, cutAt: ['step-a'] }, true)
  expect(runningTurns.get(env.db, 'turn-1')).toMatchObject({
    steps: [],
    cutAt: ['step-a', 'step-b'],
  })
  // The turn that goes on starts with no step, and keeps what it was cut at.
  writeDown('turn-1', CHAT, { resumed: true })
  runningTurns.stepStarts(env.db, 'turn-1', 'step-c')
  expect(runningTurns.get(env.db, 'turn-1')).toMatchObject({
    resumed: true,
    steps: ['step-c'],
    cutAt: ['step-a', 'step-b'],
  })
  // Cut while it only waited to be allowed: that call had not run, and is not remembered.
  const waiting = runningTurns.get(env.db, 'turn-1')
  if (!waiting) throw new Error('the turn is written down')
  runningTurns.cut(env.db, waiting, false)
  expect(runningTurns.get(env.db, 'turn-1')).toMatchObject({
    steps: [],
    cutAt: ['step-a', 'step-b'],
  })
})

test('the same call has the same digest however its arguments are written, and no other has it', () => {
  const command = stepDigest('bash', '{"command":"make release","timeout":600}')
  expect(command).toMatch(/^[0-9a-f]{64}$/)
  expect(stepDigest('bash', '{ "timeout": 600, "command": "make release" }')).toBe(command)
  expect(stepDigest('bash', '{"command":"make test","timeout":600}')).not.toBe(command)
  expect(stepDigest('run', '{"command":"make release","timeout":600}')).not.toBe(command)
  // Nested, the keys are put in order too; a list keeps its own.
  expect(stepDigest('edit', '{"edits":[{"b":1,"a":2}]}')).toBe(
    stepDigest('edit', '{"edits":[{"a":2,"b":1}]}'),
  )
  expect(stepDigest('edit', '{"edits":[1,2]}')).not.toBe(stepDigest('edit', '{"edits":[2,1]}'))
  // Arguments that are no JSON count as they are written.
  expect(stepDigest('bash', 'make release')).toBe(stepDigest('bash', 'make release'))
  expect(stepDigest('bash', 'make release')).not.toBe(stepDigest('bash', 'make  release'))
})

test('a step is written down once, and only of a turn that is there', () => {
  writeDown('turn-1', CHAT, { resumed: true })
  expect(runningTurns.get(env.db, 'turn-1')?.progressed).toBe(false)
  runningTurns.progressed(env.db, 'turn-1')
  runningTurns.progressed(env.db, 'turn-1')
  expect(runningTurns.get(env.db, 'turn-1')).toMatchObject({ resumed: true, progressed: true })

  runningTurns.progressed(env.db, 'never-there')
  expect(runningTurns.get(env.db, 'never-there')).toBeNull()
  expect(runningTurns.list(env.db)).toHaveLength(1)
})

test('a turn whose record cannot be read is removed, and the others are still listed', () => {
  writeDown('turn-1')
  env.db.raw.run(
    `INSERT INTO running_turns (id, agent_id, conversation_id, request_json, started_at)
     VALUES ('turn-torn', ?, ?, '{"origin":', 5)`,
    [agentId, conversationId],
  )
  expect(runningTurns.get(env.db, 'turn-torn')).toBeNull()
  expect(runningTurns.list(env.db).map((turn) => turn.id)).toEqual(['turn-1'])
  const left = env.db.raw.query<{ id: string }, []>('SELECT id FROM running_turns').all()
  expect(left).toEqual([{ id: 'turn-1' }])
})

test('the turns written down and what was asked go with their Agent', () => {
  const other = newAgent()
  writeDown('turn-1')
  runningTurns.start(env.db, {
    id: 'turn-2',
    agentId: other,
    conversationId: resolveConversationTarget(env.db, env.paths, other).id,
    kept: CHAT,
    resumed: false,
  })
  waitingAsks.save(env.db, 'approval', { id: 'ask-1', agentId, createdAt: 1 })
  waitingAsks.save(env.db, 'question', { id: 'ask-2', agentId, createdAt: 2 })
  waitingAsks.save(env.db, 'question', { id: 'ask-3', agentId: other, createdAt: 3 })

  agentRepo.remove(env.db, agentId)

  expect(runningTurns.list(env.db).map((turn) => turn.id)).toEqual(['turn-2'])
  expect(waitingAsks.list(env.db, 'approval')).toEqual([])
  expect(waitingAsks.list(env.db, 'question')).toEqual([
    { id: 'ask-3', agentId: other, createdAt: 3 },
  ])
})

test('what waits is kept once: kept again, it is the same ask as it is now', () => {
  const card = {
    id: 'card-1',
    agentId,
    createdAt: 1_000,
    question: { questions: [{ prompt: 'Which one?' }, { prompt: 'And when?' }] },
  }
  waitingAsks.save(env.db, 'question', card)
  // Answered question by question: what is answered so far is kept with the card.
  const partly = { ...card, answered: [{ kind: 'choice', index: 1 }, null] }
  waitingAsks.save(env.db, 'question', partly)

  expect(waitingAsks.list(env.db, 'question')).toEqual([partly])
  const rows = env.db.raw
    .query<{ kind: string; agent_id: string; created_at: number }, []>(
      'SELECT kind, agent_id, created_at FROM waiting_asks',
    )
    .all()
  expect(rows).toEqual([{ kind: 'question', agent_id: agentId, created_at: 1_000 }])
})

test('asks are listed by kind, in the order they were asked', () => {
  // Kept in another order than they were asked in.
  waitingAsks.save(env.db, 'approval', { id: 'approval-late', agentId, createdAt: 3_000 })
  waitingAsks.save(env.db, 'question', { id: 'card', agentId, createdAt: 2_000 })
  waitingAsks.save(env.db, 'approval', { id: 'approval-early', agentId, createdAt: 1_000 })
  // Asked in the same millisecond: as they were kept.
  waitingAsks.save(env.db, 'approval', { id: 'approval-b', agentId, createdAt: 3_000 })
  waitingAsks.save(env.db, 'approval', { id: 'approval-a', agentId, createdAt: 3_000 })

  const ids = (kind: waitingAsks.AskKind) =>
    waitingAsks.list<{ id: string }>(env.db, kind).map((ask) => ask.id)
  expect(ids('approval')).toEqual(['approval-early', 'approval-late', 'approval-b', 'approval-a'])
  expect(ids('question')).toEqual(['card'])
})

test('an answered ask is removed, and one that cannot be read goes when it is listed', () => {
  waitingAsks.save(env.db, 'approval', { id: 'ask-1', agentId, createdAt: 1 })
  waitingAsks.save(env.db, 'approval', { id: 'ask-2', agentId, createdAt: 2 })
  env.db.raw.run(
    `INSERT INTO waiting_asks (id, kind, agent_id, ask_json, created_at)
     VALUES ('ask-torn', 'approval', ?, '{"id":', 0)`,
    [agentId],
  )

  waitingAsks.remove(env.db, 'ask-1')
  waitingAsks.remove(env.db, 'never-there')
  expect(waitingAsks.list(env.db, 'approval')).toEqual([{ id: 'ask-2', agentId, createdAt: 2 }])
  const left = env.db.raw.query<{ id: string }, []>('SELECT id FROM waiting_asks').all()
  expect(left).toEqual([{ id: 'ask-2' }])
})

test('a start goes on with the turns it finds, and names the follow-ups and schedule runs that end with them', () => {
  expect(keepCutTurns(env.db)).toEqual({ followUps: [], dispatches: [] })

  // A chat the owner read as it ran: no follow-up and no run ends with it.
  writeDown('chat')
  writeDown('follow-up', { origin: 'http', approvals: 'interactive', followUp: 'item-web' })
  writeDown('telegram', { origin: 'telegram', followUp: 'item-telegram' })
  writeDown('schedule', { origin: 'trigger', dispatch: 'run-1', forOwner: false })
  writeDown('wake', { origin: 'wake', forOwner: true })

  expect(keepCutTurns(env.db)).toEqual({
    followUps: ['item-web', 'item-telegram'],
    dispatches: ['run-1'],
  })
  // All of them are still written down: the start goes on with each.
  expect(runningTurns.list(env.db).map((turn) => turn.id)).toEqual([
    'chat',
    'follow-up',
    'telegram',
    'schedule',
    'wake',
  ])
})

test('a turn that went on and was cut again before a step of its own is given up; one that made a step goes on again', () => {
  writeDown('stuck', { origin: 'telegram', followUp: 'item-stuck' }, { resumed: true })
  writeDown(
    'stuck-run',
    { origin: 'trigger', dispatch: 'run-stuck', forOwner: true },
    {
      resumed: true,
    },
  )
  writeDown(
    'moving',
    { origin: 'http', approvals: 'interactive', followUp: 'item-moving' },
    {
      resumed: true,
    },
  )
  runningTurns.progressed(env.db, 'moving')
  // Cut for the first time, a step or none: it goes on.
  writeDown('first-cut', { origin: 'trigger', dispatch: 'run-first', forOwner: true })

  expect(keepCutTurns(env.db)).toEqual({
    followUps: ['item-moving'],
    dispatches: ['run-first'],
  })
  expect(runningTurns.list(env.db).map((turn) => turn.id)).toEqual(['moving', 'first-cut'])
  // Asked again, the answer is the same: nothing more is given up.
  expect(keepCutTurns(env.db)).toEqual({
    followUps: ['item-moving'],
    dispatches: ['run-first'],
  })
})

test('a turn cut at the step it was cut at before is given up, whatever it did in between', () => {
  const fatal = stepDigest('bash', '{"command":"systemctl --user restart bazilion"}')
  const harmless = stepDigest('read', '{"path":"notes.md"}')
  // Cut for the first time while that command ran: it goes on, and the command is remembered.
  writeDown('loops', { origin: 'telegram', followUp: 'item-loops' })
  runningTurns.stepStarts(env.db, 'loops', fatal)
  writeDown('moves', { origin: 'http', approvals: 'interactive', followUp: 'item-moves' })
  runningTurns.stepStarts(env.db, 'moves', fatal)
  expect(keepCutTurns(env.db).followUps).toEqual(['item-loops', 'item-moves'])
  expect(runningTurns.get(env.db, 'loops')).toMatchObject({ steps: [], cutAt: [fatal] })

  // Both go on. One reads a file, which counts as a step of its own, then runs the command
  // again; the other goes on to something else.
  for (const id of ['loops', 'moves']) {
    const kept = runningTurns.get(env.db, id)?.kept
    if (!kept) throw new Error('the turn is written down')
    writeDown(id, kept, { resumed: true })
    runningTurns.stepStarts(env.db, id, harmless)
    runningTurns.stepEnds(env.db, id, harmless)
    runningTurns.progressed(env.db, id)
  }
  runningTurns.stepStarts(env.db, 'loops', fatal)
  runningTurns.stepStarts(env.db, 'moves', stepDigest('bash', '{"command":"make test"}'))

  // Cut again: the one at the same command is what stops Bazilion, as far as anyone can tell.
  expect(keepCutTurns(env.db).followUps).toEqual(['item-moves'])
  expect(runningTurns.list(env.db).map((turn) => turn.id)).toEqual(['moves'])
  expect(runningTurns.get(env.db, 'moves')?.cutAt).toHaveLength(2)
})

test('a call that waited to be allowed when its turn was cut is not held against the turn', () => {
  const command = stepDigest('bash', '{"command":"rm -rf build"}')
  writeDown('asks', { origin: 'http', approvals: 'interactive', followUp: 'item-asks' })
  runningTurns.stepStarts(env.db, 'asks', command)
  const allowing = { id: 'approval-1', agentId, turnId: 'asks', createdAt: 1_000 }
  waitingAsks.save(env.db, 'approval', allowing)
  // Stopped and started any number of times while the owner has not answered: it is kept, and
  // nothing is remembered of a call that never ran.
  for (let start = 0; start < 3; start++) {
    expect(keepCutTurns(env.db).followUps).toEqual(['item-asks'])
    expect(runningTurns.get(env.db, 'asks')).toMatchObject({ steps: [], cutAt: [] })
    runningTurns.stepStarts(env.db, 'asks', command)
  }
})

test('a turn that went on and waits for the owner is kept at the next start too, with what it asked', () => {
  const again = { resumed: true }
  writeDown('asks', { origin: 'http', approvals: 'interactive', followUp: 'item-asks' }, again)
  writeDown('asks-card', { origin: 'telegram', followUp: 'item-card' }, again)
  writeDown('asks-nothing', { origin: 'telegram', followUp: 'item-nothing' }, again)
  writeDown('asks-to-do', { origin: 'telegram', followUp: 'item-to-do' }, again)
  const command = { id: 'approval-1', agentId, turnId: 'asks', createdAt: 1_000 }
  const card = {
    id: 'card-1',
    agentId,
    turnId: 'asks-card',
    question: { questions: [{ prompt: 'Which colour?', choices: [{ label: 'Red' }] }] },
    createdAt: 2_000,
  }
  // Something to do holds no turn: the one that asked it works on, and is given up as any other.
  const toDo = {
    id: 'action-1',
    agentId,
    turnId: 'asks-to-do',
    question: { action: { reason: 'Sign in', instructions: 'Open the page.' } },
    createdAt: 3_000,
  }
  waitingAsks.save(env.db, 'approval', command)
  waitingAsks.save(env.db, 'question', card)
  waitingAsks.save(env.db, 'question', toDo)

  // It does nothing until the owner answers, so no stop is its doing: it is kept, cut or not.
  for (let start = 0; start < 2; start++) {
    expect(keepCutTurns(env.db)).toEqual({ followUps: ['item-asks', 'item-card'], dispatches: [] })
    expect(runningTurns.list(env.db).map((turn) => turn.id)).toEqual(['asks', 'asks-card'])
  }
  expect(waitingAsks.list(env.db, 'approval')).toHaveLength(1)
  expect(waitingAsks.list(env.db, 'question')).toHaveLength(2)
})

test('at a start, the work of a turn that goes on stays open; any other that ran is failed, and its queue paused', () => {
  // This Agent's follow-up and schedule run were cut for the first time.
  const goesOn = runningFollowUp()
  writeDown('turn-1', { origin: 'http', approvals: 'interactive', followUp: goesOn })
  const run = runningDispatch()
  writeDown('turn-2', { origin: 'trigger', dispatch: run, forOwner: true })
  // Another's went on once already, and was cut before a step of its own.
  const other = newAgent()
  const givenUp = runningFollowUp(other)
  runningTurns.start(env.db, {
    id: 'turn-3',
    agentId: other,
    conversationId: resolveConversationTarget(env.db, env.paths, other).id,
    kept: { origin: 'http', approvals: 'interactive', followUp: givenUp },
    resumed: true,
  })
  // A third one's ran with a daemon that wrote no turn down (before 0.104.0).
  const old = newAgent()
  const unknown = runningFollowUp(old)

  // What a start does, in its order (lib/ctx.ts).
  const goingOn = keepCutTurns(env.db)
  triggerDispatchRepo.failInterrupted(env.db, goingOn.dispatches)
  expect(queue.recoverInterrupted(env.db, goingOn.followUps)).toBe(2)

  expect(queue.get(env.db, agentId, goesOn)).toMatchObject({ status: 'running', diagnostic: null })
  expect(queue.isPaused(env.db, agentId)).toBe(false)
  expect(triggerDispatchRepo.get(env.db, run)).toMatchObject({ status: 'running', error: null })
  for (const [agent, item] of [
    [other, givenUp],
    [old, unknown],
  ] as const) {
    expect(queue.get(env.db, agent, item)).toMatchObject({
      status: 'failed',
      diagnostic: queue.INTERRUPTED_BY_RESTART,
    })
    expect(queue.isPaused(env.db, agent)).toBe(true)
  }
})
