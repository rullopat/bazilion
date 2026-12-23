// Unit tests for the messaging `ToolHandler`s that Bazilion exposes as pi
// customTools. Called directly here (not through the LLM loop) because the
// tests are about tool *behaviour* — DB side effects, states, error paths —
// not about round-tripping through pi's agent loop.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync as readdir,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { ResolvedAgent } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test } from 'vitest'
import {
  agentRepo,
  createProfile,
  messageRepo,
  resolveAgent,
  spawnAgent,
} from '../../src/core/index.ts'
import * as teamPolicyRepo from '../../src/core/repos/teamPolicies.ts'
import { registerTeam } from '../../src/core/team/register.ts'
import { _resetAgentTurnsForTest, registerAgent } from '../../src/lib/agent-cancel.ts'
import { createDbMessagingHost } from '../../src/lib/messaging-host.ts'
import { endTurnMessages, noteWokenTurn } from '../../src/lib/request-states.ts'
import { messagingTools } from '../../src/runtime/tools/messaging.ts'
import type { ToolHandler } from '../../src/runtime/tools/types.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

function makeAgent(env: TestEnv, name: string): ResolvedAgent {
  const a = spawnAgent(env.db, env.paths, {
    profileId: 'p',
    name,
    teamId: env.teamId,
  })
  return resolveAgent(env.db, env.paths, a.id)
}

function findHandler(handlers: ToolHandler[], name: string): ToolHandler {
  const h = handlers.find((x) => x.def.name === name)
  if (!h) throw new Error(`no handler: ${name}`)
  return h
}

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
  createProfile(env.db, env.paths, {
    id: 'p',
    defaultModel: 'mock:m',
  })
})
afterEach(() => {
  _resetAgentTurnsForTest()
  env.cleanup()
})

/** The messaging tools of a turn of `agent`, as a turn's worker has them. */
function toolsOf(agent: ResolvedAgent, turnId = `turn-${agent.agent.id}`): ToolHandler[] {
  return messagingTools(
    createDbMessagingHost(env.db, {
      agentId: agent.agent.id,
      turnId,
      incomingDir: env.paths.resultsIncomingDir,
    }),
    {
      // As the shell tooling copies a file the Agent names: from its workspace.
      copy: async (path, destination) => {
        copyFileSync(join(agent.team.path, path), destination)
        return 0
      },
      dir: env.paths.resultsIncomingDir,
    },
  )
}

/** The id `send_message` reports. */
function sentId(result: unknown): string {
  return /^sent message (\S+);/.exec(String(result))?.[1] ?? ''
}

test("send_message stores a message from the turn's Agent to the recipient", async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  await findHandler(toolsOf(a), 'send_message').invoke({ to: b.agent.id, text: 'hi B, this is A' })

  const inbox = messageRepo.listInbox(env.db, b.agent.id)
  expect(inbox).toHaveLength(1)
  expect(inbox[0]?.fromAgentId).toBe(a.agent.id)
  expect(inbox[0]?.state).toBe('waiting')
  expect(JSON.parse(inbox[0]?.payload ?? '{}').text).toBe('hi B, this is A')
})

test('read_inbox returns the unread messages, which the turn then works on', async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  for (const text of ['first', 'second'])
    messageRepo.send(env.db, {
      from: a.agent.id,
      to: b.agent.id,
      payload: JSON.stringify({ text }),
    })

  const result = String(await findHandler(toolsOf(b, 'turn-b'), 'read_inbox').invoke({}))
  expect(result).toContain('first')
  expect(result).toContain('second')
  // Read, and this turn's to work on: no wake brings them again.
  expect(messageRepo.listInbox(env.db, b.agent.id, { unreadOnly: true })).toHaveLength(0)
  expect(messageRepo.takenBy(env.db, 'turn-b').map((m) => m.state)).toEqual(['working', 'working'])
})

test('an answer marks the message answered, and reaches the sender with its reply_to', async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  const id = sentId(
    await findHandler(toolsOf(a), 'send_message').invoke({ to: b.agent.id, text: '2+2?' }),
  )
  await findHandler(toolsOf(b), 'send_message').invoke({ to: a.agent.id, text: '4', reply_to: id })
  expect(messageRepo.get(env.db, id)?.state).toBe('answered')
  const [answer] = messageRepo.listInbox(env.db, a.agent.id)
  expect(answer?.replyTo).toBe(id)
  expect(JSON.parse(answer?.payload ?? '{}').text).toBe('4')
})

test('an unknown reply_to is refused, with its reason', async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  await expect(
    findHandler(toolsOf(b), 'send_message').invoke({
      to: a.agent.id,
      text: 'done',
      reply_to: 'no-such-message',
    }),
  ).rejects.toThrow('reply_to: there is no message no-such-message')
  expect(messageRepo.listInbox(env.db, a.agent.id)).toHaveLength(0)
})

test('a message passed on to a third Agent with its reply_to does not answer it', async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  const c = makeAgent(env, 'C')
  const asked = messageRepo.send(env.db, { from: a.agent.id, to: b.agent.id, payload: 'when?' })
  await findHandler(toolsOf(b), 'send_message').invoke({
    to: c.agent.id,
    text: 'A asks when.',
    reply_to: asked.id,
  })
  expect(messageRepo.get(env.db, asked.id)?.state).toBe('waiting')
})

test('wait_for_reply returns when the answer comes, which wakes no one afterwards', async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  const sent = messageRepo.send(env.db, {
    from: a.agent.id,
    to: b.agent.id,
    payload: JSON.stringify({ text: 'ping' }),
  })
  const waiting = findHandler(toolsOf(a, 'turn-a'), 'wait_for_reply').invoke({
    message_id: sent.id,
  })
  // Taken by B's turn first: a change, so the wait returns with it.
  messageRepo.take(env.db, [sent.id], 'turn-b')
  expect(String(await waiting)).toBe(`${sent.id}: B is working on it`)
  const next = findHandler(toolsOf(a, 'turn-a'), 'wait_for_reply').invoke({ message_id: sent.id })
  messageRepo.send(env.db, {
    from: b.agent.id,
    to: a.agent.id,
    payload: JSON.stringify({ text: 'pong' }),
    replyTo: sent.id,
  })
  expect(String(await next)).toContain(`to ${sent.id}: pong`)
  // The answer is the waiting turn's now: it starts no turn of A's.
  expect(messageRepo.listRecipientsWithUnread(env.db)).toEqual([])
  expect(messageRepo.takenBy(env.db, 'turn-a')).toHaveLength(1)
})

test('wait_for_reply returns at once for what cannot change by itself, and after its timeout', async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  const wait = findHandler(toolsOf(a), 'wait_for_reply')
  const sent = messageRepo.send(env.db, { from: a.agent.id, to: b.agent.id, payload: 'ping' })
  expect(String(await wait.invoke({ message_id: sent.id, timeout_ms: 50 }))).toBe(
    `${sent.id}: waiting; B reads it now`,
  )
  agentRepo.archive(env.db, b.agent.id)
  expect(String(await wait.invoke({ message_id: sent.id }))).toContain(
    'B is archived and reads it once unarchived',
  )
  await expect(wait.invoke({ message_id: 'someone-elses' })).rejects.toThrow(
    'you sent no message someone-elses',
  )
})

test('wait_for_reply ends with the turn', async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  const sent = messageRepo.send(env.db, { from: a.agent.id, to: b.agent.id, payload: 'ping' })
  const turn = new AbortController()
  const host = createDbMessagingHost(env.db, { agentId: a.agent.id, turnId: 'turn-a' })
  const waiting = Promise.resolve(host.waitForReply({ ids: [sent.id] }, turn.signal))
  turn.abort()
  await expect(waiting).rejects.toThrow('stopped with the turn')
})

test('send_message says what the recipient is doing', async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  const send = findHandler(toolsOf(a), 'send_message')
  expect(String(await send.invoke({ to: b.agent.id, text: 'one' }))).toMatch(
    /^sent message \S+; B reads it now$/,
  )
  registerAgent(b.agent.id, new AbortController())
  expect(String(await send.invoke({ to: b.agent.id, text: 'two' }))).toMatch(
    /; B is busy and reads it when its turn ends$/,
  )
})

test('send_message rejects unknown recipient', async () => {
  const a = makeAgent(env, 'A')
  await expect(
    findHandler(toolsOf(a), 'send_message').invoke({ to: 'nope', text: 'hi' }),
  ).rejects.toThrow()
})

test("a message sent with wake: false waits for its recipient's next turn, and no wake takes it", async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  const send = findHandler(toolsOf(a), 'send_message')
  expect(
    String(await send.invoke({ to: b.agent.id, text: 'FYI: the API moved', wake: false })),
  ).toContain("it waits for B's next turn")
  expect(messageRepo.listRecipientsWithUnread(env.db)).toEqual([])
  expect(messageRepo.unreadCount(env.db, b.agent.id)).toBe(1)
  // A message that wakes it does; the quiet one is left to the turn's quiet mail, so the wake
  // never tells it to answer what was sent for it to know.
  await send.invoke({ to: b.agent.id, text: 'please review' })
  expect(messageRepo.listRecipientsWithUnread(env.db)).toEqual([b.agent.id])
  const next = messageRepo.nextInboxConversation(env.db, b.agent.id)
  expect(next && 'opens' in next).toBe(true)
  expect(
    messageRepo.unreadQuiet(env.db, b.agent.id).map((m) => messageRepo.messageText(m.payload)),
  ).toEqual(['FYI: the API moved'])
})

test('a message sent with reply: false wakes its recipient, and an answer to it waits quietly', async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  const fromA = toolsOf(a)
  const sent = String(
    await findHandler(fromA, 'send_message').invoke({
      to: b.agent.id,
      text: 'The owner will write to you directly about the brief.',
      reply: false,
    }),
  )
  // It is read now: its recipient wakes, told that no answer is asked.
  expect(sent).toMatch(/^sent message \S+; B reads it now; no reply asked$/)
  expect(messageRepo.listRecipientsWithUnread(env.db)).toEqual([b.agent.id])
  const id = sentId(sent)
  expect(messageRepo.deliveryOf(messageRepo.get(env.db, id)?.payload ?? '')).toEqual({
    wake: true,
    reply: false,
  })
  // Nothing will come back to wait for.
  await expect(findHandler(fromA, 'wait_for_reply').invoke({ message_id: id })).rejects.toThrow(
    'asked for no reply',
  )
  messageRepo.take(env.db, [id], 'turn-b')
  // An answer sent anyway starts no turn of its sender's: it waits for its next one.
  const answered = String(
    await findHandler(toolsOf(b), 'send_message').invoke({
      to: a.agent.id,
      text: 'Noted, thanks.',
      reply_to: id,
    }),
  )
  expect(answered).toContain('asked for no reply, so yours waits for its sender')
  expect(messageRepo.listRecipientsWithUnread(env.db)).toEqual([])
  expect(messageRepo.unreadQuiet(env.db, a.agent.id).map((m) => m.replyTo)).toEqual([id])
})

test("wait_for_reply over several messages returns at the first change, with each one's state", async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  const c = makeAgent(env, 'C')
  const first = messageRepo.send(env.db, {
    from: a.agent.id,
    to: b.agent.id,
    payload: '{"text":"q1"}',
  })
  const second = messageRepo.send(env.db, {
    from: a.agent.id,
    to: c.agent.id,
    payload: '{"text":"q2"}',
  })
  messageRepo.send(env.db, {
    from: b.agent.id,
    to: a.agent.id,
    payload: '{"text":"answer one"}',
    replyTo: first.id,
  })
  const waited = String(
    await findHandler(toolsOf(a), 'wait_for_reply').invoke({ message_ids: [first.id, second.id] }),
  )
  expect(waited).toContain(`to ${first.id}: answer one`)
  expect(waited).toContain(`${second.id}: waiting; C reads it now`)
})

test('a message withdrawn before it is read is never delivered', async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  const tools = toolsOf(a)
  const id = sentId(await findHandler(tools, 'send_message').invoke({ to: b.agent.id, text: 'x' }))
  expect(String(await findHandler(tools, 'withdraw_message').invoke({ message_id: id }))).toBe(
    `withdrew message ${id}: B never gets it`,
  )
  expect(messageRepo.get(env.db, id)?.state).toBe('withdrawn')
  expect(messageRepo.listRecipientsWithUnread(env.db)).toEqual([])
  // Withdrawn already; and nobody else's message is withdrawn.
  expect(String(await findHandler(tools, 'withdraw_message').invoke({ message_id: id }))).toContain(
    'is withdrawn already',
  )
  await expect(
    findHandler(toolsOf(b), 'withdraw_message').invoke({ message_id: id }),
  ).rejects.toThrow('you sent no message')
})

test('withdrawing a message being worked on stops the turn it woke; the rest of its mail waits again', async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  const c = makeAgent(env, 'C')
  const mine = messageRepo.send(env.db, { from: a.agent.id, to: b.agent.id, payload: 'x' })
  const theirs = messageRepo.send(env.db, { from: c.agent.id, to: b.agent.id, payload: 'y' })
  const turn = new AbortController()
  messageRepo.take(env.db, [mine.id, theirs.id], 'inbox:b')
  noteWokenTurn('inbox:b', turn)
  expect(
    String(await findHandler(toolsOf(a), 'withdraw_message').invoke({ message_id: mine.id })),
  ).toBe(`withdrew message ${mine.id}: B's turn on it is stopped`)
  expect(turn.signal.aborted).toBe(true)
  endTurnMessages(env.db, 'inbox:b', { kind: 'stopped' })
  expect(messageRepo.get(env.db, mine.id)?.state).toBe('withdrawn')
  expect(messageRepo.get(env.db, theirs.id)?.state).toBe('waiting')
})

test("files sent with a message are copied among the recipient's uploads, and the message names them", async () => {
  const a = makeAgent(env, 'A')
  const b = makeAgent(env, 'B')
  mkdirSync(join(a.team.path, 'out'), { recursive: true })
  writeFileSync(join(a.team.path, 'out', 'report.csv'), 'a,b\n1,2\n')
  const result = String(
    await findHandler(toolsOf(a), 'send_message').invoke({
      to: b.agent.id,
      text: 'The numbers.',
      files: ['out/report.csv'],
    }),
  )
  expect(result).toContain('with a file')
  const [message] = messageRepo.listInbox(env.db, b.agent.id)
  expect(message?.files).toEqual([{ name: 'report.csv', size: 8 }])
  const copy = join(b.agent.dir, 'uploads', 'messages', message?.id ?? '', 'report.csv')
  expect(readFileSync(copy, 'utf8')).toBe('a,b\n1,2\n')
  // Nothing is left of the worker's copy.
  expect(
    existsSync(env.paths.resultsIncomingDir) ? readdir(env.paths.resultsIncomingDir) : [],
  ).toEqual([])
  // A file that cannot be read sends nothing.
  await expect(
    findHandler(toolsOf(a), 'send_message').invoke({
      to: b.agent.id,
      text: 'more',
      files: ['nope.csv'],
    }),
  ).rejects.toThrow('no such file: nope.csv')
  expect(messageRepo.listInbox(env.db, b.agent.id)).toHaveLength(1)
})

test('files reach an Agent of another Team the connection lets it write to', async () => {
  const other = registerTeam(env.db, { id: 'other' }, env.paths)
  const a = makeAgent(env, 'A')
  const b = resolveAgent(
    env.db,
    env.paths,
    spawnAgent(env.db, env.paths, { profileId: 'p', name: 'B', teamId: other.id }).id,
  )
  teamPolicyRepo.update(env.db, env.teamId, { edges: [{ from: a.agent.id, to: 'outside' }] })
  teamPolicyRepo.update(env.db, other.id, { edges: [{ from: 'outside', to: b.agent.id }] })
  writeFileSync(join(a.team.path, 'brief.md'), '# Brief\n')
  await findHandler(toolsOf(a), 'send_message').invoke({
    to: b.agent.id,
    text: 'The brief.',
    files: ['brief.md'],
  })
  const [message] = messageRepo.listInbox(env.db, b.agent.id)
  // In the recipient's own folder, which its Team's sandbox mounts; not in the sender's Team.
  const copy = join(b.agent.dir, 'uploads', 'messages', message?.id ?? '', 'brief.md')
  expect(readFileSync(copy, 'utf8')).toBe('# Brief\n')
  expect(message?.files).toEqual([{ name: 'brief.md', size: 8 }])
  // Refused by the policy the other way, a file sends nothing and leaves nothing behind.
  writeFileSync(join(b.team.path, 'answer.md'), 'no')
  await expect(
    findHandler(toolsOf(b), 'send_message').invoke({
      to: a.agent.id,
      text: 'Back.',
      files: ['answer.md'],
    }),
  ).rejects.toThrow()
  expect(messageRepo.listInbox(env.db, a.agent.id)).toEqual([])
  expect(existsSync(join(a.agent.dir, 'uploads', 'messages'))).toBe(false)
  expect(
    existsSync(env.paths.resultsIncomingDir) ? readdir(env.paths.resultsIncomingDir) : [],
  ).toEqual([])
})
