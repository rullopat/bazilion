import { afterEach, beforeEach, expect, test } from 'vitest'
import { archiveAgent } from '../../src/core/agent/archive.ts'
import { moveAgent } from '../../src/core/agent/move.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as messageRepo from '../../src/core/repos/messages.ts'
import * as teamPolicyRepo from '../../src/core/repos/teamPolicies.ts'
import { registerTeam } from '../../src/core/team/register.ts'
import { mayMessage, messageReach } from '../../src/core/team-policy/authorization.ts'
import { CommunicationDeniedError, sendAgentMessage } from '../../src/lib/communication.ts'
import { makeTestEnv, type TestEnv } from './helpers.ts'

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
  createProfile(env.db, env.paths, { id: 'p', defaultModel: 'm' })
})
afterEach(() => env.cleanup())

function spawn(teamId = env.teamId) {
  return spawnAgent(env.db, env.paths, { profileId: 'p', teamId })
}

test('an open Team lets members message each other without edges', () => {
  const a = spawn()
  const b = spawn()
  expect(teamPolicyRepo.get(env.db, env.teamId)?.mode).toBe('open')
  expect(mayMessage(env.db, a.id, b.id)).toEqual({ allowed: true })
  expect(mayMessage(env.db, b.id, a.id)).toEqual({ allowed: true })
})

test('a restricted Team needs a directed edge between members', () => {
  const a = spawn()
  const b = spawn()
  teamPolicyRepo.update(env.db, env.teamId, {
    mode: 'restricted',
    edges: [{ from: a.id, to: b.id }],
  })
  expect(mayMessage(env.db, a.id, b.id)).toEqual({ allowed: true })
  expect(mayMessage(env.db, b.id, a.id)).toMatchObject({
    allowed: false,
    reason: expect.stringContaining('restricted'),
  })
})

test('messages between Teams need an outside edge on both sides, even for open Teams', () => {
  const other = registerTeam(env.db, { id: 'other' }, env.paths)
  const a = spawn()
  const b = spawn(other.id)
  expect(mayMessage(env.db, a.id, b.id)).toMatchObject({ allowed: false })
  teamPolicyRepo.update(env.db, env.teamId, { edges: [{ from: a.id, to: 'outside' }] })
  expect(mayMessage(env.db, a.id, b.id)).toMatchObject({
    allowed: false,
    reason: expect.stringContaining('other'),
  })
  teamPolicyRepo.update(env.db, other.id, { edges: [{ from: 'outside', to: b.id }] })
  expect(mayMessage(env.db, a.id, b.id)).toEqual({ allowed: true })
  expect(mayMessage(env.db, b.id, a.id)).toMatchObject({ allowed: false })
})

test('self, unknown and archived Agents cannot message', () => {
  const a = spawn()
  const b = spawn()
  expect(mayMessage(env.db, a.id, a.id)).toMatchObject({ allowed: false })
  expect(mayMessage(env.db, a.id, 'missing')).toMatchObject({ allowed: false })
  archiveAgent(env.db, b.id)
  expect(mayMessage(env.db, a.id, b.id)).toMatchObject({ allowed: false })
})

test('a denied message throws its reason and stores nothing', () => {
  const a = spawn()
  const b = spawn()
  teamPolicyRepo.update(env.db, env.teamId, { mode: 'restricted' })
  expect(() =>
    sendAgentMessage(env.db, { from: a.id, to: b.id, payload: 'no', origin: 'test' }),
  ).toThrow(CommunicationDeniedError)
  expect(messageRepo.listInbox(env.db, b.id)).toEqual([])
  teamPolicyRepo.update(env.db, env.teamId, { edges: [{ from: a.id, to: b.id }] })
  const sent = sendAgentMessage(env.db, { from: a.id, to: b.id, payload: 'yes', origin: 'test' })
  expect(messageRepo.listInbox(env.db, b.id)).toMatchObject([{ id: sent.id, payload: 'yes' }])
})

test('policy edits refuse non-members, self edges and outside-to-outside', () => {
  const a = spawn()
  const other = registerTeam(env.db, { id: 'other' }, env.paths)
  const stranger = spawn(other.id)
  expect(() =>
    teamPolicyRepo.update(env.db, env.teamId, { edges: [{ from: a.id, to: stranger.id }] }),
  ).toThrow(/not a member/)
  expect(() =>
    teamPolicyRepo.update(env.db, env.teamId, { edges: [{ from: a.id, to: a.id }] }),
  ).toThrow(/different endpoints/)
  expect(() =>
    teamPolicyRepo.update(env.db, env.teamId, { edges: [{ from: 'outside', to: 'outside' }] }),
  ).toThrow(/different endpoints/)
  expect(teamPolicyRepo.edges(env.db, env.teamId)).toEqual([])
})

test('an Agent leaving a Team leaves its edges behind', () => {
  const other = registerTeam(env.db, { id: 'other' }, env.paths)
  const a = spawn()
  const b = spawn()
  teamPolicyRepo.update(env.db, env.teamId, {
    edges: [
      { from: a.id, to: b.id },
      { from: b.id, to: 'outside' },
    ],
  })
  moveAgent(env.db, env.paths, a.id, other.id)
  expect(teamPolicyRepo.edges(env.db, env.teamId)).toEqual([{ from: b.id, to: 'outside' }])
  expect(teamPolicyRepo.edges(env.db, other.id)).toEqual([])
})

/** One message from one Agent to another, as a turn or the API sends it. */
function send(from: { id: string }, to: { id: string }, payload: string, replyTo?: string) {
  return sendAgentMessage(env.db, {
    from: from.id,
    to: to.id,
    payload,
    ...(replyTo ? { replyTo } : {}),
    origin: 'test',
  })
}

test('along a connection for answers only, each message is answered once and nothing is written first', () => {
  const lead = spawn()
  const worker = spawn()
  const other = spawn()
  teamPolicyRepo.update(env.db, env.teamId, {
    mode: 'restricted',
    edges: [
      { from: lead.id, to: worker.id },
      { from: worker.id, to: lead.id, answersOnly: true },
      { from: other.id, to: worker.id },
    ],
  })
  expect(teamPolicyRepo.edges(env.db, env.teamId)).toEqual(
    expect.arrayContaining([
      { from: lead.id, to: worker.id },
      { from: worker.id, to: lead.id, answersOnly: true },
    ]),
  )
  expect(messageReach(env.db, lead.id, worker.id)).toEqual({ may: 'message' })
  expect(messageReach(env.db, worker.id, lead.id)).toEqual({
    may: 'answer',
    since: expect.any(Number),
  })

  // Nothing was asked yet: nothing to answer, whatever the message says it answers.
  expect(() => send(worker, lead, 'May I start?')).toThrow(/can only answer .+ has sent it nothing/)
  expect(mayMessage(env.db, worker.id, lead.id)).toMatchObject({ allowed: false })

  const asked = send(lead, worker, 'How far is the report?')
  // Without saying which message it answers, it is told which one waits.
  expect(() => send(worker, lead, 'Half done.')).toThrow(
    new RegExp(`say which message this answers \\(reply_to\\)\\. The latest one .+ is ${asked.id}`),
  )
  // Another Agent's message to it is not one to answer the lead with, and neither is its own.
  const fromOther = send(other, worker, 'A word from the side.')
  expect(() => send(worker, lead, 'Half done.', fromOther.id)).toThrow(/is not a message/)

  const answer = send(worker, lead, 'Half done.', asked.id)
  expect(answer.replyTo).toBe(asked.id)
  expect(() => send(worker, lead, 'To add to my answer.', answer.id)).toThrow(/is not a message/)
  // The message is answered: it gives no further say.
  expect(() => send(worker, lead, 'And one more thing.', asked.id)).toThrow(
    /has answered message .+ already/,
  )
  expect(() => send(worker, lead, 'And one more thing.')).toThrow(/has sent it nothing/)

  // The lead writes again, in answer or not: each of its messages can be answered in turn.
  const next = send(lead, worker, 'And the rest?', answer.id)
  expect(send(worker, lead, 'Tomorrow.', next.id).replyTo).toBe(next.id)
  expect(messageRepo.listInbox(env.db, lead.id).map((message) => message.payload)).toEqual([
    'Half done.',
    'Tomorrow.',
  ])
})

test('an open Team needs no connection, and one for answers only holds in it', () => {
  const lead = spawn()
  const worker = spawn()
  const other = spawn()
  teamPolicyRepo.update(env.db, env.teamId, {
    edges: [
      // A connection for any message says nothing an open Team does not say already.
      { from: lead.id, to: other.id },
      { from: worker.id, to: lead.id, answersOnly: true },
    ],
  })
  expect(teamPolicyRepo.mode(env.db, env.teamId)).toBe('open')
  expect(messageReach(env.db, lead.id, worker.id)).toEqual({ may: 'message' })
  expect(messageReach(env.db, other.id, lead.id)).toEqual({ may: 'message' })
  expect(messageReach(env.db, worker.id, other.id)).toEqual({ may: 'message' })
  expect(messageReach(env.db, worker.id, lead.id)).toMatchObject({ may: 'answer' })
  expect(() => send(worker, lead, 'May I start?')).toThrow(/can only answer/)
  const asked = send(lead, worker, 'Start, and tell me when it is done.')
  expect(send(worker, lead, 'It is done.', asked.id).replyTo).toBe(asked.id)
})

/** Move what was sent so far a minute back: it was sent before what happens next. */
function earlier() {
  env.db.raw.run('UPDATE messages SET created_at = created_at - 60000')
}

const since = (from: { id: string }, to: { id: string }) =>
  teamPolicyRepo.edge(env.db, env.teamId, from.id, to.id)?.answersOnlySince ?? null

test('what was sent before a connection became one for answers only is not there to answer', () => {
  const lead = spawn()
  const worker = spawn()
  // An open Team with a past: the lead wrote three times, and the worker answered once, without
  // saying which message.
  const old = send(lead, worker, 'An old question.')
  send(lead, worker, 'Another old question.')
  send(lead, worker, 'A third.')
  send(worker, lead, 'An old answer.')
  earlier()
  const only = [
    { from: lead.id, to: worker.id },
    { from: worker.id, to: lead.id, answersOnly: true },
  ]
  teamPolicyRepo.update(env.db, env.teamId, { mode: 'restricted', edges: only })
  // The refusal names no message of the past, and none of them is taken as answered.
  expect(() => send(worker, lead, 'A word of my own.')).toThrow(
    /has sent it nothing that waits for an answer/,
  )
  expect(() => send(worker, lead, 'A word of my own.', old.id)).toThrow(
    new RegExp(`sent message ${old.id} before that was so`),
  )
  expect(messageRepo.listInbox(env.db, lead.id).map((message) => message.payload)).toEqual([
    'An old answer.',
  ])

  // A save of something else keeps the moment: it gives nothing more to answer, and takes
  // nothing away.
  const asked = send(lead, worker, 'A new question.')
  const set = since(worker, lead)
  expect(set).toEqual(expect.any(Number))
  teamPolicyRepo.update(env.db, env.teamId, { edges: [...only, { from: lead.id, to: 'outside' }] })
  teamPolicyRepo.update(env.db, env.teamId, { mode: 'open' })
  expect(since(worker, lead)).toBe(set)
  expect(send(worker, lead, 'Its answer.', asked.id).replyTo).toBe(asked.id)

  // Made one for any message and one for answers only again, it starts anew.
  const again = send(lead, worker, 'One more question.')
  earlier()
  teamPolicyRepo.update(env.db, env.teamId, { edges: [{ from: worker.id, to: lead.id }] })
  expect(since(worker, lead)).toBeNull()
  teamPolicyRepo.update(env.db, env.teamId, { edges: only })
  expect(since(worker, lead)).toBeGreaterThanOrEqual(set as number)
  expect(() => send(worker, lead, 'Its late answer.', again.id)).toThrow(/before that was so/)
})

test('a message that asked for no reply is none to answer', () => {
  const lead = spawn()
  const worker = spawn()
  teamPolicyRepo.update(env.db, env.teamId, {
    edges: [{ from: worker.id, to: lead.id, answersOnly: true }],
  })
  const told = send(lead, worker, JSON.stringify({ text: 'For your notes.', reply: false }))
  expect(() => send(worker, lead, 'Noted.', told.id)).toThrow(
    new RegExp(`asked for no reply to message ${told.id}`),
  )
  // It is not the message a refusal points at either.
  expect(() => send(worker, lead, 'Noted.')).toThrow(/has sent it nothing that waits/)
  const asked = send(lead, worker, 'And what do you make of it?')
  expect(() => send(worker, lead, 'It reads well.')).toThrow(
    new RegExp(`that waits for an answer is ${asked.id}`),
  )
  expect(send(worker, lead, 'It reads well.', asked.id).replyTo).toBe(asked.id)
})

test('an answer given to another Agent does not use up the one its asker waits for', () => {
  const lead = spawn()
  const worker = spawn()
  const other = spawn()
  teamPolicyRepo.update(env.db, env.teamId, {
    edges: [{ from: worker.id, to: lead.id, answersOnly: true }],
  })
  const asked = send(lead, worker, 'Who knows the launch date?')
  // The worker passes the question on, naming the message it came with.
  send(worker, other, 'The lead asks for the launch date.', asked.id)
  expect(() => send(worker, lead, 'Asking around.')).toThrow(
    new RegExp(`that waits for an answer is ${asked.id}`),
  )
  expect(send(worker, lead, 'It is on Monday.', asked.id).replyTo).toBe(asked.id)
  expect(() => send(worker, lead, 'Or Tuesday.', asked.id)).toThrow(/has answered message/)
})

test("Bazilion's word that a turn failed is no answer: the message is answered once tried again", () => {
  const lead = spawn()
  const worker = spawn()
  teamPolicyRepo.update(env.db, env.teamId, {
    edges: [{ from: worker.id, to: lead.id, answersOnly: true }],
  })
  const asked = send(lead, worker, 'How far is the report?')
  // As the daemon tells the lead that the worker's turn on it failed.
  messageRepo.send(env.db, {
    from: worker.id,
    to: lead.id,
    payload: JSON.stringify({ text: 'The turn failed: Request timed out.', notice: 'failed' }),
    replyTo: asked.id,
  })
  expect(() => send(worker, lead, 'Done now.')).toThrow(
    new RegExp(`that waits for an answer is ${asked.id}`),
  )
  expect(send(worker, lead, 'Done now.', asked.id).replyTo).toBe(asked.id)
  expect(() => send(worker, lead, 'And more.', asked.id)).toThrow(/has answered message/)
})

test('between Teams, answers only on either side leaves the sender answers only', () => {
  const other = registerTeam(env.db, { id: 'other' }, env.paths)
  const a = spawn()
  const b = spawn(other.id)
  teamPolicyRepo.update(env.db, env.teamId, {
    edges: [
      { from: a.id, to: 'outside' },
      { from: 'outside', to: a.id },
    ],
  })
  teamPolicyRepo.update(env.db, other.id, {
    edges: [
      { from: b.id, to: 'outside', answersOnly: true },
      { from: 'outside', to: b.id },
    ],
  })
  // Its own Team lets `b` only answer the Agents of other Teams.
  expect(messageReach(env.db, a.id, b.id)).toEqual({ may: 'message' })
  expect(messageReach(env.db, b.id, a.id)).toMatchObject({ may: 'answer' })
  expect(() => send(b, a, 'Hello from the other Team.')).toThrow(/can only answer/)
  const asked = send(a, b, 'A question across Teams.')
  expect(send(b, a, 'Its answer.', asked.id).replyTo).toBe(asked.id)

  // The Team of `a` lets other Teams only answer it: `b` is answers only whatever its own says.
  teamPolicyRepo.update(env.db, other.id, {
    edges: [
      { from: b.id, to: 'outside' },
      { from: 'outside', to: b.id },
    ],
  })
  expect(messageReach(env.db, b.id, a.id)).toEqual({ may: 'message' })
  teamPolicyRepo.update(env.db, env.teamId, {
    edges: [
      { from: a.id, to: 'outside' },
      { from: 'outside', to: a.id, answersOnly: true },
    ],
  })
  expect(messageReach(env.db, b.id, a.id)).toMatchObject({ may: 'answer' })
  expect(messageReach(env.db, a.id, b.id)).toEqual({ may: 'message' })

  // Both sides say answers only: it is so since the later of the two.
  teamPolicyRepo.update(env.db, other.id, {
    edges: [
      { from: b.id, to: 'outside', answersOnly: true },
      { from: 'outside', to: b.id },
    ],
  })
  env.db.raw.run(
    "UPDATE team_policy_edges SET answers_only_since = CASE team_id WHEN 'other' THEN 5000 ELSE 9000 END WHERE answers_only_since IS NOT NULL",
  )
  expect(messageReach(env.db, b.id, a.id)).toEqual({ may: 'answer', since: 9000 })
})

test('an edge says once what it allows: answersOnly is true or false, and not both', () => {
  const a = spawn()
  const b = spawn()
  const update = (edges: unknown) =>
    teamPolicyRepo.update(env.db, env.teamId, { edges: edges as never })
  expect(() => update([{ from: a.id, to: b.id, answersOnly: 'yes' }])).toThrow(
    /answersOnly must be true or false/,
  )
  expect(() =>
    update([
      { from: a.id, to: b.id },
      { from: a.id, to: b.id, answersOnly: true },
    ]),
  ).toThrow(/given twice/)
  expect(teamPolicyRepo.edges(env.db, env.teamId)).toEqual([])
  // Said twice the same, it is one edge, as before; `false` is the same as not said.
  update([
    { from: a.id, to: b.id, answersOnly: false },
    { from: a.id, to: b.id },
  ])
  expect(teamPolicyRepo.edges(env.db, env.teamId)).toEqual([{ from: a.id, to: b.id }])
})
