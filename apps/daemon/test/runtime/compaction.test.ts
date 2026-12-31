// When a conversation's summary is worth making ahead of time (BAZ-163): how its turns filled
// the window, read from what the model reported with each reply, whole and a turn at a time.

import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionEntry } from '@earendil-works/pi-coding-agent'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { resolveAgent } from '../../src/core/index.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import { compactionFor, nearsCompaction, turnGrowth } from '../../src/runtime/pi/compaction.ts'
import { branchOf } from '../../src/runtime/pi/history.ts'
import { readSessionFile } from '../../src/runtime/pi/session-file.ts'
import {
  _transcriptBytesReadForTest,
  readTurnGrowth,
} from '../../src/runtime/pi/transcript-index.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import {
  REPLY_TOKENS,
  seedConversationTarget,
  seedRegisteredConversation,
  seedSessionMessages,
} from '../fixtures/conversation.ts'

let env: TestEnv
let agentId: string
let conversationId: string

beforeEach(() => {
  env = makeTestEnv()
  createProfile(env.db, env.paths, { id: 'p', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'p', teamId: env.teamId }).id
  conversationId = seedRegisteredConversation(env.db, env.paths, agentId).id
})
afterEach(() => env.cleanup())

type Said = { role: 'user' | 'assistant'; text: string; tokens?: number }
const say = (messages: Said[]) =>
  seedSessionMessages(resolveAgent(env.db, env.paths, agentId), env.paths, messages, {
    id: conversationId,
  })
const directory = () => join(env.paths.agentDir(agentId), 'sessions')
const branch = (): SessionEntry[] => branchOf(readSessionFile(directory(), conversationId))
/** The part of a growth that says how full the window is and how long its turns were. */
const seen = ({ now, longest }: { now: number | null; longest: number }) => ({ now, longest })

test('a turn is as long as what it added to the window, steps and all', () => {
  say([
    { role: 'user', text: 'First.' },
    // The first turn starts from what its first request read.
    { role: 'assistant', text: 'One.', tokens: 9_000 },
  ])
  expect(seen(turnGrowth(branch()))).toEqual({ now: 9_000, longest: REPLY_TOKENS })
  say([
    { role: 'user', text: 'Second, with three steps.' },
    { role: 'assistant', text: 'Step one.', tokens: 11_000 },
    { role: 'assistant', text: 'Step two.', tokens: 15_000 },
    { role: 'assistant', text: 'Done.', tokens: 16_500 },
    { role: 'user', text: 'Third, short.' },
    { role: 'assistant', text: 'Yes.', tokens: 16_900 },
  ])
  // The second turn took the window from 9,000 to 16,500; the third added 400.
  expect(seen(turnGrowth(branch()))).toEqual({ now: 16_900, longest: 7_500 })
})

test('a reply that was cut off or failed says nothing, and neither does a model that reports no counts', () => {
  say([
    { role: 'user', text: 'First.' },
    { role: 'assistant', text: 'One.' },
  ])
  expect(seen(turnGrowth(branch()))).toEqual({ now: null, longest: 0 })
  expect(nearsCompaction(turnGrowth(branch()), 32_768)).toBe(false)

  say([{ role: 'user', text: 'Second.' }])
  const file = SessionManager.open(
    join(directory(), `${conversationId}.jsonl`),
    directory(),
    env.home,
  )
  for (const stopReason of ['aborted', 'error'] as const)
    file.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'Cut.' }],
      api: 'openai-completions',
      provider: 'lmstudio',
      model: 'test',
      usage: {
        input: 30_000,
        output: 10,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 30_010,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason,
      timestamp: Date.now(),
    })
  expect(seen(turnGrowth(branch()))).toEqual({ now: null, longest: 0 })
})

test('turns are counted from the latest compaction on', () => {
  say([
    { role: 'user', text: 'A long one.' },
    { role: 'assistant', text: 'Done.', tokens: 20_000 },
    { role: 'user', text: 'Another long one.' },
    { role: 'assistant', text: 'Done.', tokens: 31_000 },
  ])
  expect(seen(turnGrowth(branch()))).toEqual({ now: 31_000, longest: 11_000 })
  const file = SessionManager.open(
    join(directory(), `${conversationId}.jsonl`),
    directory(),
    env.home,
  )
  const kept = file.getBranch().at(-2)?.id as string
  file.appendCompaction('Two long ones.', kept, 31_000, undefined, false)
  // Nothing is known of the window until the model replies again.
  expect(seen(turnGrowth(branch()))).toEqual({ now: null, longest: 0 })
  say([
    { role: 'user', text: 'A short one.' },
    { role: 'assistant', text: 'Yes.', tokens: 6_000 },
  ])
  expect(seen(turnGrowth(branch()))).toEqual({ now: 6_000, longest: REPLY_TOKENS })
})

test('a summary is worth making once a turn as long as the longest would get to where Pi compacts', () => {
  const window = 32_768
  // Pi compacts this window past three quarters of it.
  const point = window - compactionFor(window).reserveTokens
  expect(point).toBe(24_576)
  const growth = (now: number | null, longest: number) => ({
    now,
    longest,
    start: null,
    ended: null,
  })
  // Short turns: only at the very end.
  expect(nearsCompaction(growth(24_000, 500), window)).toBe(false)
  expect(nearsCompaction(growth(24_100, 500), window)).toBe(true)
  // Long turns: as soon as one more of them would not fit.
  expect(nearsCompaction(growth(12_000, 11_000), window)).toBe(false)
  expect(nearsCompaction(growth(14_000, 11_000), window)).toBe(true)
  // A larger window keeps Pi's own reserve.
  expect(nearsCompaction(growth(400_000, 80_000), 512_000)).toBe(false)
  expect(nearsCompaction(growth(420_000, 80_000), 512_000)).toBe(true)
  expect(nearsCompaction(growth(null, 0), window)).toBe(false)
})

test('the daemon reads it from what a turn appended, and gives what a whole read gives', () => {
  say([
    { role: 'user', text: `First. ${'x'.repeat(50_000)}` },
    { role: 'assistant', text: 'One.', tokens: 14_000 },
  ])
  expect(seen(readTurnGrowth(directory(), conversationId))).toEqual(seen(turnGrowth(branch())))
  const before = _transcriptBytesReadForTest()
  const size = readFileSync(join(directory(), `${conversationId}.jsonl`)).length
  say([
    { role: 'user', text: 'Second.' },
    { role: 'assistant', text: 'Two.', tokens: 19_000 },
  ])
  const added = readFileSync(join(directory(), `${conversationId}.jsonl`)).length - size
  expect(seen(readTurnGrowth(directory(), conversationId))).toEqual({ now: 19_000, longest: 5_000 })
  expect(_transcriptBytesReadForTest() - before).toBeLessThanOrEqual(added)

  // A compaction a turn wrote is counted as a whole read counts it.
  const file = SessionManager.open(
    join(directory(), `${conversationId}.jsonl`),
    directory(),
    env.home,
  )
  file.appendCompaction(
    'In short.',
    file.getBranch().at(-2)?.id as string,
    19_000,
    undefined,
    false,
  )
  expect(seen(readTurnGrowth(directory(), conversationId))).toEqual({ now: null, longest: 0 })
  // What it returns is the caller's: the index keeps its own.
  const given = readTurnGrowth(directory(), conversationId)
  given.longest = 99
  expect(readTurnGrowth(directory(), conversationId).longest).toBe(0)
  // A line still being written is not read.
  appendFileSync(join(directory(), `${conversationId}.jsonl`), '{"type":"message","id":"half')
  expect(seen(readTurnGrowth(directory(), conversationId))).toEqual({ now: null, longest: 0 })
})

test('a turn that ended in another conversation of the Agent is read apart: the index its page reads stays where it is', () => {
  const file = (id: string) => join(directory(), `${id}.jsonl`)
  // The conversation on the owner's page, which the daemon reads again at each look.
  say([
    { role: 'user', text: `First. ${'x'.repeat(50_000)}` },
    { role: 'assistant', text: 'One.', tokens: 14_000 },
  ])
  expect(seen(readTurnGrowth(directory(), conversationId))).toEqual({
    now: 14_000,
    longest: REPLY_TOKENS,
  })

  // A schedule's run ended in another one.
  const other = seedConversationTarget(directory(), env.home).id
  expect(other).not.toBe(conversationId)
  seedSessionMessages(
    resolveAgent(env.db, env.paths, agentId),
    env.paths,
    [
      { role: 'user', text: 'Check the inbox.' },
      { role: 'assistant', text: 'Nothing new.', tokens: 3_000 },
    ],
    { id: other },
  )
  expect(seen(readTurnGrowth(directory(), other))).toEqual({ now: 3_000, longest: REPLY_TOKENS })

  // The page's conversation goes on: only what was appended to it is read, not its 50,000
  // characters again.
  const size = readFileSync(file(conversationId)).length
  say([
    { role: 'user', text: 'Second.' },
    { role: 'assistant', text: 'Two.', tokens: 19_000 },
  ])
  const added = readFileSync(file(conversationId)).length - size
  const before = _transcriptBytesReadForTest()
  expect(seen(readTurnGrowth(directory(), conversationId))).toEqual({ now: 19_000, longest: 5_000 })
  expect(_transcriptBytesReadForTest() - before).toBeLessThanOrEqual(added)
  // And the other one is read as it is now, each time it is asked about.
  expect(seen(readTurnGrowth(directory(), other))).toEqual({ now: 3_000, longest: REPLY_TOKENS })
})
