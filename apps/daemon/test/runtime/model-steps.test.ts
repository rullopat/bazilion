// What a turn's model is at (BAZ-164): asked, its server loading it, reading what it was sent,
// thinking, writing a reply or a call. Said by `followModel` from what Pi and the model's server
// say, at no cost in tokens or requests to a model.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ModelStep, ResolvedAgent } from '@bazilion/api-types'
import type { AgentSession, AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import { afterEach, expect, test } from 'vitest'
import { resolvePaths } from '../../src/core/paths.ts'
import { listModelRequests } from '../../src/lib/model-requests/index.ts'
import type { MemoryBackend } from '../../src/runtime/memory/types.ts'
import { followModel, promptProgress } from '../../src/runtime/pi/model-steps.ts'
import { createBazilionSession } from '../../src/runtime/pi/session.ts'
import { seedConversationTarget } from '../fixtures/conversation.ts'
import { type SwapStandIn, selector, startSwap } from '../lib/llama-swap-server.ts'
import { type MockServer, startMockServer } from './mock-server.ts'

const roots: string[] = []
let mock: MockServer | undefined
let swap: SwapStandIn | undefined
afterEach(async () => {
  await mock?.stop()
  await swap?.stop()
  mock = undefined
  swap = undefined
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

type Payload = NonNullable<AgentSession['agent']['onPayload']>
type Chunk = NonNullable<AgentSession['agent']['onProviderStreamEvent']>

const LOCAL = { provider: 'llamacpp', id: 'small', api: 'openai-completions' } as never
const HOSTED = { provider: 'anthropic', id: 'claude-test', api: 'anthropic-messages' } as never
const SWAP = { provider: 'llama-swap', id: 'small', api: 'openai-completions' } as never

/** Just what the follower touches of a session: its model, its hooks and its events. */
function fakeSession(model: unknown = LOCAL, piPayload?: Payload, piChunk?: Chunk) {
  const listeners: Array<(event: AgentSessionEvent) => void> = []
  const session = {
    model,
    agent: { onPayload: piPayload, onProviderStreamEvent: piChunk },
    subscribe(listener: (event: AgentSessionEvent) => void) {
      listeners.push(listener)
      return () => listeners.splice(listeners.indexOf(listener), 1)
    },
  }
  const emit = (event: unknown) => {
    for (const listener of [...listeners]) listener(event as AgentSessionEvent)
  }
  return { session: session as unknown as AgentSession, emit, listeners }
}

function heard(steps: ReturnType<typeof followModel>) {
  const said: ModelStep[] = []
  steps.listen((step) => said.push(step))
  return said
}

const update = (assistantMessageEvent: unknown) => ({
  type: 'message_update',
  assistantMessageEvent,
})
const assistantStart = { type: 'message_start', message: { role: 'assistant' } }
const assistantEnd = { type: 'message_end', message: { role: 'assistant' } }
const reading = (processed: number, total = 9000, cache = 1000, time_ms = processed) => ({
  choices: [{ index: 0, delta: {}, finish_reason: null }],
  prompt_progress: { total, cache, processed, time_ms },
})

test('a server’s word on how far it has read is taken as it is given', () => {
  expect(promptProgress(reading(5000))).toEqual({
    at: 'reading',
    total: 9000,
    cached: 1000,
    read: 5000,
    ms: 5000,
  })
  // Without what was cached or the time: none, and no pace.
  expect(promptProgress({ prompt_progress: { total: 10, processed: 4 } })).toEqual({
    at: 'reading',
    total: 10,
    cached: 0,
    read: 4,
    ms: 0,
  })
  expect(promptProgress({ choices: [] })).toBeNull()
  expect(promptProgress({ prompt_progress: { total: '10', processed: 4 } })).toBeNull()
  expect(promptProgress({ prompt_progress: { total: 10, processed: -1 } })).toBeNull()
  expect(promptProgress(null)).toBeNull()
})

test('a request is asked, read, thought about and answered, each said once', async () => {
  const { session, emit } = fakeSession()
  const steps = followModel(session)
  const said = heard(steps)
  const asked = { at: 'asked', model: { provider: 'llama.cpp', model: 'small' } }

  emit({ type: 'turn_start' })
  expect(said).toEqual([asked])
  // The server reads: said at each whole percent of what it reads anew, and no more often.
  const chunk = session.agent.onProviderStreamEvent as Chunk
  await chunk(reading(1000), LOCAL)
  await chunk(reading(1040), LOCAL)
  await chunk(reading(1079), LOCAL)
  await chunk(reading(5000), LOCAL)
  await chunk(reading(5001), LOCAL)
  await chunk(reading(9000), LOCAL)
  expect(said.slice(1)).toEqual([
    { at: 'reading', total: 9000, cached: 1000, read: 1000, ms: 1000 },
    { at: 'reading', total: 9000, cached: 1000, read: 5000, ms: 5000 },
    { at: 'reading', total: 9000, cached: 1000, read: 9000, ms: 9000 },
  ])
  emit(assistantStart)
  emit(update({ type: 'thinking_start' }))
  emit(update({ type: 'thinking_delta', delta: 'Hm' }))
  emit(update({ type: 'thinking_end' }))
  emit(update({ type: 'text_start' }))
  emit(update({ type: 'text_delta', delta: 'Done' }))
  emit(update({ type: 'text_end' }))
  emit(assistantEnd)
  expect(said.slice(4)).toEqual([{ at: 'thinking' }, { at: 'writing' }])

  // The next request of the turn is another wait, and is read from its own start.
  emit({ type: 'turn_start' })
  await chunk(reading(5000), LOCAL)
  expect(said.slice(6)).toEqual([
    asked,
    { at: 'reading', total: 9000, cached: 1000, read: 5000, ms: 5000 },
  ])
  // A server with everything at hand reads nothing anew: nothing to say a share of.
  emit({ type: 'turn_start' })
  await chunk(reading(9000, 9000, 9000), LOCAL)
  expect(said.slice(8)).toEqual([asked])
})

test('a call is said while it is written, with what it works on once that is whole', () => {
  const { session, emit } = fakeSession()
  const said = heard(followModel(session))
  emit({ type: 'turn_start' })
  const call = (name: string, args: Record<string, unknown>) => ({
    contentIndex: 0,
    partial: { content: [{ type: 'toolCall', id: 'c1', name, arguments: args }] },
  })
  emit(update({ type: 'toolcall_start', ...call('write', {}) }))
  // The path may still grow while it is the last thing written.
  emit(update({ type: 'toolcall_delta', ...call('write', { path: 'notes/pl' }) }))
  emit(update({ type: 'toolcall_delta', ...call('write', { path: 'notes/plan.md' }) }))
  emit(
    update({ type: 'toolcall_delta', ...call('write', { path: 'notes/plan.md', content: '#' }) }),
  )
  emit(
    update({
      type: 'toolcall_delta',
      ...call('write', { path: 'notes/plan.md', content: '# Plan' }),
    }),
  )
  emit(
    update({
      type: 'toolcall_end',
      contentIndex: 0,
      toolCall: { type: 'toolCall', id: 'c1', name: 'write', arguments: { path: 'notes/plan.md' } },
    }),
  )
  expect(said.slice(1)).toEqual([
    { at: 'calling', tool: 'write' },
    { at: 'calling', tool: 'write', target: 'notes/plan.md' },
  ])
})

test('a script is named by its first line as soon as that line is whole', () => {
  const { session, emit } = fakeSession()
  const said = heard(followModel(session))
  emit({ type: 'turn_start' })
  const script = (code: string, contentIndex = 0) => ({
    contentIndex,
    partial: {
      content: [
        ...Array.from({ length: contentIndex }, () => ({ type: 'text', text: 'First.' })),
        { type: 'toolCall', id: 'c1', name: 'codemode', arguments: { code } },
      ],
    },
  })
  emit(update({ type: 'toolcall_start', ...script('') }))
  emit(update({ type: 'toolcall_delta', ...script('// Compare the thr') }))
  emit(update({ type: 'toolcall_delta', ...script('// Compare the three offers\nconst a') }))
  emit(update({ type: 'toolcall_delta', ...script('// Compare the three offers\nconst a = 1') }))
  expect(said.slice(1)).toEqual([
    { at: 'calling', tool: 'codemode' },
    { at: 'calling', tool: 'codemode', target: 'Compare the three offers' },
  ])

  // A second call of the same reply is another call: said from its start.
  emit(update({ type: 'toolcall_start', ...script('', 1) }))
  emit(update({ type: 'toolcall_delta', ...script('const pages = []\n// then', 1) }))
  emit(
    update({
      type: 'toolcall_end',
      contentIndex: 1,
      toolCall: { type: 'toolCall', id: 'c2', name: 'codemode', arguments: { code: 'return 1' } },
    }),
  )
  expect(said.slice(3)).toEqual([{ at: 'calling', tool: 'codemode' }])

  // A first line that does not end is no caption while the script is written, however long
  // it gets; whole, the script says what there is of it.
  emit(assistantEnd)
  emit({ type: 'turn_start' })
  const endless = `// ${'x'.repeat(2000)}`
  emit(update({ type: 'toolcall_delta', ...script(endless) }))
  emit(update({ type: 'toolcall_delta', ...script(`${endless}\nreturn 1`) }))
  expect(said.at(-1)).toEqual({ at: 'calling', tool: 'codemode' })
  emit(
    update({
      type: 'toolcall_end',
      contentIndex: 0,
      toolCall: { type: 'toolCall', id: 'c3', name: 'codemode', arguments: { code: endless } },
    }),
  )
  expect(said.at(-1)).toMatchObject({ at: 'calling', tool: 'codemode' })
  expect((said.at(-1) as { target?: string }).target).toHaveLength(160)
})

test('a request that failed and is asked again says so', () => {
  const { session, emit } = fakeSession()
  const said = heard(followModel(session))
  emit({ type: 'turn_start' })
  emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 2, delayMs: 2000, errorMessage: 'x' })
  emit({ type: 'turn_start' })
  expect(said.map((step) => step.at)).toEqual(['asked', 'again', 'asked'])
  expect(said[1]).toEqual({ at: 'again', attempt: 1, of: 2 })
})

test('only a server that says how far it has read is asked to, before what records the request', async () => {
  const sent: unknown[] = []
  const pi: Payload = async (payload) => ({ ...(payload as object), store: false })
  const local = fakeSession(LOCAL, pi)
  const steps = followModel(local.session)
  // What records a request wraps the follower, and so sees the field.
  const followed = local.session.agent.onPayload as Payload
  local.session.agent.onPayload = async (payload, model) => {
    const body = await followed(payload, model)
    sent.push(body)
    return body
  }
  await local.session.agent.onPayload({ model: 'small', stream: true }, LOCAL)
  expect(sent).toEqual([{ model: 'small', stream: true, store: false, return_progress: true }])

  const hosted = fakeSession(HOSTED)
  followModel(hosted.session)
  expect(await hosted.session.agent.onPayload?.({ model: 'claude-test' }, HOSTED)).toEqual({
    model: 'claude-test',
  })
  // A body that is no object is passed on as it is.
  const plain = fakeSession(LOCAL)
  followModel(plain.session)
  expect(await plain.session.agent.onPayload?.('raw', LOCAL)).toBe('raw')
  expect(await plain.session.agent.onPayload?.(['a'], LOCAL)).toEqual(['a'])

  // Stopped: Pi's own hooks are back, and nothing more is said.
  const said = heard(steps)
  steps.stop()
  local.session.agent.onPayload = followed
  local.emit({ type: 'turn_start' })
  expect(said).toEqual([])
})

test('a listener that fails does not stop the others, and one that left hears no more', () => {
  const { session, emit } = fakeSession()
  const steps = followModel(session)
  const said: string[] = []
  steps.listen(() => {
    throw new Error('mine')
  })
  const leave = steps.listen((step) => said.push(step.at))
  emit({ type: 'turn_start' })
  leave()
  emit(update({ type: 'text_start' }))
  expect(said).toEqual(['asked'])
})

/** A llama-swap status stream the test feeds, as `swap-loading.test.ts` has it. */
function statusServer() {
  const encoder = new TextEncoder()
  const asked: string[] = []
  let feed: ReadableStreamDefaultController<Uint8Array> | undefined
  let open = 0
  const ask = (async (url: string, init?: RequestInit) => {
    asked.push(url)
    if (url.endsWith('/v1/models'))
      return Response.json({
        data: [
          { id: 'small-q4', meta: { llamaswap: { type: 'model', aliases: ['small'] } } },
          { id: 'large-q4', meta: { llamaswap: { type: 'model', aliases: [] } } },
        ],
      })
    open++
    // Let go by its reader, or broken off with the request: closed once either way.
    let closed = false
    const close = () => {
      if (!closed) open--
      closed = true
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        feed = controller
      },
      cancel: close,
    })
    const mine = feed
    init?.signal?.addEventListener('abort', () => {
      close()
      try {
        mine?.error(new Error('aborted'))
      } catch {
        // Already closed.
      }
    })
    return new Response(body)
  }) as typeof fetch
  const status = (models: unknown[]) =>
    feed?.enqueue(
      encoder.encode(
        `event:message\ndata:${JSON.stringify({ type: 'modelStatus', data: JSON.stringify(models) })}\n\n`,
      ),
    )
  return { ask, asked, status, open: () => open }
}

const server = { url: 'http://swap.test/v1', root: 'http://swap.test', headers: {} }
const settled = () => new Promise((resolve) => setTimeout(resolve, 20))

test('while llama-swap loads the model, the wait says the load, then goes on as before', async () => {
  const status = statusServer()
  const { session, emit } = fakeSession(SWAP)
  const said = heard(followModel(session, { swap: server, fetch: status.ask }))
  const asked = { at: 'asked', model: { provider: 'llama-swap', model: 'small' } }
  emit({ type: 'turn_start' })
  await settled()
  expect(status.asked.sort()).toEqual(['http://swap.test/api/events', 'http://swap.test/v1/models'])
  status.status([{ id: 'large-q4', state: 'stopping' }])
  status.status([
    { id: 'small-q4', state: 'starting', loadingMessage: 'Opening model', loadingProgress: 0 },
  ])
  status.status([
    { id: 'small-q4', state: 'starting', loadingMessage: 'Loading weights', loadingProgress: 0.05 },
  ])
  await settled()
  status.status([{ id: 'small-q4', state: 'ready' }])
  await settled()
  expect(said).toEqual([
    asked,
    { at: 'loading', model: 'small-q4', stage: 'Opening model', share: 0 },
    { at: 'loading', model: 'small-q4', stage: 'Loading weights', share: 0.05 },
    asked,
  ])
  // Loaded: the server's status is let go, and the reply comes as any other.
  expect(status.open()).toBe(0)
  emit(update({ type: 'text_start' }))
  expect(said.at(-1)).toEqual({ at: 'writing' })

  // The next request: the list is not asked again, and the first of the reply ends the watch.
  emit(assistantEnd)
  emit({ type: 'turn_start' })
  await settled()
  expect(status.asked.filter((url) => url.endsWith('/v1/models'))).toHaveLength(1)
  expect(status.open()).toBe(1)
  status.status([{ id: 'small-q4', state: 'starting' }])
  await settled()
  expect(said.at(-1)).toEqual({ at: 'loading', model: 'small-q4' })
  await (session.agent.onProviderStreamEvent as Chunk)({ choices: [] }, SWAP)
  await settled()
  expect(status.open()).toBe(0)
  expect(said.at(-1)).toEqual({ at: 'loading', model: 'small-q4' })
})

test('a load is watched only for a llama-swap model, and only while someone listens', async () => {
  const status = statusServer()
  // Nobody listens: a helper's session, a conversation's copy.
  const unheard = fakeSession(SWAP)
  followModel(unheard.session, { swap: server, fetch: status.ask })
  unheard.emit({ type: 'turn_start' })
  // The turn's fallback is on another provider: its requests are not llama-swap's.
  const other = fakeSession(LOCAL)
  heard(followModel(other.session, { swap: server, fetch: status.ask }))
  other.emit({ type: 'turn_start' })
  await settled()
  expect(status.asked).toEqual([])
})

function localAgent(agentDir: string, teamDir: string, model: string): ResolvedAgent {
  return {
    agent: {
      id: 'agent-1',
      profileId: 'profile-1',
      name: 'Agent One',
      modelOverride: model,
      fallbackModel: null,
      reasoningLevel: 'off',
      status: 'idle',
      dir: agentDir,
      teamId: 'team-1',
      telegramTopicId: null,
      telegramMirrorMode: 'minimal',
      telegramIconEmoji: null,
      createdAt: 0,
      archivedAt: null,
    },
    profile: {
      id: 'profile-1',
      name: 'Profile One',
      dir: join(agentDir, '..', '..', 'profiles', 'profile-1'),
      defaultModel: model,
      skillsMode: 'selected',
      reasoningLevel: 'medium',
      fallbackModel: null,
      abilityModels: {},
      createdAt: 0,
      updatedAt: 0,
    },
    model,
    reasoningLevel: 'off',
    team: {
      id: 'team-1',
      name: 'Team One',
      path: teamDir,
      memoryPath: join(teamDir, '..', 'memory'),
      userMd: '',
      telegramTopicNameFormat: null,
      policyMode: 'open',
      readsAboutYou: false,
      createdAt: 0,
    },
    aboutYou: null,
    abilityModels: {},
    skills: [],
    contextWindowSetting: 32_768,
  }
}

function memoryBackend(): MemoryBackend {
  const unused = async (): Promise<never> => {
    throw new Error('unused')
  }
  return {
    init: async () => {},
    read: unused,
    write: unused,
    search: async () => [],
    folders: async () => [],
    describeFolder: async () => [],
    list: async () => [],
    remove: async () => {},
  }
}

/** One turn of a real session, with the steps it said and what its server was sent. */
async function turn(model: string, env: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'bazilion-model-steps-'))
  roots.push(root)
  const paths = resolvePaths(root)
  const agentDir = paths.agentDir('agent-1')
  const teamDir = paths.teamDir('team-1')
  for (const path of [join(agentDir, 'sessions'), join(teamDir, 'memory')])
    mkdirSync(path, { recursive: true })
  const conversation = seedConversationTarget(join(agentDir, 'sessions'), teamDir)
  const handle = await createBazilionSession({
    agent: localAgent(agentDir, teamDir, model),
    paths,
    conversation,
    env: { BAZILION_BASH_SANDBOX: 'off', BAZILION_BASH_APPROVAL: 'off', ...env },
    memory: memoryBackend(),
    recordRequests: true,
  })
  const said: ModelStep[] = []
  handle.steps.listen((step) => said.push(step))
  try {
    await handle.session.prompt('Hello.')
    await handle.session.agent.waitForIdle()
  } finally {
    handle.dispose()
  }
  return { said, recorded: listModelRequests(agentDir, conversation.id), agentDir, conversation }
}

test('a llama.cpp server is asked how far it has read, and a turn says it', async () => {
  const bodies: Record<string, unknown>[] = []
  mock = await startMockServer(async (request) => {
    if (request.method === 'GET')
      return Response.json({ object: 'list', data: [{ id: 'test', object: 'model' }] })
    const body = (await request.json()) as Record<string, unknown>
    bodies.push(body)
    const chunk = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
    const progress = (processed: number) =>
      chunk({
        id: 'r1',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: null }],
        prompt_progress: { total: 4096, cache: 1024, processed, time_ms: processed - 1024 },
      })
    return new Response(
      (body.return_progress === true ? progress(1024) + progress(2560) + progress(4096) : '') +
        chunk({
          id: 'r1',
          object: 'chat.completion.chunk',
          choices: [
            { index: 0, delta: { role: 'assistant', content: 'Hi.' }, finish_reason: null },
          ],
        }) +
        chunk({
          id: 'r1',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 4096, completion_tokens: 2 },
        }) +
        'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    )
  })
  const { said, recorded } = await turn('llamacpp:test', { LLAMACPP_URL: `${mock.url}/v1` })
  expect(bodies).toHaveLength(1)
  expect(bodies[0]?.return_progress).toBe(true)
  expect(said).toEqual([
    { at: 'asked', model: { provider: 'llama.cpp', model: 'test' } },
    { at: 'reading', total: 4096, cached: 1024, read: 1024, ms: 0 },
    { at: 'reading', total: 4096, cached: 1024, read: 2560, ms: 1536 },
    { at: 'reading', total: 4096, cached: 1024, read: 4096, ms: 3072 },
    { at: 'writing' },
  ])
  // The reply is what it would be without the chunks that only say how far the server is.
  expect(recorded).toHaveLength(1)
  expect(recorded[0]?.reply).toMatchObject({ status: 200, stopReason: 'stop', error: null })
})

test('a server that says nothing of its reading is asked nothing more than before', async () => {
  const bodies: Record<string, unknown>[] = []
  mock = await startMockServer(async (request) => {
    if (request.method === 'GET')
      return Response.json({ object: 'list', data: [{ id: 'test', object: 'model' }] })
    bodies.push((await request.json()) as Record<string, unknown>)
    const chunk = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
    return new Response(
      chunk({
        id: 'r1',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { role: 'assistant', content: 'Hi.' }, finish_reason: null }],
      }) +
        chunk({
          id: 'r1',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        }) +
        'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    )
  })
  const { said } = await turn('lmstudio:test', { LMSTUDIO_URL: `${mock.url}/v1` })
  expect(bodies).toHaveLength(1)
  expect('return_progress' in (bodies[0] ?? {})).toBe(false)
  expect(said).toEqual([
    { at: 'asked', model: { provider: 'LM Studio', model: 'test' } },
    { at: 'writing' },
  ])
})

test('a turn on llama-swap says the load its server reports, then what the model reads', async () => {
  swap = await startSwap()
  swap.selectors = [selector('fast', ['chat', 'chat-1m'])]
  swap.loads = [
    [{ id: 'qwen4-35b-1m', state: 'stopping' }],
    [
      {
        id: 'qwen4-35b',
        state: 'starting',
        loadingMessage: 'Loading weights',
        loadingProgress: 0.05,
      },
    ],
    [{ id: 'qwen4-35b', state: 'ready' }],
  ]
  swap.reads = [
    { total: 2000, cache: 0, processed: 500, time_ms: 100 },
    { total: 2000, cache: 0, processed: 2000, time_ms: 400 },
  ]
  const { said } = await turn('llama-swap:fast', { LLAMA_SWAP_URL: swap.url })
  const asked = { at: 'asked', model: { provider: 'llama-swap', model: 'fast' } }
  expect(said).toEqual([
    asked,
    { at: 'loading', model: 'qwen4-35b', stage: 'Loading weights', share: 0.05 },
    asked,
    { at: 'reading', total: 2000, cached: 0, read: 500, ms: 100 },
    { at: 'reading', total: 2000, cached: 0, read: 2000, ms: 400 },
    { at: 'writing' },
  ])
  const chat = swap.received.find((request) => request.path === '/v1/chat/completions')
  expect(chat?.json?.return_progress).toBe(true)
  expect(swap.received.some((request) => request.path === '/api/events')).toBe(true)
})
