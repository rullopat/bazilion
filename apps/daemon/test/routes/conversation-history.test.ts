// A conversation after a compaction, as people read it: every message stays, the compaction marks
// where its summary starts, and editing the last message counts the same messages the page shows.

import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type {
  ChatContextResponse,
  ChatFrame,
  Conversation,
  ConversationMessagesResponse,
  ConversationReadResponse,
  SessionHeadResponse,
  SessionMessagesResponse,
} from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp } from '../../src/app.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { writeModelWindow } from '../../src/core/model-windows.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import * as providerModels from '../../src/core/repos/providerModels.ts'
import * as providerState from '../../src/core/repos/providerState.ts'
import * as webTokens from '../../src/core/repos/webTokens.ts'
import { unregisterAgent } from '../../src/lib/agent-cancel.ts'
import { afterKnown, shownToClient } from '../../src/routes/agent-chat.ts'
import { _transcriptBytesReadForTest } from '../../src/runtime/pi/transcript-index.ts'
import { turnContextWindow } from '../../src/runtime/providers/pi-runtime.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
let token: string
let agentId: string
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: token }),
}))
// What happens while the daemon answers a page with a conversation: between reading its messages
// and sending them, where the secrets to keep out of them are read.
let whileAnswering: (() => void) | null = null
vi.mock('../../src/runtime/worker/runtime.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/runtime/worker/runtime.ts')>()
  return {
    ...actual,
    envSecretValues: (...args: Parameters<typeof actual.envSecretValues>) => {
      whileAnswering?.()
      return actual.envSecretValues(...args)
    },
  }
})
beforeEach(() => {
  env = makeTestEnv()
  token = webTokens.create(env.db, 'test', { kind: 'bootstrap' }).token
  providerState.setEnabled(env.db, 'lmstudio', true)
  providerModels.replace(env.db, 'lmstudio', ['test'])
  createProfile(env.db, env.paths, { id: 'test', defaultModel: 'lmstudio:test' })
  // No server answers here: the model's window is the one set by hand.
  writeModelWindow(env.db, 'lmstudio:test', 32_768)
  agentId = spawnAgent(env.db, env.paths, { profileId: 'test', teamId: env.teamId }).id
})
afterEach(() => {
  whileAnswering = null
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

const AT = Date.parse('2026-11-20T10:00:00Z')
const usage = (input: number) => ({
  input,
  output: 100,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: input + 100,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
})

/** A conversation of three exchanges, compacted before the third, then a fourth exchange. */
async function compactedConversation(): Promise<Conversation> {
  const response = await request('/conversations', 'POST', {})
  const conversation = (await response.json()) as Conversation
  let parent: string | null = null
  let n = 0
  const lines: string[] = []
  const entry = (fields: Record<string, unknown>) => {
    const id = `e${++n}`
    lines.push(
      JSON.stringify({
        id,
        parentId: parent,
        timestamp: new Date(AT + n * 1000).toISOString(),
        ...fields,
      }),
    )
    parent = id
    return id
  }
  const exchange = (question: string, answer: string, input: number) => {
    const first = entry({
      type: 'message',
      message: { role: 'user', content: question, timestamp: AT },
    })
    entry({
      type: 'message',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: answer }],
        provider: 'lmstudio',
        model: 'test',
        usage: usage(input),
        stopReason: 'stop',
        timestamp: AT,
      },
    })
    return first
  }
  exchange('What is the launch date?', 'The launch is on Monday.', 1_000)
  exchange('Who writes the post?', 'Quill writes it.', 2_000)
  const kept = exchange('And the headline?', 'Paperboat 2.0 is here.', 3_000)
  entry({
    type: 'compaction',
    summary: 'The launch is on Monday; Quill writes the post.',
    firstKeptEntryId: kept,
    tokensBefore: 3_100,
  })
  exchange('Make it warmer.', 'Meet the new Paperboat.', 1_200)
  appendFileSync(
    join(env.paths.agentDir(agentId), 'sessions', `${conversation.id}.jsonl`),
    `${lines.join('\n')}\n`,
  )
  return conversation
}

test('a compacted conversation keeps every message and marks where its summary starts', async () => {
  const conversation = await compactedConversation()
  const body = (await (await request('/sessions/messages')).json()) as SessionMessagesResponse
  expect(body.messages.map((message) => message.content)).toEqual([
    'What is the launch date?',
    'The launch is on Monday.',
    'Who writes the post?',
    'Quill writes it.',
    'And the headline?',
    'Paperboat 2.0 is here.',
    'Make it warmer.',
    'Meet the new Paperboat.',
  ])
  expect(body.compactions).toEqual([
    {
      index: 4,
      summary: 'The launch is on Monday; Quill writes the post.',
      tokensBefore: 3_100,
      at: AT + 7_000,
    },
  ])
  // The model's own report for its last reply; a local model's window is the one set for it.
  expect(body.context).toEqual({ tokens: 1_300, window: 32_768 })

  const earlier = (await (await request(`/conversations/${conversation.id}`)).json()) as {
    messages: unknown[]
    compactions: SessionMessagesResponse['compactions']
  }
  expect(earlier.messages).toHaveLength(8)
  expect(earlier.compactions.map((mark) => mark.index)).toEqual([4])

  const context = (await (await request('/chat/context')).json()) as ChatContextResponse
  expect(context.window).toEqual({ tokens: 1_300, window: 32_768 })
})

test('the context report counts of a skill what the next turn carries, not its whole file', async () => {
  const skill = join(env.paths.skillsDir, 'brand-voice')
  mkdirSync(skill, { recursive: true })
  // A long frontmatter the prompt leaves out: it must not count.
  const frontmatter = `---\nname: brand-voice\ndescription: How we write.\nnotes: ${'x'.repeat(4_000)}\n---\n`
  writeFileSync(join(skill, 'SKILL.md'), `${frontmatter}\nWrite short sentences.\n`)
  agentRepo.attachSkill(env.db, agentId, 'brand-voice')
  agentRepo.attachSkill(env.db, agentId, 'gone-skill')
  await request('/conversations', 'POST', {})

  const answer = await request('/chat/context')
  const context = (await answer.json()) as ChatContextResponse
  expect(answer.status, JSON.stringify(context)).toBe(200)
  const sizes = Object.fromEntries(
    context.skills.entries.map((entry) => [entry.name, entry.blockChars]),
  )
  expect(context.skills.count).toBe(2)
  // Its heading, description, runtime directory line and body: the prompt's own block.
  const prompt = (await (await request('/chat/context?detail=1')).json()) as ChatContextResponse
  expect(prompt.skills.entries).toEqual(context.skills.entries)
  expect(sizes['brand-voice']).toBeGreaterThan('Write short sentences.'.length)
  expect(sizes['brand-voice']).toBeLessThan(1_000)
  expect(sizes['brand-voice']).toBeLessThanOrEqual(context.systemPrompt.skillsListChars)
  // One that cannot be loaded is only named.
  expect(sizes['gone-skill']).toBe('gone-skill'.length + 2)
})

test('the context report counts the home files and browser tools the next turn carries', async () => {
  const home = env.paths.agentDir(agentId)
  const conversation = (await (await request('/conversations', 'POST', {})).json()) as Conversation
  const report = async () => {
    const context = (await (await request('/chat/context?detail=1')).json()) as ChatContextResponse
    return {
      files: context.systemPrompt.files.map((file) => file.name),
      browser: context.tools.entries.filter((tool) => tool.name.startsWith('browser_')).length,
    }
  }
  // While the first conversation is ahead, IDENTITY.md is given whole, to be filled in.
  expect((await report()).files).toEqual(['SOUL.md', 'IDENTITY.md', 'BOOTSTRAP.md'])
  rmSync(join(home, 'BOOTSTRAP.md'))
  expect(await report()).toEqual({ files: ['SOUL.md'], browser: 3 })
  writeFileSync(join(home, 'IDENTITY.md'), '- **Name:** Olive\n- **Emoji:** _(pick one)_\n')
  expect((await report()).files).toEqual(['SOUL.md', 'IDENTITY.md'])

  const message = (id: string, parentId: string | null, fields: Record<string, unknown>) =>
    `${JSON.stringify({ type: 'message', id, parentId, timestamp: new Date(AT).toISOString(), message: { ...fields, timestamp: AT } })}\n`
  appendFileSync(
    join(home, 'sessions', `${conversation.id}.jsonl`),
    message('u1', null, { role: 'user', content: 'Open example.com' }) +
      message('a1', 'u1', {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'call-1',
            name: 'browser_navigate',
            arguments: { url: 'https://example.com' },
          },
        ],
        api: 'openai-completions',
        provider: 'lmstudio',
        model: 'test',
        usage: usage(1_000),
        stopReason: 'toolUse',
      }) +
      message('t1', 'a1', {
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'browser_navigate',
        content: [{ type: 'text', text: 'Example Domain' }],
        isError: false,
      }),
  )
  expect((await report()).browser).toBe(20)
})

test('editing the message after a compaction keeps the compaction', async () => {
  await compactedConversation()
  // Edit the last message: the conversation goes back to just after the compaction, which stays;
  // before the first reply after it, the conversation's size is not known.
  const truncated = await request('/chat/truncate', 'POST', { keepCount: 6 })
  expect(await truncated.json()).toEqual({ before: 8, after: 6 })
  const body = (await (await request('/sessions/messages')).json()) as SessionMessagesResponse
  expect(body.messages).toHaveLength(6)
  expect(body.compactions.map((mark) => mark.index)).toEqual([4])
  expect(body.context.tokens).toBeNull()
})

test('editing a message before the compaction takes the compaction away', async () => {
  await compactedConversation()
  // The page counts every message, so position 2 is "Who writes the post?" here as there.
  await request('/chat/truncate', 'POST', { keepCount: 2 })
  const body = (await (await request('/sessions/messages')).json()) as SessionMessagesResponse
  expect(body.messages.map((message) => message.content)).toEqual([
    'What is the launch date?',
    'The launch is on Monday.',
  ])
  expect(body.compactions).toEqual([])
  expect(body.context.tokens).toBe(1_100)
})

test('the window is the one a turn gives Pi: its catalog, or one set for a local model', () => {
  expect(turnContextWindow('openai-codex:gpt-6.2-astra', null)).toBe(272_000)
  expect(turnContextWindow('lmstudio:test', 32_768)).toBe(32_768)
  expect(turnContextWindow('lmstudio:test', null)).toBeNull()
  expect(turnContextWindow('not a model', null)).toBeNull()
})

test('a message a turn writes while the page is answered is not lost: the page is told the head from before', async () => {
  const response = await request('/conversations', 'POST', {})
  const conversation = (await response.json()) as Conversation
  const file = join(env.paths.agentDir(agentId), 'sessions', `${conversation.id}.jsonl`)
  const line = (id: string, parentId: string | null, message: Record<string, unknown>) =>
    `${JSON.stringify({ type: 'message', id, parentId, timestamp: new Date(AT).toISOString(), message })}\n`
  const says = (text: string) => ({
    role: 'assistant',
    content: [{ type: 'text', text }],
    provider: 'lmstudio',
    model: 'test',
    usage: usage(1_000),
    stopReason: 'stop',
    timestamp: AT,
  })
  appendFileSync(
    file,
    line('u1', null, { role: 'user', content: 'Track the checklist.', timestamp: AT }) +
      line('a1', 'u1', says('Here is where it stands.')),
  )
  const before = statSync(file).size
  // The worker of a turn started elsewhere, another process, writes the turn's last message
  // after the daemon read the conversation and before it answers.
  whileAnswering = () => {
    whileAnswering = null
    appendFileSync(file, line('a2', 'a1', says('The checklist is two-thirds done.')))
  }
  const body = (await (
    await request('/sessions/messages?part=latest')
  ).json()) as SessionMessagesResponse
  expect(whileAnswering).toBeNull()
  expect(body.messages.map((message) => message.content)).toEqual([
    'Track the checklist.',
    'Here is where it stands.',
  ])
  // It is told the conversation as long as it was before its messages were read, not as long
  // as it is now: at its next look it finds the head moved, and asks for what follows.
  expect(body.head.size).toBe(before)
  const head = (await (await request('/sessions/head')).json()) as SessionHeadResponse
  expect(head.size).toBeGreaterThan(body.head.size)
  const more = (await (
    await request(`/sessions/messages?part=latest&after=2&at=${body.messages[1]?.at}`)
  ).json()) as SessionMessagesResponse
  expect(more.from).toBe(2)
  expect(more.messages.map((message) => message.content)).toEqual([
    'The checklist is two-thirds done.',
  ])
  expect(more.head.size).toBe(head.size)
})

test("a conversation's pictures are where the daemon serves them, never inside its history", async () => {
  const response = await request('/conversations', 'POST', {})
  const conversation = (await response.json()) as Conversation
  const file = join(env.paths.agentDir(agentId), 'sessions', `${conversation.id}.jsonl`)
  // A screenshot larger than a read of the transcript, so its line spans several.
  const screenshot = Buffer.alloc(1_500_000, 7)
  const photo = Buffer.from('a photo the owner sent')
  const line = (id: string, parentId: string | null, message: Record<string, unknown>) =>
    `${JSON.stringify({ type: 'message', id, parentId, timestamp: new Date(AT).toISOString(), message })}\n`
  appendFileSync(
    file,
    line('u1', null, {
      role: 'user',
      content: [
        { type: 'text', text: 'What is on this page?' },
        { type: 'image', data: photo.toString('base64'), mimeType: 'image/jpeg' },
      ],
      timestamp: AT,
    }) +
      line('t1', 'u1', {
        role: 'toolResult',
        toolCallId: 'c1',
        toolName: 'browser_screenshot',
        content: [
          { type: 'text', text: 'Took a screenshot.' },
          { type: 'image', data: screenshot.toString('base64'), mimeType: 'image/png' },
        ],
        isError: false,
        timestamp: AT,
      }),
  )
  const body = (await (await request('/sessions/messages')).json()) as SessionMessagesResponse
  const images = body.messages.flatMap((message) => message.images ?? [])
  expect(images).toHaveLength(2)
  for (const image of images) expect(image.data).toBeUndefined()
  expect(JSON.stringify(body).length).toBeLessThan(10_000)

  const fetchImage = async (url: string) => {
    const got = await createApp().request(url, { headers: { authorization: `Bearer ${token}` } })
    return {
      status: got.status,
      type: got.headers.get('content-type'),
      bytes: Buffer.from(await got.arrayBuffer()),
    }
  }
  const [shownPhoto, shownScreenshot] = images
  expect(await fetchImage(shownPhoto?.url ?? '')).toMatchObject({
    status: 200,
    type: 'image/jpeg',
    bytes: photo,
  })
  const served = await fetchImage(shownScreenshot?.url ?? '')
  expect(served.status).toBe(200)
  expect(served.type).toBe('image/png')
  expect(served.bytes.equals(screenshot)).toBe(true)

  // A picture appended since is found too; one that is not there is not.
  const later = Buffer.from('a later screenshot')
  appendFileSync(
    file,
    line('t2', 't1', {
      role: 'toolResult',
      toolCallId: 'c2',
      toolName: 'browser_screenshot',
      content: [{ type: 'image', data: later.toString('base64'), mimeType: 'image/png' }],
      isError: false,
      timestamp: AT,
    }),
  )
  const again = (await (await request(`/conversations/${conversation.id}`)).json()) as {
    messages: SessionMessagesResponse['messages']
  }
  const newest = again.messages.at(-1)?.images?.[0]?.url ?? ''
  expect((await fetchImage(newest)).bytes.equals(later)).toBe(true)
  expect((await fetchImage(newest.replace(/\.0$/, '.5'))).status).toBe(404)

  // Pi rewrites a transcript into a new file now and then: the pictures move, and are found.
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
  const padded = [
    lines[0],
    line('n1', null, { role: 'user', content: 'x'.repeat(5_000), timestamp: AT }).trim(),
    ...lines.slice(1),
  ]
  writeFileSync(`${file}.next`, `${padded.join('\n')}\n`)
  renameSync(`${file}.next`, file)
  expect((await fetchImage(newest)).bytes.equals(later)).toBe(true)
  expect((await fetchImage(shownPhoto?.url ?? '')).bytes.equals(photo)).toBe(true)
})

test('a page that has the first messages is sent only those after them, while they are still the first', async () => {
  await compactedConversation()
  const read = async (query: string) =>
    (await (await request(`/sessions/messages${query}`)).json()) as SessionMessagesResponse
  const whole = await read('')
  expect(whole.from).toBeUndefined()

  const after = await read(`?after=6&at=${AT}`)
  expect(after.from).toBe(6)
  expect(after.messages.map((message) => message.content)).toEqual([
    'Make it warmer.',
    'Meet the new Paperboat.',
  ])
  // Where the summary starts is said whole, as the page counts it over all its messages.
  expect(after.compactions).toEqual(whole.compactions)

  // The sixth message is not the one the page has, or the page says more than there is: all of it.
  for (const query of [`?after=6&at=${AT + 1}`, `?after=20&at=${AT}`, '?after=0', '?after=6']) {
    const body = await read(query)
    expect(body.from, query).toBeUndefined()
    expect(body.messages, query).toHaveLength(whole.messages.length)
  }
})

test('what follows the messages a page has is read without the rest of the transcript', async () => {
  const response = await request('/conversations', 'POST', {})
  const conversation = (await response.json()) as Conversation
  const file = join(env.paths.agentDir(agentId), 'sessions', `${conversation.id}.jsonl`)
  let parent: string | null = null
  let n = 0
  const entry = (fields: Record<string, unknown>, from: string | null = parent) => {
    const id = `l${++n}`
    parent = id
    return {
      id,
      line: `${JSON.stringify({ id, parentId: from, timestamp: new Date(AT + n).toISOString(), ...fields })}\n`,
    }
  }
  const exchange = (text: string, from: string | null = parent) => {
    const asked = entry(
      { type: 'message', message: { role: 'user', content: text, timestamp: AT + n + 1 } },
      from,
    )
    const answered = entry({
      type: 'message',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: `${text}, done.` }],
        provider: 'lmstudio',
        model: 'test',
        usage: usage(1_000 + n),
        stopReason: 'stop',
        timestamp: AT + n + 1,
      },
    })
    return { first: asked.id, lines: asked.line + answered.line }
  }
  // A long conversation: hundreds of exchanges, each with a page of text.
  let text = ''
  for (let i = 0; i < 300; i++) text += exchange(`Brief ${i}: ${'words '.repeat(200)}`).lines
  appendFileSync(file, text)
  const read = async (query: string) =>
    (await (await request(`/sessions/messages${query}`)).json()) as SessionMessagesResponse
  const reading = async (query: string) => {
    const before = _transcriptBytesReadForTest()
    const body = await read(query)
    return { body, bytes: _transcriptBytesReadForTest() - before }
  }
  const has = async () => {
    const whole = await read('')
    const last = whole.messages.at(-1)
    return { whole, query: `?after=${whole.messages.length}&at=${last?.at}` }
  }

  // The page reads the conversation whole once; then a turn adds two messages.
  const first = await has()
  const added = exchange('Make it warmer.').lines
  appendFileSync(file, added)
  const after = await reading(first.query)
  expect(after.body.from).toBe(first.whole.messages.length)
  expect(after.body.messages.map((message) => message.content)).toEqual([
    'Make it warmer.',
    'Make it warmer., done.',
  ])
  // What was appended is read, and what follows the page's messages: nothing before them.
  expect(after.bytes).toBeLessThanOrEqual(2 * Buffer.byteLength(added))
  const whole = await read('')
  expect(after.body.messages).toEqual(whole.messages.slice(first.whole.messages.length))
  expect(after.body.compactions).toEqual(whole.compactions)
  expect(after.body.context).toEqual(whole.context)

  // A compaction is counted as a whole read counts it: where its summary starts, the window.
  const second = await has()
  const kept = exchange('Shorter, please.')
  const compacted =
    kept.lines +
    entry({
      type: 'compaction',
      summary: 'Three hundred briefs.',
      firstKeptEntryId: kept.first,
      tokensBefore: 90_000,
    }).line
  appendFileSync(file, compacted)
  const afterCompaction = await reading(second.query)
  const wholeAfterCompaction = await read('')
  expect(afterCompaction.body.from).toBe(second.whole.messages.length)
  expect(afterCompaction.bytes).toBeLessThanOrEqual(2 * Buffer.byteLength(compacted))
  expect(afterCompaction.body.compactions).toEqual(wholeAfterCompaction.compactions)
  expect(afterCompaction.body.compactions).toHaveLength(1)
  expect(afterCompaction.body.context).toEqual(wholeAfterCompaction.context)
  expect(afterCompaction.body.context.tokens).toBeNull()

  // Going on from an earlier message (a branch) leaves the page's messages behind: all of it.
  const third = await has()
  appendFileSync(file, exchange('Start over from the first brief.', 'l2').lines)
  const branched = await read(third.query)
  expect(branched.from).toBeUndefined()
  expect(branched.messages).toHaveLength(4)

  // A transcript Pi wrote again into a new file is read again from its start, and still answers.
  const fourth = await has()
  writeFileSync(`${file}.next`, `${readFileSync(file, 'utf8')}${exchange('Again.').lines}`)
  renameSync(`${file}.next`, file)
  const replaced = await read(fourth.query)
  expect(replaced.from).toBe(fourth.whole.messages.length)
  expect(replaced.messages.map((message) => message.content)).toEqual(['Again.', 'Again., done.'])
})

/**
 * A conversation compacted twice: six exchanges, a minute apart; the first compaction kept it
 * from the third, the second from the fifth. `aside` puts a message the history does not show
 * after its third one. `midTurn` adds a seventh turn of two replies and a third compaction (of
 * three replies and a fourth, for 2), which
 * kept the conversation from the second of them: from the middle of a turn.
 */
async function twiceCompacted(
  aside = false,
  midTurn = 0,
): Promise<{ conversation: Conversation; file: string }> {
  const conversation = (await (await request('/conversations', 'POST', {})).json()) as Conversation
  const file = join(env.paths.agentDir(agentId), 'sessions', `${conversation.id}.jsonl`)
  let parent: string | null = null
  let n = 0
  let written = 0
  let text = ''
  const entry = (fields: Record<string, unknown>) => {
    const id = `t${++n}`
    text += `${JSON.stringify({ id, parentId: parent, timestamp: new Date(AT + n).toISOString(), ...fields })}\n`
    parent = id
    return id
  }
  const message = (fields: Record<string, unknown>) =>
    entry({ type: 'message', message: { ...fields, timestamp: AT + ++written * 60_000 } })
  const exchange = (number: number) => {
    const first = message({ role: 'user', content: `Question ${number}` })
    if (number === 2 && aside) message({ role: 'bashExecution', command: 'ls', output: '' })
    message({
      role: 'assistant',
      content: [{ type: 'text', text: `Answer ${number}` }],
      provider: 'lmstudio',
      model: 'test',
      usage: usage(1_000 * number),
      stopReason: 'stop',
    })
    return first
  }
  const compaction = (summary: string, firstKeptEntryId: string) =>
    entry({ type: 'compaction', summary, firstKeptEntryId, tokensBefore: 9_000 })
  exchange(1)
  exchange(2)
  compaction('One and two.', exchange(3))
  exchange(4)
  compaction('One to four.', exchange(5))
  exchange(6)
  if (midTurn > 0) {
    exchange(7)
    const more = (text: string) =>
      message({
        role: 'assistant',
        content: [{ type: 'text', text }],
        provider: 'lmstudio',
        model: 'test',
        usage: usage(7_500),
        stopReason: 'stop',
      })
    compaction('One to seven, so far.', more('Answer 7, second half'))
    if (midTurn > 1) compaction('One to seven, further.', more('Answer 7, third part'))
  }
  appendFileSync(file, text)
  return { conversation, file }
}

const minute = (n: number) => AT + n * 60_000
const texts = (body: { messages: { content: string }[] }) =>
  body.messages.map((message) => message.content)

test('a compacted conversation opens at its latest compaction, and an earlier part is read when asked for', async () => {
  const { conversation, file } = await twiceCompacted()
  const read = async (query: string) =>
    (await (await request(`/sessions/messages${query}`)).json()) as SessionMessagesResponse
  const latest = await read('?part=latest')
  expect(texts(latest)).toEqual(['Question 5', 'Answer 5', 'Question 6', 'Answer 6'])
  // The parts before it, oldest first, each with when its first and last message were written.
  expect(latest.earlier).toEqual([
    { from: 0, to: 4, firstAt: minute(1), lastAt: minute(4) },
    { from: 4, to: 8, firstAt: minute(5), lastAt: minute(8) },
  ])
  expect(latest.from).toBeUndefined()
  // Where the summaries start is said over the whole conversation, as before.
  expect(latest.compactions.map((mark) => mark.index)).toEqual([4, 8])
  expect(latest.context).toEqual({ tokens: 6_100, window: 32_768 })

  // Whoever does not ask for a part is given the whole conversation, with no word of parts.
  const whole = await read('')
  expect(whole.messages).toHaveLength(12)
  expect(whole.earlier).toBeUndefined()
  expect(whole.messages.slice(8)).toEqual(latest.messages)
  expect(whole.context).toEqual(latest.context)

  // An earlier part, by its positions: read alone, from where it is in the transcript.
  const part = async (query: string) => {
    const before = _transcriptBytesReadForTest()
    const response = await request(`/conversations/${conversation.id}/messages${query}`)
    return {
      status: response.status,
      body: (await response.json()) as ConversationMessagesResponse,
      bytes: _transcriptBytesReadForTest() - before,
    }
  }
  const second = await part('?from=4&to=8')
  expect(second.status).toBe(200)
  expect(second.body.messages).toEqual(whole.messages.slice(4, 8))
  const first = await part('?from=0&to=4')
  expect(first.body.messages).toEqual(whole.messages.slice(0, 4))
  const size = readFileSync(file).length
  for (const read of [first, second]) {
    expect(read.bytes).toBeGreaterThan(0)
    expect(read.bytes).toBeLessThan(size / 2)
  }

  // Positions the conversation does not hold, and ones that are no positions.
  expect((await part('?from=8&to=40')).status).toBe(404)
  for (const query of ['', '?from=4', '?from=4&to=4', '?from=-1&to=2', '?from=1.5&to=3']) {
    expect((await part(query)).status, query).toBe(400)
  }
  expect((await request('/conversations/nothing/messages?from=0&to=4')).status).toBe(404)

  // A page that holds the latest part asks for what follows it, counted over the conversation.
  const last = latest.messages.at(-1)
  appendFileSync(
    file,
    `${JSON.stringify({
      id: 'more',
      parentId: 't14',
      timestamp: new Date(AT).toISOString(),
      type: 'message',
      message: { role: 'user', content: 'Question 7', timestamp: minute(13) },
    })}\n`,
  )
  const after = await read(`?part=latest&after=12&at=${last?.at}`)
  expect(after.from).toBe(12)
  expect(after.earlier).toBeUndefined()
  expect(texts(after)).toEqual(['Question 7'])
  // Those are not the conversation's messages: its latest part again, with where the rest is.
  const again = await read(`?part=latest&after=12&at=${minute(99)}`)
  expect(again.from).toBeUndefined()
  expect(again.earlier).toEqual(latest.earlier)
  expect(texts(again)).toEqual([...texts(latest), 'Question 7'])
})

test("a compaction that kept a turn from its middle on: the conversation opens one part earlier, with the reader's last message", async () => {
  // What the latest compaction kept is one reply: the message that asked for it is in the part
  // before, and it is the one its reader can edit. A page given the reply alone could not.
  const { conversation } = await twiceCompacted(false, 1)
  const expected = [
    'Question 5',
    'Answer 5',
    'Question 6',
    'Answer 6',
    'Question 7',
    'Answer 7',
    'Answer 7, second half',
  ]
  const parts = [
    { from: 0, to: 4, firstAt: minute(1), lastAt: minute(4) },
    { from: 4, to: 8, firstAt: minute(5), lastAt: minute(8) },
  ]
  // The conversation on the page, read by its index.
  const latest = (await (
    await request('/sessions/messages?part=latest')
  ).json()) as SessionMessagesResponse
  expect(texts(latest)).toEqual(expected)
  expect(latest.earlier).toEqual(parts)
  // The compaction it opens across is told as before: its line is drawn among the messages.
  expect(latest.compactions.map((mark) => mark.index)).toEqual([4, 8, 14])
  // An earlier conversation, read whole and cut: the same.
  await request('/conversations', 'POST', {})
  const other = (await (
    await request(`/conversations/${conversation.id}?part=latest`)
  ).json()) as ConversationReadResponse
  expect(texts(other)).toEqual(expected)
  expect(other.earlier).toEqual(parts)
})

test('a turn compacted more than once while it ran is not given whole: the conversation opens at what the latest compaction kept', async () => {
  // One part earlier and no more: a turn that ran through several compactions is as long as the
  // conversation, and a reader who opens it is given its end, as with any other.
  const { conversation } = await twiceCompacted(false, 2)
  const parts = [
    { from: 0, to: 4, firstAt: minute(1), lastAt: minute(4) },
    { from: 4, to: 8, firstAt: minute(5), lastAt: minute(8) },
    { from: 8, to: 14, firstAt: minute(9), lastAt: minute(14) },
    { from: 14, to: 15, firstAt: minute(15), lastAt: minute(15) },
  ]
  const latest = (await (
    await request('/sessions/messages?part=latest')
  ).json()) as SessionMessagesResponse
  expect(texts(latest)).toEqual(['Answer 7, third part'])
  expect(latest.earlier).toEqual(parts)
  await request('/conversations', 'POST', {})
  const other = (await (
    await request(`/conversations/${conversation.id}?part=latest`)
  ).json()) as ConversationReadResponse
  expect(texts(other)).toEqual(['Answer 7, third part'])
  expect(other.earlier).toEqual(parts)
})

test('an earlier conversation opens the same way, and is read whole by whoever asks for it whole', async () => {
  const { conversation } = await twiceCompacted()
  // Another conversation is the selected one now.
  await request('/conversations', 'POST', {})
  const read = async (query: string) =>
    (await (
      await request(`/conversations/${conversation.id}${query}`)
    ).json()) as ConversationReadResponse
  const whole = await read('')
  expect(whole.messages).toHaveLength(12)
  expect(whole.earlier).toBeUndefined()
  const latest = await read('?part=latest')
  expect(latest.conversation.id).toBe(conversation.id)
  expect(latest.messages).toEqual(whole.messages.slice(8))
  expect(latest.earlier).toEqual([
    { from: 0, to: 4, firstAt: minute(1), lastAt: minute(4) },
    { from: 4, to: 8, firstAt: minute(5), lastAt: minute(8) },
  ])
  expect(latest.compactions).toEqual(whole.compactions)
  const part = (await (
    await request(`/conversations/${conversation.id}/messages?from=4&to=8`)
  ).json()) as ConversationMessagesResponse
  expect(part.messages).toEqual(whole.messages.slice(4, 8))
  expect((await request(`/conversations/${conversation.id}/messages?from=8&to=13`)).status).toBe(
    404,
  )
})

test('a conversation with a message the history does not show is given whole', async () => {
  // Positions count every message; with one the page does not show, they are not the page's.
  const { conversation } = await twiceCompacted(true)
  const latest = (await (
    await request('/sessions/messages?part=latest')
  ).json()) as SessionMessagesResponse
  expect(latest.earlier).toBeUndefined()
  expect(latest.messages).toHaveLength(12)
  const earlier = (await (
    await request(`/conversations/${conversation.id}?part=latest`)
  ).json()) as ConversationReadResponse
  expect(earlier.earlier).toBeUndefined()
  expect(earlier.messages).toHaveLength(12)
})

test("a turn's last frame carries what follows the page's messages, or the latest part when they are not the conversation's", () => {
  const messages = Array.from({ length: 6 }, (_, index) => ({
    role: index % 2 ? ('assistant' as const) : ('user' as const),
    content: `m${index}`,
    at: minute(index),
  }))
  const mark = { index: 2, summary: 'The first exchange.', tokensBefore: 900, at: minute(3) }
  const earlier = [{ from: 0, to: 2, firstAt: minute(0), lastAt: minute(1) }]
  // As the worker sends it: the conversation whole, and where its earlier part is.
  const done: ChatFrame = { kind: 'done', messages, earlier, compactions: [mark] }
  const whole: ChatFrame = { kind: 'done', messages, compactions: [mark] }
  // The page's fourth message is the conversation's fourth: what follows it.
  expect(afterKnown(done, { count: 4, at: minute(3) })).toEqual({
    ...whole,
    messages: messages.slice(4),
    from: 4,
  })
  // It is not (the transcript was cut, or written anew): the conversation as a reader opens it.
  expect(afterKnown(done, { count: 4, at: minute(9) })).toEqual({
    ...whole,
    messages: messages.slice(2),
    earlier,
  })
  // A page that cannot say when its last message was written (it was saved without a time)
  // still holds a part: it is given the conversation as it opens, never whole.
  expect(shownToClient({ count: 4, at: null })).toEqual({ count: 4, at: null })
  expect(shownToClient({ count: 4 })).toBeNull()
  expect(afterKnown(done, { count: 4, at: null })).toEqual({
    ...whole,
    messages: messages.slice(2),
    earlier,
  })
  // A client that names no messages (the terminal, Telegram) reads it whole, as before.
  expect(afterKnown(done, null)).toEqual(whole)
  // Never compacted, or holding a message the history does not show (the worker then names no
  // part, since positions are not a reader's): whole, and the frame itself.
  expect(afterKnown(whole, { count: 9, at: minute(9) })).toBe(whole)
  expect(afterKnown(whole, null)).toBe(whole)
  // Frames that are not the last are left alone.
  const event: ChatFrame = { kind: 'fatal', error: 'no' }
  expect(afterKnown(event, { count: 4, at: minute(3) })).toBe(event)
})
