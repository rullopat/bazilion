import { readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { type MockLlm, reply, startLmStudioMock, toolCall } from './fixtures/mock-lmstudio.ts'
import { extractAgentId } from './helpers.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

// This suite tests the inbox CLI / HTTP surface (list / show / read / replyTo)
// in isolation. Bazilion's scheduler runs inbox auto-delivery every tick,
// which would drain these tests' seeded messages and mark them read before
// the assertions run. We disable the scheduler for this fixture; the
// auto-delivery flow is covered end-to-end by `inbox-autodeliver.test.ts`.
let server: TestServer
let mock: MockLlm
beforeAll(async () => {
  mock = await startLmStudioMock()
  server = await startTestServer({ BAZILION_SCHEDULER: 'off', LMSTUDIO_URL: mock.url })
})
afterAll(async () => {
  await server.stop()
  await mock.stop()
})
beforeEach(() => server.reset())

async function spawnTwoAgents(): Promise<{ a: string; b: string }> {
  await server.cli(['agent-template', 'create', 'p', '--model', 'm'])
  let r = await server.cli(['agent', 'spawn', '--template', 'p'])
  const a = extractAgentId(r.stdout)
  r = await server.cli(['agent', 'spawn', '--template', 'p'])
  const b = extractAgentId(r.stdout)
  return { a, b }
}

function firstIdFromSend(stdout: string): string {
  const m = stdout.match(/sent message ([\w-]+)/)
  if (!m?.[1]) throw new Error(`no message id in: ${stdout}`)
  return m[1]
}

function parseInboxIds(stdout: string): string[] {
  return stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('('))
    .map((l) => l.split(/\s+/)[0] ?? '')
    .filter((x) => x.length > 0)
}

test('inbox list shows sent messages', async () => {
  const { a, b } = await spawnTwoAgents()
  const send = await server.cli(['send', a, b, 'first'])
  const id = firstIdFromSend(send.stdout)

  const r = await server.cli(['inbox', 'list', b])
  expect(r.exitCode).toBe(0)
  expect(parseInboxIds(r.stdout)).toContain(id)
  expect(r.stdout).toContain('first')
  expect(r.stdout).toContain('waiting')
})

test('team messages lists what Agents sent each other; activity shows every Agent', async () => {
  const empty = await server.cli(['team', 'messages', 'default'])
  expect(empty.exitCode, empty.stderr).toBe(0)
  expect(empty.stdout).toContain('(no messages between Agents yet)')

  const { a, b } = await spawnTwoAgents()
  const sent = firstIdFromSend((await server.cli(['send', a, b, 'draft the post'])).stdout)
  const thread = await server.cli(['team', 'messages', 'default'])
  expect(thread.exitCode, thread.stderr).toBe(0)
  expect(thread.stdout).toMatch(/-> .*waiting\s+draft the post/)
  const asJson = await server.cli(['team', 'messages', 'default', '--json'])
  expect(JSON.parse(asJson.stdout).messages).toMatchObject([{ id: sent, fromAgentId: a }])
  // The thread is read-only: the message is still unread for its recipient.
  expect((await server.cli(['inbox', 'list', b, '--unread'])).stdout).toContain('waiting')

  const activity = await server.cli(['activity'])
  expect(activity.exitCode, activity.stderr).toBe(0)
  expect(activity.stdout.match(/\bidle\b/g)).toHaveLength(2)
  const filtered = await server.cli(['activity', '--team', 'nobody', '--json'])
  expect(JSON.parse(filtered.stdout)).toEqual({ agents: [] })
})

test('inbox list --unread filters out read messages', async () => {
  const { a, b } = await spawnTwoAgents()
  const s1 = await server.cli(['send', a, b, 'one'])
  const id1 = firstIdFromSend(s1.stdout)
  await server.cli(['send', a, b, 'two'])

  await server.cli(['inbox', 'mark-read', id1])

  const all = await server.cli(['inbox', 'list', b])
  expect(parseInboxIds(all.stdout).length).toBe(2)

  const unread = await server.cli(['inbox', 'list', b, '--unread'])
  const unreadIds = parseInboxIds(unread.stdout)
  expect(unreadIds).not.toContain(id1)
  expect(unreadIds.length).toBe(1)
})

test('inbox show prints message body', async () => {
  const { a, b } = await spawnTwoAgents()
  const s = await server.cli(['send', a, b, 'hello body'])
  const id = firstIdFromSend(s.stdout)

  const r = await server.cli(['inbox', 'show', id])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain('hello body')
  expect(r.stdout).toContain(`id:        ${id}`)
  expect(r.stdout).toContain(`from:      ${a}`)
})

test('inbox mark-read marks a message read', async () => {
  const { a, b } = await spawnTwoAgents()
  const s = await server.cli(['send', a, b, 'mark me'])
  const id = firstIdFromSend(s.stdout)

  const before = await server.cli(['inbox', 'show', id])
  expect(before.stdout).toContain('read:      (unread)')

  const r = await server.cli(['inbox', 'mark-read', id])
  expect(r.exitCode).toBe(0)
  expect(r.stdout).toContain(`marked read: ${id}`)

  const after = await server.cli(['inbox', 'show', id])
  expect(after.stdout).not.toContain('(unread)')
})

test('inbox show fails for unknown message id', async () => {
  await server.cli(['agent-template', 'create', 'p', '--model', 'm'])
  const r = await server.cli(['inbox', 'show', 'nope-not-real'])
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr + r.stdout).toContain('message not found')
})

test('POST with replyTo links the messages', async () => {
  const { a, b } = await spawnTwoAgents()
  const first = await server.cli(['send', a, b, 'please reply'])
  const firstId = firstIdFromSend(first.stdout)

  const res = await fetch(`${server.url}/api/agents/${a}/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${server.token}`,
    },
    body: JSON.stringify({
      from: b,
      payload: { text: 'here is a reply' },
      replyTo: firstId,
    }),
  })
  expect(res.status).toBe(201)
  const msg = (await res.json()) as { id: string; replyTo: string | null }
  expect(msg.replyTo).toBe(firstId)

  const show = await server.cli(['inbox', 'show', msg.id])
  expect(show.stdout).toContain(`reply_to:  ${firstId}`)
})

test('POST replyTo to missing message is rejected', async () => {
  const { a, b } = await spawnTwoAgents()
  const res = await fetch(`${server.url}/api/agents/${b}/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${server.token}`,
    },
    body: JSON.stringify({
      from: a,
      payload: { text: 'ghost reply' },
      replyTo: 'not-a-real-id',
    }),
  })
  expect(res.status).toBe(404)
  const err = (await res.json()) as { error: string }
  expect(err.error).toContain('reply target not found')
})

test('inbox lists the exchanges going on, stops one, and lists the stopped ones', async () => {
  const { a, b } = await spawnTwoAgents()
  const first = await server.cli(['send', a, b, 'start the exchange'])
  const firstId = firstIdFromSend(first.stdout)
  const post = (body: unknown) =>
    fetch(`${server.url}/api/agents/${a}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${server.token}` },
      body: JSON.stringify(body),
    })
  const again = { from: b, payload: { text: 'payload must not appear' }, replyTo: firstId }
  expect((await post(again)).status).toBe(201)
  // The same message to the same Agent in the exchange: not delivered.
  expect((await post(again)).status).toBe(409)

  const exchanges = await server.cli(['team', 'exchange', 'list', 'default'])
  expect(exchanges.exitCode, exchanges.stderr).toBe(0)
  expect(exchanges.stdout).toContain(firstId)
  expect(exchanges.stdout).toContain('2 messages')
  // The first is answered; the answer waits for its asker.
  expect(exchanges.stdout).toMatch(/→ .*: answer waiting/)

  const stop = await server.cli(['team', 'exchange', 'stop', firstId])
  expect(stop.stdout).toContain(
    // The first was answered: only the answer was still waiting.
    `stopped exchange ${firstId}: 0 turns stopped, 1 unread message not delivered`,
  )
  expect((await server.cli(['team', 'exchange', 'list', 'default'])).stdout).toContain(
    '(no exchange going on)',
  )
  expect((await server.cli(['team', 'exchange', 'stop', firstId])).stdout).toContain(
    'was stopped already',
  )

  const stopped = await server.cli(['inbox', 'stopped', a])
  expect(stopped.exitCode).toBe(0)
  expect(stopped.stdout).toContain('repeated a message: not delivered')
  expect(stopped.stdout).toContain('stopped by you')
  expect(stopped.stdout).not.toContain('payload must not appear')
})

test('send_message from a chat turn lands unread in the peer inbox without starting its turn', async () => {
  await server.cli(['agent-template', 'create', 'talker', '--model', 'lmstudio:test-model'])
  const sender = extractAgentId(
    (await server.cli(['agent', 'spawn', '--template', 'talker'])).stdout,
  )
  const peer = extractAgentId((await server.cli(['agent', 'spawn', '--template', 'talker'])).stdout)
  const calls = mock.callCount()
  mock.push([
    toolCall('send_message', { to: peer, text: 'Please review the draft.' }),
    reply('Sent.'),
  ])

  const chat = await server.cli([
    'agent',
    'chat',
    sender,
    '--message',
    'Ask the peer for a review.',
  ])
  expect(chat.exitCode, chat.stderr).toBe(0)
  expect(chat.stdout).toContain('Sent.')

  const inbox = await server.cli(['inbox', 'list', peer, '--unread'])
  expect(inbox.stdout).toContain('Please review the draft.')
  expect(inbox.stdout).toContain(sender.slice(0, 8))
  // Both model calls were the sender's: with the scheduler off, delivery starts no peer turn.
  expect(mock.callCount() - calls).toBe(2)
})

test('a file sent with a message reaches the recipient, and inbox show names it with its state', async () => {
  await server.cli(['agent-template', 'create', 'filer', '--model', 'lmstudio:test-model'])
  const sender = extractAgentId(
    (await server.cli(['agent', 'spawn', '--template', 'filer'])).stdout,
  )
  const peer = extractAgentId((await server.cli(['agent', 'spawn', '--template', 'filer'])).stdout)
  writeFileSync(join(server.home, 'teams', 'default', 'figures.csv'), 'month,total\nmay,12\n')
  mock.push([
    toolCall('send_message', { to: peer, text: 'Check the figures.', files: ['figures.csv'] }),
    reply('Sent with the figures.'),
  ])
  const chat = await server.cli(['agent', 'chat', sender, '--message', 'Send the figures.'])
  expect(chat.exitCode, chat.stderr).toBe(0)

  const listed = await server.cli(['inbox', 'list', peer])
  expect(listed.stdout).toMatch(/waiting/)
  expect(listed.stdout).toContain('1 file')
  const id = parseInboxIds(listed.stdout).find((line) => line !== 'id') ?? ''
  const shown = await server.cli(['inbox', 'show', id])
  expect(shown.stdout).toContain('state:     waiting')
  expect(shown.stdout).toContain(`file:      figures.csv (19 bytes, uploads/messages/${id}/)`)
  expect(
    readFileSync(
      join(server.home, 'agents', peer, 'uploads', 'messages', id, 'figures.csv'),
      'utf8',
    ),
  ).toBe('month,total\nmay,12\n')
})

test('inbox retry tries a failed message again, and only a failed one', async () => {
  await server.cli(['agent-template', 'create', 'talker', '--model', 'lmstudio:test-model'])
  const sender = extractAgentId(
    (await server.cli(['agent', 'spawn', '--template', 'talker'])).stdout,
  )
  const peer = extractAgentId((await server.cli(['agent', 'spawn', '--template', 'talker'])).stdout)
  const id = firstIdFromSend((await server.cli(['send', sender, peer, 'Plan the picnic.'])).stdout)
  // The peer's turn reads it, and its model refuses the next request: the message failed.
  mock.push([
    toolCall('read_inbox', {}),
    (_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'the model is not loaded' } }))
    },
  ])
  await server.cli(['agent', 'chat', peer, '--message', 'Read your mail.'])
  expect((await server.cli(['inbox', 'show', id])).stdout).toMatch(/state: +failed \(/)

  const retried = await server.cli(['inbox', 'retry', id])
  expect(retried.exitCode, retried.stderr).toBe(0)
  expect(retried.stdout).toContain(`waiting again: ${id}`)
  expect((await server.cli(['inbox', 'show', id])).stdout).toContain('state:     waiting')

  const again = await server.cli(['inbox', 'retry', id])
  expect(again.exitCode).not.toBe(0)
  expect(again.stderr + again.stdout).toContain('only a failed one is tried again')
})

test('attention retry gives a failed follow-up once more, and it runs', async () => {
  await server.cli(['agent-template', 'create', 'talker', '--model', 'lmstudio:test-model'])
  const agent = extractAgentId(
    (await server.cli(['agent', 'spawn', '--template', 'talker'])).stdout,
  )
  const until = async <T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> => {
    const end = Date.now() + 30_000
    for (;;) {
      const value = await read()
      if (done(value) || Date.now() > end) return value
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
  type Queue = { items: Array<{ id: string; status: string }> }
  const queue = async () => JSON.parse((await server.cli(['queue', 'list', agent])).stdout) as Queue
  // Its model refuses the follow-up's turn: the follow-up failed, and Attention offers it again.
  mock.push([
    (_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'the model is not loaded' } }))
    },
  ])
  await server.cli(['queue', 'add', agent, '--message', 'Plan the picnic.'])
  await until(queue, (q) => q.items.some((item) => item.status === 'failed'))
  type Listed = { items: Array<{ key: string; kind: string; agentId?: string; retry?: number }> }
  const listed = JSON.parse(
    (await server.cli(['attention', 'list', '--kind', 'turn_failure', '--json'])).stdout,
  ) as Listed
  const item = listed.items.find((entry) => entry.agentId === agent)
  expect(item?.retry).toBe(1)

  mock.push([reply('The picnic is planned.')])
  const retried = await server.cli(['attention', 'retry', item?.key ?? ''])
  expect(retried.exitCode, retried.stderr).toBe(0)
  expect(retried.stdout).toContain('tried 1 turn again')
  const after = await until(queue, (q) => q.items.length === 0)
  // Done, it leaves the queue's list of what waits, runs or failed.
  expect(after.items).toEqual([])
  const again = await server.cli(['attention', 'retry', item?.key ?? ''])
  expect(again.exitCode).not.toBe(0)
})
