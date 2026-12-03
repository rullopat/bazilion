// What a busy, helped or archived Agent refuses: archiving a busy Agent leaves its helpers alone,
// a conversation a helper still writes to cannot be continued, an archived Agent runs no turn.

import type { Conversation } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp } from '../../src/app.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import * as providerModels from '../../src/core/repos/providerModels.ts'
import * as providerState from '../../src/core/repos/providerState.ts'
import * as webTokens from '../../src/core/repos/webTokens.ts'
import { registerAgent, unregisterAgent } from '../../src/lib/agent-cancel.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
let token: string
let agentId: string
const helpers = vi.hoisted(() => ({ stopped: [] as string[], writing: new Set<string>() }))
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: token }),
}))
vi.mock('../../src/lib/helpers.ts', async (original) => ({
  ...(await original<typeof import('../../src/lib/helpers.ts')>()),
  stopAgentHelpers: async (id: string) => {
    helpers.stopped.push(id)
  },
  helperWritesTo: (_agent: string, conversation: string) => helpers.writing.has(conversation),
}))
beforeEach(() => {
  env = makeTestEnv()
  token = webTokens.create(env.db, 'test', { kind: 'bootstrap' }).token
  providerState.setEnabled(env.db, 'lmstudio', true)
  providerModels.replace(env.db, 'lmstudio', ['test'])
  createProfile(env.db, env.paths, { id: 'test', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'test', teamId: env.teamId }).id
  helpers.stopped.length = 0
  helpers.writing.clear()
})
afterEach(() => {
  unregisterAgent(agentId)
  env.cleanup()
})

function request(path: string, method = 'GET', body?: unknown) {
  return createApp().request(`/api/agents/${agentId}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

test('archiving a busy Agent is refused before its helpers are stopped', async () => {
  registerAgent(agentId, new AbortController())
  expect((await request('/archive', 'POST')).status).toBe(409)
  expect(helpers.stopped).toEqual([])
  expect(agentRepo.get(env.db, agentId)?.status).not.toBe('archived')
  unregisterAgent(agentId)
  expect((await request('/archive', 'POST')).status).toBe(204)
  expect(helpers.stopped).toEqual([agentId])
})

test('a conversation a helper still writes to cannot be continued', async () => {
  const started = (await (await request('/conversations', 'POST', {})).json()) as Conversation
  const helped = (await (await request('/conversations', 'POST', {})).json()) as Conversation
  helpers.writing.add(helped.id)
  const refused = await request(`/conversations/${helped.id}/select`, 'POST')
  expect(refused.status).toBe(409)
  expect(await refused.text()).toContain('A helper is still working in that conversation')
  expect((await request(`/conversations/${started.id}/select`, 'POST')).status).toBe(200)
  helpers.writing.clear()
  expect((await request(`/conversations/${helped.id}/select`, 'POST')).status).toBe(200)
})

test('an archived Agent runs no turn, whoever asks', async () => {
  expect((await request('/archive', 'POST')).status).toBe(204)
  const chat = await request('/chat', 'POST', { message: 'hello' })
  expect(chat.status).toBe(409)
  expect(await chat.text()).toContain('The Agent is archived')
})
