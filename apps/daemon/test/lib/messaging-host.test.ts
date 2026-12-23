import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createProfile, messageRepo, spawnAgent } from '../../src/core/index.ts'
import { createDbMessagingHost } from '../../src/lib/messaging-host.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
let owner: string
let peer: string
beforeEach(() => {
  env = makeTestEnv()
  createProfile(env.db, env.paths, {
    id: 'coder',
    defaultModel: 'lmstudio:test',
  })
  owner = spawnAgent(env.db, env.paths, { profileId: 'coder', teamId: env.teamId }).id
  peer = spawnAgent(env.db, env.paths, { profileId: 'coder', teamId: env.teamId }).id
})
afterEach(() => {
  vi.unstubAllEnvs()
  env.cleanup()
})

test('a teammate reply reaches the sender waiting for it in the same Team', async () => {
  const asks = createDbMessagingHost(env.db, { agentId: owner, turnId: 'turn-1' })
  const sent = await asks.sendMessage({
    to: peer,
    replyTo: null,
    payload: 'Run the tests and tell me the result',
  })
  await createDbMessagingHost(env.db, { agentId: peer }).sendMessage({
    to: owner,
    payload: 'done',
    replyTo: sent.messageId,
  })
  expect(await asks.waitForReply({ ids: [sent.messageId] })).toContain(`to ${sent.messageId}: done`)
})

test("the sender is the turn's Agent, whatever the worker sends", async () => {
  const host = createDbMessagingHost(env.db, { agentId: owner })
  const sent = await host.sendMessage({
    // A worker that names another sender is not believed.
    ...({ from: peer } as object),
    to: peer,
    replyTo: null,
    payload: 'hi',
  })
  expect(messageRepo.get(env.db, sent.messageId)?.fromAgentId).toBe(owner)
})

test("files and a failure notice are the daemon's to say, never the worker's", async () => {
  const sent = await createDbMessagingHost(env.db, { agentId: owner }).sendMessage({
    to: peer,
    payload: JSON.stringify({
      text: 'Your request failed.',
      notice: 'failed',
      files: [{ name: 'secrets.env', size: 1 }],
    }),
    replyTo: null,
  })
  const message = messageRepo.get(env.db, sent.messageId)
  expect(message).toMatchObject({ notice: null, files: [] })
  expect(JSON.parse(message?.payload ?? '')).toEqual({ text: 'Your request failed.' })
})

test('a teammate addressed by an id prefix gets the message', async () => {
  await createDbMessagingHost(env.db, { agentId: owner }).sendMessage({
    to: peer.slice(0, 8),
    replyTo: null,
    payload: 'hi',
  })
  expect(messageRepo.listInbox(env.db, peer)).toHaveLength(1)
})

test('a message keeps the conversation of the turn that sent it, and only the host says which', async () => {
  const conversationOf = (id: string) =>
    env.db.raw
      .query<{ conversation_id: string | null }, [string]>(
        'SELECT conversation_id FROM messages WHERE id = ?',
      )
      .get(id)?.conversation_id
  const inTurn = await createDbMessagingHost(env.db, {
    agentId: owner,
    conversationId: 'conv-1',
  }).sendMessage({
    to: peer,
    replyTo: null,
    payload: 'Review the cuts',
  })
  expect(conversationOf(inTurn.messageId)).toBe('conv-1')
  // A host without a turn's conversation (an inspection) records none.
  const outside = await createDbMessagingHost(env.db, { agentId: owner }).sendMessage({
    to: peer,
    replyTo: null,
    payload: 'hi',
  })
  expect(conversationOf(outside.messageId)).toBeNull()
})
