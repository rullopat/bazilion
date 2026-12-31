import type { UserQueueItem } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp } from '../../src/app.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as providerModels from '../../src/core/repos/providerModels.ts'
import * as providerState from '../../src/core/repos/providerState.ts'
import * as queue from '../../src/core/repos/user-queue.ts'
import * as webTokens from '../../src/core/repos/webTokens.ts'
import { registerAgent, releaseAgent, unregisterAgent } from '../../src/lib/agent-cancel.ts'
import { _resetRunningTurnsForTest, turnStarts } from '../../src/lib/running-turns.ts'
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
  _resetRunningTurnsForTest()
  env.cleanup()
})
function request(path = '', method = 'GET', body?: unknown, agent = agentId) {
  return createApp().request(`/api/agents/${agent}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}
const input = {
  message: 'queued text',
  attachments: [{ name: 'source.txt', mimeType: 'text/plain', data: 'eA==' }],
}

test('list, add, edit and remove follow-ups; New conversation is not blocked by them', async () => {
  expect((await createApp().request(`/api/agents/${agentId}/queue`)).status).toBe(401)
  const accepted = await request('/queue', 'POST', input)
  expect(accepted.status).toBe(202)
  expect(accepted.headers.get('cache-control')).toBe('no-store')
  const item = (await accepted.json()) as UserQueueItem
  expect(item).toMatchObject({
    status: 'pending',
    text: 'queued text',
    attachments: [{ name: 'source.txt', byteLength: 1 }],
  })
  expect(await (await request('/queue')).json()).toMatchObject({
    paused: false,
    turnActive: false,
    items: [{ id: item.id }],
  })
  expect((await request('/conversations', 'POST', {})).status).toBe(200)
  // Editing replaces the text; the attachments stay.
  const edited = await request(`/queue/${item.id}`, 'PATCH', { message: 'edited', attachments: [] })
  expect(await edited.json()).toMatchObject({
    text: 'edited',
    attachments: [{ name: 'source.txt' }],
  })
  // The CLI may name the Agent by an id prefix.
  expect(
    await (await request('/queue', 'GET', undefined, agentId.slice(0, 8))).json(),
  ).toMatchObject({ items: [{ id: item.id }] })
  expect((await request(`/queue/${item.id}`, 'DELETE')).status).toBe(200)
  expect(await (await request('/queue')).json()).toMatchObject({ items: [] })
  expect((await request(`/queue/${item.id}`, 'DELETE')).status).toBe(409)
  expect((await request('/queue', 'POST', { message: '', attachments: [] })).status).toBe(400)
  expect((await request('/queue', 'GET', undefined, 'missing')).status).toBe(404)
})

test('a running follow-up cannot be edited or removed', async () => {
  const item = (await (await request('/queue', 'POST', input)).json()) as UserQueueItem
  queue.claim(env.db, agentId)
  expect((await request(`/queue/${item.id}`, 'PATCH', { message: 'late' })).status).toBe(409)
  expect((await request(`/queue/${item.id}`, 'DELETE')).status).toBe(409)
})

test('the list reports a running turn, and Stop cancels a running follow-up', async () => {
  expect(await (await request('/queue')).json()).toEqual({
    paused: false,
    turnActive: false,
    items: [],
  })
  const running = (await (await request('/queue', 'POST', input)).json()) as UserQueueItem
  const waiting = (await (await request('/queue', 'POST', input)).json()) as UserQueueItem
  // The pump claims the head and runs it as a turn of the Agent, like any other turn.
  queue.claim(env.db, agentId)
  const controller = new AbortController()
  registerAgent(agentId, controller)
  expect(await (await request('/queue')).json()).toMatchObject({
    turnActive: true,
    items: [
      { id: running.id, status: 'running' },
      { id: waiting.id, status: 'pending' },
    ],
  })
  expect(await (await request('/cancel', 'POST')).json()).toEqual({
    cancelled: true,
    queuePaused: true,
  })
  expect(controller.signal.aborted).toBe(true)
  unregisterAgent(agentId)
  expect(await (await request('/queue')).json()).toMatchObject({ paused: true, turnActive: false })
})

test('the list names the turn that runs for whoever would join it; a summary or a change holds the Agent without one', async () => {
  const list = async () => (await (await request('/queue')).json()) as Record<string, unknown>
  // A turn of the Agent's own: a page that shows its conversation joins it.
  const turn = turnStarts(
    agentId,
    { id: 'turn-1', conversationId: 'conversation-1' },
    async () => ({
      text: '',
    }),
  )
  registerAgent(agentId, new AbortController())
  expect(await list()).toMatchObject({
    turnActive: true,
    turn: { id: 'turn-1', conversationId: 'conversation-1', startedAt: expect.any(Number) },
  })
  expect(await list()).not.toHaveProperty('summarizing')
  turn.ends()
  unregisterAgent(agentId)

  // Its conversation summarized ahead of time: at work, with no turn to join or to tell. What
  // is given up frees its Agent at once (lib/summaries-ahead.ts).
  const summary = new AbortController()
  summary.signal.addEventListener('abort', () => releaseAgent(agentId, summary))
  registerAgent(agentId, summary, { hold: { busy: 'summarizing its conversation' } })
  const summarized = await list()
  expect(summarized).toMatchObject({ turnActive: true, summarizing: true })
  expect(summarized).not.toHaveProperty('turn')
  // What is sent meanwhile waits behind it, and a turn of its own is refused with why.
  expect((await request('/queue', 'POST', input)).status).toBe(202)
  const refused = await request('/chat', 'POST', { message: 'now' })
  expect(refused.status).toBe(409)
  expect(await refused.json()).toMatchObject({
    error: 'The Agent is busy summarizing its conversation.',
  })
  // Stop ends it, and the follow-up behind it is not held back.
  expect(await (await request('/cancel', 'POST')).json()).toEqual({
    cancelled: true,
    queuePaused: false,
  })
  expect(await list()).toMatchObject({ turnActive: false, paused: false })
  expect(await list()).not.toHaveProperty('summarizing')

  // A change the owner makes (a compaction by hand, an archive): busy, and nothing to join.
  const { runAgentLifecycleMutation } = await import('../../src/lib/agent-cancel.ts')
  await runAgentLifecycleMutation(agentId, async () => {
    const changing = await list()
    expect(changing).toMatchObject({ turnActive: true })
    expect(changing).not.toHaveProperty('turn')
    expect(changing).not.toHaveProperty('summarizing')
  })
})

test('invalid input gets its own message', async () => {
  const item = (await (await request('/queue', 'POST', { message: 'text only' })).json()) as {
    id: string
  }
  const missing = await request(`/queue/${item.id}`, 'PATCH', {})
  expect(missing.status).toBe(400)
  expect(await missing.json()).toEqual({ error: 'message must be a string' })
  const emptied = await request(`/queue/${item.id}`, 'PATCH', { message: ' ' })
  expect(await emptied.json()).toMatchObject({ error: 'Follow-up is empty' })
  expect(queue.get(env.db, agentId, item.id)?.text).toBe('text only')
  const malformed = await createApp().request(`/api/agents/${agentId}/queue`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: '{not json',
  })
  // A body that is not JSON carries no message.
  expect(malformed.status).toBe(400)
  expect(await malformed.json()).toEqual({ error: 'message must be a string' })
})

test('pause and resume; Stop pauses the queue only when follow-ups wait', async () => {
  expect(await (await request('/queue/control', 'POST', { paused: true })).json()).toEqual({
    paused: true,
  })
  expect(queue.isPaused(env.db, agentId)).toBe(true)
  await request('/queue/control', 'POST', { paused: false })
  expect((await request('/queue/control', 'POST', {})).status).toBe(400)

  expect((await request('/cancel', 'POST')).status).toBe(409)
  const controller = new AbortController()
  registerAgent(agentId, controller)
  expect(await (await request('/cancel', 'POST')).json()).toEqual({
    cancelled: true,
    queuePaused: false,
  })
  expect(controller.signal.aborted).toBe(true)
  await request('/queue', 'POST', input)
  expect(await (await request('/cancel', 'POST')).json()).toEqual({
    cancelled: true,
    queuePaused: true,
  })
  expect(queue.isPaused(env.db, agentId)).toBe(true)
})
