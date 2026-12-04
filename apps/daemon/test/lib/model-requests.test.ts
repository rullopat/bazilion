// Requests to the model read back (BAZ-120): each API's body taken apart into tools, system
// prompt, messages and settings, and each request's start compared with the one before it, the
// way a provider's prompt cache reuses it.

import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import {
  deleteModelRequests,
  listModelRequests,
  readModelRequest,
  recordingRequests,
} from '../../src/lib/model-requests/index.ts'
import {
  appendRequestLine,
  makePrivateDir,
  requestsDir,
  storeBody,
} from '../../src/runtime/pi/request-store.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** An Agent's folder with the requests of one conversation kept in it, as the worker keeps them. */
function conversation(
  api: string,
  bodies: unknown[],
  options: { models?: string[]; answers?: boolean } = {},
) {
  const agentDir = mkdtempSync(join(tmpdir(), 'bazilion-model-requests-'))
  roots.push(agentDir)
  const dir = requestsDir(agentDir, 'conversation-1')
  makePrivateDir(dir)
  const known = new Set<string>()
  bodies.forEach((body, index) => {
    const n = index + 1
    appendRequestLine(dir, {
      event: 'sent',
      n,
      at: 1_000 * n,
      provider: 'test-provider',
      model: options.models?.[index] ?? 'test-model',
      api,
      body: storeBody(dir, body, known),
    })
    if (options.answers !== false)
      appendRequestLine(dir, {
        event: 'answered',
        n,
        at: 1_000 * n + 500,
        firstTokenMs: 100,
        usage: { input: 10, output: 2, cacheRead: 90, cacheWrite: 0 },
        stopReason: 'stop',
        error: null,
        status: 200,
      })
  })
  return { agentDir, list: () => listModelRequests(agentDir, 'conversation-1') }
}

const anthropicTool = (name: string, description: string) => ({
  name,
  description,
  input_schema: { type: 'object', properties: {} },
})
const ephemeral = { type: 'ephemeral' }

/** An Anthropic body as pi-ai builds it: the cache marker on the last tool, system and newest message. */
function anthropic(messages: string[], schedule = 'Add a schedule.') {
  const last = messages.length - 1
  return {
    model: 'claude-test',
    messages: messages.map((text, index) =>
      index === last
        ? { role: 'user', content: [{ type: 'text', text, cache_control: ephemeral }] }
        : { role: index % 2 ? 'assistant' : 'user', content: text },
    ),
    max_tokens: 4096,
    stream: true,
    system: [{ type: 'text', text: 'You are an Agent.', cache_control: ephemeral }],
    tools: [
      anthropicTool('read', 'Read a file.'),
      { ...anthropicTool('schedule_add', schedule), cache_control: ephemeral },
    ],
  }
}

test('Anthropic: the cache markers that move with each request are not a change; a tool that changed is', () => {
  const { list, agentDir } = conversation('anthropic-messages', [
    anthropic(['hello']),
    anthropic(['hello', 'hi', 'next']),
    anthropic(['hello', 'hi', 'next', 'ok', 'more'], 'Add a schedule. It is now 10:02.'),
  ])
  const requests = list()
  expect(requests.map((request) => request.start)).toEqual([
    { kind: 'first' },
    { kind: 'kept' },
    {
      kind: 'changed',
      part: 'tools',
      path: ['tools', 'schedule_add', 'description'],
      keptShare: expect.any(Number),
    },
  ])
  const share = requests[2]?.start.kind === 'changed' ? requests[2].start.keptShare : -1
  expect(share).toBeGreaterThan(0)
  expect(share).toBeLessThan(0.5)
  expect(requests[1]).toMatchObject({
    n: 2,
    sentAt: 2_000,
    api: 'anthropic-messages',
    tools: 2,
    messages: 3,
    reply: {
      endedAt: 2_500,
      firstTokenMs: 100,
      usage: { input: 10, output: 2, cacheRead: 90, cacheWrite: 0 },
      stopReason: 'stop',
      error: null,
      status: 200,
    },
  })
  expect(requests[1]?.chars.tools).toBe(JSON.stringify(anthropic(['x']).tools).length - 3)

  const detail = readModelRequest(agentDir, 'conversation-1', 3)
  expect(detail?.change).toEqual({
    previous: 2,
    part: 'tools',
    path: ['tools', 'schedule_add', 'description'],
    before: 'Add a schedule.',
    after: 'Add a schedule. It is now 10:02.',
  })
  expect(detail?.items.map((item) => [item.part, item.label, item.pointer, item.status])).toEqual([
    ['tools', 'read', '/tools/0', 'same'],
    ['tools', 'schedule_add', '/tools/1', 'changed'],
    ['system', 'System prompt', '/system/0', 'same'],
    ['messages', '1 · user', '/messages/0', 'same'],
    ['messages', '2 · assistant', '/messages/1', 'same'],
    // The newest message of the request before lost its marker: the same message.
    ['messages', '3 · user', '/messages/2', 'same'],
    ['messages', '4 · assistant', '/messages/3', 'added'],
    ['messages', '5 · user', '/messages/4', 'added'],
    ['settings', 'model', '/model', 'same'],
    ['settings', 'max_tokens', '/max_tokens', 'same'],
    ['settings', 'stream', '/stream', 'same'],
  ])
  expect(detail?.items[0]?.chars).toBe(JSON.stringify(anthropicTool('read', 'Read a file.')).length)
  expect(detail?.payload).toEqual(
    anthropic(['hello', 'hi', 'next', 'ok', 'more'], 'Add a schedule. It is now 10:02.'),
  )
  expect(
    readModelRequest(agentDir, 'conversation-1', 1)?.items.every((item) => item.status === 'added'),
  ).toBe(true)
  expect(readModelRequest(agentDir, 'conversation-1', 4)).toBeNull()
})

test('OpenAI chat completions and Mistral: the system prompt is the first message; a setting changes, not the start', () => {
  for (const api of ['openai-completions', 'mistral-conversations']) {
    const chat = (messages: string[], maxTokens: number) => ({
      model: 'qwen',
      messages: [
        { role: 'system', content: 'You are an Agent.' },
        ...messages.map((content, index) => ({
          role: index % 2 ? 'assistant' : 'user',
          content,
        })),
      ],
      stream: true,
      max_tokens: maxTokens,
      tools: [
        { type: 'function', function: { name: 'read', description: 'Read', parameters: {} } },
      ],
    })
    const { list, agentDir } = conversation(api, [
      chat(['hello'], 100),
      chat(['hello', 'hi', 'go'], 200),
    ])
    expect(list().map((request) => request.start.kind)).toEqual(['first', 'kept'])
    const detail = readModelRequest(agentDir, 'conversation-1', 2)
    expect(detail?.items.map((item) => [item.part, item.label, item.status])).toEqual([
      ['tools', 'read', 'same'],
      ['system', 'System prompt', 'same'],
      ['messages', '1 · user', 'same'],
      ['messages', '2 · assistant', 'added'],
      ['messages', '3 · user', 'added'],
      ['settings', 'model', 'same'],
      ['settings', 'stream', 'same'],
      ['settings', 'max_tokens', 'changed'],
    ])
  }
})

test('OpenAI Responses and Codex: instructions and the leading developer item are the system prompt', () => {
  const responses = (instructions: string, input: string[]) => ({
    model: 'gpt-test',
    instructions,
    input: [
      { role: 'developer', content: [{ type: 'input_text', text: 'You are an Agent.' }] },
      ...input.map((text) => ({ role: 'user', content: [{ type: 'input_text', text }] })),
      { type: 'function_call', call_id: 'c1', name: 'read', arguments: '{}' },
    ],
    tools: [{ type: 'function', name: 'read', description: 'Read', parameters: {} }],
    stream: true,
  })
  const { list, agentDir } = conversation('openai-codex-responses', [
    responses('Be brief.', ['hello']),
    responses('Be thorough.', ['hello']),
  ])
  expect(list()[1]?.start).toMatchObject({
    kind: 'changed',
    part: 'system',
    path: ['system', 'Instructions'],
  })
  expect(
    readModelRequest(agentDir, 'conversation-1', 1)?.items.map((item) => [item.part, item.label]),
  ).toEqual([
    ['tools', 'read'],
    ['system', 'Instructions'],
    ['system', 'System prompt'],
    ['messages', '1 · user'],
    ['messages', '2 · function_call'],
    ['settings', 'model'],
    ['settings', 'stream'],
  ])
})

test('Google: the tools are the function declarations, the system prompt and settings are in config', () => {
  const google = (description: string, contents: string[]) => ({
    model: 'gemini-test',
    contents: contents.map((text) => ({ role: 'user', parts: [{ text }] })),
    config: {
      temperature: 1,
      systemInstruction: 'You are an Agent.',
      tools: [
        {
          functionDeclarations: [
            { name: 'read', description: 'Read', parametersJsonSchema: {} },
            { name: 'schedule_add', description, parametersJsonSchema: {} },
          ],
        },
      ],
      automaticContinuation: false,
    },
  })
  const { list, agentDir } = conversation('google-generative-ai', [
    google('Add.', ['one']),
    google('Add.', ['one', 'two']),
    google('Add, now.', ['one', 'two']),
  ])
  expect(list().map((request) => request.start)).toEqual([
    { kind: 'first' },
    { kind: 'kept' },
    expect.objectContaining({ path: ['tools', 'schedule_add', 'description'] }),
  ])
  expect(
    readModelRequest(agentDir, 'conversation-1', 2)?.items.map((item) => [
      item.part,
      item.label,
      item.pointer,
    ]),
  ).toEqual([
    ['tools', 'read', '/config/tools/0/functionDeclarations/0'],
    ['tools', 'schedule_add', '/config/tools/0/functionDeclarations/1'],
    ['system', 'System prompt', '/config/systemInstruction'],
    ['messages', '1 · user', '/contents/0'],
    ['messages', '2 · user', '/contents/1'],
    ['settings', 'model', '/model'],
    ['settings', 'temperature', '/config/temperature'],
    ['settings', 'automaticContinuation', '/config/automaticContinuation'],
  ])
})

test('Bedrock: cache points are sent, but neither counted nor compared', () => {
  const point = { cachePoint: { type: 'default' } }
  const bedrock = (messages: string[]) => ({
    modelId: 'claude-on-bedrock',
    messages: messages.map((text, index) => ({
      role: 'user',
      content: index === messages.length - 1 ? [{ text }, point] : [{ text }],
    })),
    system: [{ text: 'You are an Agent.' }, point],
    inferenceConfig: { maxTokens: 100 },
    toolConfig: {
      tools: [{ toolSpec: { name: 'read', description: 'Read', inputSchema: { json: {} } } }],
      toolChoice: { auto: {} },
    },
  })
  const { list, agentDir } = conversation('bedrock-converse-stream', [
    bedrock(['one']),
    bedrock(['one', 'two']),
  ])
  const requests = list()
  expect(requests.map((request) => request.start.kind)).toEqual(['first', 'kept'])
  expect(requests[1]).toMatchObject({ tools: 1, messages: 2 })
  expect(
    readModelRequest(agentDir, 'conversation-1', 2)?.items.map((item) => [
      item.part,
      item.label,
      item.status,
    ]),
  ).toEqual([
    ['tools', 'read', 'same'],
    ['system', 'System prompt', 'same'],
    ['system', 'cache point', 'same'],
    ['messages', '1 · user', 'same'],
    ['messages', '2 · user', 'added'],
    ['settings', 'modelId', 'same'],
    ['settings', 'inferenceConfig', 'same'],
    ['settings', 'toolChoice', 'same'],
  ])
})

test("Pi's own messages API: the leading system message holds the tools and the prompt", () => {
  const pi = (messages: string[]) => ({
    model: 'pi-test',
    context: {
      messages: [
        {
          role: 'system',
          content: 'You are an Agent.',
          toolsAdded: [{ name: 'read', description: 'Read', parameters: {} }],
        },
        ...messages.map((text) => ({ role: 'user', content: text, timestamp: 1 })),
      ],
    },
    options: { maxTokens: 100 },
  })
  const { list, agentDir } = conversation('pi-messages', [pi(['one']), pi(['one', 'two'])])
  expect(list().map((request) => request.start.kind)).toEqual(['first', 'kept'])
  expect(
    readModelRequest(agentDir, 'conversation-1', 2)?.items.map((item) => [item.part, item.pointer]),
  ).toEqual([
    ['tools', '/context/messages/0/toolsAdded/0'],
    ['system', '/context/messages/0/content'],
    ['messages', '/context/messages/1'],
    ['messages', '/context/messages/2'],
    ['settings', '/model'],
    ['settings', '/options'],
  ])
})

test('another model starts afresh; a shorter conversation (after a compaction) changed at its messages', () => {
  const chat = (messages: string[]) => ({
    model: 'm',
    messages: messages.map((content) => ({ role: 'user', content })),
  })
  const { list, agentDir } = conversation(
    'openai-completions',
    [chat(['a', 'b', 'c']), chat(['a', 'b', 'c', 'd']), chat(['summary', 'e']), chat(['summary'])],
    { models: ['model-a', 'model-b', 'model-b', 'model-b'] },
  )
  expect(list().map((request) => request.start)).toEqual([
    { kind: 'first' },
    { kind: 'model', previous: 'test-provider:model-a' },
    {
      kind: 'changed',
      part: 'messages',
      path: ['messages', '1 · user', 'content'],
      keptShare: expect.any(Number),
    },
    {
      kind: 'changed',
      part: 'messages',
      path: ['messages', '2 · user'],
      keptShare: 1,
    },
  ])
  expect(readModelRequest(agentDir, 'conversation-1', 3)?.change).toEqual({
    previous: 2,
    part: 'messages',
    path: ['messages', '1 · user', 'content'],
    before: 'a',
    after: 'summary',
  })
  expect(readModelRequest(agentDir, 'conversation-1', 4)?.change).toMatchObject({
    path: ['messages', '2 · user'],
    before: { role: 'user', content: 'e' },
    after: null,
  })
})

test('pictures in a served body are a note of their type and size, in each API’s form, unless asked for whole', () => {
  const png = Buffer.from('a picture of twelve bytes').toString('base64')
  const body = {
    model: 'm',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${png}` } },
          { inlineData: { mimeType: 'image/webp', data: png } },
          { image: { format: 'gif', source: { bytes: png } } },
          { type: 'image', mimeType: 'image/png', data: png },
          { type: 'text', text: 'data: not a picture' },
        ],
      },
    ],
  }
  const { agentDir } = conversation('anthropic-messages', [body])
  const note = (type: string) => `[${type}, 25 bytes, left out]`
  expect(readModelRequest(agentDir, 'conversation-1', 1)?.payload).toEqual({
    model: 'm',
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: note('image/png') },
          },
          { type: 'image_url', image_url: { url: note('image/jpeg') } },
          { inlineData: { mimeType: 'image/webp', data: note('image/webp') } },
          { image: { format: 'gif', source: { bytes: note('gif') } } },
          { type: 'image', mimeType: 'image/png', data: note('image/png') },
          { type: 'text', text: 'data: not a picture' },
        ],
      },
    ],
  })
  expect(readModelRequest(agentDir, 'conversation-1', 1, { images: true })?.payload).toEqual(body)
  // A request's size counts its pictures whole: they are sent.
  expect(listModelRequests(agentDir, 'conversation-1')[0]?.chars.messages).toBe(
    JSON.stringify(body.messages[0]).length,
  )
})

test('a request whose parts are gone is left out; deleting removes them all', () => {
  const answered = conversation('openai-completions', [{ model: 'a' }, { model: 'b' }], {
    answers: false,
  })
  expect(answered.list().map((request) => [request.n, request.reply])).toEqual([
    [1, null],
    [2, null],
  ])
  const { agentDir, list } = conversation('openai-completions', [{ model: 'a' }, { model: 'b' }])
  rmSync(join(requestsDir(agentDir, 'conversation-1'), 'parts'), { recursive: true })
  expect(list()).toEqual([])
  expect(readModelRequest(agentDir, 'conversation-1', 1)).toBeNull()
  expect(deleteModelRequests(agentDir, 'conversation-1')).toBe(2)
  expect(list()).toEqual([])
  expect(deleteModelRequests(agentDir, 'conversation-1')).toBe(0)
  expect(() => listModelRequests(agentDir, '..')).toThrow()
})

// Where a request starts differently, part by part: an item gone, added or changed is found where
// it is, and told as it was sent.

const tool = (name: string) => ({ name, description: `Use ${name}.`, input_schema: {} })
const length = (value: unknown) => JSON.stringify(value).length

/** The first and second request of an Anthropic conversation, compared. */
function anthropicChange(
  first: Record<string, unknown>,
  second: Record<string, unknown>,
  api = 'anthropic-messages',
) {
  const base = { model: 'm', messages: [{ role: 'user', content: 'hi' }] }
  const { agentDir, list } = conversation(api, [
    { ...base, ...first },
    { ...base, ...second },
  ])
  return { start: list()[1]?.start, detail: readModelRequest(agentDir, 'conversation-1', 2) }
}

test('a tool gone from the end of the tools is the difference, at that tool, before its value', () => {
  const { start, detail } = anthropicChange(
    { tools: [tool('a'), tool('b'), tool('c')] },
    { tools: [tool('a'), tool('b')] },
  )
  expect(start).toMatchObject({ kind: 'changed', part: 'tools', path: ['tools', 'c'] })
  expect(detail?.change).toEqual({
    previous: 1,
    part: 'tools',
    path: ['tools', 'c'],
    before: tool('c'),
    after: null,
  })
})

test('a system block gone is the difference at the system prompt, not at the first message', () => {
  const block = (text: string) => ({ type: 'text', text })
  const { start, detail } = anthropicChange(
    { system: [block('You are an Agent.'), block('Be brief.')] },
    { system: [block('You are an Agent.')] },
  )
  expect(start).toMatchObject({ part: 'system', path: ['system', 'System prompt · 2'] })
  expect(detail?.change).toMatchObject({ before: block('Be brief.'), after: null })
})

test('a tool added in the middle is the difference where it is, with what was there before', () => {
  const { start, detail } = anthropicChange(
    { tools: [tool('a'), tool('c')] },
    { tools: [tool('a'), tool('b'), tool('c')] },
  )
  expect(start).toMatchObject({ part: 'tools', path: ['tools', 'b'] })
  expect(detail?.change).toMatchObject({ before: tool('c'), after: tool('b') })
  // Only the first tool comes before it.
  const user = length({ role: 'user', content: [{ type: 'text', text: 'hi' }] })
  expect(start?.kind === 'changed' && start.keptShare).toBeCloseTo(
    length(tool('a')) / (length(tool('a')) + length(tool('b')) + length(tool('c')) + user),
  )
  expect(detail?.items.map((item) => [item.label, item.status])).toEqual([
    ['a', 'same'],
    ['b', 'added'],
    ['c', 'same'],
    ['1 · user', 'same'],
    ['model', 'same'],
  ])
})

test('Anthropic and Bedrock read the tools first; other APIs read the system prompt first', () => {
  const chat = (system: string, description: string) => ({
    model: 'qwen',
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: 'hi' },
    ],
    tools: [{ type: 'function', function: { name: 'clock', description, parameters: {} } }],
  })
  // Both changed: the system prompt comes first in a chat template, the tools first for Anthropic.
  const local = conversation('openai-completions', [
    chat('A', 'Now 10:00.'),
    chat('B', 'Now 10:01.'),
  ])
  expect(local.list()[1]?.start).toMatchObject({
    part: 'system',
    path: ['system', 'System prompt', 'content'],
  })
  const claude = anthropicChange(
    { system: 'A', tools: [{ ...tool('clock'), description: 'Now 10:00.' }] },
    { system: 'B', tools: [{ ...tool('clock'), description: 'Now 10:01.' }] },
  )
  expect(claude.start).toMatchObject({ part: 'tools', path: ['tools', 'clock', 'description'] })
  const bedrock = anthropicChange(
    {
      system: [{ text: 'A' }],
      toolConfig: { tools: [{ toolSpec: { name: 'clock', description: '1' } }] },
    },
    {
      system: [{ text: 'B' }],
      toolConfig: { tools: [{ toolSpec: { name: 'clock', description: '2' } }] },
    },
    'bedrock-converse-stream',
  )
  expect(bedrock.start).toMatchObject({
    part: 'tools',
    path: ['tools', 'clock', 'toolSpec', 'description'],
  })

  // Only the tool changed: in a chat template, the system prompt before it is kept.
  const kept = conversation('openai-completions', [
    chat('A', 'Now 10:00.'),
    chat('A', 'Now 10:01.'),
  ])
  const start = kept.list()[1]?.start
  expect(start).toMatchObject({
    part: 'tools',
    path: ['tools', 'clock', 'function', 'description'],
  })
  const system = length({ role: 'system', content: [{ type: 'text', text: 'A' }] })
  const user = length({ role: 'user', content: [{ type: 'text', text: 'hi' }] })
  const toolBefore = JSON.stringify(chat('A', 'Now 10:00.').tools[0])
  const toolAfter = JSON.stringify(chat('A', 'Now 10:01.').tools[0])
  const shared = toolAfter.indexOf('1.')
  expect(toolBefore.slice(0, shared)).toBe(toolAfter.slice(0, shared))
  expect(start?.kind === 'changed' && start.keptShare).toBeCloseTo(
    (system + shared) / (system + toolAfter.length + user),
  )
})

/** The value at `path` inside the item of a request's body that `pointer` names. */
function valueAt(payload: unknown, pointer: string, path: readonly string[]): unknown {
  const steps = [...pointer.split('/').slice(1), ...path]
  return steps.reduce<unknown>(
    (value, step) =>
      value !== null && typeof value === 'object'
        ? (value as Record<string, unknown>)[step]
        : undefined,
    payload,
  )
}

test('where a start changed is a path in the bodies as sent, with the values sent there', () => {
  const ephemeral = { type: 'ephemeral' }
  const write = (content: string, marked: boolean) => ({
    role: 'assistant',
    content: [
      {
        type: 'tool_use',
        id: 'call-1',
        name: 'write',
        input: { path: 'notes.md', content },
        ...(marked ? { cache_control: ephemeral } : {}),
      },
    ],
  })
  const body = (messages: unknown[]) => ({ model: 'm', messages })
  const { agentDir, list } = conversation('anthropic-messages', [
    body([{ role: 'user', content: 'hi' }, write('hello world', true)]),
    body([{ role: 'user', content: 'hi' }, write('hello there', false)]),
    // The text sent as a string, then as a block that says something else.
    body([
      { role: 'user', content: 'hi' },
      write('hello there', false),
      { role: 'user', content: 'go' },
    ]),
    body([
      { role: 'user', content: 'hi' },
      write('hello there', false),
      { role: 'user', content: [{ type: 'text', text: 'stop', cache_control: ephemeral }] },
    ]),
  ])
  const requests = list()
  expect(requests[1]?.start).toMatchObject({
    path: ['messages', '2 · assistant', 'content', '0', 'input', 'content'],
  })
  const second = readModelRequest(agentDir, 'conversation-1', 2)
  expect(second?.change).toMatchObject({ before: 'hello world', after: 'hello there' })
  expect(requests[2]?.start).toEqual({ kind: 'kept' })
  const fourth = readModelRequest(agentDir, 'conversation-1', 4)
  expect(fourth?.change).toMatchObject({
    path: ['messages', '3 · user', 'content'],
    before: 'go',
    after: [{ type: 'text', text: 'stop', cache_control: ephemeral }],
  })
  // Each path is there in the body sent, and holds the value told.
  for (const detail of [second, fourth]) {
    const change = detail?.change
    const item = detail?.items.find((entry) => entry.label === change?.path[1])
    expect(valueAt(detail?.payload, item?.pointer ?? '', change?.path.slice(2) ?? [])).toEqual(
      change?.after,
    )
  }
})

// What was read of a conversation is kept: each read takes only what was appended since, and reads
// anew when the folder or its file is another.

function appendRequests(
  agentDir: string,
  api: string,
  bodies: Array<{ n: number; body: unknown; answer?: boolean }>,
) {
  const dir = requestsDir(agentDir, 'conversation-1')
  makePrivateDir(dir)
  for (const { n, body, answer } of bodies) {
    appendRequestLine(dir, {
      event: 'sent',
      n,
      at: n,
      provider: 'test-provider',
      model: 'test-model',
      api,
      body: storeBody(dir, body, new Set()),
    })
    if (answer)
      appendRequestLine(dir, {
        event: 'answered',
        n,
        at: n + 1,
        firstTokenMs: null,
        usage: null,
        stopReason: 'stop',
        error: null,
        status: 200,
      })
  }
  return dir
}

test('requests recorded after a read are read on their own, compared with the latest before them', () => {
  const chat = (messages: string[], system = 'You are an Agent.') => ({
    model: 'm',
    messages: [
      { role: 'system', content: system },
      ...messages.map((content) => ({ role: 'user', content })),
    ],
  })
  const { agentDir, list } = conversation('openai-completions', [chat(['a']), chat(['a', 'b'])], {
    answers: false,
  })
  expect(list().map((request) => request.start.kind)).toEqual(['first', 'kept'])
  const dir = appendRequests(agentDir, 'openai-completions', [
    { n: 3, body: chat(['a', 'b', 'c']), answer: true },
  ])
  // An answer to a request listed before comes with the next read.
  appendRequestLine(dir, {
    event: 'answered',
    n: 2,
    at: 9,
    firstTokenMs: null,
    usage: null,
    stopReason: 'stop',
    error: null,
    status: 200,
  })
  expect(list().map((request) => [request.n, request.start.kind, request.reply?.status])).toEqual([
    [1, 'first', undefined],
    [2, 'kept', 200],
    [3, 'kept', 200],
  ])
  // A line still being written is read once it is whole.
  const line = JSON.stringify({
    event: 'sent',
    n: 4,
    at: 4,
    provider: 'test-provider',
    model: 'test-model',
    api: 'openai-completions',
    body: storeBody(dir, chat(['a', 'b', 'c'], 'Be brief.'), new Set()),
  })
  appendFileSync(join(dir, 'requests.jsonl'), line.slice(0, 40))
  expect(list()).toHaveLength(3)
  appendFileSync(join(dir, 'requests.jsonl'), `${line.slice(40)}\n`)
  expect(list()[3]).toMatchObject({ n: 4, start: { kind: 'changed', part: 'system' } })
  expect(readModelRequest(agentDir, 'conversation-1', 4)?.change).toMatchObject({
    previous: 3,
    before: 'You are an Agent.',
    after: 'Be brief.',
  })
  // A delete counts what was appended after the last read too.
  appendRequests(agentDir, 'openai-completions', [{ n: 5, body: chat(['a']) }])
  expect(deleteModelRequests(agentDir, 'conversation-1')).toBe(5)
})

test('a folder deleted by hand and made again, or a file cut shorter, is read anew', () => {
  const chat = (messages: string[]) => ({
    model: 'm',
    messages: messages.map((content) => ({ role: 'user', content })),
  })
  const { agentDir, list } = conversation('openai-completions', [chat(['a']), chat(['a', 'b'])])
  expect(list()).toHaveLength(2)
  const dir = requestsDir(agentDir, 'conversation-1')
  rmSync(dir, { recursive: true })
  expect(list()).toEqual([])
  appendRequests(agentDir, 'openai-completions', [
    { n: 1, body: chat(['x']) },
    { n: 2, body: chat(['x', 'y']) },
    { n: 3, body: chat(['x', 'y', 'z']) },
  ])
  expect(list().map((request) => [request.n, request.start.kind])).toEqual([
    [1, 'first'],
    [2, 'kept'],
    [3, 'kept'],
  ])
  // The same folder and file, cut shorter than what was read: read from its start.
  const lines = readFileSync(join(dir, 'requests.jsonl'), 'utf8').split('\n')
  writeFileSync(join(dir, 'requests.jsonl'), `${lines[0]}\n`)
  expect(list().map((request) => request.n)).toEqual([1])
})

test('deleting moves the folder aside in one step, then removes it; nothing is left beside it', () => {
  const { agentDir, list } = conversation('openai-completions', [{ model: 'a' }, { model: 'b' }])
  expect(list()).toHaveLength(2)
  expect(deleteModelRequests(agentDir, 'conversation-1')).toBe(2)
  expect(readdirSync(join(agentDir, 'requests'))).toEqual([])
  // The name a folder is moved aside under is no conversation's.
  expect(() => listModelRequests(agentDir, 'conversation-1~deleted-1')).toThrow()
  // Never listed before: all of it is counted.
  const unread = conversation('openai-completions', [
    { model: 'a' },
    { model: 'b' },
    { model: 'c' },
  ])
  expect(deleteModelRequests(unread.agentDir, 'conversation-1')).toBe(3)
  expect(readdirSync(join(unread.agentDir, 'requests'))).toEqual([])
})

test('recording follows the setting, off by default', () => {
  expect(recordingRequests({})).toBe(false)
  expect(recordingRequests({ BAZILION_RECORD_REQUESTS: 'true' })).toBe(true)
  expect(recordingRequests({ BAZILION_RECORD_REQUESTS: 'false' })).toBe(false)
})
