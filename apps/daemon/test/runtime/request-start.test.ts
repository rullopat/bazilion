// The start of every request stays the same from one turn to the next (issue #178). A provider
// caches the start of a request (tools, system prompt, the messages so far) and processes again
// everything after the first difference: a minute in a tool's description made every turn read
// the whole conversation again. The time travels with each message instead, from the message's
// own timestamp, so what a turn sends starts with what the turn before sent.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedAgent } from '@bazilion/api-types'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { resolvePaths } from '../../src/core/paths.ts'
import type { MemoryBackend } from '../../src/runtime/memory/types.ts'
import { conversationHistory } from '../../src/runtime/pi/history.ts'
import {
  sentNote,
  TURN_NOTE,
  unreadNote,
  withMessageNotes,
} from '../../src/runtime/pi/message-notes.ts'
import {
  type CreateBazilionSessionOptions,
  createBazilionSession,
  describeTurn,
} from '../../src/runtime/pi/session.ts'
import { seedConversationTarget } from '../fixtures/conversation.ts'
import { type MockServer, startMockServer } from './mock-server.ts'

const cleanup: string[] = []
let mock: MockServer | undefined

afterEach(async () => {
  vi.useRealTimers()
  await mock?.stop()
  mock = undefined
  for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true })
})

const MORNING = new Date(2026, 11, 4, 9, 30)
const EVENING = new Date(2026, 11, 4, 17, 5)

describe('the note each message is given with', () => {
  test('says when it was sent, with the weekday, on this computer’s clock', () => {
    expect(sentNote(MORNING.getTime())).toBe('[Sent Fri 2026-12-04 09:30]')
    expect(sentNote(new Date(2027, 0, 3, 0, 7).getTime())).toBe('[Sent Sun 2027-01-03 00:07]')
  })

  test('is on the user role’s messages only, from each one’s own timestamp', () => {
    const messages = transcript()
    const before = structuredClone(messages)
    const noted = withMessageNotes(messages)
    // The messages Pi keeps, and so the transcript, are left as they were.
    expect(messages).toEqual(before)
    expect(noted[0]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: '[Sent Fri 2026-12-04 09:30]\nRemind me on Friday.' }],
      timestamp: MORNING.getTime(),
    })
    // A message in Pi's older string form, and one with a note kept from its turn's start.
    expect(noted[4]).toEqual({
      role: 'user',
      content: `[Sent Fri 2026-12-04 17:05]\nAnything new?\n\n${unreadNote(2)}`,
      timestamp: EVENING.getTime(),
    })
    // A picture alone gets a text part before it.
    expect(noted[5]).toMatchObject({
      content: [
        { type: 'text', text: '[Sent Fri 2026-12-04 17:05]' },
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      ],
    })
    // Replies, tool results, summaries and Pi's own messages are not the user's.
    for (const index of [1, 2, 3, 6, 7, 8]) expect(noted[index]).toBe(messages[index])
  })

  test('says nothing of messages waiting unread when none are', () => {
    expect(unreadNote(0)).toBeUndefined()
    expect(unreadNote(1)).toBe(
      '[A message from another Agent is waiting in your inbox, sent for you to know rather than to act on at once: read it with `read_inbox` when it bears on what you are doing.]',
    )
    expect(unreadNote(3)).toContain('3 messages from other Agents are waiting in your inbox')
  })
})

describe('what a turn is given', () => {
  test('the system prompt and the tools are the same at any time of day', () => {
    const { options } = agentSetup()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(MORNING)
    const morning = describeTurn(options)
    vi.setSystemTime(EVENING)
    const evening = describeTurn(options)
    expect(evening.systemPrompt).toBe(morning.systemPrompt)
    expect(JSON.stringify(evening.promptSections)).toBe(JSON.stringify(morning.promptSections))
    expect(JSON.stringify(evening.tools)).toBe(JSON.stringify(morning.tools))
    // The turn is given everything a worker can be: the tools that used to vary are among them.
    const names = morning.tools.map((tool) => tool.name)
    for (const name of ['schedule_add', 'ask_user', 'secret_request', 'agent_create', 'job_list'])
      expect(names).toContain(name)
    expect(morning.systemPrompt).toContain('# Time')
    expect(morning.systemPrompt).not.toMatch(/2026|09:30|17:05/)
  })

  test('each request starts with what the request before it sent, across turns and within one', async () => {
    const bodies: Array<{ tools?: unknown; messages: unknown[] }> = []
    const answers: Array<'tool' | 'text'> = []
    mock = await startMockServer(async (request) => {
      if (request.method === 'GET')
        return Response.json({ object: 'list', data: [{ id: 'test-model', object: 'model' }] })
      bodies.push((await request.json()) as (typeof bodies)[number])
      return completion(answers.shift() ?? 'text')
    })
    const { options, agentDir, teamDir } = agentSetup({ LLAMACPP_URL: `${mock.url}/v1` })
    const conversation = seedConversationTarget(join(agentDir, 'sessions'), teamDir)
    vi.useFakeTimers({ toFake: ['Date'] })

    // The owner writes in the morning; nothing waits in the inbox.
    vi.setSystemTime(MORNING)
    await turn({ ...options, conversation }, 'Remind me to call Sam on Friday.')
    // In the evening two messages from teammates wait, and the Agent looks something up first.
    vi.setSystemTime(EVENING)
    answers.push('tool', 'text')
    await turn({ ...options, conversation, unreadMessages: 2 }, 'What is on today?')
    // The next day the inbox is read: the evening's note still comes from the file the same way.
    vi.setSystemTime(new Date(2026, 11, 5, 8, 0))
    await turn({ ...options, conversation }, 'Good morning.')

    expect(bodies).toHaveLength(4)
    const [morning, evening, afterTool, nextDay] = bodies as [
      (typeof bodies)[number],
      (typeof bodies)[number],
      (typeof bodies)[number],
      (typeof bodies)[number],
    ]
    for (const [before, after] of [
      [morning, evening],
      [evening, afterTool],
      [afterTool, nextDay],
    ] as const) {
      // The tools are the same, byte for byte, in every request.
      expect(JSON.stringify(after.tools)).toBe(JSON.stringify(before.tools))
      // Each request's messages start with all of the previous request's, unchanged.
      expect(after.messages.length).toBeGreaterThan(before.messages.length)
      expect(JSON.stringify(after.messages.slice(0, before.messages.length))).toBe(
        JSON.stringify(before.messages),
      )
    }
    const sent = JSON.stringify(nextDay.messages)
    expect(sent).toContain('[Sent Fri 2026-12-04 09:30]\\nRemind me to call Sam on Friday.')
    expect(sent).toContain(`[Sent Fri 2026-12-04 17:05]\\nWhat is on today?\\n\\n${unreadNote(2)}`)
    expect(sent).toContain('[Sent Sat 2026-12-05 08:00]\\nGood morning.')
    expect(sent.match(/waiting in your inbox/g)).toHaveLength(1)
    // The system prompt was sent once, at the start: nothing in it or the tools changed.
    expect(sent.match(/"role":"(system|developer)"/g)).toHaveLength(1)

    // The transcript keeps each message as it was written; the inbox note is kept beside it.
    const file = SessionManager.open(
      join(agentDir, 'sessions', `${conversation.id}.jsonl`),
      join(agentDir, 'sessions'),
      teamDir,
    )
    const users = conversationHistory(file.getBranch()).messages.filter(
      (message): message is Extract<AgentMessage, { role: 'user' }> => message.role === 'user',
    )
    expect(users.map((message) => textOf(message))).toEqual([
      'Remind me to call Sam on Friday.',
      'What is on today?',
      'Good morning.',
    ])
    expect(users.map((message) => (message as { [TURN_NOTE]?: unknown })[TURN_NOTE])).toEqual([
      undefined,
      unreadNote(2),
      undefined,
    ])
  })
})

async function turn(options: CreateBazilionSessionOptions, text: string): Promise<void> {
  const handle = await createBazilionSession(options)
  try {
    await handle.session.prompt(text)
    await handle.session.agent.waitForIdle()
  } finally {
    handle.dispose()
  }
}

/** An Agent on llama.cpp with every host a worker can be given. */
function agentSetup(env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'bazilion-request-start-'))
  cleanup.push(root)
  const paths = resolvePaths(root)
  const agentDir = paths.agentDir('agent-1')
  const teamDir = paths.teamDir('team-1')
  for (const path of [join(agentDir, 'sessions'), join(teamDir, 'memory')])
    mkdirSync(path, { recursive: true })
  const unused = async (): Promise<never> => {
    throw new Error('not called in this test')
  }
  const options: Omit<CreateBazilionSessionOptions, 'conversation'> = {
    agent: resolvedAgent(agentDir, teamDir),
    paths,
    env: {
      BAZILION_BASH_SANDBOX: 'off',
      BAZILION_BASH_APPROVAL: 'off',
      SHOP_TOKEN: 'shop-fixture-token',
      ...env,
    },
    memory: memoryBackend(),
    messagingHost: {
      sendMessage: unused,
      listInbox: unused,
      markRead: unused,
      findReplies: unused,
    },
    userMdHost: { get: unused, write: unused },
    browserHost: { invoke: unused, use: unused },
    mcpHost: { invoke: unused },
    mcpTools: [
      {
        toolName: 'mcp__notes__lookup',
        serverId: 'notes',
        rawName: 'lookup',
        serverName: 'Notes',
        description: 'Look up a note.',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
      },
    ],
    askUser: unused,
    imageGenerationHost: { generate: unused },
    fileSink: unused,
    showResult: unused,
    readResult: unused,
    webSearchHost: { search: unused },
    xSearchHost: { search: unused },
    teamHost: { createAgent: unused },
    jobHost: { start: unused, list: unused, output: unused, input: unused, stop: unused },
    recallHost: { search: unused, read: unused },
    scheduleHost: { add: unused, list: unused, remove: unused },
    skillHost: { write: unused },
    secretHost: { list: unused, request: unused },
    helperHost: { start: unused, wait: unused, stop: unused },
    workspaceHost: { show: unused },
    videoHost: { generate: unused },
    audioHost: { generate: unused },
    speechHost: { speak: unused },
    transcriptionHost: { transcribe: unused },
    contacts: [
      {
        id: 'agent-2',
        name: 'Sage',
        teamId: 'team-1',
        teamName: 'Team One',
        template: 'Writer',
        canMessage: true,
      },
    ],
    withOperator: true,
    telegram: true,
    secrets: [{ name: 'SHOP_TOKEN', hosts: ['shop.example.com'] }],
  }
  return { options, agentDir, teamDir }
}

function transcript(): AgentMessage[] {
  const at = MORNING.getTime()
  const later = EVENING.getTime()
  return [
    { role: 'user', content: [{ type: 'text', text: 'Remind me on Friday.' }], timestamp: at },
    {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'call-1', name: 'schedule_add', arguments: {} }],
      api: 'openai-completions',
      provider: 'llamacpp',
      model: 'test-model',
      usage: usage(),
      stopReason: 'toolUse',
      timestamp: at,
    },
    {
      role: 'toolResult',
      toolCallId: 'call-1',
      toolName: 'schedule_add',
      content: [{ type: 'text', text: 'Set schedule s1.' }],
      isError: false,
      timestamp: at,
    },
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'Done.' }],
      api: 'openai-completions',
      provider: 'llamacpp',
      model: 'test-model',
      usage: usage(),
      stopReason: 'stop',
      timestamp: at,
    },
    { role: 'user', content: 'Anything new?', timestamp: later, [TURN_NOTE]: unreadNote(2) },
    {
      role: 'user',
      content: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }],
      timestamp: later,
    },
    { role: 'compactionSummary', summary: 'Earlier work.', tokensBefore: 9_000, timestamp: later },
    {
      role: 'custom',
      customType: 'note',
      content: 'An extension wrote this.',
      display: false,
      timestamp: later,
    },
    { role: 'system', content: 'The prompt.', timestamp: 0 },
  ] as AgentMessage[]
}

function usage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  }
}

function textOf(message: Extract<AgentMessage, { role: 'user' }>): string {
  return typeof message.content === 'string'
    ? message.content
    : message.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
}

/** A streamed chat completion, as llama-server sends one: a reply, or a call to memory_list. */
function completion(kind: 'tool' | 'text'): Response {
  const chunk = (delta: unknown, finish: string | null) =>
    `data: ${JSON.stringify({
      id: 'chatcmpl-fixture',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`
  const body =
    kind === 'tool'
      ? [
          chunk({ role: 'assistant' }, null),
          chunk(
            {
              tool_calls: [
                {
                  index: 0,
                  id: 'call-memory',
                  type: 'function',
                  function: { name: 'memory_list', arguments: '{}' },
                },
              ],
            },
            null,
          ),
          chunk({}, 'tool_calls'),
        ]
      : [chunk({ role: 'assistant' }, null), chunk({ content: 'Noted.' }, null), chunk({}, 'stop')]
  return new Response(`${body.join('')}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  })
}

function resolvedAgent(agentDir: string, teamDir: string): ResolvedAgent {
  return {
    agent: {
      id: 'agent-1',
      profileId: 'profile-1',
      name: 'Agent One',
      modelOverride: 'llamacpp:test-model',
      reasoningLevel: 'off',
      status: 'idle',
      dir: agentDir,
      teamId: 'team-1',
      telegramTopicId: 7,
      telegramMirrorMode: 'minimal',
      telegramIconEmoji: null,
      createdAt: 0,
      archivedAt: null,
    },
    profile: {
      id: 'profile-1',
      name: 'Profile One',
      dir: join(agentDir, '..', '..', 'profiles', 'profile-1'),
      defaultModel: 'llamacpp:test-model',
      skillsMode: 'selected',
      createdAt: 0,
      updatedAt: 0,
    },
    model: 'llamacpp:test-model',
    reasoningLevel: 'off',
    team: {
      id: 'team-1',
      name: 'Team One',
      path: teamDir,
      userMd: 'Pat edits the newsletter.',
      telegramTopicNameFormat: null,
      policyMode: 'open',
      readsAboutYou: true,
      createdAt: 0,
    },
    aboutYou: 'Pat works from Rome.',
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
    list: async () => [],
    remove: async () => {},
  }
}
