// A conversation's summary made ahead of time (BAZ-163): when one is made, what its Agent is
// meanwhile, what it gives way to, and what becomes of it. The model is a stand-in that answers
// when the test lets it; the conversations are real files, read and written as the daemon does.

import { join } from 'node:path'
import { SUMMARIES_AHEAD_SETTING } from '@bazilion/api-types'
import { type SessionEntry, SessionManager } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { openConfig, resolveAgent } from '../../src/core/index.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import { parseModelString, piProviderName } from '../../src/core/providers.ts'
import * as queue from '../../src/core/repos/user-queue.ts'
import {
  _resetAgentTurnsForTest,
  cancelAgent,
  isActiveAgent,
  registerAgent,
  runAgentLifecycleMutation,
  stopAgentTurns,
  unregisterAgent,
  yieldingHoldCount,
} from '../../src/lib/agent-cancel.ts'
import { onLiveChange, signalLiveChange } from '../../src/lib/live-signal.ts'
import { _resetModelWorkForTest, modelWorkStarts } from '../../src/lib/model-work.ts'
import {
  _summariesAheadForTest,
  startSummariesAhead,
  stopSummariesAhead,
  summarizing,
  turnEndedIn,
} from '../../src/lib/summaries-ahead.ts'
import type { CreateBazilionSessionOptions } from '../../src/runtime/pi/session.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { seedRegisteredConversation, seedSessionMessages } from '../fixtures/conversation.ts'

const WINDOW = 32_768
/** Text of about 10,000 tokens, as Pi counts them: more than a compaction keeps of this window. */
const LONG = 'x'.repeat(40_000)

/** A summary asked of the model: it waits for the test to answer, or is given up. */
interface Asked {
  agentId: string
  answer(): void
  /** Pi has made the compaction's own stop; only a test that holds it back says when. */
  begin(): void
  givenUp: boolean
  disposed: boolean
}

let env: TestEnv
let asked: Asked[]
/** Pi's `compact()` has been called and has not made its own stop yet: as while it ends what ran. */
let heldBack: boolean
/** The request has its answer already and hears no stop. */
let deaf: boolean

const mocks = vi.hoisted(() => ({ session: vi.fn(), server: vi.fn(), swapLoaded: vi.fn() }))
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: 'test' }),
}))
vi.mock('../../src/lib/api-key.ts', () => ({
  assertProviderReady: () => {},
  resolveAgentApiKey: async () => ({}),
}))
vi.mock('../../src/runtime/index.ts', async (original) => ({
  ...(await original<typeof import('../../src/runtime/index.ts')>()),
  createBazilionSession: mocks.session,
  localServerModel: mocks.server,
  turnContextWindow: () => WINDOW,
}))
vi.mock('../../src/lib/llama-swap.ts', async (original) => ({
  ...(await original<typeof import('../../src/lib/llama-swap.ts')>()),
  answersLoaded: mocks.swapLoaded,
}))

beforeEach(() => {
  env = makeTestEnv()
  asked = []
  heldBack = false
  deaf = false
  createProfile(env.db, env.paths, { id: 'hosted', defaultModel: 'anthropic:claude-sonnet-5-5' })
  createProfile(env.db, env.paths, { id: 'own', defaultModel: 'lmstudio:test' })
  createProfile(env.db, env.paths, { id: 'swap', defaultModel: 'llama-swap:at-least-small' })
  // The owner's server has the model loaded, as after the turn that used it.
  mocks.server.mockReset().mockResolvedValue({ window: WINDOW })
  mocks.swapLoaded.mockReset().mockResolvedValue(true)
  // Pi's compaction, as far as this module sees it: a compaction entry on the copy it was given.
  mocks.session.mockReset().mockImplementation(async (options: CreateBazilionSessionOptions) => {
    const copy = SessionManager.inMemory(options.agent.team.path, undefined, options.copy)
    const listeners = new Set<(event: { type: string }) => void>()
    let answer!: () => void
    let giveUp!: (error: Error) => void
    const answered = new Promise<void>((resolve, reject) => {
      answer = resolve
      giveUp = reject
    })
    let begin!: () => void
    const begun = new Promise<void>((resolve) => {
      begin = resolve
    })
    let stoppable = false
    const request: Asked = {
      agentId: options.agent.agent.id,
      answer,
      begin,
      givenUp: false,
      disposed: false,
    }
    return {
      session: {
        sessionManager: copy,
        subscribe(listener: (event: { type: string }) => void) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        async compact() {
          asked.push(request)
          if (heldBack) await begun
          stoppable = true
          for (const listener of listeners) listener({ type: 'compaction_start' })
          await answered
          const kept = lastOwn(copy.getBranch())
          const details = { readFiles: [], modifiedFiles: [] }
          copy.appendCompaction('What came before, in short.', kept, 9_999, details, false)
          return {
            summary: 'What came before, in short.',
            firstKeptEntryId: kept,
            tokensBefore: 9_999,
            details,
          }
        },
        abortCompaction() {
          // As Pi's: there is nothing to stop before the compaction has made its own stop.
          if (!stoppable || deaf) return
          request.givenUp = true
          giveUp(new Error('Compaction cancelled'))
        },
      },
      dispose() {
        request.disposed = true
      },
    }
  })
  startSummariesAhead()
})
afterEach(() => {
  stopSummariesAhead()
  _resetAgentTurnsForTest()
  _resetModelWorkForTest()
  env.cleanup()
})

/** The entry of the latest message of the owner's. */
function lastOwn(branch: SessionEntry[]): string {
  const entry = branch.findLast(
    (entry) => entry.type === 'message' && entry.message.role === 'user',
  )
  if (!entry) throw new Error('the conversation holds no message of the owner')
  return entry.id
}

/** An Agent with a conversation of two turns, the second of which nearly filled the window. */
function agentNearItsWindow(profileId: 'hosted' | 'own' | 'swap') {
  const agentId = spawnAgent(env.db, env.paths, { profileId, teamId: env.teamId }).id
  const agent = resolveAgent(env.db, env.paths, agentId)
  const conversation = seedRegisteredConversation(env.db, env.paths, agentId)
  const { providerName, modelId } = parseModelString(agent.model)
  const by = { provider: piProviderName(providerName), model: modelId }
  seedSessionMessages(
    agent,
    env.paths,
    [
      { role: 'user', text: `The harbour. ${LONG}` },
      { role: 'assistant', text: 'Noted, the harbour.', tokens: 12_000 },
      { role: 'user', text: `The ferry. ${LONG}` },
      { role: 'assistant', text: 'Noted, the ferry.', tokens: 23_000 },
    ],
    conversation,
    by,
  )
  return { agentId, agent, conversation, by, open: () => openFile(agentId, conversation.id) }
}

function openFile(agentId: string, conversationId: string): SessionManager {
  const directory = join(env.paths.agentDir(agentId), 'sessions')
  const agent = resolveAgent(env.db, env.paths, agentId)
  return SessionManager.open(join(directory, `${conversationId}.jsonl`), directory, agent.team.path)
}

const compactions = (file: SessionManager) =>
  file.getBranch().filter((entry) => entry.type === 'compaction')

/** Let what the module does after an answer, or after giving up, happen. */
const settled = () =>
  vi.waitFor(() => expect(asked.every((request) => request.disposed)).toBe(true))

/** A turn that tries to start: what it is told. */
function turnRefusal(agentId: string): string {
  try {
    registerAgent(agentId, new AbortController())
  } catch (error) {
    return (error as Error).message
  }
  unregisterAgent(agentId)
  return ''
}

test('the Agent is held while its summary is written, and the summary joins the conversation in one step', async () => {
  const { agentId, conversation, open } = agentNearItsWindow('hosted')
  // What the live feed hears each time something it shows changes: whether the Agent is at
  // work, and whether that is on a summary.
  const heard: string[] = []
  const unlisten = onLiveChange(() =>
    heard.push(
      isActiveAgent(agentId) ? (summarizing(agentId) ? 'summarizing' : 'working') : 'free',
    ),
  )
  onTestFinished(() => void unlisten())
  turnEndedIn(agentId, conversation.id)
  // Held at once, as by a turn: nothing else writes the conversation meanwhile.
  expect(isActiveAgent(agentId)).toBe(true)
  expect(summarizing(agentId)).toBe(true)
  expect(yieldingHoldCount()).toBe(1)
  // Whoever heard that it is held heard in the same moment what by.
  expect(heard).toEqual(['summarizing'])
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  // The conversation is read from a copy: what the session writes is in no file.
  const given = mocks.session.mock.calls[0]?.[0] as CreateBazilionSessionOptions
  expect(given.copy?.filter((entry) => entry.type === 'message')).toHaveLength(4)
  expect(compactions(open())).toEqual([])
  // A turn waits behind it as behind another turn, and is told what the Agent is busy with.
  expect(turnRefusal(agentId)).toBe('The Agent is busy summarizing its conversation.')
  expect(asked[0]?.givenUp).toBe(false)

  asked[0]?.answer()
  await settled()
  const file = open()
  const branch = file.getBranch()
  const [compaction] = compactions(file)
  expect(branch.at(-1)).toBe(compaction)
  expect(compaction).toMatchObject({
    summary: 'What came before, in short.',
    firstKeptEntryId: branch.filter((entry) => entry.type === 'message')[2]?.id,
    // How full the window was, as its last reply said.
    tokensBefore: 23_000,
    fromHook: false,
  })
  expect(isActiveAgent(agentId)).toBe(false)
  expect(summarizing(agentId)).toBe(false)
  expect(_summariesAheadForTest()).toEqual({ making: 0 })
  // The conversation changed while it was still held, and then it was free: never a turn's work.
  expect(new Set(heard)).toEqual(new Set(['summarizing', 'free']))
  expect(heard.at(-1)).toBe('free')
  // What the model reads next: the summary, then the kept messages as they were.
  const context = file.buildSessionContext().messages
  expect(JSON.stringify(context)).toContain('What came before, in short.')
  expect(JSON.stringify(context)).toContain('The ferry.')
  expect(JSON.stringify(context)).not.toContain('The harbour.')
  // The conversation is not near its window any more: nothing more is asked.
  turnEndedIn(agentId, conversation.id)
  expect(isActiveAgent(agentId)).toBe(false)
  expect(asked).toHaveLength(1)
})

test('Stop ends the summary and frees the Agent at once, and nothing joins the conversation', async () => {
  const { agentId, conversation, open } = agentNearItsWindow('hosted')
  turnEndedIn(agentId, conversation.id)
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  expect(cancelAgent(agentId)).toBe(true)
  expect(asked[0]?.givenUp).toBe(true)
  expect(isActiveAgent(agentId)).toBe(false)
  expect(summarizing(agentId)).toBe(false)
  await settled()
  expect(compactions(open())).toEqual([])
  // Not started again by itself: the conversation's next turn asks, when it ends.
  expect(asked).toHaveLength(1)
  expect(isActiveAgent(agentId)).toBe(false)
})

test('a change the owner makes to the Agent takes the summary’s place, and what was given up writes nothing', async () => {
  const { agentId, conversation, open } = agentNearItsWindow('hosted')
  // The request has its answer already when it is given up.
  deaf = true
  turnEndedIn(agentId, conversation.id)
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  let during: { held: boolean; summarizing: boolean } | undefined
  await runAgentLifecycleMutation(agentId, async () => {
    // The Agent is the change's now, and the summary is over.
    during = { held: isActiveAgent(agentId), summarizing: summarizing(agentId) }
    asked[0]?.answer()
    await settled()
  })
  expect(during).toEqual({ held: true, summarizing: false })
  expect(compactions(open())).toEqual([])
  expect(isActiveAgent(agentId)).toBe(false)
})

test('a stop heard before Pi has made the compaction’s own stop is told again once it has', async () => {
  const { agentId, conversation, open } = agentNearItsWindow('hosted')
  heldBack = true
  turnEndedIn(agentId, conversation.id)
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  cancelAgent(agentId)
  // Nothing to stop yet: Pi would have gone on to the request.
  expect(asked[0]?.givenUp).toBe(false)
  asked[0]?.begin()
  await vi.waitFor(() => expect(asked[0]?.givenUp).toBe(true))
  await settled()
  expect(compactions(open())).toEqual([])
})

test('on the owner’s own server a summary starts only while nothing else runs there, and gives way to what starts', async () => {
  const { agentId, conversation, open } = agentNearItsWindow('own')
  // Another Agent's turn, a helper or a compaction works on the same server.
  const otherEnds = modelWorkStarts(['lmstudio:another'])
  turnEndedIn(agentId, conversation.id)
  expect(isActiveAgent(agentId)).toBe(false)
  expect(mocks.session).not.toHaveBeenCalled()
  // It does not wait for the server: the conversation's next turn asks again.
  otherEnds()
  expect(isActiveAgent(agentId)).toBe(false)

  turnEndedIn(agentId, conversation.id)
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  // The server was asked, and never told to load the model.
  expect(mocks.server).toHaveBeenCalledWith('lmstudio', 'test', expect.anything(), { fresh: true })
  // Work on a hosted model is no reason to give way.
  const hosted = modelWorkStarts(['anthropic:claude-sonnet-5-5'])
  expect(asked[0]?.givenUp).toBe(false)
  // Work on the same server is.
  const turn = modelWorkStarts(['openai:gpt-5.5', 'lmstudio:another'])
  expect(asked[0]?.givenUp).toBe(true)
  expect(isActiveAgent(agentId)).toBe(false)
  await settled()
  expect(compactions(open())).toEqual([])
  turn()
  hosted()
  // Given up, it is not made again by itself.
  expect(asked).toHaveLength(1)
  expect(isActiveAgent(agentId)).toBe(false)
})

test('one summary at a time is written on the owner’s own server, and none where the model is not loaded', async () => {
  const first = agentNearItsWindow('own')
  const second = agentNearItsWindow('own')
  turnEndedIn(first.agentId, first.conversation.id)
  turnEndedIn(second.agentId, second.conversation.id)
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  expect(isActiveAgent(second.agentId)).toBe(false)
  asked[0]?.answer()
  await settled()
  expect(compactions(first.open())).toHaveLength(1)

  // The server has put the model away since: it is not loaded for a summary.
  mocks.server.mockResolvedValue({ window: 'not loaded' })
  turnEndedIn(second.agentId, second.conversation.id)
  expect(isActiveAgent(second.agentId)).toBe(true)
  await vi.waitFor(() => expect(isActiveAgent(second.agentId)).toBe(false))
  expect(mocks.session).toHaveBeenCalledOnce()
  expect(compactions(second.open())).toEqual([])
})

test('llama-swap states a window loaded or not, so it is asked which models run: no summary where the name would be loaded first', async () => {
  const { agentId, conversation, open } = agentNearItsWindow('swap')
  // The server has put every model of the name away since the turn: nothing is asked of it.
  mocks.swapLoaded.mockResolvedValue(false)
  turnEndedIn(agentId, conversation.id)
  expect(isActiveAgent(agentId)).toBe(true)
  await vi.waitFor(() => expect(isActiveAgent(agentId)).toBe(false))
  expect(mocks.swapLoaded).toHaveBeenCalledWith('at-least-small', expect.anything(), {
    signal: expect.any(AbortSignal),
  })
  expect(mocks.session).not.toHaveBeenCalled()
  expect(compactions(open())).toEqual([])

  // One of them is loaded, as after the turn that used it: the summary is written.
  mocks.swapLoaded.mockResolvedValue(true)
  turnEndedIn(agentId, conversation.id)
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  asked[0]?.answer()
  await settled()
  expect(compactions(open())).toHaveLength(1)

  // Another server of the owner's says it with the model's window, and is not asked this way.
  mocks.swapLoaded.mockClear()
  const other = agentNearItsWindow('own')
  turnEndedIn(other.agentId, other.conversation.id)
  await vi.waitFor(() => expect(asked).toHaveLength(2))
  expect(mocks.swapLoaded).not.toHaveBeenCalled()
  asked[1]?.answer()
  await settled()
})

test('nothing is made for a conversation far from its window, for a model that reports no counts, or with the setting off', async () => {
  const far = spawnAgent(env.db, env.paths, { profileId: 'hosted', teamId: env.teamId }).id
  const short = seedRegisteredConversation(env.db, env.paths, far)
  seedSessionMessages(
    resolveAgent(env.db, env.paths, far),
    env.paths,
    [
      { role: 'user', text: 'A question.' },
      { role: 'assistant', text: 'An answer.', tokens: 9_000 },
      { role: 'user', text: 'Another.' },
      { role: 'assistant', text: 'Another answer.', tokens: 9_800 },
    ],
    short,
  )
  turnEndedIn(far, short.id)

  const silent = spawnAgent(env.db, env.paths, { profileId: 'hosted', teamId: env.teamId }).id
  const uncounted = seedRegisteredConversation(env.db, env.paths, silent)
  seedSessionMessages(
    resolveAgent(env.db, env.paths, silent),
    env.paths,
    [
      { role: 'user', text: LONG },
      { role: 'assistant', text: 'Noted.' },
    ],
    uncounted,
  )
  turnEndedIn(silent, uncounted.id)

  openConfig(env.db).set(SUMMARIES_AHEAD_SETTING, 'false')
  const off = agentNearItsWindow('hosted')
  turnEndedIn(off.agentId, off.conversation.id)
  expect(_summariesAheadForTest()).toEqual({ making: 0 })
  expect(yieldingHoldCount()).toBe(0)
  expect(mocks.session).not.toHaveBeenCalled()

  // Switched on again, the next turn's end asks for it.
  openConfig(env.db).set(SUMMARIES_AHEAD_SETTING, 'true')
  turnEndedIn(off.agentId, off.conversation.id)
  await vi.waitFor(() => expect(asked).toHaveLength(1))
})

test('what waits for the Agent comes first, and a turn that ended on its fallback model leaves no summary to make', async () => {
  // A follow-up waits: its turn starts next, and its end asks again.
  const waited = agentNearItsWindow('hosted')
  const item = queue.add(env.db, {
    agentId: waited.agentId,
    conversationId: waited.conversation.id,
    message: 'And the timetable?',
    attachments: [],
  })
  turnEndedIn(waited.agentId, waited.conversation.id)
  expect(isActiveAgent(waited.agentId)).toBe(false)
  // Behind a paused queue it starts nothing, so the summary is made.
  queue.setPaused(env.db, waited.agentId, true)
  turnEndedIn(waited.agentId, waited.conversation.id)
  expect(summarizing(waited.agentId)).toBe(true)
  expect(queue.get(env.db, waited.agentId, item.id)?.status).toBe('pending')

  // The last reply is another model's: the Agent's own refused, or its server put it away.
  const moved = agentNearItsWindow('hosted')
  seedSessionMessages(
    moved.agent,
    env.paths,
    [
      { role: 'user', text: 'And the fares?' },
      { role: 'assistant', text: 'Two a crossing.', tokens: 23_400 },
    ],
    moved.conversation,
    { provider: 'openai', model: 'gpt-5.5' },
  )
  turnEndedIn(moved.agentId, moved.conversation.id)
  await vi.waitFor(() => expect(isActiveAgent(moved.agentId)).toBe(false))
  expect(asked.map((request) => request.agentId)).toEqual([waited.agentId])
  expect(compactions(moved.open())).toEqual([])
})

test('switched off while a summary is written, it is given up', async () => {
  const { agentId, conversation, open } = agentNearItsWindow('hosted')
  turnEndedIn(agentId, conversation.id)
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  openConfig(env.db).set(SUMMARIES_AHEAD_SETTING, 'false')
  // As the route that saves a setting says it.
  signalLiveChange()
  await vi.waitFor(() => expect(asked[0]?.givenUp).toBe(true))
  expect(isActiveAgent(agentId)).toBe(false)
  await settled()
  expect(compactions(open())).toEqual([])
})

test('a conversation too short to summarize costs one look and no warning', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    mocks.session.mockImplementationOnce(async () => ({
      session: {
        sessionManager: SessionManager.inMemory(),
        subscribe: () => () => {},
        compact: async () => {
          throw new Error('Nothing to compact (session too small)')
        },
        abortCompaction() {},
      },
      dispose() {},
    }))
    const { agentId, conversation, open } = agentNearItsWindow('hosted')
    turnEndedIn(agentId, conversation.id)
    await vi.waitFor(() => expect(mocks.session).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(isActiveAgent(agentId)).toBe(false))
    expect(compactions(open())).toEqual([])
    expect(warned).not.toHaveBeenCalled()

    // Another failure is said once, the Agent is free again, and nothing joins the conversation.
    mocks.session.mockImplementationOnce(async () => {
      throw new Error('the provider refused')
    })
    turnEndedIn(agentId, conversation.id)
    await vi.waitFor(() => expect(warned).toHaveBeenCalledOnce())
    expect(warned.mock.calls[0]?.[0]).toContain('was not made ahead of time: the provider refused')
    expect(isActiveAgent(agentId)).toBe(false)
  } finally {
    warned.mockRestore()
  }
})

test('the daemon’s stop gives up what is being written without waiting for it, and nothing joins a conversation afterwards', async () => {
  const { agentId, conversation, open } = agentNearItsWindow('hosted')
  turnEndedIn(agentId, conversation.id)
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  // The stop waits for every Agent to be let go of: the summary lets go as it is given up.
  const stopped = stopAgentTurns()
  stopSummariesAhead()
  await stopped
  expect(asked[0]?.givenUp).toBe(true)
  expect(isActiveAgent(agentId)).toBe(false)
  await settled()
  expect(compactions(open())).toEqual([])
  // A turn that ends while the daemon stops asks for nothing.
  turnEndedIn(agentId, conversation.id)
  expect(asked).toHaveLength(1)
})

test('the daemon’s stop does not wait for a summary whose session is still being made', async () => {
  const { agentId, conversation } = agentNearItsWindow('hosted')
  // The session never comes: as a model its server is still loading.
  mocks.session.mockImplementationOnce(() => new Promise(() => {}))
  turnEndedIn(agentId, conversation.id)
  await vi.waitFor(() => expect(mocks.session).toHaveBeenCalledOnce())
  const stopped = stopAgentTurns()
  stopSummariesAhead()
  await stopped
  expect(isActiveAgent(agentId)).toBe(false)
  expect(_summariesAheadForTest()).toEqual({ making: 0 })
})
