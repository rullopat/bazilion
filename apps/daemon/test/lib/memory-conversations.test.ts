// What an Agent's conversations said, read from their files into the memory index and searched
// for a turn of that Agent (BAZ-156): every message the owner and the Agent wrote, whose they
// are, without stored credentials and without what the asker still reads, kept in step with a
// conversation that grows, is cut back or whose Agent is deleted, and sent to the models of the
// owner's own servers alone.

import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { setAgentSecret } from '../../src/core/agent-secrets.ts'
import { createProfile, deleteAgent, resolveAgent, spawnAgent } from '../../src/core/index.ts'
import { openConfig } from '../../src/core/repos/config.ts'
import * as conversations from '../../src/core/repos/conversations.ts'
import { openSecrets } from '../../src/core/repos/secrets.ts'
import { helperMessage } from '../../src/lib/helpers.ts'
import {
  conversationChanged,
  forgetAgentConversations,
  searchEarlier,
  syncConversation,
  syncConversations,
  turnMemory,
} from '../../src/lib/memory/conversations.ts'
import {
  closeMemory,
  memorySearchStatus,
  teamMemory,
  withIndex,
} from '../../src/lib/memory/service.ts'
import { MEMORY_EMBEDDINGS, MEMORY_RERANKER, MEMORY_SEARCH } from '../../src/lib/memory/settings.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { seedConversationTarget } from '../fixtures/conversation.ts'
import { type GufoStandIn, startGufo } from './multi-gufo-server.ts'

const PASSWORD = 'test-only'
let env: TestEnv
let gufo: GufoStandIn | undefined
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: PASSWORD }),
}))

beforeEach(() => {
  env = makeTestEnv()
  // Whatever this computer's environment says of memory search, a test's home is a new one.
  for (const name of [
    MEMORY_SEARCH,
    MEMORY_EMBEDDINGS,
    MEMORY_RERANKER,
    'BAZILION_MEMORY_EMBEDDINGS_FALLBACK',
    'BAZILION_MEMORY_RERANKER_FALLBACK',
    'OPENAI_API_KEY',
    'MULTI_GUFO_URL',
    'MULTI_GUFO_API_KEY',
  ]) {
    vi.stubEnv(name, undefined)
  }
  createProfile(env.db, env.paths, { id: 'p', defaultModel: 'lmstudio:test-model' })
})
afterEach(async () => {
  await closeMemory(env.db)
  await gufo?.stop()
  gufo = undefined
  env.cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}
const AT = Date.parse('2026-11-20T10:00:00Z')

const newAgent = () => spawnAgent(env.db, env.paths, { profileId: 'p', teamId: env.teamId }).id

/** A conversation of an Agent, written through Pi's own session manager. */
function conversationOf(agentId: string, title: string) {
  const agent = resolveAgent(env.db, env.paths, agentId)
  const directory = join(env.paths.agentDir(agentId), 'sessions')
  const target = seedConversationTarget(directory, env.paths.home)
  conversations.create(env.db, agentId, target.id, title)
  const file = join(directory, `${target.id}.jsonl`)
  const session = SessionManager.open(file, directory, agent.team.path)
  let n = 0
  const user = (text: string) =>
    session.appendMessage({ role: 'user', content: [{ type: 'text', text }], timestamp: AT + n++ })
  const assistant = (content: AssistantMessage['content']) =>
    session.appendMessage({
      role: 'assistant',
      content,
      api: 'openai-completions',
      provider: 'lmstudio',
      model: 'test-model',
      usage,
      stopReason: content.some((part) => part.type === 'toolCall') ? 'toolUse' : 'stop',
      timestamp: AT + n++,
    })
  const says = (text: string) => assistant([{ type: 'text', text }])
  const result = (toolCallId: string, text: string) =>
    session.appendMessage({
      role: 'toolResult',
      toolCallId,
      toolName: 'web_fetch',
      content: [{ type: 'text', text }],
      isError: false,
      timestamp: AT + n++,
    })
  return { id: target.id, file, session, user, assistant, says, result }
}

/**
 * A conversation about a ferry: five messages a summary stands for (one of them a tool's
 * output, one a call), then the two it kept. Five of the seven are somebody's words.
 */
function ferryTalk(agentId: string, title = 'Ferry to the island') {
  const talk = conversationOf(agentId, title)
  talk.user('The ferry to the island leaves at 7:40 from the old harbour, pier 3.')
  talk.assistant([
    { type: 'toolCall', id: 'call-1', name: 'web_fetch', arguments: { url: 'https://ferry.test' } },
  ])
  talk.result('call-1', 'Timetable: departures 7:40 and 12:15, gangway closes ten minutes before.')
  talk.says('Noted: the 7:40 ferry, and boarding ends at 7:30.')
  talk.user('Good. Book two seats on the upper deck.')
  const kept = talk.says('Two seats on the upper deck are booked.')
  talk.session.appendCompaction('A ferry was looked up and two seats booked.', kept, 24_000)
  talk.user('What else do we need for the crossing?')
  return talk
}

const earlier = (agentId: string, conversationId: string, query: string) =>
  searchEarlier(env.db, env.paths, { agentId, conversationId }, query)

test('what an Agent’s conversations said is found by that Agent, with where it is', async () => {
  const agent = newAgent()
  const talk = ferryTalk(agent)
  const today = conversationOf(agent, 'Today')
  today.user('When does the ferry leave?')
  // As the daemon does at its start: every conversation is read.
  await syncConversations(env.db, env.paths)

  const found = await earlier(agent, today.id, 'ferry old harbour')
  expect(found).toHaveLength(2)
  expect(found[0]).toMatchObject({
    conversationId: talk.id,
    conversationTitle: 'Ferry to the island',
    here: false,
    number: 1,
    role: 'user',
    at: AT,
    snippet: 'The ferry to the island leaves at 7:40 from the old harbour, pier 3.',
  })
  // The reply that holds one of the words, after the message that holds them all. The asker's
  // own question holds one too, and is before it: not found.
  expect(found[1]).toMatchObject({ conversationId: talk.id, number: 4, role: 'assistant' })

  // Every message of another conversation is found, a summary or none: what it stands for,
  // what it kept, and what came after it.
  const seats = await earlier(agent, today.id, 'upper deck')
  expect(seats.map((hit) => hit.number).sort()).toEqual([5, 6])
  expect(await earlier(agent, today.id, 'crossing')).toMatchObject([{ number: 7, here: false }])
  // What a tool printed and what it was called with are not kept.
  expect(await earlier(agent, today.id, 'gangway')).toEqual([])
  expect(await earlier(agent, today.id, 'ferry.test')).toEqual([])

  // Asked in the conversation itself: only what its summary stands for, which `recall` reads
  // with `from` alone. What the summary kept and what followed are still before the Agent.
  expect(await earlier(agent, talk.id, 'upper deck')).toMatchObject([{ here: true, number: 5 }])
  expect(await earlier(agent, talk.id, 'crossing')).toEqual([])
  // A conversation no summary stands for is found whole from another one.
  expect(await earlier(agent, talk.id, 'When does it leave')).toMatchObject([
    { conversationId: today.id, conversationTitle: 'Today', here: false, number: 1 },
    { conversationId: talk.id, here: true, number: 1 },
  ])
  expect(await memorySearchStatus(env.db, env.paths)).toMatchObject({
    conversations: { count: 2, messages: 6, inUse: 'keywords', notSent: [], waiting: 0 },
  })
})

test('another Agent of the same Team is shown none of them, and the Team’s notes stay apart', async () => {
  const agent = newAgent()
  const other = newAgent()
  const talk = ferryTalk(agent)
  const theirs = conversationOf(other, 'Theirs')
  theirs.user('Is there a ferry?')
  const team = resolveAgent(env.db, env.paths, agent).team
  await teamMemory(env.db, env.paths, team).write('harbour.md', 'The old harbour has no parking.')

  const elsewhere = conversationOf(other, 'Elsewhere')
  elsewhere.user('Good morning.')
  await syncConversations(env.db, env.paths)
  expect(await earlier(other, theirs.id, 'ferry')).toEqual([])
  expect(await earlier(other, theirs.id, 'old harbour pier')).toEqual([])
  // From another conversation of its own it finds what it said itself, and that alone.
  expect(await earlier(other, elsewhere.id, 'ferry harbour')).toMatchObject([
    { conversationId: theirs.id, number: 1 },
  ])
  // A turn's memory has both, each apart: the notes for the whole Team, the rest for one Agent.
  const mine = turnMemory(env.db, env.paths, team, { agentId: agent, conversationId: talk.id })
  const others = turnMemory(env.db, env.paths, team, { agentId: other, conversationId: theirs.id })
  expect((await mine.search('old harbour')).map((hit) => hit.key)).toEqual(['harbour.md'])
  expect((await others.search('old harbour')).map((hit) => hit.key)).toEqual(['harbour.md'])
  expect((await mine.earlier?.('old harbour'))?.map((hit) => hit.number)).toEqual([1])
  expect(await others.earlier?.('old harbour')).toEqual([])
  // The Team's memory as the web UI and the CLI have it shows no conversation.
  expect(teamMemory(env.db, env.paths, team).earlier).toBeUndefined()
  expect((await teamMemory(env.db, env.paths, team).list()).map((entry) => entry.key)).toEqual([
    'harbour.md',
  ])
})

test('a helper’s conversation is found by its task and its answer, not by what every helper is told', async () => {
  const agent = newAgent()
  const helper = conversationOf(agent, 'Helper: Find the pier.')
  helper.user(helperMessage('Find the pier the island ferry leaves from.'))
  helper.says('It leaves from pier 3 of the old harbour.')
  const today = conversationOf(agent, 'Today')
  today.user('Good morning.')
  await syncConversations(env.db, env.paths)

  expect(await earlier(agent, today.id, 'ferry pier')).toMatchObject([
    {
      conversationId: helper.id,
      conversationTitle: 'Helper: Find the pier.',
      number: 1,
      role: 'user',
      snippet: 'Find the pier the island ferry leaves from.',
    },
    { conversationId: helper.id, number: 2, role: 'assistant' },
  ])
  // Bazilion's words before the task are in every helper's conversation, and nobody's.
  expect(await earlier(agent, today.id, 'helper tools answer')).toEqual([])
})

test('a stored credential is neither kept nor shown, one stored since included', async () => {
  const agent = newAgent()
  openSecrets(env.db, PASSWORD).set('BRAVE_API_KEY', 'brave-key-4f9a2c71d0e3')
  setAgentSecret(env.db, PASSWORD, agent, { name: 'HARBOUR_TOKEN', value: 'harbour-token-77aa91' })
  const talk = conversationOf(agent, 'Keys')
  talk.user('The search key is brave-key-4f9a2c71d0e3 and the harbour one harbour-token-77aa91.')
  talk.says('Both are saved. The booking code is LATER-CODE-5521, keep it.')
  const kept = talk.user('Thanks.')
  talk.session.appendCompaction('Two keys were saved.', kept, 9_000)

  const [first] = await earlier(agent, talk.id, 'search key harbour')
  expect(first?.snippet).toBe('The search key is [REDACTED] and the harbour one [REDACTED].')
  // The index does not hold them: nothing is found by one.
  expect(await earlier(agent, talk.id, 'brave-key-4f9a2c71d0e3')).toEqual([])
  expect(await earlier(agent, talk.id, 'harbour-token-77aa91')).toEqual([])

  // A value stored after the message was read is taken out of what is shown.
  expect((await earlier(agent, talk.id, 'booking code'))[0]?.snippet).toContain('LATER-CODE-5521')
  setAgentSecret(env.db, PASSWORD, agent, { name: 'BOOKING_CODE', value: 'LATER-CODE-5521' })
  const [shown] = await earlier(agent, talk.id, 'booking code')
  expect(shown?.snippet).toBe('Both are saved. The booking code is [REDACTED], keep it.')
})

test('a conversation that only grew is read from where it was, and what was added is found', async () => {
  const agent = newAgent()
  const talk = ferryTalk(agent)
  const today = conversationOf(agent, 'Today')
  today.user('Good morning.')
  await syncConversations(env.db, env.paths)
  const held = () =>
    withIndex(env.db, env.paths, (index) => index.said(agent).conversation(talk.id))
  const first = await held()
  expect(first).toMatchObject({ count: 7, upto: 5, size: statSync(talk.file).size })

  // A turn goes on: its messages are added, numbered on from the ones before.
  talk.says('Sunscreen and the tickets.')
  talk.assistant([
    { type: 'toolCall', id: 'call-2', name: 'web_fetch', arguments: { url: 'https://park.test' } },
  ])
  talk.result('call-2', 'Car parks: the long-stay one is behind the customs house.')
  const asked = talk.user('And where do we park the car near the harbour?')
  talk.says('In the long-stay car park behind the customs house.')
  await syncConversation(env.db, env.paths, agent, talk.id)
  const second = await held()
  expect(second).toMatchObject({ count: 12, upto: 5, size: statSync(talk.file).size })
  expect(second?.leaf).not.toBe(first?.leaf)
  // The Agent still reads them in that conversation, and finds them from another.
  expect(await earlier(agent, talk.id, 'customs house')).toEqual([])
  expect(await earlier(agent, today.id, 'customs house')).toMatchObject([
    { conversationId: talk.id, number: 12, role: 'assistant' },
  ])
  expect(await earlier(agent, today.id, 'sunscreen')).toMatchObject([{ number: 8 }])
  // A tool's output is not added either.
  expect(await earlier(agent, today.id, 'park.test')).toEqual([])

  // A second summary: what it stands for is found in the conversation itself from now on.
  talk.session.appendCompaction('Parking was asked about.', asked, 30_000)
  talk.says('Anything else?')
  // Asked for by a turn's search alone: its own conversation is read before it searches.
  expect(await earlier(agent, talk.id, 'sunscreen')).toMatchObject([{ number: 8, here: true }])
  expect((await earlier(agent, talk.id, 'pier'))[0]).toMatchObject({ number: 1 })
  expect(await earlier(agent, talk.id, 'customs house')).toEqual([])
  expect(await held()).toMatchObject({ count: 13, upto: 10 })

  // Read a piece at a time or whole, the index holds the same: the conversation is forgotten
  // and read again from its first line.
  const asks = ['ferry', 'upper deck', 'customs house', 'sunscreen', 'anything else', 'harbour']
  const all = async () => {
    const hits = []
    for (const ask of asks) hits.push(...(await earlier(agent, today.id, ask)))
    return hits.map(({ number, role, at, snippet }) => ({ number, role, at, snippet }))
  }
  const grown = { row: await held(), hits: await all() }
  expect(grown.hits.length).toBeGreaterThan(6)
  await withIndex(env.db, env.paths, (index) => index.said(agent).remove(talk.id))
  expect(await all()).toEqual([])
  await syncConversation(env.db, env.paths, agent, talk.id)
  expect({ row: await held(), hits: await all() }).toEqual(grown)
})

test('a conversation cut back takes its messages with it', async () => {
  const agent = newAgent()
  const talk = ferryTalk(agent)
  const today = conversationOf(agent, 'Today')
  today.user('Good morning.')
  await syncConversations(env.db, env.paths)
  expect(await earlier(agent, today.id, 'upper deck')).toHaveLength(2)

  // Cut back to its first two messages, as the web UI's Edit does: the summary goes too.
  const branch = talk.session.getBranch()
  const messages = branch.filter((entry) => entry.type === 'message')
  const lastKept = branch[branch.indexOf(messages[2] as (typeof branch)[number]) - 1]
  talk.session.branch((lastKept as (typeof branch)[number]).id)
  talk.session.appendCustomEntry('bazilion.truncate', { keep: 2 })
  await syncConversation(env.db, env.paths, agent, talk.id)

  // What is no longer in it is found nowhere; what it still holds is.
  expect(await earlier(agent, today.id, 'upper deck')).toEqual([])
  expect(await earlier(agent, today.id, 'old harbour pier')).toMatchObject([{ number: 1 }])
  // In the conversation itself nothing is earlier any more: no summary stands for anything.
  expect(await earlier(agent, talk.id, 'old harbour pier')).toEqual([])
  expect(await memorySearchStatus(env.db, env.paths)).toMatchObject({
    conversations: { count: 2, messages: 2 },
  })
})

test('a change is followed while the home’s index is open, and not opened for', async () => {
  const agent = newAgent()
  const talk = ferryTalk(agent)
  // Nothing has opened the index: a change opens none (the daemon reads them all at its start).
  conversationChanged(env.db, env.paths, agent, talk.id)
  await forgetAgentConversations(env.db, env.paths, agent)
  const status = await memorySearchStatus(env.db, env.paths)
  expect(status.conversations).toMatchObject({ count: 0, messages: 0 })

  // Open now: the change is followed, without anybody waiting for it.
  conversationChanged(env.db, env.paths, agent, talk.id)
  await expect
    .poll(async () => (await memorySearchStatus(env.db, env.paths)).conversations.messages)
    .toBe(5)
})

test('an Agent deleted and a conversation gone leave nothing in the index', async () => {
  const agent = newAgent()
  const other = newAgent()
  const talk = ferryTalk(agent)
  const second = ferryTalk(agent, 'Another crossing')
  const theirs = ferryTalk(other, 'Their crossing')
  await syncConversations(env.db, env.paths)
  expect((await memorySearchStatus(env.db, env.paths)).conversations).toMatchObject({
    count: 3,
    messages: 15,
  })

  // A conversation whose row is gone: found at the next reading of them all.
  env.db.raw.run('DELETE FROM agent_conversation_selection WHERE conversation_id = ?', [second.id])
  env.db.raw.run('DELETE FROM agent_conversations WHERE id = ?', [second.id])
  await syncConversations(env.db, env.paths)
  expect((await earlier(agent, talk.id, 'pier')).map((hit) => hit.conversationId)).toEqual([
    talk.id,
  ])

  // The Agent is deleted: its conversations leave at once.
  deleteAgent(env.db, agent)
  await forgetAgentConversations(env.db, env.paths, agent)
  expect((await memorySearchStatus(env.db, env.paths)).conversations).toMatchObject({
    count: 1,
    messages: 5,
  })
  expect((await earlier(other, theirs.id, 'pier')).map((hit) => hit.conversationId)).toEqual([
    theirs.id,
  ])

  // One deleted while the index was closed is cleared at the next start's reading.
  deleteAgent(env.db, other)
  await syncConversations(env.db, env.paths)
  expect((await memorySearchStatus(env.db, env.paths)).conversations).toMatchObject({
    count: 0,
    messages: 0,
  })
})

test('a model on a server of the owner’s own embeds what was said, and it is found by meaning', async () => {
  gufo = await startGufo()
  const config = openConfig(env.db)
  config.set('MULTI_GUFO_URL', gufo.url)
  config.set(MEMORY_SEARCH, 'meaning')
  config.set(MEMORY_EMBEDDINGS, 'multi-gufo:embed')
  const agent = newAgent()
  const talk = ferryTalk(agent)
  await syncConversation(env.db, env.paths, agent, talk.id)
  await expect
    .poll(async () => (await memorySearchStatus(env.db, env.paths)).conversations)
    .toMatchObject({ count: 1, messages: 5, inUse: 'meaning', notSent: [], waiting: 0 })
  const sent = gufo.received
    .filter((request) => request.path === '/v1/embeddings')
    .map((request) => JSON.stringify(request.json))
    .join('\n')
  // What a summary stands for and what came after it, alike.
  expect(sent).toContain('old harbour')
  expect(sent).toContain('crossing')
  // What a tool printed is no part of it.
  expect(sent).not.toContain('gangway')
})

test('a hosted model is sent the notes and nothing of a conversation, which is found by its words', async () => {
  const bodies: string[] = []
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    if (!String(url).startsWith('https://api.openai.com/v1/embeddings')) {
      throw new Error(`unexpected request to ${String(url)}`)
    }
    const body = JSON.parse(String(init?.body)) as { input: string[] }
    bodies.push(String(init?.body))
    return Response.json({
      model: 'text-embedding-3-small',
      data: body.input.map((_, index) => ({ index, embedding: [1, 0, 0, 0] })),
    })
  })
  openSecrets(env.db, PASSWORD).set('OPENAI_API_KEY', 'sk-test-openai-key-1234567890')
  const config = openConfig(env.db)
  config.set(MEMORY_SEARCH, 'meaning')
  config.set(MEMORY_EMBEDDINGS, 'openai:text-embedding-3-small')
  const agent = newAgent()
  const talk = ferryTalk(agent)
  const team = resolveAgent(env.db, env.paths, agent).team
  await teamMemory(env.db, env.paths, team).write('boiler.md', 'The boiler is serviced in autumn.')
  await syncConversation(env.db, env.paths, agent, talk.id)
  await expect
    .poll(async () => {
      const status = await memorySearchStatus(env.db, env.paths)
      return { inUse: status.inUse, waiting: status.waiting, said: status.conversations }
    })
    .toEqual({
      inUse: 'meaning',
      waiting: 0,
      said: {
        count: 1,
        messages: 5,
        inUse: 'keywords',
        notSent: ['openai:text-embedding-3-small'],
        waiting: 0,
      },
    })
  expect((await earlier(agent, talk.id, 'ferry old harbour'))[0]).toMatchObject({ number: 1 })
  const memory = turnMemory(env.db, env.paths, team, { agentId: agent, conversationId: talk.id })
  await memory.search('when is the boiler serviced')
  await memory.earlier?.('when does the ferry leave')
  // The note and the question about notes went to the provider; nothing a conversation said.
  const sent = bodies.join('\n')
  expect(sent).toContain('boiler')
  expect(sent).not.toMatch(/ferry|harbour|upper deck|7:40|crossing/)
})
