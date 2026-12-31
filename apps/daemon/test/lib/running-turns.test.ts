// The turns that run, as the daemon keeps them for what reaches one meanwhile: readers that join
// it (BAZ-160) and messages told to it (BAZ-159). The worker here is a stand-in that answers as
// the test says, for what the real one cannot be timed to do: `apps/cli/test/running-turn.test.ts`
// runs a turn with the real daemon and the real worker.

import type { ChatFrame, ProviderMessage, SessionEvent, TurnFrame } from '@bazilion/api-types'
import { afterEach, expect, test, vi } from 'vitest'
import {
  _resetRunningTurnsForTest,
  joinTurn,
  runningTurn,
  type ToldInput,
  tellTurn,
  toldWaiting,
  turnStarts,
} from '../../src/lib/running-turns.ts'
import type { AskWorker, WorkerAsks } from '../../src/runtime/worker/ipc-protocol.ts'
import type { SnapshotFrame } from '../../src/runtime/worker/runtime.ts'

afterEach(() => _resetRunningTurnsForTest())

const TURN = { id: 'turn-1', conversationId: 'conversation-1' }
const first: ProviderMessage = { role: 'user', content: 'Do the two steps.', at: 1_000 }
const second: ProviderMessage = { role: 'assistant', content: 'The first is done.', at: 2_000 }
const third: ProviderMessage = { role: 'assistant', content: 'Both are done.', at: 3_000 }

const event = (said: SessionEvent): ChatFrame => ({ kind: 'event', event: said })
const said = (message: string): ToldInput => ({ message, attachments: [] })
/** Makes of a message told to the turn what its worker is handed, as the turn's own was made. */
const prepare = vi.fn(async (input: ToldInput) => ({ text: `[Sent now]\n${input.message}` }))
afterEach(() => prepare.mockClear())

/**
 * A worker that keeps what it is asked. A message told to it is taken, refused, asked of a worker
 * that is gone, or `held` until the test answers for it.
 */
function worker(tells: 'taken' | 'refused' | 'gone' | 'held' = 'taken') {
  const snapshots: Array<WorkerAsks['snapshot']['args']> = []
  const told: Array<WorkerAsks['tell']['args']> = []
  const held = Promise.withResolvers<{ taken: boolean }>()
  const ask = (async (method: string, args: unknown) => {
    if (method === 'snapshot') {
      snapshots.push(args as WorkerAsks['snapshot']['args'])
      return null
    }
    told.push(args as WorkerAsks['tell']['args'])
    if (tells === 'gone') throw new Error('the worker is gone')
    return tells === 'held' ? held.promise : { taken: tells === 'taken' }
  }) as AskWorker
  return { ask, snapshots, told, answer: held.resolve }
}

/** The turn so far, as the worker answers a reader's asking among its frames. */
function snapshot(id: string, also: Partial<SnapshotFrame> = {}): SnapshotFrame {
  return { kind: 'snapshot', id, messages: [], shown: null, live: [], ...also }
}

type Reader = AsyncGenerator<TurnFrame, void, void>

function join(agentId: string, options: Parameters<typeof joinTurn>[1] = { shown: null }): Reader {
  const reader = joinTurn(agentId, options)
  if (!reader) throw new Error(`no turn of ${agentId} to join`)
  return reader
}

/** A reader's next frame, or null once its stream has ended. One that never comes fails here. */
async function next(reader: Reader): Promise<TurnFrame | null> {
  let late: NodeJS.Timeout | undefined
  const none = new Promise<never>((_, reject) => {
    late = setTimeout(() => reject(new Error('the reader was sent nothing more')), 5_000)
  })
  try {
    const { value, done } = await Promise.race([reader.next(), none])
    return done ? null : value
  } finally {
    clearTimeout(late)
  }
}

/** Long enough for whatever was started to have gone as far as it goes by itself. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

/** Waited for: what the turn does by itself, on a computer that may be busy. */
const soon = (check: () => void) => vi.waitFor(check, { timeout: 10_000 })

test('a reader that joins is given the turn so far, then each frame that follows, and the last one cut to what it does not hold', async () => {
  const turn = turnStarts('agent-1', TURN, prepare)
  const { ask, snapshots } = worker()
  turn.worker(ask)

  const reader = join('agent-1', { conversationId: 'conversation-1', shown: null })
  await soon(() => expect(snapshots).toHaveLength(1))
  // The worker is asked for the turn so far, after what the reader said it shows: nothing.
  expect(snapshots[0]).toEqual({ id: expect.any(String), known: null })
  const id = snapshots[0]?.id as string

  // What the turn says before the worker has answered is in that answer already.
  turn.see(event({ type: 'assistant_delta', delta: 'The first' }))
  const live: SessionEvent[] = [{ type: 'assistant_delta', delta: 'The first' }]
  turn.joined(snapshot(id, { messages: [first], shown: { count: 1, at: 1_000 }, live }))
  turn.see(event({ type: 'assistant_delta', delta: ' is done.' }))
  // Answered a second time, it is given once.
  turn.joined(snapshot(id, { messages: [first, second] }))
  // An answer for a reader nobody knows goes nowhere.
  turn.joined(snapshot('nobody', { messages: [first] }))

  expect(await next(reader)).toEqual({
    kind: 'joined',
    turn: { ...TURN, startedAt: expect.any(Number) },
    messages: [first],
    live,
  })
  expect(runningTurn('agent-1')).toEqual({ ...TURN, startedAt: expect.any(Number) })
  expect(await next(reader)).toEqual(event({ type: 'assistant_delta', delta: ' is done.' }))

  // The worker's last frame is the conversation whole: the reader holds its first message.
  turn.see({ kind: 'done', messages: [first, second, third] })
  expect(await next(reader)).toEqual({ kind: 'done', messages: [second, third], from: 1 })
  expect(await next(reader)).toBeNull()
})

test('a reader that joins a turn that waits for its owner is given what it waits for, as it is at that moment', async () => {
  // What the turn asked its owner, which its worker never saw: the daemon holds it.
  const approval = {
    type: 'command_approval',
    approval: {
      id: 'approval-1',
      turnId: 'turn-1',
      toolCallId: 'call-1',
      agentId: 'agent-1',
      teamId: 'team-1',
      command: 'git push origin main',
      risks: [],
      status: 'pending',
      createdAt: 1_500,
    },
  } satisfies SessionEvent
  const waiting: SessionEvent[] = []
  const turn = turnStarts('agent-1', TURN, prepare, () => [...waiting])
  const { ask, snapshots } = worker()
  turn.worker(ask)

  const early = join('agent-1')
  await soon(() => expect(snapshots).toHaveLength(1))
  // Asked after the reader came and before the worker answered for it: it is given it too.
  waiting.push(approval)
  const running: SessionEvent[] = [
    { type: 'tool_progress', id: 'call-1', name: 'bash', output: '' },
  ]
  turn.joined(snapshot(snapshots[0]?.id as string, { messages: [first], live: running }))
  // After what the worker says is on its way: the step that asks comes before its question.
  expect(await next(early)).toMatchObject({ kind: 'joined', live: [...running, approval] })

  // Answered since: a reader that joins now is not asked what nobody waits for any more.
  waiting.length = 0
  const late = join('agent-1')
  await soon(() => expect(snapshots).toHaveLength(2))
  turn.joined(snapshot(snapshots[1]?.id as string, { messages: [first] }))
  expect(await next(late)).toMatchObject({ kind: 'joined', live: [] })
})

test('the last frame reaches a reader that never got the turn so far, cut to what it said it shows', async () => {
  const turn = turnStarts('agent-1', TURN, prepare)
  // The worker never runs: nobody answers for the turn so far.
  const holding = join('agent-1', { shown: { count: 1, at: 1_000 } })
  const stale = join('agent-1', { shown: { count: 1, at: 999 } })
  const liveOnly = join('agent-1', { shown: 'saved' })

  turn.see({ kind: 'done', messages: [first, second] })

  expect(await next(holding)).toEqual({ kind: 'done', messages: [second], from: 1 })
  // What it shows is not the conversation's any more: the conversation.
  expect(await next(stale)).toEqual({ kind: 'done', messages: [first, second] })
  // It asked for what is on its way alone: none of what is saved is its to have.
  expect(await next(liveOnly)).toEqual({ kind: 'done', messages: [], from: 2 })
  for (const reader of [holding, stale, liveOnly]) expect(await next(reader)).toBeNull()
})

test('a turn that fails for good says so to its readers, and takes no more of them', async () => {
  const turn = turnStarts('agent-1', TURN, prepare)
  const reader = join('agent-1')

  turn.see({ kind: 'fatal', error: 'The worker ended.' })

  expect(await next(reader)).toEqual({ kind: 'fatal', error: 'The worker ended.' })
  expect(await next(reader)).toBeNull()
  expect(runningTurn('agent-1')).toBeNull()
  expect(joinTurn('agent-1', { shown: null })).toBeNull()
})

test('a reader that comes before the worker runs is asked for once it does; one that has left by then is not', async () => {
  const turn = turnStarts('agent-1', TURN, prepare)
  const early = join('agent-1', { shown: { count: 3, at: 3_000 } })
  const leaving = new AbortController()
  const left = join('agent-1', { shown: null, signal: leaving.signal })
  leaving.abort()

  const { ask, snapshots } = worker()
  turn.worker(ask)
  await settled()

  expect(snapshots).toEqual([{ id: expect.any(String), known: { count: 3, at: 3_000 } }])
  expect(await next(left)).toBeNull()
  turn.joined(snapshot(snapshots[0]?.id as string))
  expect(await next(early)).toMatchObject({ kind: 'joined', messages: [], live: [] })
})

test('a reader that leaves is sent no more, and the turn goes on for the others', async () => {
  const turn = turnStarts('agent-1', TURN, prepare)
  const { ask, snapshots } = worker()
  turn.worker(ask)
  const leaving = new AbortController()
  const leaves = join('agent-1', { shown: null, signal: leaving.signal })
  const stays = join('agent-1')
  await soon(() => expect(snapshots).toHaveLength(2))
  for (const asked of snapshots) turn.joined(snapshot(asked.id))
  expect(await next(leaves)).toMatchObject({ kind: 'joined' })
  expect(await next(stays)).toMatchObject({ kind: 'joined' })

  leaving.abort()
  turn.see(event({ type: 'assistant_delta', delta: 'Still working' }))
  turn.see({ kind: 'done', messages: [first] })

  expect(await next(leaves)).toBeNull()
  expect(await next(stays)).toEqual(event({ type: 'assistant_delta', delta: 'Still working' }))
  expect(await next(stays)).toEqual({ kind: 'done', messages: [first] })
  expect(await next(stays)).toBeNull()
})

test('only a turn of the conversation asked about is joined or told, and none once its last frame has passed', async () => {
  const turn = turnStarts('agent-1', TURN, prepare)
  const { ask, told } = worker()
  turn.worker(ask)

  expect(runningTurn('agent-1')).toEqual({ ...TURN, startedAt: expect.any(Number) })
  expect(runningTurn('agent-2')).toBeNull()
  expect(joinTurn('agent-1', { conversationId: 'conversation-2', shown: null })).toBeNull()
  expect(joinTurn('agent-2', { shown: null })).toBeNull()
  expect(await tellTurn('agent-1', 'conversation-2', said('Not for this one.'))).toBeNull()
  expect(await tellTurn('agent-2', undefined, said('Nobody works.'))).toBeNull()
  expect(told).toEqual([])
  expect(prepare).not.toHaveBeenCalled()

  // Whoever names no conversation means the turn that runs.
  expect(joinTurn('agent-1', { shown: null })).not.toBeNull()
  expect(await tellTurn('agent-1', undefined, said('For whichever runs.'))).toEqual({
    id: expect.any(String),
  })
  expect(toldWaiting('agent-1')).toBe(1)

  turn.see({ kind: 'done', messages: [] })
  // Its last frame has passed: it takes nothing more, though it has not ended yet.
  expect(runningTurn('agent-1')).toBeNull()
  expect(joinTurn('agent-1', { shown: null })).toBeNull()
  expect(await tellTurn('agent-1', 'conversation-1', said('Too late.'))).toBeNull()
  expect(toldWaiting('agent-1')).toBe(0)
  expect(told).toHaveLength(1)
  // What it was told before and never read is still its own to give back.
  expect(turn.ends()).toEqual([said('For whichever runs.')])
})

test("what is told waits for the worker, is handed to it as the turn's own message was made, and waits until the Agent has it", async () => {
  const pictured = vi.fn(async (input: ToldInput) => ({
    text: `[Sent now]\n${input.message}`,
    images: input.attachments.map(({ data, mimeType }) => ({ data, mimeType })),
  }))
  const turn = turnStarts('agent-1', TURN, pictured)
  const input: ToldInput = {
    message: 'Also mention blue.',
    attachments: [{ name: 'shade.png', mimeType: 'image/png', data: 'AAAA' }],
  }

  const telling = tellTurn('agent-1', 'conversation-1', input)
  await settled()
  // No worker yet: nothing is made of the message, and nobody is asked.
  expect(pictured).not.toHaveBeenCalled()
  expect(toldWaiting('agent-1')).toBe(0)

  const { ask, told } = worker()
  turn.worker(ask)
  const answer = await telling
  expect(answer).toEqual({ id: expect.any(String) })
  expect(pictured).toHaveBeenCalledExactlyOnceWith(input)
  expect(told).toEqual([
    {
      id: answer?.id,
      text: '[Sent now]\nAlso mention blue.',
      images: [{ data: 'AAAA', mimeType: 'image/png' }],
    },
  ])

  // It waits through whatever the step in progress still does.
  turn.see(event({ type: 'assistant_delta', delta: 'Working' }))
  turn.see(event({ type: 'tool_result', id: 'call-1', name: 'bash', result: 'step-one' }))
  // A message of the user's that is not this one changes nothing: the turn's own.
  turn.see(event({ type: 'user_message', text: 'Do the two steps.' }))
  expect(toldWaiting('agent-1')).toBe(1)
  // The Agent has it.
  turn.see(event({ type: 'user_message', text: 'Also mention blue.', told: answer?.id }))
  expect(toldWaiting('agent-1')).toBe(0)
  expect(turn.ends()).toEqual([])
})

test('what was told and never read is given back when the turn ends, once and as it was sent', async () => {
  const turn = turnStarts('agent-1', TURN, prepare)
  turn.worker(worker().ask)
  const withFile: ToldInput = {
    message: 'Use these figures.',
    attachments: [{ name: 'figures.csv', mimeType: 'text/csv', data: 'YSxiCjEsMgo=' }],
  }
  const read = await tellTurn('agent-1', 'conversation-1', said('Read in time.'))
  await tellTurn('agent-1', 'conversation-1', withFile)
  await tellTurn('agent-1', 'conversation-1', said('And say when.'))
  turn.see(event({ type: 'user_message', text: 'Read in time.', told: read?.id }))
  expect(toldWaiting('agent-1')).toBe(2)

  // The turn is stopped, or ends, before the Agent got to them: in the order they were told.
  expect(turn.ends()).toEqual([withFile, said('And say when.')])
  expect(toldWaiting('agent-1')).toBe(0)
  expect(runningTurn('agent-1')).toBeNull()
  expect(turn.ends()).toEqual([])
})

test("a message the worker refuses, or cannot be asked about, is its sender's to queue: the turn gives nothing back for it", async () => {
  const refusing = turnStarts('agent-1', TURN, prepare)
  const refuses = worker('refused')
  refusing.worker(refuses.ask)
  const gone = turnStarts('agent-2', { id: 'turn-2', conversationId: 'conversation-2' }, prepare)
  const away = worker('gone')
  gone.worker(away.ask)

  expect(await tellTurn('agent-1', 'conversation-1', said('The turn takes no more.'))).toBeNull()
  expect(await tellTurn('agent-2', 'conversation-2', said('The worker has ended.'))).toBeNull()

  // Both were asked, and neither holds it.
  expect(refuses.told).toHaveLength(1)
  expect(away.told).toHaveLength(1)
  expect(toldWaiting('agent-1')).toBe(0)
  expect(toldWaiting('agent-2')).toBe(0)
  expect(refusing.ends()).toEqual([])
  expect(gone.ends()).toEqual([])
})

test("a message still being handed over when the turn ends is given back once, by its sender: the turn's last frame first, or its end", async () => {
  // The last frame passes while the worker is asked, and the worker then says it took it.
  const turn = turnStarts('agent-1', TURN, prepare)
  const slow = worker('held')
  turn.worker(slow.ask)
  const telling = tellTurn('agent-1', 'conversation-1', said('Nearly too late.'))
  await soon(() => expect(slow.told).toHaveLength(1))
  expect(toldWaiting('agent-1')).toBe(1)
  turn.see({ kind: 'done', messages: [] })
  slow.answer({ taken: true })
  expect(await telling).toBeNull()
  expect(turn.ends()).toEqual([])

  // The turn ends while the worker is asked: it gives nothing back for what it never held.
  const other = turnStarts('agent-2', { id: 'turn-2', conversationId: 'conversation-2' }, prepare)
  const slower = worker('held')
  other.worker(slower.ask)
  const tellingOther = tellTurn('agent-2', 'conversation-2', said('Too late.'))
  await soon(() => expect(slower.told).toHaveLength(1))
  expect(other.ends()).toEqual([])
  slower.answer({ taken: true })
  expect(await tellingOther).toBeNull()
})

test('a message the Agent reads before the worker has answered for it was told all the same', async () => {
  const turn = turnStarts('agent-1', TURN, prepare)
  const slow = worker('held')
  turn.worker(slow.ask)
  const telling = tellTurn('agent-1', 'conversation-1', said('Read at once.'))
  await soon(() => expect(slow.told).toHaveLength(1))
  const id = slow.told[0]?.id as string

  turn.see(event({ type: 'user_message', text: 'Read at once.', told: id }))
  expect(toldWaiting('agent-1')).toBe(0)
  slow.answer({ taken: true })

  expect(await telling).toEqual({ id })
  expect(turn.ends()).toEqual([])
})

test('a turn that ends before its worker runs tells nobody, and ends the stream of whoever came to read it', async () => {
  const turn = turnStarts('agent-1', TURN, prepare)
  const reader = join('agent-1')
  const telling = tellTurn('agent-1', 'conversation-1', said('Before it began.'))
  await settled()

  expect(turn.ends()).toEqual([])

  expect(await telling).toBeNull()
  expect(prepare).not.toHaveBeenCalled()
  expect(await next(reader)).toBeNull()
  // A worker that says it runs after all is nobody's any more.
  const late = worker()
  turn.worker(late.ask)
  await settled()
  expect(late.snapshots).toEqual([])
  expect(runningTurn('agent-1')).toBeNull()
})

test("the end of an earlier turn does not take away the Agent's later one", () => {
  const earlier = turnStarts('agent-1', TURN, prepare)
  earlier.see({ kind: 'done', messages: [] })
  const later = turnStarts('agent-1', { id: 'turn-2', conversationId: 'conversation-1' }, prepare)

  earlier.ends()
  expect(runningTurn('agent-1')).toMatchObject({ id: 'turn-2' })
  later.ends()
  expect(runningTurn('agent-1')).toBeNull()
})
