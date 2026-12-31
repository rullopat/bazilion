// What the owner tells a working Agent (BAZ-159), as the transcript holds it: last while it
// waits, in its place once the Agent has read it; and the frames of a turn the page joins
// (BAZ-160), which bring what waits again.

import type { ProviderMessage, SessionEvent, TurnFrame } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import {
  applyEvent,
  pairSteps,
  projectMessages,
  type RenderEntry,
  readFrames,
} from '../src/components/chat/entries.ts'

type Told = Extract<SessionEvent, { type: 'told' }>

const told = (id: string, content: string, also: Partial<ProviderMessage> = {}): Told => ({
  type: 'told',
  id,
  message: { role: 'user', content, ...also },
})
/** The Agent has the message told as `id`: as the conversation shows it from now on. */
const read = (id: string, content: string, at: number): SessionEvent => ({
  type: 'user_message',
  text: `[Sent just now]\n${content}`,
  told: id,
  message: { role: 'user', content, at },
})
const fold = (entries: RenderEntry[], ...events: SessionEvent[]) =>
  events.reduce(applyEvent, entries)

/** A turn on screen: the message that started it and the start of its reply. */
const TURN: RenderEntry[] = [
  { type: 'user', content: 'Do the two steps.', at: 1_000 },
  { type: 'assistant', content: 'Look', at: 2_000 },
]
const call: SessionEvent = { type: 'tool_call', id: 'call-1', name: 'bash', arguments: '{}' }
const result: SessionEvent = { type: 'tool_result', id: 'call-1', name: 'bash', result: 'done' }

test('a message told to a working Agent waits at the end of the turn, and is shown once however often the page is told of it', () => {
  const file = {
    path: 'uploads/1a2b3c4d-figures.csv',
    note: '[file saved to uploads/1a2b3c4d-figures.csv (text/csv, 14 B) — open it with your tools]',
    name: 'figures.csv',
    mimeType: 'text/csv',
  }
  const event = told('told-1', 'Also mention blue.', {
    at: 3_000,
    // Its pictures are nowhere to be read yet: each has its type alone.
    images: [{ mimeType: 'image/png' }],
    files: [file],
  })
  const waiting = applyEvent(TURN, event)
  expect(waiting).toEqual([
    ...TURN,
    {
      type: 'user',
      content: 'Also mention blue.',
      at: 3_000,
      images: [{ mimeType: 'image/png' }],
      files: [file],
      told: 'told-1',
    },
  ])
  // A page that joins the turn is given it again with what is on its way: the same list.
  expect(applyEvent(waiting, event)).toBe(waiting)
  // Another message waits after it, in the order they were told.
  expect(applyEvent(waiting, told('told-2', 'And say when.')).slice(-2)).toMatchObject([
    { told: 'told-1' },
    { type: 'user', content: 'And say when.', told: 'told-2' },
  ])
})

test('the reply being written and the steps go on above what waits', () => {
  const waiting = { type: 'user', content: 'Also mention blue.', told: 'told-1' }
  let entries = fold(TURN, told('told-1', 'Also mention blue.'))

  entries = fold(entries, { type: 'assistant_delta', delta: 'ing at it.' }, call, {
    type: 'tool_progress',
    id: 'call-1',
    name: 'bash',
    output: 'half',
  })
  expect(entries).toEqual([
    TURN[0],
    { type: 'assistant', content: 'Looking at it.', at: 2_000 },
    {
      type: 'tool',
      items: [
        { kind: 'call', id: 'call-1', name: 'bash', body: '{}' },
        { kind: 'progress', id: 'call-1', name: 'bash', body: 'half' },
      ],
    },
    waiting,
  ])

  // The step ends and the Agent writes on: still above it.
  entries = fold(entries, result, { type: 'assistant_delta', delta: 'The first is done.' })
  expect(entries).toEqual([
    TURN[0],
    { type: 'assistant', content: 'Looking at it.', at: 2_000 },
    {
      type: 'tool',
      items: [
        { kind: 'call', id: 'call-1', name: 'bash', body: '{}' },
        { kind: 'result', id: 'call-1', name: 'bash', body: 'done' },
      ],
    },
    { type: 'assistant', content: 'The first is done.', at: expect.any(Number) },
    waiting,
  ])
})

test('whatever else the turn shows goes above what waits too, and what shows nothing leaves the list as it is', () => {
  const waiting = fold(TURN, told('told-1', 'Also mention blue.'))
  const last = waiting.at(-1)

  const summarized = fold(waiting, { type: 'compaction', state: 'running' })
  expect(summarized.slice(-2)).toEqual([{ type: 'compacting', state: 'running' }, last])
  expect(fold(summarized, { type: 'compaction', state: 'done' }).slice(-2)).toEqual([
    { type: 'compacting', state: 'done' },
    last,
  ])
  // The turn is stopped before the Agent read it: it still waits, and becomes a follow-up.
  expect(fold(waiting, { type: 'error', error: 'cancelled' }).slice(-2)).toEqual([
    { type: 'stopped', reason: 'cancelled' },
    last,
  ])

  // An event the transcript draws nothing for: the same list, so nothing is drawn again.
  const question: SessionEvent = {
    type: 'agent_question',
    question: {
      id: 'card-1',
      agentId: 'agent-1',
      conversationId: 'conversation-1',
      question: {
        questions: [{ prompt: 'Which colour?', choices: [{ label: 'Red' }, { label: 'Blue' }] }],
      },
      createdAt: 1,
    },
  }
  expect(applyEvent(waiting, question)).toBe(waiting)
})

test('once the Agent has read it, a message stands after the step it waited for, and what still waits stays last', () => {
  let entries = fold(
    TURN,
    told('told-1', 'Also mention blue.', { at: 3_000 }),
    told('told-2', 'And say when.', { at: 4_000 }),
    call,
    result,
  )

  entries = applyEvent(entries, read('told-1', 'Also mention blue.', 5_000))
  const steps = {
    type: 'tool',
    items: [
      { kind: 'call', id: 'call-1', name: 'bash', body: '{}' },
      { kind: 'result', id: 'call-1', name: 'bash', body: 'done' },
    ],
  }
  expect(entries).toEqual([
    ...TURN,
    steps,
    // As the conversation holds it from now on: it waits no more.
    { type: 'user', content: 'Also mention blue.', at: 5_000 },
    { type: 'user', content: 'And say when.', at: 4_000, told: 'told-2' },
  ])

  // The reply to it is written under it, above the one that still waits.
  entries = applyEvent(entries, { type: 'assistant_delta', delta: 'In blue, then.' })
  expect(entries.slice(-3)).toEqual([
    { type: 'user', content: 'Also mention blue.', at: 5_000 },
    { type: 'assistant', content: 'In blue, then.', at: expect.any(Number) },
    { type: 'user', content: 'And say when.', at: 4_000, told: 'told-2' },
  ])

  // The second is read in its turn, and nothing waits: the next reply ends the transcript.
  entries = fold(entries, read('told-2', 'And say when.', 6_000), {
    type: 'assistant_delta',
    delta: 'At noon.',
  })
  expect(entries.slice(-3)).toEqual([
    { type: 'assistant', content: 'In blue, then.', at: expect.any(Number) },
    { type: 'user', content: 'And say when.', at: 6_000 },
    { type: 'assistant', content: 'At noon.', at: expect.any(Number) },
  ])
  expect(entries.filter((entry) => entry.type === 'user' && entry.told !== undefined)).toEqual([])
})

test('messages are read in the order the Agent got them, whichever was told first on this page', () => {
  const entries = fold(
    TURN,
    told('told-1', 'First told.'),
    told('told-2', 'Second told.'),
    told('told-3', 'Third told.'),
    read('told-2', 'Second told.', 5_000),
  )
  expect(entries.slice(TURN.length)).toEqual([
    { type: 'user', content: 'Second told.', at: 5_000 },
    { type: 'user', content: 'First told.', told: 'told-1' },
    { type: 'user', content: 'Third told.', told: 'told-3' },
  ])
})

test("that a told message's pictures were not given to its model is said under it, above what still waits", () => {
  const model = { provider: 'LM Studio', model: 'text-only' }
  const entries = fold(
    TURN,
    told('told-1', 'What is on this picture?', { images: [{ mimeType: 'image/png' }] }),
    told('told-2', 'And say when.'),
    {
      type: 'user_message',
      text: 'What is on this picture?',
      told: 'told-1',
      message: {
        role: 'user',
        content: 'What is on this picture?',
        at: 5_000,
        images: [{ url: '/api/agents/agent-1/pictures/entry-7.0', mimeType: 'image/png' }],
      },
    },
    { type: 'pictures_unread', model },
  )
  expect(entries.slice(TURN.length)).toEqual([
    {
      type: 'user',
      content: 'What is on this picture?',
      at: 5_000,
      // Saved now: where the daemon serves it.
      images: [{ url: '/api/agents/agent-1/pictures/entry-7.0', mimeType: 'image/png' }],
    },
    { type: 'pictures_unread', model },
    { type: 'user', content: 'And say when.', told: 'told-2' },
  ])
})

test('a message the Agent was given that this page was not told of stands where it was read; without its view, as its words', () => {
  const waiting = fold(TURN, told('told-2', 'And say when.'))
  // Told from another page before this one joined, and read since.
  expect(fold(waiting, read('told-1', 'Also mention blue.', 5_000))).toEqual([
    ...TURN,
    { type: 'user', content: 'Also mention blue.', at: 5_000 },
    { type: 'user', content: 'And say when.', told: 'told-2' },
  ])
  // Nobody said how the conversation shows it: its words as the Agent reads them.
  expect(fold(waiting, { type: 'user_message', text: 'Use the newer figures.' })).toEqual([
    ...TURN,
    { type: 'user', content: 'Use the newer figures.' },
    { type: 'user', content: 'And say when.', told: 'told-2' },
  ])
  expect(
    fold(TURN, { type: 'user_message', text: 'Use the newer figures.', told: 'told-9' }),
  ).toEqual([...TURN, { type: 'user', content: 'Use the newer figures.' }])
})

test('a turn the page joins reads as its frames: the turn so far first, with what is on its way, then what follows to its end', async () => {
  const first: ProviderMessage = { role: 'user', content: 'Do the two steps.', at: 1_000 }
  const joined: TurnFrame = {
    kind: 'joined',
    turn: { id: 'turn-1', conversationId: 'conversation-1', startedAt: 1_000 },
    messages: [first],
    live: [told('told-1', 'Also mention blue.'), { type: 'assistant_delta', delta: 'Looking' }],
  }
  const frames: TurnFrame[] = [
    joined,
    { kind: 'event', event: { type: 'assistant_delta', delta: ' at it.' } },
    { kind: 'event', event: read('told-1', 'Also mention blue.', 2_000) },
    {
      kind: 'done',
      messages: [
        { role: 'assistant', content: 'Looking at it.', at: 1_500 },
        { role: 'user', content: 'Also mention blue.', at: 2_000 },
        { role: 'assistant', content: 'In blue.', at: 2_500 },
      ],
      from: 1,
    },
  ]
  const bytes = new TextEncoder().encode(
    `${frames.map((frame) => JSON.stringify(frame)).join('\n')}\n`,
  )
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += 61) controller.enqueue(bytes.slice(at, at + 61))
      controller.close()
    },
  })

  const got: TurnFrame[] = []
  for await (const frame of readFrames<TurnFrame>(body)) got.push(frame)
  expect(got).toEqual(frames)

  // What is on its way is drawn after the saved messages, as the page that started the turn
  // has it: the reply above what waits, whichever the frame names first.
  const [start, ...rest] = got
  if (start?.kind !== 'joined') throw new Error('the turn so far did not come first')
  let entries = start.live.reduce(applyEvent, projectMessages(start.messages))
  expect(entries).toEqual([
    { type: 'user', content: 'Do the two steps.', at: 1_000 },
    { type: 'assistant', content: 'Looking', at: expect.any(Number) },
    { type: 'user', content: 'Also mention blue.', told: 'told-1' },
  ])
  // Told of it again by the turn's own frames, it is still one message.
  entries = applyEvent(entries, told('told-1', 'Also mention blue.'))
  for (const frame of rest) if (frame.kind === 'event') entries = applyEvent(entries, frame.event)
  expect(entries).toEqual([
    { type: 'user', content: 'Do the two steps.', at: 1_000 },
    { type: 'assistant', content: 'Looking at it.', at: expect.any(Number) },
    { type: 'user', content: 'Also mention blue.', at: 2_000 },
  ])
})

/** The steps of the turn on screen, each as the transcript draws it. */
function steps(entries: RenderEntry[]) {
  return entries.flatMap((entry) =>
    entry.type === 'tool'
      ? pairSteps(entry.items).map((step) => [step.id, step.status, step.output])
      : [],
  )
}

test('a page that joins a turn at its steps draws each as it is: ended, printing, waiting to be allowed', () => {
  // The reply that made the three calls is saved; of their results, none is yet.
  const messages: ProviderMessage[] = [
    { role: 'user', content: 'Run the three checks.', at: 1_000 },
    {
      role: 'assistant',
      content: '',
      at: 1_500,
      toolCalls: [
        { id: 'call-1', name: 'bash', arguments: '{"command":"make test"}' },
        { id: 'call-2', name: 'bash', arguments: '{"command":"make lint"}' },
        { id: 'call-3', name: 'bash', arguments: '{"command":"git push"}' },
      ],
    },
  ]
  const asked: SessionEvent = {
    type: 'command_approval',
    approval: {
      id: 'approval-1',
      turnId: 'turn-1',
      toolCallId: 'call-3',
      agentId: 'agent-1',
      teamId: 'team-1',
      command: 'git push',
      risks: [],
      status: 'pending',
      createdAt: 1_600,
    },
  }
  // What is on its way, in the order the daemon gives it: what waits to be read, the steps
  // that ended, those that print, what the turn asked its owner.
  const live: SessionEvent[] = [
    told('told-1', 'Also the docs.'),
    { type: 'tool_result', id: 'call-1', name: 'bash', result: 'passed' },
    { type: 'tool_progress', id: 'call-2', name: 'bash', output: 'half' },
    asked,
  ]
  let entries = live.reduce(applyEvent, projectMessages(messages))
  expect(steps(entries)).toEqual([
    ['call-1', 'done', 'passed'],
    ['call-2', 'running', 'half'],
    ['call-3', 'running', ''],
  ])
  // The card stands under the steps, and what waits to be read stays last.
  expect(entries.map((entry) => entry.type)).toEqual(['user', 'tool', 'command_approval', 'user'])
  expect(entries.at(-1)).toMatchObject({ content: 'Also the docs.', told: 'told-1' })

  // What follows is the turn's frames, as the page that started it reads them.
  entries = fold(
    entries,
    { type: 'tool_progress', id: 'call-2', name: 'bash', output: 'half\nwhole' },
    { type: 'tool_error', id: 'call-2', name: 'bash', error: 'exit 1' },
  )
  expect(steps(entries)).toEqual([
    ['call-1', 'done', 'passed'],
    ['call-2', 'failed', 'exit 1'],
    ['call-3', 'running', ''],
  ])
  // Allowed, the command runs and ends: its result joins its call above the card, and is no
  // step of its own under it.
  if (asked.type !== 'command_approval') throw new Error('what was asked is an approval')
  entries = fold(
    entries,
    { type: 'command_approval', approval: { ...asked.approval, status: 'allowed' } },
    { type: 'tool_result', id: 'call-3', name: 'bash', result: 'pushed' },
  )
  expect(steps(entries)).toEqual([
    ['call-1', 'done', 'passed'],
    ['call-2', 'failed', 'exit 1'],
    ['call-3', 'done', 'pushed'],
  ])
  expect(entries.map((entry) => entry.type)).toEqual(['user', 'tool', 'command_approval', 'user'])
})

test('a reader that holds none of the conversation is given the calls that run with what is on its way', () => {
  // The reply that made them is saved, and this reader asked for no saved message.
  const live: SessionEvent[] = [
    { type: 'tool_result', id: 'call-1', name: 'bash', result: 'passed' },
    { type: 'tool_call', id: 'call-2', name: 'bash', arguments: '{"command":"make lint"}' },
    { type: 'tool_progress', id: 'call-2', name: 'bash', output: 'half' },
    { type: 'tool_call', id: 'call-3', name: 'bash', arguments: '{"command":"git push"}' },
    { type: 'assistant_delta', delta: 'Nearly' },
  ]
  const entries = live.reduce(applyEvent, [] as RenderEntry[])
  expect(steps(entries)).toEqual([
    // Ended before the reader came: its result says what it was, without its call.
    ['call-1', 'done', 'passed'],
    ['call-2', 'running', 'half'],
    ['call-3', 'running', ''],
  ])
  expect(entries.at(-1)).toMatchObject({ type: 'assistant', content: 'Nearly' })
})
