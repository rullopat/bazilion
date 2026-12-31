// Which turns tell the owner's devices that they ended (BAZ-116): the ones of a conversation with
// the owner that ran to their end. The worker is a stand-in that yields the frames a turn would.
import type { ChatFrame } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createProfile, providerStateRepo, spawnAgent, webTokenRepo } from '../../src/core/index.ts'
import * as providerModels from '../../src/core/repos/providerModels.ts'
import type { TurnEnd } from '../../src/lib/push/notifier.ts'
import type { TurnRequest } from '../../src/lib/turn-preparation.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
let token: string
let agentId: string
const ended: TurnEnd[] = []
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
  notifyTurnEnd: (end: TurnEnd) => ended.push(end),
}))
// What each host of a turn is told about whose work the turn is.
const given = vi.hoisted(() => ({}) as Record<string, boolean | undefined>)
// The conversation the turn's messages are sent from, where replies to them are handled.
const sentFrom = vi.hoisted(() => ({ conversation: undefined as string | undefined }))
vi.mock('../../src/lib/jobs.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/jobs.ts')>()
  return {
    ...real,
    createJobHost: (turn: Parameters<typeof real.createJobHost>[0]) => {
      given.jobs = turn.forOwner
      return real.createJobHost(turn)
    },
  }
})
vi.mock('../../src/lib/helpers.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/helpers.ts')>()
  return {
    ...real,
    createHelperHost: (input: Parameters<typeof real.createHelperHost>[0]) => {
      given.helpers = input.forOwner
      return real.createHelperHost(input)
    },
  }
})
vi.mock('../../src/lib/media-host.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/media-host.ts')>()
  return {
    ...real,
    mediaHosts: (opts: Parameters<typeof real.mediaHosts>[0]) => {
      given.media = opts.forOwner
      return real.mediaHosts(opts)
    },
  }
})
vi.mock('../../src/lib/messaging-host.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/messaging-host.ts')>()
  return {
    ...real,
    createDbMessagingHost: (...args: Parameters<typeof real.createDbMessagingHost>) => {
      given.messages = args[1]?.forOwner
      sentFrom.conversation = args[1]?.conversationId
      return real.createDbMessagingHost(...args)
    },
  }
})

beforeEach(() => {
  env = makeTestEnv()
  ended.length = 0
  token = webTokenRepo.create(env.db, 'test', { kind: 'bootstrap' }).token
  providerStateRepo.setEnabled(env.db, 'lmstudio', true)
  providerModels.replace(env.db, 'lmstudio', ['test'])
  createProfile(env.db, env.paths, { id: 'test', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'test', teamId: env.teamId, name: 'Ada' }).id
})
afterEach(() => {
  env.cleanup()
  spawnWorkerTurn.mockReset()
})

const at = { at: 1 }
const done = (reply: string): ChatFrame => ({
  kind: 'done',
  messages: [
    { role: 'user', content: 'do it', ...at },
    { role: 'assistant', content: reply, ...at },
  ],
})

function worker(frames: ChatFrame[], fails?: Error) {
  spawnWorkerTurn.mockImplementation(async function* () {
    for (const frame of frames) yield frame
    if (fails) throw fails
  })
}

type Origin = Pick<TurnRequest, never> &
  (
    | { origin: 'http'; bashApprovalMode: 'auto_deny' }
    | { origin: 'telegram' }
    | {
        origin: 'trigger' | 'inbox' | 'wake'
        claim: { controller: AbortController }
        forOwner?: boolean
        conversationId?: string
      }
    | {
        origin: 'helper'
        helper: { controller: AbortController; parentConversationId: string; forOwner?: boolean }
      }
  )

async function run(origin: Origin, during?: (controller: AbortController) => void) {
  const { prepareAgentTurn, runAgentTurn } = await import('../../src/lib/agent-turn.ts')
  const turn = await prepareAgentTurn({
    attemptId: `attempt-${Math.random()}`,
    agentId,
    message: 'do it',
    attachments: [],
    ...origin,
  } as TurnRequest)
  try {
    for await (const _frame of runAgentTurn(turn)) during?.(turn.controller)
  } catch {
    // The route and the scheduler report a thrown turn themselves.
  }
}

const http = { origin: 'http', bashApprovalMode: 'auto_deny' } as const

test('a turn the owner started tells their devices what the Agent said', async () => {
  worker([done('The report is ready.')])
  await run(http)
  expect(ended).toEqual([
    {
      agentId,
      agentName: 'Ada',
      conversationId: expect.any(String),
      failure: null,
      reply: 'The report is ready.',
    },
  ])
})

test('what the Agent goes on with by itself tells them too, when the work was theirs', async () => {
  // A job the owner's turn started ended; a teammate answered what that turn asked.
  worker([done('The build passed.')])
  await run({ origin: 'wake', claim: { controller: new AbortController() }, forOwner: true })
  worker([done('Mira says the headline is fine.')])
  await run({ origin: 'inbox', claim: { controller: new AbortController() }, forOwner: true })
  expect(ended.map((end) => end.reply)).toEqual([
    'The build passed.',
    'Mira says the headline is fine.',
  ])
})

test("a schedule's run tells their devices, unless the schedule is quiet", async () => {
  worker([done('Three new threads about ATS pricing.')])
  await run({ origin: 'trigger', claim: { controller: new AbortController() }, forOwner: true })
  await run({ origin: 'trigger', claim: { controller: new AbortController() }, forOwner: false })
  expect(ended).toEqual([
    {
      agentId,
      agentName: 'Ada',
      conversationId: expect.any(String),
      failure: null,
      reply: 'Three new threads about ATS pricing.',
    },
  ])
})

test('a run in a conversation the Agent has left names that conversation', async () => {
  const { startConversation } = await import('../../src/lib/conversation-target.ts')
  // The schedule was set in the first conversation; the owner has started a second one since.
  const first = startConversation(env.db, env.paths, agentId).id
  const second = startConversation(env.db, env.paths, agentId).id
  worker([done('Nothing new today.')])
  await run({
    origin: 'trigger',
    claim: { controller: new AbortController() },
    forOwner: true,
    conversationId: first,
  })
  await run(http)
  expect(ended.map((end) => end.conversationId)).toEqual([first, second])
})

test('the end of work a quiet schedule or another Agent started tells nobody', async () => {
  worker([done('The nightly build passed.')])
  await run({ origin: 'wake', claim: { controller: new AbortController() } })
  await run({ origin: 'wake', claim: { controller: new AbortController() }, forOwner: false })
  expect(ended).toEqual([])
})

test("what a turn starts in the background, and whom it asks, is marked as the owner's work or not", async () => {
  const marks = async (origin: Origin) => {
    for (const key of Object.keys(given)) delete given[key]
    worker([done('ok')])
    await run(origin)
    return { ...given }
  }
  const claim = () => ({ controller: new AbortController() })
  const theirs = { jobs: true, helpers: true, media: true, messages: true }
  const nobodys = { jobs: false, helpers: false, media: false, messages: false }
  expect(await marks(http)).toEqual(theirs)
  expect(await marks({ origin: 'wake', claim: claim(), forOwner: true })).toEqual(theirs)
  expect(await marks({ origin: 'inbox', claim: claim(), forOwner: true })).toEqual(theirs)
  expect(await marks({ origin: 'wake', claim: claim() })).toEqual(nobodys)
  expect(await marks({ origin: 'inbox', claim: claim() })).toEqual(nobodys)
  expect(await marks({ origin: 'trigger', claim: claim() })).toEqual(nobodys)
  expect(await marks({ origin: 'trigger', claim: claim(), forOwner: true })).toEqual(theirs)
  expect(await marks({ origin: 'telegram' })).toEqual(nobodys)
  // A helper has no helpers of its own; the rest is its starter's work.
  const conversations = await import('../../src/core/repos/conversations.ts')
  const parent = conversations.selectedId(env.db, agentId) ?? 'none'
  const helper = (forOwner: boolean) => ({
    origin: 'helper' as const,
    helper: { controller: new AbortController(), parentConversationId: parent, forOwner },
  })
  expect(await marks(helper(true))).toEqual({ jobs: true, media: true, messages: true })
  expect(await marks(helper(false))).toEqual({ jobs: false, media: false, messages: false })
})

test("what a turn sends is sent from its conversation; a helper's, from the one it was started from", async () => {
  const conversations = await import('../../src/core/repos/conversations.ts')
  const { startConversation } = await import('../../src/lib/conversation-target.ts')
  worker([done('ok')])
  await run(http)
  const selected = conversations.selectedId(env.db, agentId)
  expect(selected).toBeTruthy()
  expect(sentFrom.conversation).toBe(selected)
  // A conversation the owner is not reading started the helper: replies go back there.
  const started = startConversation(env.db, env.paths, agentId, undefined, { select: false }).id
  worker([done('ok')])
  await run({
    origin: 'helper',
    helper: { controller: new AbortController(), parentConversationId: started },
  })
  expect(sentFrom.conversation).toBe(started)
})

test('a turn that failed says why, whether it said so in a frame or threw', async () => {
  worker([{ kind: 'fatal', error: 'The provider refused the key.' }])
  await run(http)
  worker([], new Error('the worker died'))
  await run(http)
  expect(ended.map((end) => [end.failure, end.reply])).toEqual([
    ['The provider refused the key.', ''],
    ['the worker died', ''],
  ])
})

test('a request the provider refused and Pi made again is not how the turn ended', async () => {
  const overloaded: ChatFrame = {
    kind: 'event',
    event: { type: 'error', error: '529 {"type":"overloaded_error","message":"Overloaded"}' },
  }
  worker([overloaded, done('The report is ready.')])
  await run(http)
  expect(ended).toEqual([
    {
      agentId,
      agentName: 'Ada',
      conversationId: expect.any(String),
      failure: null,
      reply: 'The report is ready.',
    },
  ])
})

test('a turn whose last reply failed says the last thing that went wrong', async () => {
  worker([
    { kind: 'event', event: { type: 'error', error: 'The first refusal.' } },
    { kind: 'event', event: { type: 'error', error: 'The provider gave up.' } },
    {
      kind: 'done',
      messages: [
        { role: 'user', content: 'do it', ...at },
        { role: 'assistant', content: 'I was about to', stopped: 'failed', ...at },
      ],
    },
  ])
  await run(http)
  expect(ended.map((end) => end.failure)).toEqual(['The provider gave up.'])

  // An error and no reply at all: the turn failed.
  ended.length = 0
  worker([
    { kind: 'event', event: { type: 'error', error: 'No model answered.' } },
    { kind: 'done', messages: [{ role: 'user', content: 'do it', ...at }] },
  ])
  await run(http)
  expect(ended.map((end) => end.failure)).toEqual(['No model answered.'])
})

test('a turn the owner stopped tells nobody', async () => {
  // A worker that was told to stop says so with its last frame.
  worker([
    { kind: 'event', event: { type: 'assistant_delta', delta: 'Working' } },
    { ...done('Half'), stopped: true } as ChatFrame,
  ])
  await run(http, (controller) => controller.abort())
  expect(ended).toEqual([])
})

test('a turn that had said its last word when Stop reached it ended as any other', async () => {
  // The stop came too late for the worker: its reply was whole, and its owner is told of it.
  worker([{ kind: 'event', event: { type: 'assistant_delta', delta: 'Working' } }, done('Whole')])
  await run(http, (controller) => controller.abort())
  expect(ended.map((end) => end.reply)).toEqual(['Whole'])
})

test('a turn nobody read to its end tells nobody', async () => {
  worker([done('first'), done('second')])
  const { prepareAgentTurn, runAgentTurn } = await import('../../src/lib/agent-turn.ts')
  const turn = await prepareAgentTurn({
    attemptId: 'left',
    agentId,
    message: 'do it',
    attachments: [],
    ...http,
  })
  for await (const _frame of runAgentTurn(turn)) break
  expect(ended).toEqual([])
})

test('a Telegram turn, a quiet schedule, a message from another Agent and a helper tell nobody', async () => {
  worker([done('Done.')])
  await run({ origin: 'telegram' })
  await run({ origin: 'trigger', claim: { controller: new AbortController() } })
  await run({ origin: 'inbox', claim: { controller: new AbortController() } })
  const { conversationRepo } = await import('../../src/core/index.ts').then(async () => ({
    conversationRepo: await import('../../src/core/repos/conversations.ts'),
  }))
  const parent = conversationRepo.selectedId(env.db, agentId)
  await run({
    origin: 'helper',
    helper: { controller: new AbortController(), parentConversationId: parent ?? 'none' },
  })
  expect(ended).toEqual([])
})
