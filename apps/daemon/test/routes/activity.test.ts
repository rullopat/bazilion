import {
  type ActivityResponse,
  type AgentActivity,
  type ModelStep,
  type ScriptCall,
  stepTarget,
} from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp } from '../../src/app.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import * as providerModels from '../../src/core/repos/providerModels.ts'
import * as providerState from '../../src/core/repos/providerState.ts'
import * as results from '../../src/core/repos/results.ts'
import * as queue from '../../src/core/repos/user-queue.ts'
import * as webTokens from '../../src/core/repos/webTokens.ts'
import { noteCallModel, noteTurnEnd, noteTurnFrame, readActivity } from '../../src/lib/activity.ts'
import { registerAgent, unregisterAgent } from '../../src/lib/agent-cancel.ts'
import { startConversation } from '../../src/lib/conversation-target.ts'
import { questionRegistry } from '../../src/lib/questions.ts'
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
  // The first-run gate opens once a provider has a model.
  providerState.setEnabled(env.db, 'lmstudio', true)
  providerModels.replace(env.db, 'lmstudio', ['test'])
  createProfile(env.db, env.paths, { id: 'worker', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'worker', teamId: env.teamId }).id
})
afterEach(() => {
  noteTurnEnd(agentId)
  unregisterAgent(agentId)
  env.cleanup()
})

async function activity(): Promise<AgentActivity[]> {
  const response = await createApp().request('/api/activity', {
    headers: { authorization: `Bearer ${token}` },
  })
  expect(response.status).toBe(200)
  return ((await response.json()) as ActivityResponse).agents
}

test('an idle Agent with nothing produced reads as such; archived Agents are left out', async () => {
  expect((await createApp().request('/api/activity')).status).toBe(401)
  const archived = spawnAgent(env.db, env.paths, { profileId: 'worker', teamId: env.teamId }).id
  agentRepo.archive(env.db, archived)
  expect(await activity()).toEqual([
    {
      agentId,
      teamId: env.teamId,
      working: false,
      now: null,
      summarizing: false,
      questions: 0,
      approvals: 0,
      queuePaused: false,
      followUps: 0,
      jobs: 0,
      helpers: 0,
      lastActivityAt: null,
      results: 0,
      lastResultAt: null,
    },
  ])
})

test('a running turn shows the call that runs, and nothing once it ends', async () => {
  registerAgent(agentId, new AbortController())
  expect(await activity()).toMatchObject([{ working: true, now: null }])
  const call = (name: string, args: object, id = 'call') =>
    noteTurnFrame(agentId, {
      kind: 'event',
      event: { type: 'tool_call', id, name, arguments: JSON.stringify(args) },
    })
  call('bash', { command: 'ls site' })
  call('write', { path: 'site/theme.js', content: 'const a = 1' })
  // Frames that say nothing of what the turn is at leave it alone.
  noteTurnFrame(agentId, { kind: 'event', event: { type: 'assistant_delta', delta: 'done' } })
  expect(await activity()).toMatchObject([
    { working: true, now: { at: 'tool', tool: 'write', target: 'site/theme.js' } },
  ])
  noteTurnEnd(agentId)
  unregisterAgent(agentId)
  expect(await activity()).toMatchObject([{ working: false, now: null }])
})

const model = (step: ModelStep, at?: number) =>
  noteTurnFrame(agentId, { kind: 'event', event: { type: 'model', step } }, at)
const nowAt = (at: number) => readActivity(env.db, env.paths, at)[0]?.now

test('a turn says what its model is at, and how long it has waited for it', () => {
  registerAgent(agentId, new AbortController())
  const asked = { at: 'asked', model: { provider: 'llama-swap', model: 'small' } } as const
  model(asked, 10_000)
  expect(nowAt(10_400)).toEqual({ ...asked, waited: 0 })
  expect(nowAt(22_900)).toEqual({ ...asked, waited: 12 })
  // A load is part of the same wait, and so is the asking that follows it.
  model({ at: 'loading', model: 'small-q4', stage: 'Loading weights' }, 15_000)
  expect(nowAt(70_000)).toEqual({
    at: 'loading',
    model: 'small-q4',
    stage: 'Loading weights',
    waited: 60,
  })
  model(asked, 80_000)
  expect(nowAt(81_000)).toEqual({ ...asked, waited: 71 })
  // What came of the reply is no wait: it says how far it is by itself.
  const reading = { at: 'reading', total: 9000, cached: 1000, read: 5000, ms: 2000 } as const
  model(reading, 82_000)
  expect(nowAt(90_000)).toEqual(reading)
  model({ at: 'thinking' }, 91_000)
  expect(nowAt(99_000)).toEqual({ at: 'thinking' })
  // The next request is another wait, from its own start.
  model(asked, 100_000)
  expect(nowAt(103_000)).toEqual({ ...asked, waited: 3 })
})

test('a call that ended leaves the turn at what it says next, or at a call still running', () => {
  registerAgent(agentId, new AbortController())
  const call = (id: string, name: string, args: object) =>
    noteTurnFrame(agentId, {
      kind: 'event',
      event: { type: 'tool_call', id, name, arguments: JSON.stringify(args) },
    })
  const ended = (id: string, name: string) =>
    noteTurnFrame(agentId, {
      kind: 'event',
      event: { type: 'tool_result', id, name, result: 'ok' },
    })
  call('a', 'web_fetch', { url: 'https://example.com/a' })
  call('b', 'web_fetch', { url: 'https://example.com/b' })
  ended('b', 'web_fetch')
  expect(nowAt(0)).toEqual({ at: 'tool', tool: 'web_fetch', target: 'https://example.com/a' })
  ended('a', 'web_fetch')
  // Nothing runs: the model is asked next, and says so.
  model({ at: 'asked', model: { model: 'small' } }, 1_000)
  expect(nowAt(1_000)).toMatchObject({ at: 'asked' })
  model({ at: 'calling', tool: 'write', target: 'notes.md' }, 2_000)
  expect(nowAt(2_000)).toEqual({ at: 'calling', tool: 'write', target: 'notes.md' })
})

test('a script is named by what it says it is for, with the call it is making', () => {
  registerAgent(agentId, new AbortController())
  const code = '// Compare the three offers\nconst pages = await tools.web_fetch({ url })'
  noteTurnFrame(agentId, {
    kind: 'event',
    event: { type: 'tool_call', id: 's', name: 'codemode', arguments: JSON.stringify({ code }) },
  })
  expect(nowAt(0)).toEqual({ at: 'tool', tool: 'codemode', target: 'Compare the three offers' })
  const progress = (calls: ScriptCall[]) =>
    noteTurnFrame(agentId, {
      kind: 'event',
      event: { type: 'tool_progress', id: 's', name: 'codemode', output: '…', calls },
    })
  progress([
    { name: 'web_fetch', status: 'ok', target: 'https://example.com/a' },
    { name: 'web_fetch', status: 'running', target: 'https://example.com/b' },
  ])
  expect(nowAt(0)).toEqual({
    at: 'tool',
    tool: 'codemode',
    target: 'Compare the three offers',
    inside: { tool: 'web_fetch', target: 'https://example.com/b' },
  })
  progress([
    { name: 'web_fetch', status: 'ok', target: 'https://example.com/a' },
    { name: 'web_fetch', status: 'ok', target: 'https://example.com/b' },
  ])
  expect(nowAt(0)).toEqual({ at: 'tool', tool: 'codemode', target: 'Compare the three offers' })
  // A script that says nothing of itself has no target.
  noteTurnFrame(agentId, {
    kind: 'event',
    event: {
      type: 'tool_call',
      id: 't',
      name: 'codemode',
      arguments: JSON.stringify({ code: 'return 1' }),
    },
  })
  expect(nowAt(0)).toEqual({ at: 'tool', tool: 'codemode', target: null })
})

test('a call that asks a model of its own names it, whichever is heard of first', () => {
  registerAgent(agentId, new AbortController())
  model({ at: 'asked', model: { model: 'small' } }, 0)
  // The host hears of the call before the feed does: what it says waits for the call.
  noteCallModel(agentId, 'p', { model: 'qwen-image-2', loading: { stage: 'Loading weights' } })
  expect(nowAt(0)).toMatchObject({ at: 'asked' })
  noteTurnFrame(agentId, {
    kind: 'event',
    event: { type: 'tool_call', id: 'p', name: 'image_generate', arguments: '{"prompt":"A fox"}' },
  })
  expect(nowAt(0)).toEqual({
    at: 'tool',
    tool: 'image_generate',
    target: null,
    asks: { model: 'qwen-image-2', loading: { stage: 'Loading weights' } },
  })
  noteCallModel(agentId, 'p', { model: 'image' })
  expect(nowAt(0)).toMatchObject({ asks: { model: 'image' } })
  // Another call's model is not this one's, and a call with its answer asks none.
  noteCallModel(agentId, 'other', { model: 'tts' })
  expect(nowAt(0)).toMatchObject({ asks: { model: 'image' } })
  noteCallModel(agentId, 'p', null)
  expect(nowAt(0)).toEqual({ at: 'tool', tool: 'image_generate', target: null })
  // What a host says after the call ended, or of an Agent without a turn, is kept nowhere.
  noteTurnFrame(agentId, {
    kind: 'event',
    event: { type: 'tool_result', id: 'p', name: 'image_generate', result: 'saved' },
  })
  noteTurnEnd(agentId)
  unregisterAgent(agentId)
  noteCallModel(agentId, 'late', { model: 'image' })
  registerAgent(agentId, new AbortController())
  noteTurnFrame(agentId, {
    kind: 'event',
    event: { type: 'tool_call', id: 'late', name: 'image_generate', arguments: '{}' },
  })
  expect(nowAt(0)).toEqual({ at: 'tool', tool: 'image_generate', target: null })
})

test('a summary within a turn is what the turn is at, until it ends', () => {
  registerAgent(agentId, new AbortController())
  noteTurnFrame(agentId, { kind: 'event', event: { type: 'compaction', state: 'running' } })
  expect(nowAt(0)).toEqual({ at: 'summary' })
  noteTurnFrame(agentId, { kind: 'event', event: { type: 'compaction', state: 'done' } })
  expect(nowAt(0)).toBeNull()
})

test('questions, a paused queue, results and the last conversation change are counted', async () => {
  const before = Date.now()
  const conversation = startConversation(env.db, env.paths, agentId)
  const { question } = questionRegistry.ask(
    { agentId, conversationId: conversation.id },
    {
      questions: [
        {
          prompt: 'Staging or production?',
          choices: [{ label: 'Staging' }, { label: 'Production' }],
        },
      ],
    },
  )
  queue.add(env.db, {
    agentId,
    conversationId: conversation.id,
    message: 'later',
    attachments: [],
  })
  queue.setPaused(env.db, agentId, true)
  results.publish(env.db, {
    teamId: env.teamId,
    agentId,
    conversationId: conversation.id,
    toolCallId: 'call',
    name: 'cover.png',
    mimeType: 'image/png',
    bytes: Buffer.from([137, 80, 78, 71]),
  })
  try {
    const [entry] = await activity()
    expect(entry).toMatchObject({
      questions: 1,
      approvals: 0,
      queuePaused: true,
      followUps: 1,
      results: 1,
    })
    expect(entry?.lastResultAt).toBeGreaterThanOrEqual(before)
    // File times have a coarser clock than Date.now().
    expect(entry?.lastActivityAt).toBeGreaterThanOrEqual(before - 2_000)
  } finally {
    questionRegistry.answer(agentId, question.id, { kind: 'skip' })
  }
  // A paused queue with nothing waiting is not worth a marker.
  for (const item of queue.list(env.db, agentId).items) queue.remove(env.db, agentId, item.id)
  expect(await activity()).toMatchObject([{ questions: 0, queuePaused: false }])
})

test('a step names what its tool works on', () => {
  expect(stepTarget('{"path":"site/index.html","content":"x"}')).toBe('site/index.html')
  expect(stepTarget('{"command":"git status\\ngit diff"}')).toBe('git status')
  expect(stepTarget('{"url":"https://example.com/a"}')).toBe('https://example.com/a')
  expect(stepTarget(JSON.stringify({ command: 'x'.repeat(400) }))).toHaveLength(160)
  expect(stepTarget('{"full_page":true}')).toBeNull()
  expect(stepTarget('not json')).toBeNull()
  // A script's calls are kept by the start of their arguments, which may be cut short.
  expect(stepTarget('{"url":"https://example.com/a","headers":{"accept":"text/h...')).toBe(
    'https://example.com/a',
  )
  expect(stepTarget('{"query":"offers for the spring c...')).toBe('offers for the spring c…')
  expect(stepTarget('{"command":"printf \\"a\\\\nb\\""}'.slice(0, 23))).toBe('printf "a…')
})
