import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { projectAttention } from '../../src/core/index.ts'
import * as conversations from '../../src/core/repos/conversations.ts'
import * as messageRepo from '../../src/core/repos/messages.ts'
import * as triggerDispatchRepo from '../../src/core/repos/triggerDispatches.ts'
import * as queue from '../../src/core/repos/user-queue.ts'
import {
  forgetTurnFailures,
  rememberedTurnFailures,
  rememberTurnFailure,
} from '../../src/core/turn-failures.ts'
import { retryAttention as retryWith } from '../../src/lib/attention-retry.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { seedConversationTarget, seedRegisteredConversation } from '../fixtures/conversation.ts'

let CONVERSATION = ''
const envs: TestEnv[] = []
afterEach(() => {
  for (const env of envs.splice(0)) env.cleanup()
  forgetTurnFailures()
})

function fixture() {
  const env = makeTestEnv()
  envs.push(env)
  const { db } = env
  db.raw.run(
    "INSERT INTO profiles (id,name,default_model,created_at,updated_at) VALUES ('profile','Profile','lmstudio:model',1,1)",
  )
  for (const [id, name] of [
    ['ada', 'Ada'],
    ['bo', 'Bo'],
  ])
    db.raw.run(
      "INSERT INTO agents (id,profile_id,name,status,team_id,created_at) VALUES (?,'profile',?,'idle',?,1)",
      [id, name, env.teamId],
    )
  CONVERSATION = seedRegisteredConversation(db, env.paths, 'bo').id
  return db
}

const retryAttention = (db: TestEnv['db'], key: string) => {
  const env = envs.find((entry) => entry.db === db) as TestEnv
  return retryWith(db, env.paths, key)
}

const items = (db: TestEnv['db']) => projectAttention(db, { state: 'open' }).items

test('a failed follow-up is tried again from Attention, with its place in the queue', () => {
  const db = fixture()
  db.raw.run(
    `INSERT INTO user_queue_items (id,agent_id,conversation_id,source,status,text,diagnostic,created_at,updated_at,finished_at)
     VALUES ('follow-up','bo',?,'http','failed','Plan the picnic.','Request timed out.',10,20,20)`,
    [CONVERSATION],
  )
  const [item] = items(db)
  expect(item).toMatchObject({ kind: 'turn_failure', title: 'Follow-up failed', retry: 1 })
  expect(retryAttention(db, item?.key ?? '')).toEqual({ retried: 1 })
  expect(queue.get(db, 'bo', 'follow-up')).toMatchObject({
    status: 'pending',
    diagnostic: null,
    text: 'Plan the picnic.',
  })
  expect(items(db)).toEqual([])
})

test('a request whose turn failed is tried again from Attention, and its failure leaves', () => {
  const db = fixture()
  const request = messageRepo.send(db, {
    from: 'ada',
    to: 'bo',
    payload: JSON.stringify({ text: 'Mend the kite.' }),
  })
  const turn = `inbox:${request.id}`
  messageRepo.take(db, [request.id], turn)
  messageRepo.settle(db, [request.id], 'failed', 'Request timed out.')
  rememberTurnFailure({
    id: turn,
    agentId: 'bo',
    origin: 'inbox',
    at: 30,
    reason: 'Request timed out.',
  })
  // A turn for an update keeps nothing to give again: it is listed, without Try again.
  rememberTurnFailure({
    id: 'wake:bo:1',
    agentId: 'bo',
    origin: 'wake',
    at: 31,
    reason: 'Request timed out.',
  })
  const [item] = items(db)
  expect(item).toMatchObject({ title: '2 background turns failed', retry: 1 })

  expect(retryAttention(db, item?.key ?? '')).toEqual({ retried: 1 })
  expect(messageRepo.get(db, request.id)?.state).toBe('waiting')
  expect(rememberedTurnFailures().map((failure) => failure.id)).toEqual(['wake:bo:1'])
  const [left] = items(db)
  expect(left).toMatchObject({ title: 'Turn for an update failed' })
  expect(left?.retry).toBeUndefined()
  expect(() => retryAttention(db, left?.key ?? '')).toThrow(
    /nothing in this item can be tried again/,
  )
})

test("a schedule's failed run runs once more in its conversation, and leaves Attention", () => {
  const db = fixture()
  db.raw.run(
    "INSERT INTO agent_triggers (id,agent_id,kind,interval_sec,message,created_at) VALUES ('daily','bo','interval',86400,'Water the plants.',1)",
  )
  db.raw.run(
    `INSERT INTO trigger_dispatches (id,trigger_id,agent_id,conversation_id,scheduled_at,status,finished_at,error)
     VALUES ('run','daily','bo',?,12,'failed',22,'Request timed out.')`,
    [CONVERSATION],
  )
  const [item] = items(db)
  expect(item).toMatchObject({ kind: 'schedule_failure', retry: 1 })
  expect(retryAttention(db, item?.key ?? '')).toEqual({ retried: 1 })
  expect(triggerDispatchRepo.listPending(db)).toMatchObject([
    { triggerId: 'daily', agentId: 'bo', conversationId: CONVERSATION, status: 'pending' },
  ])
  expect(items(db)).toEqual([])
  // While that run is open, the failed one is not tried again a second time.
  const kept = projectAttention(db, { state: 'all' }).items.find((entry) => entry.key === item?.key)
  expect(kept?.retry).toBeUndefined()
  expect(() => retryAttention(db, item?.key ?? '')).toThrow(/nothing in this item/)
})

test('a run of a schedule turned off is not tried again', () => {
  const db = fixture()
  db.raw.run(
    "INSERT INTO agent_triggers (id,agent_id,kind,interval_sec,message,enabled,created_at) VALUES ('daily','bo','interval',86400,'Water the plants.',0,1)",
  )
  db.raw.run(
    `INSERT INTO trigger_dispatches (id,trigger_id,agent_id,conversation_id,scheduled_at,status,finished_at,error)
     VALUES ('run','daily','bo',?,12,'failed',22,'Request timed out.')`,
    [CONVERSATION],
  )
  const [item] = items(db)
  expect(item?.retry).toBeUndefined()
  expect(() => retryAttention(db, item?.key ?? '')).toThrow(/nothing in this item/)
  expect(() => retryAttention(db, 'turn_failure:nobody:cause')).toThrow(/not found/)
  expect(() => retryAttention(db, 'nonsense')).toThrow(/invalid attention key/)
})

test("a run whose conversation can no longer be read runs in the Agent's selected one", () => {
  const db = fixture()
  const env = envs[0] as TestEnv
  db.raw.run(
    "INSERT INTO agent_triggers (id,agent_id,kind,interval_sec,message,created_at) VALUES ('daily','bo','interval',86400,'Water the plants.',1)",
  )
  db.raw.run(
    `INSERT INTO trigger_dispatches (id,trigger_id,agent_id,conversation_id,scheduled_at,status,finished_at,error)
     VALUES ('run','daily','bo',?,12,'failed',22,'Request timed out.')`,
    [CONVERSATION],
  )
  const sessions = join(env.paths.agentDir('bo'), 'sessions')
  const selected = seedConversationTarget(sessions, env.paths.home).id
  conversations.create(db, 'bo', selected)
  conversations.select(db, 'bo', selected)
  rmSync(join(sessions, `${CONVERSATION}.jsonl`))
  const [item] = items(db)
  expect(retryAttention(db, item?.key ?? '')).toEqual({ retried: 1 })
  expect(triggerDispatchRepo.listPending(db)).toMatchObject([{ conversationId: selected }])
})
