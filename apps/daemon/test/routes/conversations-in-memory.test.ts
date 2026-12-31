// The routes that change what a conversation holds, or remove an Agent, and the memory index
// that holds what conversations said (BAZ-156): it follows them by itself.

import { join } from 'node:path'
import type { MemorySearchStatus } from '@bazilion/api-types'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp } from '../../src/app.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as conversations from '../../src/core/repos/conversations.ts'
import * as providerModels from '../../src/core/repos/providerModels.ts'
import * as providerState from '../../src/core/repos/providerState.ts'
import * as webTokens from '../../src/core/repos/webTokens.ts'
import { unregisterAgent } from '../../src/lib/agent-cancel.ts'
import { syncConversations } from '../../src/lib/memory/conversations.ts'
import { closeMemory } from '../../src/lib/memory/service.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { seedConversationTarget } from '../fixtures/conversation.ts'

let env: TestEnv
let token: string
let agentId: string
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: token }),
}))

beforeEach(() => {
  env = makeTestEnv()
  for (const name of [
    'BAZILION_MEMORY_SEARCH',
    'BAZILION_MEMORY_EMBEDDINGS',
    'BAZILION_MEMORY_RERANKER',
  ]) {
    vi.stubEnv(name, undefined)
  }
  token = webTokens.create(env.db, 'test', { kind: 'bootstrap' }).token
  providerState.setEnabled(env.db, 'lmstudio', true)
  providerModels.replace(env.db, 'lmstudio', ['test'])
  createProfile(env.db, env.paths, { id: 'test', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'test', teamId: env.teamId }).id
})
afterEach(async () => {
  unregisterAgent(agentId)
  await closeMemory(env.db)
  env.cleanup()
  vi.unstubAllEnvs()
})

const api = (path: string, method = 'GET', body?: unknown) =>
  createApp().request(`/api${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

/** What the search holds of conversations now, as Setup is told. */
const held = async () =>
  ((await (await api('/config/memory-search')).json()) as MemorySearchStatus).conversations

/** The Agent's conversation: four messages, the first three of which a summary stands for. */
function summarized(): void {
  const directory = join(env.paths.agentDir(agentId), 'sessions')
  const target = seedConversationTarget(directory, env.paths.home)
  conversations.create(env.db, agentId, target.id, 'Ferry')
  const session = SessionManager.open(
    join(directory, `${target.id}.jsonl`),
    directory,
    env.paths.home,
  )
  const user = (text: string) =>
    session.appendMessage({ role: 'user', content: [{ type: 'text', text }], timestamp: 1 })
  user('The ferry leaves at 7:40 from the old harbour.')
  user('Book two seats on the upper deck.')
  user('And a place for the car.')
  const kept = user('What else do we need?')
  session.appendCompaction('A ferry was booked.', kept, 9_000)
}

test('Setup is told what the search holds of conversations', async () => {
  summarized()
  expect(await held()).toEqual({
    count: 0,
    messages: 0,
    inUse: 'keywords',
    notSent: [],
    waiting: 0,
  })
  await syncConversations(env.db, env.paths)
  // Every message of it, what the summary kept included.
  expect(await held()).toMatchObject({ count: 1, messages: 4 })
})

test('a conversation cut back in the web UI or the CLI loses its messages in the search', async () => {
  summarized()
  await syncConversations(env.db, env.paths)
  expect(await held()).toMatchObject({ count: 1, messages: 4 })
  const cut = await api(`/agents/${agentId}/chat/truncate`, 'POST', { keepCount: 1 })
  expect(await cut.json()).toEqual({ before: 4, after: 1 })
  // Nobody waits for it: the index follows the route, and holds the one message that is left.
  await expect.poll(held).toMatchObject({ count: 1, messages: 1 })
})

test('an Agent deleted takes what its conversations said out of the search', async () => {
  summarized()
  await syncConversations(env.db, env.paths)
  expect(await held()).toMatchObject({ count: 1, messages: 4 })
  expect((await api(`/agents/${agentId}`, 'DELETE')).status).toBe(204)
  expect(await held()).toMatchObject({ count: 0, messages: 0 })
})
