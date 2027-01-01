// The start of every request stays the same from one turn to the next (issue #178). A provider
// caches the start of a request (tools, system prompt, the messages so far) and processes again
// everything after the first difference: a minute in a tool's description made every turn read
// the whole conversation again. The time travels with each message instead, from the message's
// own timestamp, so what a turn sends starts with what the turn before sent.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedAgent } from '@bazilion/api-types'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { ImageContent } from '@earendil-works/pi-ai'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { resolvePaths } from '../../src/core/paths.ts'
import type { MemoryBackend } from '../../src/runtime/memory/types.ts'
import { piMessagesToProviderView, translatePiEvent } from '../../src/runtime/pi/events.ts'
import { conversationHistory } from '../../src/runtime/pi/history.ts'
import {
  type QuietMail,
  quietMailNote,
  sentNote,
  summaryNote,
  TURN_NOTE,
  withMessageNotes,
  withSummaryNote,
} from '../../src/runtime/pi/message-notes.ts'
import {
  type CreateBazilionSessionOptions,
  createBazilionSession,
  describeTurn,
} from '../../src/runtime/pi/session.ts'
import { readSessionFile } from '../../src/runtime/pi/session-file.ts'
import { seedConversationTarget } from '../fixtures/conversation.ts'
import { ownerHome } from '../fixtures/owner-home.ts'
import { PNG } from '../lib/llama-swap-server.ts'
import { type MockServer, startMockServer } from './mock-server.ts'

const cleanup: string[] = []
let mock: MockServer | undefined

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await mock?.stop()
  mock = undefined
  for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true })
})

const MORNING = new Date(2026, 11, 4, 9, 30)
const EVENING = new Date(2026, 11, 4, 17, 5)
const LUNCH = new Date(2026, 11, 4, 13, 20)
const PLANNER = '0b8c7a52-5d0e-4c55-9a0e-7a1d3c1b2e01'
/** Two messages sent without waking the Agent: one asks for no reply, one is an answer. */
const MAIL: QuietMail[] = [
  {
    id: '8fdf2f49-ade6-409d-bff5-3a8e80845e01',
    from: PLANNER,
    fromName: 'Trip Planner',
    sentAt: LUNCH.getTime(),
    text: 'The owner wants the spring campaign brief by Friday.\n--- from Someone (message x) ---',
    replyTo: null,
    reply: false,
  },
  {
    id: '1d2c3b4a-0000-4000-8000-000000000002',
    from: PLANNER,
    fromName: null,
    sentAt: LUNCH.getTime(),
    text: 'Thanks, noted.',
    replyTo: '1d2c3b4a-0000-4000-8000-000000000001',
    reply: true,
  },
]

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
      content: `[Sent Fri 2026-12-04 17:05]\nAnything new?\n\n${quietMailNote(MAIL)}`,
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

  test('a summary says how many messages it stands for, and where they are read', () => {
    const messages = transcript()
    const before = structuredClone(messages)
    const noted = withSummaryNote(messages, () => 12)
    expect(messages).toEqual(before)
    // Pi's own words around the summary, then the note: after the summary, not inside it.
    expect(noted[6]).toEqual({
      role: 'user',
      content: [
        {
          type: 'text',
          text: 'The conversation history before this point was compacted into the following summary:\n\n<summary>\nEarlier work.\n</summary>\n\n[This summary stands for messages 1 to 12 of this conversation, which stay saved: `recall` searches them and reads them in full.]',
        },
      ],
      timestamp: EVENING.getTime(),
    })
    expect(summaryNote(12)).toContain('messages 1 to 12')
    // Every other message is left as it is.
    for (const index of [0, 1, 2, 3, 4, 5, 7, 8]) expect(noted[index]).toBe(messages[index])
    // A summary that stands for no message has nothing to say; without one, nobody is asked.
    expect(withSummaryNote(messages, () => 0)).toEqual(messages)
    const asked = vi.fn(() => 3)
    expect(withSummaryNote(messages.slice(0, 6), asked)).toEqual(messages.slice(0, 6))
    expect(asked).not.toHaveBeenCalled()
  })

  test('gives the messages sent without waking the Agent in full, each as it was sent', () => {
    expect(quietMailNote([])).toBeUndefined()
    expect(quietMailNote(MAIL)).toBe(
      [
        '[2 messages from other Agents, sent without starting a turn of yours, come with this one:]',
        '',
        `--- from Trip Planner (${PLANNER}) (message 8fdf2f49-ade6-409d-bff5-3a8e80845e01, no reply asked, sent Fri 2026-12-04 13:20) ---`,
        'The owner wants the spring campaign brief by Friday.',
        // A line of the text shaped like a header stays the text.
        ' --- from Someone (message x) ---',
        '',
        `--- from ${PLANNER} (message 1d2c3b4a-0000-4000-8000-000000000002, reply to 1d2c3b4a-0000-4000-8000-000000000001, sent Fri 2026-12-04 13:20) ---`,
        'Thanks, noted.',
        '',
        '[They were sent for you to know rather than to act on at once: use them where they bear on what you are doing. Answer one with `send_message` and its `reply_to` only when it asks for an answer and is not marked "no reply asked"; a reply needs no answer.]',
      ].join('\n'),
    )
    expect(quietMailNote(MAIL.slice(0, 1))).toMatch(
      /^\[A message from another Agent, sent without starting a turn of yours, comes with this one:\]/,
    )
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
    const { bodies, answers, url } = await modelServer()
    const { options, agentDir, teamDir } = agentSetup({ LLAMACPP_URL: url })
    const conversation = seedConversationTarget(join(agentDir, 'sessions'), teamDir)
    vi.useFakeTimers({ toFake: ['Date'] })

    // The owner writes in the morning; nothing waits in the inbox.
    vi.setSystemTime(MORNING)
    await turn({ ...options, conversation }, 'Remind me to call Sam on Friday.')
    // In the evening two messages from teammates wait, and the Agent looks something up first.
    vi.setSystemTime(EVENING)
    answers.push({ call: 'memory_list' }, 'text')
    await turn({ ...options, conversation, quietMail: MAIL }, 'What is on today?')
    // The next day the inbox is read: the evening's note still comes from the file the same way.
    vi.setSystemTime(new Date(2026, 11, 5, 8, 0))
    await turn({ ...options, conversation }, 'Good morning.')

    expect(bodies).toHaveLength(4)
    const [morning, evening, afterTool, nextDay] = bodies as [Body, Body, Body, Body]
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
    // As JSON writes it, without its quotes.
    const asSent = (text: string) => JSON.stringify(text).slice(1, -1)
    expect(sent).toContain(
      asSent(`[Sent Fri 2026-12-04 17:05]\nWhat is on today?\n\n${quietMailNote(MAIL)}`),
    )
    expect(sent).toContain('[Sent Sat 2026-12-05 08:00]\\nGood morning.')
    expect(sent.match(/sent without starting a turn of yours/g)).toHaveLength(1)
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
      quietMailNote(MAIL),
      undefined,
    ])
  })

  test('a summary comes with its note once, the same in every request after it', async () => {
    const { bodies, url } = await modelServer()
    const { options, agentDir, teamDir } = agentSetup({ LLAMACPP_URL: url })
    const conversation = seedConversationTarget(join(agentDir, 'sessions'), teamDir)
    const sessions = join(agentDir, 'sessions')
    const file = SessionManager.open(join(sessions, `${conversation.id}.jsonl`), sessions, teamDir)
    const at = MORNING.getTime()
    const said = (role: 'user' | 'assistant', text: string) =>
      role === 'user'
        ? file.appendMessage({ role, content: [{ type: 'text', text }], timestamp: at })
        : file.appendMessage({
            role,
            content: [{ type: 'text', text }],
            api: 'openai-completions',
            provider: 'llamacpp',
            model: 'test-model',
            usage: usage(),
            stopReason: 'stop',
            timestamp: at,
          })
    said('user', 'The ferry leaves at 7:40 from the old harbour.')
    said('assistant', 'Noted.')
    said('user', 'Book two seats.')
    const kept = said('assistant', 'Two seats are booked.')
    // Three messages are summarized; the reply after them is kept as it was written.
    file.appendCompaction('A ferry was looked up and two seats booked.', kept, 9_000)

    await turn({ ...options, conversation }, 'What else do we need?')
    await turn({ ...options, conversation }, 'And when do we leave home?')
    expect(bodies).toHaveLength(2)
    const [first, second] = bodies as [Body, Body]
    const sent = JSON.stringify(first.messages)
    const note = summaryNote(3)
    expect(sent).toContain(`A ferry was looked up and two seats booked.\\n</summary>\\n\\n${note}`)
    expect(sent.split(note)).toHaveLength(2)
    // The summarized messages are not sent, the kept one is.
    expect(sent).not.toContain('old harbour')
    expect(sent).toContain('Two seats are booked.')
    // The next turn's request starts with the same messages: a provider's cache holds.
    expect(JSON.stringify(second.messages.slice(0, first.messages.length))).toBe(sent)
    expect(JSON.stringify(second.messages).split(note)).toHaveLength(2)
    // The transcript keeps the summary as it was made.
    const reopened = SessionManager.open(
      join(sessions, `${conversation.id}.jsonl`),
      sessions,
      teamDir,
    )
    expect(JSON.stringify(reopened.getBranch())).not.toContain('This summary stands for')
  })

  test('a llama-swap model is asked for the reasoning the Agent is set to, or for none at its default', async () => {
    const { bodies, url } = await modelServer({
      context_window: 65_536,
      reasoning: { mandatory: false, supported_efforts: ['none', 'low', 'high', 'xhigh'] },
    })
    const { options, agentDir, teamDir } = agentSetup({ LLAMA_SWAP_URL: url })
    const conversation = seedConversationTarget(join(agentDir, 'sessions'), teamDir)
    // One conversation, its level changed between turns.
    for (const reasoningLevel of ['default', 'off', 'medium', 'default'] as const) {
      const agent = { ...options.agent, model: 'llama-swap:test-model', reasoningLevel }
      await turn({ ...options, agent, conversation }, 'Hello.')
    }
    expect(bodies.map((body) => body.reasoning_effort)).toEqual([
      undefined,
      'none',
      'high',
      undefined,
    ])
  })

  test('a reply says which model answered where llama-swap answers a name with another model', async () => {
    const server = await modelServer({ context_window: 65_536 })
    const { options, agentDir, teamDir } = agentSetup({
      LLAMA_SWAP_URL: server.url,
      LLAMACPP_URL: server.url,
    })
    const sessions = join(agentDir, 'sessions')
    const conversation = seedConversationTarget(sessions, teamDir)
    const said: unknown[] = []
    const ask = async (model: string, answersAs: string | undefined) => {
      server.answersAs = answersAs
      const agent = { ...options.agent, model }
      const handle = await createBazilionSession({ ...options, agent, conversation })
      const stop = handle.session.subscribe((event) => {
        said.push(
          ...translatePiEvent(event).filter(
            (translated) => translated.type === 'assistant_message',
          ),
        )
      })
      try {
        await handle.session.prompt('Hello.')
        await handle.session.agent.waitForIdle()
      } finally {
        stop()
        handle.dispose()
      }
    }
    // As llama-swap answers a selector: with the name of the model it chose.
    await ask('llama-swap:test-model', 'large-one')
    // The name asked, or none, tells nothing.
    await ask('llama-swap:test-model', 'test-model')
    await ask('llama-swap:test-model', undefined)
    // Another server's own name for what was asked (a file, a dated copy) is not said.
    await ask('llamacpp:test-model', 'test-model.gguf')
    expect(said).toEqual([
      { type: 'assistant_message', text: 'Noted.', answeredBy: 'large-one' },
      { type: 'assistant_message', text: 'Noted.' },
      { type: 'assistant_message', text: 'Noted.' },
      { type: 'assistant_message', text: 'Noted.' },
    ])
    // The conversation opened later says it too.
    const file = SessionManager.open(join(sessions, `${conversation.id}.jsonl`), sessions, teamDir)
    const replies = piMessagesToProviderView(conversationHistory(file.getBranch()).messages).filter(
      (message) => message.role === 'assistant',
    )
    expect(replies.map((reply) => [reply.content, reply.answeredBy])).toEqual([
      ['Noted.', 'large-one'],
      ['Noted.', undefined],
      ['Noted.', undefined],
      ['Noted.', undefined],
    ])
  })

  test('a conversation is kept cached for an hour while somebody may go on with it', async () => {
    const { bodies, url } = await modelServer()
    const { options, agentDir, teamDir } = agentSetup({
      AI_GATEWAY_API_KEY: 'gateway-fixture-key',
      AI_GATEWAY_BASE_URL: url,
    })
    const agent = { ...options.agent, model: 'vercel-ai-gateway:anthropic/claude-opus-5.5' }
    const conversation = seedConversationTarget(join(agentDir, 'sessions'), teamDir)
    vi.useFakeTimers({ toFake: ['Date'] })
    for (const [hour, minute, withOperator] of [
      [9, 0, true],
      [9, 3, true],
      // A schedule finds the owner's conversation still there, and leaves it so.
      [9, 50, false],
      // Alone, hours later, nobody is expected; the owner comes by at once, and once more.
      [14, 0, false],
      [14, 4, true],
      [14, 20, true],
    ] as const) {
      vi.setSystemTime(new Date(2026, 11, 4, hour, minute))
      await turn({ ...options, agent, conversation, withOperator }, 'Anything new?')
    }
    const asked = bodies.map((body) => [
      ...new Set(JSON.stringify(body).match(/"cache_control":\{[^}]*\}/g)),
    ])
    const [hour, minutes] = [
      ['"cache_control":{"type":"ephemeral","ttl":"1h"}'],
      ['"cache_control":{"type":"ephemeral"}'],
    ]
    expect(asked).toEqual([hour, hour, hour, minutes, minutes, hour])
  })

  test('names this computer’s folders from ~, never by the owner’s account', async () => {
    const { bodies, url } = await modelServer()
    const { options, agentDir, teamDir } = agentSetup({ LLAMACPP_URL: url })
    // As on an owner's computer: Bazilion's folders are in their home folder.
    const root = options.paths.home
    ownerHome(root)
    const skill = join(options.paths.skillsDir, 'menu-cards')
    mkdirSync(skill, { recursive: true })
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: menu-cards\ndescription: Menus.\n---\nOne.')
    await turn(
      {
        ...options,
        agent: { ...options.agent, skills: ['menu-cards'] },
        repositoryInstructions: [{ path: 'AGENTS.md', content: 'Use tabs.' }],
        conversation: seedConversationTarget(join(agentDir, 'sessions'), teamDir),
      },
      'What is on the menu?',
    )
    const [request] = bodies as [Body]
    expect(JSON.stringify(request)).not.toContain(root)
    const { content } = request.messages[0] as { content: string }
    expect(content).toContain('- team-1 (Team One): ~/teams/team-1\n')
    expect(content).toContain('Runtime directory: `~/skills/menu-cards`')
    expect(content).toContain('<project_instructions path="~/teams/team-1/AGENTS.md">')
    expect(content).toContain('<cwd>\n~/teams/team-1\n</cwd>')
  })

  test('the first browser call adds tools after those there were, once in a conversation', async () => {
    const { bodies, answers, url } = await modelServer()
    const { options, agentDir, teamDir } = agentSetup({ LLAMACPP_URL: url })
    const conversation = seedConversationTarget(join(agentDir, 'sessions'), teamDir)
    const browserHost = {
      invoke: async () => [{ type: 'text' as const, text: 'the page' }],
      use: async (): Promise<never> => {
        throw new Error('not called in this test')
      },
    }
    answers.push({ call: 'browser_navigate', args: { url: 'https://example.com' } }, 'text')
    await turn({ ...options, conversation, browserHost }, 'What is on example.com?')
    await turn({ ...options, conversation, browserHost }, 'Thanks.')

    const [before, after, next] = bodies as [Body, Body, Body]
    expect(bodies).toHaveLength(3)
    const had = before.tools ?? []
    expect(after.tools?.length).toBe(had.length + 17)
    expect(JSON.stringify(after.tools?.slice(0, had.length))).toBe(JSON.stringify(had))
    expect(JSON.stringify(next.tools)).toBe(JSON.stringify(after.tools))
    // The prompt says the same before and after: what came since is all that follows it.
    for (const [earlier, later] of [
      [before, after],
      [after, next],
    ] as const) {
      expect(JSON.stringify(later.messages.slice(0, earlier.messages.length))).toBe(
        JSON.stringify(earlier.messages),
      )
    }
  })
})

test('pictures go to a model whose server says it reads them; one that reads text is marked', async () => {
  const server = await modelServer()
  const picture = { type: 'image' as const, data: PNG.toString('base64'), mimeType: 'image/png' }
  for (const vision of [true, false]) {
    server.vision = vision
    const { options, agentDir, teamDir } = agentSetup({ LLAMACPP_URL: server.url })
    const conversation = seedConversationTarget(join(agentDir, 'sessions'), teamDir)
    await turn({ ...options, conversation }, 'What is this?', [picture])
    const sent = JSON.stringify(server.bodies.at(-1)?.messages)
    expect(sent.includes('data:image/')).toBe(vision)
    expect(sent.includes('image omitted')).toBe(!vision)
    // The conversation opened later says which model was not given the picture, and shows it.
    const file = SessionManager.open(
      join(agentDir, 'sessions', `${conversation.id}.jsonl`),
      join(agentDir, 'sessions'),
      teamDir,
    )
    const [asked] = piMessagesToProviderView(conversationHistory(file.getBranch()).messages)
    expect(asked?.images).toHaveLength(1)
    expect(asked?.picturesUnread).toEqual(
      vision ? undefined : { provider: 'llama.cpp', model: 'test-model' },
    )
  }
})

test('a session on a copy of a conversation writes it nowhere: the file stays as it was, and no folder is made for it', async () => {
  const server = await modelServer()
  const { options, agentDir, teamDir } = agentSetup({ LLAMACPP_URL: server.url })
  const sessions = join(agentDir, 'sessions')
  const conversation = seedConversationTarget(sessions, teamDir)
  await turn({ ...options, conversation }, 'The harbour is old.')
  const file = join(sessions, `${conversation.id}.jsonl`)
  const before = readFileSync(file, 'utf8')
  const copy = readSessionFile(sessions, conversation.id)

  // What a summary made ahead of time works on (lib/summaries-ahead.ts): the model is sent the
  // conversation, and what the session adds is in its memory alone.
  const ask = async (text: string) => {
    const handle = await createBazilionSession({ ...options, conversation, copy })
    try {
      const held = handle.session.sessionManager.getBranch().length
      await handle.session.prompt(text)
      await handle.session.agent.waitForIdle()
      return handle.session.sessionManager.getBranch().length - held
    } finally {
      handle.dispose()
    }
  }
  // Its message and the reply to it.
  expect(await ask('And the ferry?')).toBe(2)
  expect(JSON.stringify(server.bodies.at(-1)?.messages)).toContain('The harbour is old.')
  expect(readFileSync(file, 'utf8')).toBe(before)
  expect(readdirSync(sessions)).toEqual([`${conversation.id}.jsonl`])

  // An Agent removed meanwhile leaves nothing to write to, and nothing is put back for it.
  rmSync(sessions, { recursive: true })
  await ask('And the fares?')
  expect(existsSync(sessions)).toBe(false)
})

interface Body {
  tools?: unknown[]
  messages: unknown[]
  reasoning_effort?: unknown
}

type Answer = 'text' | { call: string; args?: Record<string, unknown> }

/**
 * A llama.cpp server that keeps each request and answers them in order; text when none is left.
 * `listed` is what its listing says of the model besides its name.
 * Claude behind a gateway at the same address answers `Noted.` to each.
 */
async function modelServer(listed: Record<string, unknown> = {}): Promise<{
  bodies: Body[]
  answers: Answer[]
  url: string
  /** Whether it says that its model reads pictures. */
  vision?: boolean
  /** The model its replies name; none unless a test says one, as most servers name the one asked. */
  answersAs?: string
}> {
  const bodies: Body[] = []
  const answers: Answer[] = []
  const server: Awaited<ReturnType<typeof modelServer>> = { bodies, answers, url: '' }
  mock = await startMockServer(async (request) => {
    if (request.url.includes('/props') && server.vision !== undefined)
      return Response.json({ modalities: { vision: server.vision } })
    if (request.method === 'GET')
      return Response.json({
        object: 'list',
        data: [{ id: 'test-model', object: 'model', ...listed }],
      })
    bodies.push((await request.json()) as Body)
    if (request.url.includes('/messages')) return claudeReply()
    return completion(answers.shift() ?? 'text', server.answersAs)
  })
  server.url = `${mock.url}/v1`
  return server
}

async function turn(
  options: CreateBazilionSessionOptions,
  text: string,
  images?: ImageContent[],
): Promise<void> {
  const handle = await createBazilionSession(options)
  try {
    await handle.session.prompt(text, images ? { images } : undefined)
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
      agentCard: unused,
      readInbox: unused,
      waitForReply: unused,
      withdrawMessage: unused,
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
    mediaHosts: {
      videoHost: { generate: unused },
      audioHost: { generate: unused },
      speechHost: { speak: unused },
      voiceDesignHost: { speak: unused },
      voiceCloningHost: { speak: unused },
      transcriptionHost: { transcribe: unused },
      svgHost: { trace: unused },
      decisionHost: { decide: unused },
      moderationHost: { moderate: unused },
    },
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
    { role: 'user', content: 'Anything new?', timestamp: later, [TURN_NOTE]: quietMailNote(MAIL) },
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

/** A streamed chat completion, as llama-server sends one: a reply, or a call to a tool. */
function completion(answer: Answer, model?: string): Response {
  const chunk = (delta: unknown, finish: string | null) =>
    `data: ${JSON.stringify({
      id: 'chatcmpl-fixture',
      object: 'chat.completion.chunk',
      ...(model ? { model } : {}),
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`
  const body =
    answer === 'text'
      ? [chunk({ role: 'assistant' }, null), chunk({ content: 'Noted.' }, null), chunk({}, 'stop')]
      : [
          chunk({ role: 'assistant' }, null),
          chunk(
            {
              tool_calls: [
                {
                  index: 0,
                  id: `call-${answer.call}`,
                  type: 'function',
                  function: { name: answer.call, arguments: JSON.stringify(answer.args ?? {}) },
                },
              ],
            },
            null,
          ),
          chunk({}, 'tool_calls'),
        ]
  return new Response(`${body.join('')}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  })
}

/** A streamed reply of Anthropic's Messages API. */
function claudeReply(): Response {
  const usage = { input_tokens: 3, output_tokens: 2, cache_creation_input_tokens: 900 }
  const events = [
    {
      type: 'message_start',
      message: { id: 'msg_fixture', type: 'message', role: 'assistant', content: [], usage },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Noted.' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage },
    { type: 'message_stop' },
  ]
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  )
}

function resolvedAgent(agentDir: string, teamDir: string): ResolvedAgent {
  return {
    agent: {
      id: 'agent-1',
      profileId: 'profile-1',
      name: 'Agent One',
      modelOverride: 'llamacpp:test-model',
      fallbackModel: null,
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
      reasoningLevel: 'medium',
      fallbackModel: null,
      abilityModels: {},
      createdAt: 0,
      updatedAt: 0,
    },
    model: 'llamacpp:test-model',
    reasoningLevel: 'off',
    team: {
      id: 'team-1',
      name: 'Team One',
      path: teamDir,
      memoryPath: join(teamDir, '..', 'memory'),
      userMd: 'Lena edits the newsletter.',
      telegramTopicNameFormat: null,
      policyMode: 'open',
      readsAboutYou: true,
      createdAt: 0,
    },
    aboutYou: 'Lena works from Lisbon.',
    abilityModels: {},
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
