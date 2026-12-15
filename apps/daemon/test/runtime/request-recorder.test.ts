// Requests to the model, as the worker records them (BAZ-120): the body as Pi finally hands it to
// the provider's client, without the turn's credentials, each part kept once; then its answer.
// Recording never fails a turn.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedAgent } from '@bazilion/api-types'
import type { AgentSession, AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import { afterEach, expect, test } from 'vitest'
import { resolvePaths } from '../../src/core/paths.ts'
import { deleteModelRequests, listModelRequests } from '../../src/lib/model-requests/index.ts'
import type { MemoryBackend } from '../../src/runtime/memory/types.ts'
import { recordModelRequests } from '../../src/runtime/pi/request-recorder.ts'
import {
  appendRequestLine,
  lastRequestNumber,
  PARTS_DIR,
  plainJson,
  type RequestLine,
  readRequestLines,
  rebuildBody,
  requestsDir,
  type SentLine,
} from '../../src/runtime/pi/request-store.ts'
import { createBazilionSession } from '../../src/runtime/pi/session.ts'
import { seedConversationTarget } from '../fixtures/conversation.ts'
import { type MockServer, startMockServer } from './mock-server.ts'

const roots: string[] = []
let mock: MockServer | undefined
afterEach(async () => {
  await mock?.stop()
  mock = undefined
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'bazilion-request-recorder-'))
  roots.push(root)
  return root
}

type Payload = NonNullable<AgentSession['agent']['onPayload']>
type Response = NonNullable<AgentSession['agent']['onResponse']>
const MODEL = { provider: 'anthropic', id: 'claude-test', api: 'anthropic-messages' } as never

/** Just what the recorder touches of a session: its hooks and its events. */
function fakeSession(piPayload?: Payload) {
  const listeners: Array<(event: AgentSessionEvent) => void> = []
  const session = {
    agent: { onPayload: piPayload, onResponse: undefined as Response | undefined },
    subscribe(listener: (event: AgentSessionEvent) => void) {
      listeners.push(listener)
      return () => listeners.splice(listeners.indexOf(listener), 1)
    },
  }
  const emit = (event: unknown) => {
    for (const listener of listeners) listener(event as AgentSessionEvent)
  }
  return { session: session as unknown as AgentSession, emit, listeners }
}

const assistant = (usage: Record<string, number>, extra: Record<string, unknown> = {}) => ({
  role: 'assistant',
  content: [{ type: 'text', text: 'done' }],
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, ...usage },
  stopReason: 'stop',
  ...extra,
})

function body(messages: string[]) {
  return {
    model: 'claude-test',
    system: [{ type: 'text', text: 'You are a careful Agent.' }],
    tools: [
      { name: 'read', description: 'Read a file', input_schema: { type: 'object' } },
      { name: 'bash', description: 'Run a command', input_schema: { type: 'object' } },
    ],
    messages: messages.map((text) => ({ role: 'user', content: text })),
    max_tokens: 1000,
    stream: true,
  }
}

test("each request is kept as Pi finally sends it, its parts once, its body rebuilt exactly, without the turn's credentials", async () => {
  const dir = join(scratch(), 'agents', 'agent-1', 'requests', 'conversation-1')
  const secrets = ['sk-live-secret-value']
  // Pi's own hook may replace the body: what it returns is what is sent and what is kept.
  const piPayload: Payload = async (payload) => ({
    ...(payload as object),
    metadata: { replaced: true },
  })
  const { session, emit } = fakeSession(piPayload)
  let clock = 1_000
  const stop = recordModelRequests(session, { dir, secrets: () => secrets, now: () => clock })

  const first = body(['Use the key sk-live-secret-value for the upload.'])
  const returned = await session.agent.onPayload?.(first, MODEL)
  expect(returned).toEqual({ ...first, metadata: { replaced: true } })
  await session.agent.onResponse?.({ status: 200, headers: {} }, MODEL)
  clock = 1_400
  emit({ type: 'message_update', message: { role: 'assistant' } })
  emit({ type: 'message_update', message: { role: 'assistant' } })
  clock = 2_000
  emit({ type: 'message_end', message: assistant({ input: 50, output: 7, cacheWrite: 40 }) })

  // A token refreshed during the turn counts from then on.
  secrets.push('refreshed-token-value')
  const second = body([
    'Use the key sk-live-secret-value for the upload.',
    'And the token refreshed-token-value.',
  ])
  clock = 3_000
  await session.agent.onPayload?.(second, MODEL)
  clock = 3_500
  emit({ type: 'message_end', message: assistant({ input: 5, output: 3, cacheRead: 90 }) })
  stop()

  const lines = readRequestLines(dir)
  expect(lines.map((line) => [line.event, line.n])).toEqual([
    ['sent', 1],
    ['answered', 1],
    ['sent', 2],
    ['answered', 2],
  ])
  expect(lines[1]).toEqual({
    event: 'answered',
    n: 1,
    at: 2_000,
    firstTokenMs: 400,
    usage: { input: 50, output: 7, cacheRead: 0, cacheWrite: 40 },
    stopReason: 'stop',
    error: null,
    status: 200,
  })
  expect(lines[3]).toMatchObject({ firstTokenMs: null, status: null })
  const sent = lines.filter((line): line is SentLine => line.event === 'sent')
  expect(sent[0]).toMatchObject({
    at: 1_000,
    provider: 'anthropic',
    model: 'claude-test',
    api: 'anthropic-messages',
  })

  const rebuilt = sent.map((line) => rebuildBody(dir, line.body, new Map()))
  const redacted = (value: unknown) =>
    plainJson(value, (text) =>
      text
        .replaceAll('sk-live-secret-value', '[REDACTED]')
        .replaceAll('refreshed-token-value', '[REDACTED]'),
    )
  expect(JSON.stringify(rebuilt[0])).toBe(
    JSON.stringify(redacted({ ...first, metadata: { replaced: true } })),
  )
  expect(JSON.stringify(rebuilt[1])).toBe(
    JSON.stringify(redacted({ ...second, metadata: { replaced: true } })),
  )
  // The tools, the system block, the first message and the settings are kept once for both.
  const parts = readdirSync(join(dir, PARTS_DIR))
  const values = [
    'claude-test',
    { type: 'text', text: 'You are a careful Agent.' },
    ...first.tools,
    ...second.messages,
    1000,
    true,
    { replaced: true },
  ]
  expect(parts).toHaveLength(values.length)
  const everything = [
    readFileSync(join(dir, 'requests.jsonl'), 'utf8'),
    ...parts.map((part) => readFileSync(join(dir, PARTS_DIR, part), 'utf8')),
  ].join('\n')
  expect(everything).not.toContain('sk-live-secret-value')
  expect(everything).not.toContain('refreshed-token-value')
  expect(everything).toContain('[REDACTED]')
  // Kept for the owner alone, as the rest of the home.
  for (const part of parts)
    expect(readFileSync(join(dir, PARTS_DIR, part)).length).toBeGreaterThan(0)
  const { statSync } = await import('node:fs')
  expect(statSync(dir).mode & 0o777).toBe(0o700)
  expect(statSync(join(dir, 'requests.jsonl')).mode & 0o777).toBe(0o600)
  expect(statSync(join(dir, PARTS_DIR, parts[0] as string)).mode & 0o777).toBe(0o600)
  expect(lastRequestNumber(dir)).toBe(2)
})

test('a request sent again before its answer is a request of its own; binary data is kept as base64', async () => {
  const dir = join(scratch(), 'requests', 'conversation-1')
  const { session, emit } = fakeSession()
  recordModelRequests(session, { dir, secrets: () => [], now: () => 5 })
  const image = { image: { format: 'png', source: { bytes: new Uint8Array([1, 2, 3]) } } }
  await session.agent.onPayload?.({ messages: [{ role: 'user', content: [image] }] }, MODEL)
  await session.agent.onResponse?.({ status: 400, headers: {} }, MODEL)
  await session.agent.onPayload?.({ messages: [{ role: 'user', content: ['again'] }] }, MODEL)
  await session.agent.onResponse?.({ status: 200, headers: {} }, MODEL)
  emit({ type: 'message_end', message: assistant({ input: 1, output: 1 }) })
  // Another turn's requests of the same conversation go on from there.
  const later = fakeSession()
  recordModelRequests(later.session, { dir, secrets: () => [], now: () => 6 })
  await later.session.agent.onPayload?.({ messages: [] }, MODEL)

  const lines = readRequestLines(dir)
  expect(lines.map((line: RequestLine) => [line.event, line.n])).toEqual([
    ['sent', 1],
    ['answered', 1],
    ['sent', 2],
    ['answered', 2],
    ['sent', 3],
  ])
  expect(lines[1]).toMatchObject({ error: 'Sent again before an answer came', status: 400 })
  expect(lines[3]).toMatchObject({ error: null, status: 200, usage: { input: 1, output: 1 } })
  const kept = rebuildBody(dir, (lines[0] as SentLine).body, new Map())
  expect(kept).toEqual({
    messages: [
      { role: 'user', content: [{ image: { format: 'png', source: { bytes: 'AQID' } } }] },
    ],
  })
})

test('a request that cannot be kept goes out all the same, and the failure is said once', async () => {
  const root = scratch()
  // A file where the folder should be: nothing can be written under it.
  writeFileSync(join(root, 'requests'), 'not a folder')
  const warnings: string[] = []
  const piPayload: Payload = async () => ({ replaced: true })
  const { session, emit } = fakeSession(piPayload)
  recordModelRequests(session, {
    dir: join(root, 'requests', 'conversation-1'),
    secrets: () => [],
    warn: (message) => warnings.push(message),
  })
  for (const _ of [1, 2]) {
    await expect(session.agent.onPayload?.({ model: 'x' }, MODEL)).resolves.toEqual({
      replaced: true,
    })
    emit({ type: 'message_end', message: assistant({ output: 1 }) })
  }
  expect(warnings).toHaveLength(1)
  expect(warnings[0]).toContain('Requests to the model are not being recorded')
})

test('the requests deleted during a turn start again from 1', async () => {
  const dir = join(scratch(), 'requests', 'conversation-1')
  const { session } = fakeSession()
  recordModelRequests(session, { dir, secrets: () => [] })
  await session.agent.onPayload?.(body(['one']), MODEL)
  rmSync(dir, { recursive: true, force: true })
  await session.agent.onPayload?.(body(['one', 'two']), MODEL)
  const lines = readRequestLines(dir)
  expect(lines.map((line) => line.n)).toEqual([1])
  expect(rebuildBody(dir, (lines[0] as SentLine).body, new Map())).toEqual(body(['one', 'two']))
})

test('a turn records what it sends a real provider, and the next turn starts as it did', async () => {
  const requests: unknown[] = []
  mock = await startMockServer(async (request) => {
    if (!request.url.endsWith('/chat/completions')) return new Response('none', { status: 404 })
    requests.push(await request.json())
    const chunk = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
    return new Response(
      chunk({
        id: 'r1',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }],
      }) +
        chunk({
          id: 'r1',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: {
            prompt_tokens: 1200,
            completion_tokens: 4,
            prompt_tokens_details: { cached_tokens: requests.length > 1 ? 1100 : 0 },
          },
        }) +
        'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    )
  })
  const root = scratch()
  const paths = resolvePaths(root)
  const agentDir = paths.agentDir('agent-1')
  const teamDir = paths.teamDir('team-1')
  for (const path of [join(agentDir, 'sessions'), join(teamDir, 'memory')])
    mkdirSync(path, { recursive: true })
  const conversation = seedConversationTarget(join(agentDir, 'sessions'), teamDir)
  const turn = async (text: string) => {
    const handle = await createBazilionSession({
      agent: localAgent(agentDir, teamDir),
      paths,
      conversation,
      env: {
        BAZILION_BASH_SANDBOX: 'off',
        BAZILION_BASH_APPROVAL: 'off',
        LLAMACPP_URL: `${mock?.url}/v1`,
        LAUNCH_API_KEY: 'launch-secret-fixture-value',
      },
      memory: memoryBackend(),
      recordRequests: true,
    })
    try {
      await handle.session.prompt(text)
      await handle.session.agent.waitForIdle()
    } finally {
      handle.dispose()
    }
  }
  await turn('Upload it with launch-secret-fixture-value.')
  await turn('Now write the post.')

  expect(requests).toHaveLength(2)
  // The provider got the key; what is kept does not hold it.
  expect(JSON.stringify(requests[0])).toContain('launch-secret-fixture-value')
  const dir = join(agentDir, 'requests', conversation.id)
  const kept = readdirSync(join(dir, PARTS_DIR))
    .map((part) => readFileSync(join(dir, PARTS_DIR, part), 'utf8'))
    .join('\n')
  expect(kept).not.toContain('launch-secret-fixture-value')
  expect(kept).toContain('Upload it with [REDACTED].')

  const listed = listModelRequests(agentDir, conversation.id)
  expect(listed).toHaveLength(2)
  expect(listed[0]).toMatchObject({
    n: 1,
    provider: 'llamacpp',
    model: 'test',
    api: 'openai-completions',
    start: { kind: 'first' },
    messages: 1,
    reply: {
      status: 200,
      stopReason: 'stop',
      error: null,
      usage: { input: 1200, output: 4, cacheRead: 0 },
    },
  })
  expect(listed[0]?.tools).toBeGreaterThan(0)
  expect(listed[0]?.reply?.firstTokenMs).toEqual(expect.any(Number))
  // The next turn's request starts as this one did: same tools, same system prompt.
  expect(listed[1]).toMatchObject({
    n: 2,
    start: { kind: 'kept' },
    messages: 3,
    reply: { usage: { input: 100, cacheRead: 1100 } },
  })
})

test('an answer that comes after its request was deleted goes with it, and makes no folder again', async () => {
  const agentDir = scratch()
  const dir = requestsDir(agentDir, 'conversation-1')
  const { session, emit } = fakeSession()
  const warnings: string[] = []
  recordModelRequests(session, { dir, secrets: () => [], warn: (text) => warnings.push(text) })
  await session.agent.onPayload?.(body(['one']), MODEL)
  expect(deleteModelRequests(agentDir, 'conversation-1')).toBe(1)
  emit({ type: 'message_end', message: assistant({ input: 1, output: 1 }) })
  expect(existsSync(dir)).toBe(false)
  // Nor does the answer of one sent again before its answer came.
  await session.agent.onPayload?.(body(['one', 'two']), MODEL)
  expect(deleteModelRequests(agentDir, 'conversation-1')).toBe(1)
  await session.agent.onPayload?.(body(['one', 'two', 'three']), MODEL)
  expect(readRequestLines(dir).map((line) => [line.event, line.n])).toEqual([['sent', 1]])
  rmSync(dir, { recursive: true })
  emit({ type: 'message_end', message: assistant({ input: 1, output: 1 }) })
  expect(existsSync(dir)).toBe(false)
  expect(warnings).toEqual([])
})

test('a request kept while its folder is deleted goes with it; the next starts a new folder whole', async () => {
  const agentDir = scratch()
  const dir = requestsDir(agentDir, 'conversation-1')
  const { session, emit } = fakeSession()
  const warnings: string[] = []
  let deleteNow = false
  recordModelRequests(session, {
    dir,
    // Asked for while the request is being kept, after its folder was found.
    secrets: () => {
      if (deleteNow) deleteModelRequests(agentDir, 'conversation-1')
      deleteNow = false
      return []
    },
    warn: (text) => warnings.push(text),
  })
  await session.agent.onPayload?.(body(['one']), MODEL)
  emit({ type: 'message_end', message: assistant({ input: 1, output: 1 }) })
  deleteNow = true
  await session.agent.onPayload?.(body(['one', 'two']), MODEL)
  emit({ type: 'message_end', message: assistant({ input: 1, output: 1 }) })
  expect(existsSync(dir)).toBe(false)
  await session.agent.onPayload?.(body(['one', 'two', 'three']), MODEL)
  emit({ type: 'message_end', message: assistant({ input: 1, output: 1 }) })
  expect(warnings).toEqual([])
  const lines = readRequestLines(dir)
  expect(lines.map((line) => [line.event, line.n])).toEqual([
    ['sent', 1],
    ['answered', 1],
  ])
  // Every part of it is in the new folder: none is taken for kept because the old one had it.
  expect(rebuildBody(dir, (lines[0] as SentLine).body, new Map())).toEqual(
    body(['one', 'two', 'three']),
  )
})

test('a folder made again by someone else is noticed: nothing written before is taken for kept', async () => {
  const root = scratch()
  const dir = join(root, 'requests', 'conversation-1')
  const { session, emit } = fakeSession()
  recordModelRequests(session, { dir, secrets: () => [] })
  await session.agent.onPayload?.(body(['one']), MODEL)
  emit({ type: 'message_end', message: assistant({ input: 1, output: 1 }) })
  await session.agent.onPayload?.(body(['one', 'two']), MODEL)
  // Replaced while the answer to request 2 was coming: another folder, under the same name.
  renameSync(dir, join(root, 'requests', 'elsewhere'))
  mkdirSync(dir)
  emit({ type: 'message_end', message: assistant({ input: 1, output: 1 }) })
  await session.agent.onPayload?.(body(['one', 'two', 'three']), MODEL)
  const lines = readRequestLines(dir)
  expect(lines.map((line) => [line.event, line.n])).toEqual([['sent', 1]])
  expect(rebuildBody(dir, (lines[0] as SentLine).body, new Map())).toEqual(
    body(['one', 'two', 'three']),
  )
})

test('a failure status from an attempt the client retried is not the status of an answer that came', async () => {
  const dir = join(scratch(), 'requests', 'conversation-1')
  const { session, emit } = fakeSession()
  recordModelRequests(session, { dir, secrets: () => [] })
  const attempt = async (statuses: number[], end: Record<string, unknown>, streamed: boolean) => {
    await session.agent.onPayload?.(body(['one']), MODEL)
    for (const status of statuses) await session.agent.onResponse?.({ status, headers: {} }, MODEL)
    if (streamed) emit({ type: 'message_update', message: { role: 'assistant' } })
    emit({ type: 'message_end', message: assistant({ input: 1, output: 1 }, end) })
  }
  // Google's client: the failed attempts are reported, the one that answered is not.
  await attempt([429, 503], {}, true)
  // Anthropic's and OpenAI's: the one that answered is reported last.
  await attempt([429, 200], {}, true)
  // It failed: the status is the answer's.
  await attempt([400], { stopReason: 'error', errorMessage: 'Bad request' }, false)
  // Stopped while waiting to try again: the failure is the last that was heard of it.
  await attempt([429], { stopReason: 'aborted', errorMessage: 'Request was aborted' }, false)
  // Stopped after it began to stream: an attempt had answered.
  await attempt([429], { stopReason: 'aborted', errorMessage: 'Request was aborted' }, true)
  const answers = readRequestLines(dir).filter((line) => line.event === 'answered')
  expect(answers.map((line) => line.status)).toEqual([null, 200, 400, 429, null])
})

test('a line a stopped worker cut short does not swallow the next', () => {
  const dir = join(scratch(), 'requests', 'conversation-1')
  mkdirSync(dir, { recursive: true })
  const sent = (n: number): SentLine => ({
    event: 'sent',
    n,
    at: n,
    provider: 'p',
    model: 'm',
    api: 'a',
    body: [],
  })
  writeFileSync(
    join(dir, 'requests.jsonl'),
    `${JSON.stringify(sent(1))}\n${JSON.stringify(sent(2)).slice(0, 30)}`,
  )
  expect(lastRequestNumber(dir)).toBe(1)
  appendRequestLine(dir, sent(2))
  appendRequestLine(dir, {
    event: 'answered',
    n: 2,
    at: 4,
    firstTokenMs: null,
    usage: null,
    stopReason: 'stop',
    error: null,
    status: 200,
  })
  expect(readRequestLines(dir).map((line) => `${line.event}:${line.n}`)).toEqual([
    'sent:1',
    'sent:2',
    'answered:2',
  ])
  expect(lastRequestNumber(dir)).toBe(2)
})

function localAgent(agentDir: string, teamDir: string): ResolvedAgent {
  return {
    agent: {
      id: 'agent-1',
      profileId: 'profile-1',
      name: 'Agent One',
      modelOverride: 'llamacpp:test',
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
      defaultModel: 'llamacpp:test',
      skillsMode: 'selected',
      reasoningLevel: 'medium',
      fallbackModel: null,
      createdAt: 0,
      updatedAt: 0,
    },
    model: 'llamacpp:test',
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
    skills: [],
    contextWindowSetting: 32_768,
  }
}

function memoryBackend(): MemoryBackend {
  return {
    init: async () => {},
    read: async () => {
      throw new Error('unused')
    },
    write: async () => {
      throw new Error('unused')
    },
    search: async () => [],
    folders: async () => [],
    describeFolder: async () => [],
    list: async () => [],
    remove: async () => {},
  }
}
