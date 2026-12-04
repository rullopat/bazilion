// The requests to the model of a conversation over HTTP (BAZ-120): listed with whether they are
// being recorded, read one by one, deleted.

import { existsSync } from 'node:fs'
import type {
  Conversation,
  ModelRequestListResponse,
  ModelRequestResponse,
} from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp } from '../../src/app.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as providerModels from '../../src/core/repos/providerModels.ts'
import * as providerState from '../../src/core/repos/providerState.ts'
import * as webTokens from '../../src/core/repos/webTokens.ts'
import { unregisterAgent } from '../../src/lib/agent-cancel.ts'
import {
  appendRequestLine,
  makePrivateDir,
  requestsDir,
  storeBody,
} from '../../src/runtime/pi/request-store.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
let token: string
let agentId: string
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: token }),
}))
beforeEach(() => {
  env = makeTestEnv()
  token = webTokens.create(env.db, 'test', { kind: 'bootstrap' }).token
  providerState.setEnabled(env.db, 'lmstudio', true)
  providerModels.replace(env.db, 'lmstudio', ['test'])
  createProfile(env.db, env.paths, { id: 'test', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'test', teamId: env.teamId }).id
})
afterEach(() => {
  unregisterAgent(agentId)
  env.cleanup()
})

function request(path: string, method = 'GET', body?: unknown) {
  return createApp().request(path, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

const picture = Buffer.from('twelve bytes').toString('base64')

/** Two requests of a conversation, as the worker keeps them: the second adds a message. */
function recordTwo(conversationId: string): string {
  const dir = requestsDir(env.paths.agentDir(agentId), conversationId)
  makePrivateDir(dir)
  const known = new Set<string>()
  const body = (messages: unknown[]) => ({
    model: 'test',
    messages: [{ role: 'system', content: 'You are an Agent.' }, ...messages],
    stream: true,
  })
  const first = {
    role: 'user',
    content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${picture}` } }],
  }
  for (const [n, messages] of [
    [first],
    [first, { role: 'assistant', content: 'A cat.' }],
  ].entries())
    appendRequestLine(dir, {
      event: 'sent',
      n: n + 1,
      at: 1_000 + n,
      provider: 'lmstudio',
      model: 'test',
      api: 'openai-completions',
      body: storeBody(dir, body(messages), known),
    })
  return dir
}

test('a conversation’s requests are listed, read and deleted; an unknown one is not found', async () => {
  const created = await request(`/api/agents/${agentId}/conversations`, 'POST', {})
  const conversation = (await created.json()) as Conversation
  const base = `/api/agents/${agentId}/conversations/${conversation.id}/requests`

  // Nothing recorded, and recording is off until the owner turns it on.
  let listed = await request(base)
  expect(listed.status).toBe(200)
  expect(await listed.json()).toEqual({ recording: false, requests: [] })
  const set = await request('/api/config/fields/BAZILION_RECORD_REQUESTS', 'PUT', {
    value: 'true',
  })
  expect(set.status).toBe(200)
  const refused = await request('/api/config/fields/BAZILION_RECORD_REQUESTS', 'PUT', {
    value: 'sometimes',
  })
  expect(refused.status).toBe(400)

  const dir = recordTwo(conversation.id)
  listed = await request(base)
  const list = (await listed.json()) as ModelRequestListResponse
  expect(list.recording).toBe(true)
  expect(list.requests.map((item) => [item.n, item.start.kind, item.messages])).toEqual([
    [1, 'first', 1],
    [2, 'kept', 2],
  ])

  const one = (await (await request(`${base}/1`)).json()) as ModelRequestResponse
  expect(one.request.n).toBe(1)
  expect(JSON.stringify(one.payload)).toContain('[image/png, 12 bytes, left out]')
  expect(JSON.stringify(one.payload)).not.toContain(picture)
  const whole = (await (await request(`${base}/1?images=true`)).json()) as ModelRequestResponse
  expect(JSON.stringify(whole.payload)).toContain(picture)
  const two = (await (await request(`${base}/2`)).json()) as ModelRequestResponse
  expect(two.items.map((item) => [item.label, item.status])).toEqual([
    ['System prompt', 'same'],
    ['1 · user', 'same'],
    ['2 · assistant', 'added'],
    ['model', 'same'],
    ['stream', 'same'],
  ])
  expect(two.change).toBeNull()

  for (const path of [`${base}/3`, `${base}/0`, `${base}/one`])
    expect((await request(path)).status, path).toBe(404)
  const elsewhere = `/api/agents/${agentId}/conversations/no-such-conversation/requests`
  expect((await request(elsewhere)).status).toBe(404)
  expect((await request(`${elsewhere}/1`)).status).toBe(404)
  expect((await request(elsewhere, 'DELETE')).status).toBe(404)
  expect(
    (await request(`/api/agents/no-such-agent/conversations/${conversation.id}/requests`)).status,
  ).toBe(404)

  const deleted = await request(base, 'DELETE')
  expect(await deleted.json()).toEqual({ deleted: 2 })
  expect(existsSync(dir)).toBe(false)
  expect(await (await request(base)).json()).toEqual({ recording: true, requests: [] })
})
