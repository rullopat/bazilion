// Topic auto-create primitive tests. Uses a mock TopicCreateApi so no
// network calls are made; verifies persistence, idempotency, the
// "created vs already-bound" return distinction, and that a new topic takes its turn in the
// group's outbound queue.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import { registerTeam } from '../../src/core/team/register.ts'
import {
  _resetOutboundQueueForTest,
  enqueueOutbound,
} from '../../src/lib/telegram/outbound-queue.ts'
import { ensureAgentTopic, type TopicCreateApi } from '../../src/lib/telegram/topic-autocreate.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

const CHAT_ID = -1003964430972

function recordingApi(opts: { nextTopicId?: number; failWith?: string } = {}): {
  api: TopicCreateApi
  calls: { chatId: number; name: string; opts: unknown }[]
} {
  const calls: { chatId: number; name: string; opts: unknown }[] = []
  let next = opts.nextTopicId ?? 100
  const api: TopicCreateApi = {
    async createForumTopic(chatId, name, o) {
      calls.push({ chatId, name, opts: o })
      if (opts.failWith) throw new Error(opts.failWith)
      return { message_thread_id: next++ }
    },
  }
  return { api, calls }
}

function tooManyRequests(retryAfter: number): Error {
  return Object.assign(new Error(`Too Many Requests: retry after ${retryAfter}`), {
    error_code: 429,
    parameters: { retry_after: retryAfter },
  })
}

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
  _resetOutboundQueueForTest({ paced: false })
  createProfile(env.db, env.paths, {
    id: 'base',
    defaultModel: 'anthropic:claude-opus-4-6',
    defaultSkills: [],
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  _resetOutboundQueueForTest()
  env.cleanup()
})

describe('ensureAgentTopic', () => {
  test('first call creates topic, persists binding, returns created=true', async () => {
    const agent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'r1',
    })
    const { api, calls } = recordingApi({ nextTopicId: 42 })

    const result = await ensureAgentTopic({
      db: env.db,
      paths: env.paths,
      api,
      chatId: CHAT_ID,
      agentId: agent.id,
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.created).toBe(true)
    expect(result.topicId).toBe(42)
    expect(result.deepLink).toBe('https://t.me/c/3964430972/42')
    expect(result.agent.id).toBe(agent.id)

    // Persisted in agents.telegram_topic_id.
    expect(agentRepo.getTelegramTopicId(env.db, agent.id)).toBe(42)
    // Created with the test-team's name as prefix (non-default team).
    expect(calls[0]?.name).toBe('test-team › r1')
  })

  test('second call returns the same topic and does NOT call createForumTopic', async () => {
    const agent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'r1',
    })
    const { api, calls } = recordingApi({ nextTopicId: 7 })

    await ensureAgentTopic({
      db: env.db,
      paths: env.paths,
      api,
      chatId: CHAT_ID,
      agentId: agent.id,
    })
    // Reset the recording — second call must not add to it.
    calls.length = 0

    const second = await ensureAgentTopic({
      db: env.db,
      paths: env.paths,
      api,
      chatId: CHAT_ID,
      agentId: agent.id,
    })
    expect(second.kind).toBe('ok')
    if (second.kind !== 'ok') return
    expect(second.created).toBe(false)
    expect(second.topicId).toBe(7)
    expect(calls.length).toBe(0)
  })

  test('default-team agent gets a bare name (no slug prefix)', async () => {
    registerTeam(env.db, { id: 'default', name: 'default' }, env.paths)
    const agent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: 'default',
      name: 'researcher',
    })
    const { api, calls } = recordingApi()

    await ensureAgentTopic({
      db: env.db,
      paths: env.paths,
      api,
      chatId: CHAT_ID,
      agentId: agent.id,
    })
    expect(calls[0]?.name).toBe('researcher')
  })

  test('returns agent-not-found for an unknown id without calling the API', async () => {
    const { api, calls } = recordingApi()
    const result = await ensureAgentTopic({
      db: env.db,
      paths: env.paths,
      api,
      chatId: CHAT_ID,
      agentId: 'does-not-exist',
    })
    expect(result.kind).toBe('agent-not-found')
    expect(calls.length).toBe(0)
  })

  test('allocates a team color on first use', async () => {
    const agent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'r1',
    })
    const { api, calls } = recordingApi()
    await ensureAgentTopic({
      db: env.db,
      paths: env.paths,
      api,
      chatId: CHAT_ID,
      agentId: agent.id,
    })
    // First team → first color in the rotation; opts include icon_color.
    const optsRecord = calls[0]?.opts as { icon_color: number } | undefined
    expect(typeof optsRecord?.icon_color).toBe('number')
  })

  test("subsequent agents in the same team reuse that team's color", async () => {
    const a = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'a',
    })
    const b = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'b',
    })
    const { api, calls } = recordingApi()
    await ensureAgentTopic({
      db: env.db,
      paths: env.paths,
      api,
      chatId: CHAT_ID,
      agentId: a.id,
    })
    await ensureAgentTopic({
      db: env.db,
      paths: env.paths,
      api,
      chatId: CHAT_ID,
      agentId: b.id,
    })
    const colorA = (calls[0]?.opts as { icon_color: number } | undefined)?.icon_color
    const colorB = (calls[1]?.opts as { icon_color: number } | undefined)?.icon_color
    expect(colorA).toBe(colorB)
  })
})

describe("a new topic keeps Telegram's pace", () => {
  /** Telegram's pace on a clock the test moves; the directory's next tick stays real. */
  function paced(): void {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    _resetOutboundQueueForTest()
  }

  test('it is made in its turn, after what the group is still to be sent', async () => {
    paced()
    const agent = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId })
    const { api, calls } = recordingApi({ nextTopicId: 42 })
    // An Agent's reply in two parts is on its way.
    const sent: string[] = []
    void enqueueOutbound(CHAT_ID, async () => sent.push('part 1'))
    void enqueueOutbound(CHAT_ID, async () => sent.push('part 2'))

    const ensured = ensureAgentTopic({
      db: env.db,
      paths: env.paths,
      api,
      chatId: CHAT_ID,
      agentId: agent.id,
    })
    // One call a second in the group: the two parts, then the topic.
    await vi.advanceTimersByTimeAsync(1_999)
    expect(sent).toEqual(['part 1', 'part 2'])
    expect(calls).toHaveLength(0)
    expect(agentRepo.getTelegramTopicId(env.db, agent.id)).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toHaveLength(1)
    expect(await ensured).toMatchObject({ kind: 'ok', created: true, topicId: 42 })
    expect(agentRepo.getTelegramTopicId(env.db, agent.id)).toBe(42)
  })

  test("Telegram's flood control refusing it is waited out, and the topic is made then", async () => {
    paced()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const agent = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId })
    const attempts: number[] = []
    const start = Date.now()
    const api: TopicCreateApi = {
      async createForumTopic() {
        attempts.push(Date.now() - start)
        if (attempts.length === 1) throw tooManyRequests(12)
        return { message_thread_id: 77 }
      },
    }

    const ensured = ensureAgentTopic({
      db: env.db,
      paths: env.paths,
      api,
      chatId: CHAT_ID,
      agentId: agent.id,
    })
    ensured.catch(() => undefined) // looked at below
    await vi.advanceTimersByTimeAsync(11_999)
    expect(attempts).toEqual([0])
    await vi.advanceTimersByTimeAsync(1)
    expect(attempts).toEqual([0, 12_000])
    await expect(ensured).resolves.toMatchObject({ kind: 'ok', created: true, topicId: 77 })
    expect(agentRepo.getTelegramTopicId(env.db, agent.id)).toBe(77)
  })

  test('asked for twice while it waits, an Agent gets one topic', async () => {
    paced()
    const agent = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId })
    const { api, calls } = recordingApi({ nextTopicId: 42 })
    const args = { db: env.db, paths: env.paths, api, chatId: CHAT_ID, agentId: agent.id }
    // A message has just gone out: both wait for the group's next second.
    void enqueueOutbound(CHAT_ID, async () => 'a reply')

    const first = ensureAgentTopic(args)
    const second = ensureAgentTopic(args)
    await vi.advanceTimersByTimeAsync(999)
    expect(calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1_001)
    expect(await first).toMatchObject({ kind: 'ok', created: true, topicId: 42 })
    expect(await second).toMatchObject({ kind: 'ok', created: false, topicId: 42 })
    expect(calls).toHaveLength(1)
  })
})
