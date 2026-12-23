// What an Agent asks a teammate while working for the owner is remembered, so that the reply's
// turn tells the owner's devices.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { agentRepo, createProfile, messageRepo } from '../../src/core/index.ts'
import { createDbMessagingHost } from '../../src/lib/messaging-host.ts'
import { _resetOwnerWorkForTest, repliesToOwnerWork } from '../../src/lib/owner-work.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
  _resetOwnerWorkForTest()
  createProfile(env.db, env.paths, { id: 'p', defaultModel: 'lmstudio:test' })
  for (const [id, name] of [
    ['a1', 'Asker'],
    ['a2', 'Producer'],
  ] as const) {
    agentRepo.insert(env.db, {
      id,
      profileId: 'p',
      name,
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
  }
})
afterEach(() => {
  _resetOwnerWorkForTest()
  env.cleanup()
  vi.restoreAllMocks()
})

const text = (value: string) => JSON.stringify({ text: value })

test('a message sent in a turn that works for the owner is one whose reply is news for them', async () => {
  const theirs = await createDbMessagingHost(env.db, { agentId: 'a1', forOwner: true }).sendMessage(
    {
      to: 'a2',
      replyTo: null,
      payload: text('Review the cuts.'),
    },
  )
  const nobodys = await createDbMessagingHost(env.db, { agentId: 'a1' }).sendMessage({
    to: 'a2',
    replyTo: null,
    payload: text('And the nightly report.'),
  })
  const reply = (to: string) =>
    messageRepo.send(env.db, { from: 'a2', to: 'a1', replyTo: to, payload: text('Done.') })
  expect(repliesToOwnerWork([reply(theirs.messageId)])).toBe(true)
  expect(repliesToOwnerWork([reply(nobodys.messageId)])).toBe(false)
  // Several messages in one turn: one such reply among them is enough.
  expect(repliesToOwnerWork([reply(nobodys.messageId), reply(theirs.messageId)])).toBe(true)
  // A message that answers nothing, and no message at all.
  const fresh = messageRepo.send(env.db, { from: 'a2', to: 'a1', payload: text('Hi.') })
  expect(repliesToOwnerWork([fresh])).toBe(false)
  expect(repliesToOwnerWork([])).toBe(false)
  // The same reply looked at again (its turn could not start the first time) still counts.
  expect(repliesToOwnerWork([reply(theirs.messageId)])).toBe(true)
})
