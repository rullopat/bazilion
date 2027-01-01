// A turn that runs: read from a second place while it goes on (BAZ-160), and told something of
// the owner's that the Agent reads after the step it is at (BAZ-159). The real daemon and the real
// worker, against a model that answers when the test lets it.

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  ChatFrame,
  SessionMessagesResponse,
  TellResponse,
  TurnFrame,
  UserQueueListResponse,
} from '@bazilion/api-types'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { type MockLlm, reply, startLmStudioMock, toolCall } from './fixtures/mock-lmstudio.ts'
import { event, gate, holding, kind, reading, sentMessages } from './fixtures/turns.ts'
import { extractAgentId } from './helpers.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

let server: TestServer
let provider: MockLlm
let agentId: string
let made = 0

beforeAll(async () => {
  provider = await startLmStudioMock()
  server = await startTestServer({
    LMSTUDIO_URL: provider.url,
    BAZILION_BASH_SANDBOX: 'off',
    BAZILION_SCHEDULER: 'off',
    BAZILION_BROWSER_ENABLED: 'false',
  })
  const template = await server.cli([
    'agent-template',
    'create',
    'running',
    '--model',
    'lmstudio:test-model',
  ])
  expect(template.exitCode, template.stderr).toBe(0)
})
afterAll(async () => {
  await server?.stop()
  await provider?.stop()
})
// An Agent of its own for each test: what one leaves waiting is not the next one's.
beforeEach(async () => {
  provider.reset()
  const spawned = await server.cli([
    'agent',
    'spawn',
    '--template',
    'running',
    '--name',
    `Runner ${++made}`,
  ])
  expect(spawned.exitCode, spawned.stderr).toBe(0)
  agentId = extractAgentId(spawned.stdout)
})

const auth = () => ({ authorization: `Bearer ${server.token}`, origin: server.url })
const api = (path: string) => `${server.url}/api/agents/${agentId}${path}`

async function get<T>(path: string): Promise<T> {
  const response = await fetch(api(path), { headers: auth() })
  expect(response.status).toBe(200)
  return (await response.json()) as T
}

function post(path: string, body?: unknown): Promise<Response> {
  return fetch(api(path), {
    method: 'POST',
    headers: { ...auth(), 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
}

async function startTurn(message: string) {
  const response = await post('/chat', { message })
  expect(response.status).toBe(200)
  return reading<ChatFrame>(response)
}

/** What a reader that joins while a reply is written is told the model is at. */
const WRITING = { type: 'model', step: { at: 'writing' } }

test('a second reader joins a running turn, and what the owner tells it reaches the Agent after its step', async () => {
  const bodies: string[] = []
  const first = holding(toolCall('bash', { command: 'echo step-one' }), bodies, 'Looking')
  const second = holding(reply('Both steps done, in blue.'), bodies)
  provider.push([first.handler, second.handler])

  const turn = await startTurn('Do the two steps.')
  await first.came
  await turn.until(event('assistant_delta'), 'the reply starting')

  // The daemon names the turn, for whoever would join it.
  const queue = await get<UserQueueListResponse>('/queue')
  expect(queue.turnActive).toBe(true)
  expect(queue.turn?.conversationId).toBeTruthy()

  const joinedResponse = await fetch(api('/turn'), { headers: auth() })
  expect(joinedResponse.status).toBe(200)
  const reader = reading<TurnFrame>(joinedResponse)
  const joined = await reader.until(kind('joined'), 'the turn so far')
  expect(joined.turn).toEqual(queue.turn)
  // What is saved, then what is on its way: what the model is at (BAZ-164), and the reply as
  // far as it was written.
  expect(joined.messages.map((message) => [message.role, message.content])).toEqual([
    ['user', 'Do the two steps.'],
  ])
  expect(joined.live).toEqual([WRITING, { type: 'assistant_delta', delta: 'Looking' }])

  const told = await post('/tell', { message: 'Also mention blue.' })
  expect(told.status).toBe(200)
  const answer = (await told.json()) as TellResponse
  if (!answer.told) throw new Error('the turn did not take the message')
  // Both readers see it wait.
  for (const stream of [turn, reader]) {
    const waiting = await stream.until(
      event('told', (said) => said.id === answer.id),
      'the message waiting',
    )
    expect(waiting.event.message).toMatchObject({ role: 'user', content: 'Also mention blue.' })
  }

  first.go()
  await second.came
  // The Agent has it after the step, before it is asked again.
  expect(sentMessages(bodies[1] ?? '').slice(-3)).toMatchObject([
    { role: 'assistant' },
    { role: 'tool' },
    { role: 'user', text: expect.stringContaining('Also mention blue.') },
  ])
  for (const stream of [turn, reader]) {
    const read = await stream.until(
      event('user_message', (said) => said.told === answer.id),
      'the Agent reading it',
    )
    expect(read.event.message).toMatchObject({ role: 'user', content: 'Also mention blue.' })
    // The step it waited for came first.
    const order = stream.frames.flatMap((frame) =>
      frame.kind === 'event' ? [frame.event.type] : [],
    )
    expect(order.indexOf('tool_result')).toBeGreaterThan(-1)
    expect(order.indexOf('tool_result')).toBeLessThan(order.lastIndexOf('user_message'))
  }

  second.go()
  const whole = await turn.until(kind('done'), 'the end of the turn')
  expect(whole.messages.map((message) => message.role)).toEqual([
    'user',
    'assistant',
    'tool',
    'user',
    'assistant',
  ])
  // The one that joined holds the first message already: it is sent what follows.
  const rest = await reader.until(kind('done'), 'the end of the turn for the one that joined')
  expect(rest.from).toBe(1)
  expect(rest.messages.map((message) => message.role)).toEqual([
    'assistant',
    'tool',
    'user',
    'assistant',
  ])
  expect(rest.messages.at(-1)?.content).toBe('Both steps done, in blue.')
  await Promise.all([turn.done, reader.done])

  // Nothing is left to join, and nothing waits.
  expect((await fetch(api('/turn'), { headers: auth() })).status).toBe(204)
  const after = await get<UserQueueListResponse>('/queue')
  expect(after.turn).toBeUndefined()
  expect(after.items).toEqual([])
  const saved = await get<SessionMessagesResponse>('/sessions/messages')
  expect(saved.messages.map((message) => [message.role, message.content]).slice(-2)).toEqual([
    ['user', 'Also mention blue.'],
    ['assistant', 'Both steps done, in blue.'],
  ])
})

test('a reader that says what it shows is sent what follows, and one that joins late the steps so far', async () => {
  const bodies: string[] = []
  const first = holding(toolCall('bash', { command: 'echo step-one' }), bodies)
  const second = holding(reply('Done.'), bodies, 'Nearly')
  provider.push([first.handler, second.handler])

  const turn = await startTurn('Run the step.')
  await first.came
  first.go()
  await second.came
  await turn.until(event('assistant_delta'), 'the second reply starting')

  // A page that opened the conversation before the turn shows nothing of it yet.
  const whole = reading<TurnFrame>(await fetch(api('/turn'), { headers: auth() }))
  const all = await whole.until(kind('joined'), 'the turn so far')
  expect(all.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'tool'])
  expect(all.from).toBeUndefined()
  expect(all.live).toEqual([WRITING, { type: 'assistant_delta', delta: 'Nearly' }])

  // One that shows the first message is sent the rest.
  const at = all.messages[0]?.at
  const part = reading<TurnFrame>(await fetch(api(`/turn?after=1&at=${at}`), { headers: auth() }))
  const some = await part.until(kind('joined'), 'what follows the first message')
  expect(some.from).toBe(1)
  expect(some.messages.map((message) => message.role)).toEqual(['assistant', 'tool'])

  // One that wants only what is on its way.
  const live = reading<TurnFrame>(await fetch(api('/turn?live=only'), { headers: auth() }))
  const none = await live.until(kind('joined'), 'what is on its way')
  expect(none.messages).toEqual([])
  expect(none.live).toEqual([WRITING, { type: 'assistant_delta', delta: 'Nearly' }])

  second.go()
  for (const stream of [whole, part, live]) {
    const end = await stream.until(kind('done'), 'the end of the turn')
    // Each is sent what it does not hold: the last reply.
    expect(end.from).toBe(3)
    expect(end.messages.map((message) => [message.role, message.content])).toEqual([
      ['assistant', 'NearlyDone.'],
    ])
  }
  await turn.until(kind('done'), 'the end of the turn')
})

test('what was told to a turn that is stopped first waits as a follow-up, with the queue paused', async () => {
  const bodies: string[] = []
  const first = holding(reply('never said'), bodies)
  provider.push([first.handler])

  const turn = await startTurn('Start the long job.')
  await first.came
  const told = (await (
    await post('/tell', { message: 'Use the newer figures.' })
  ).json()) as TellResponse
  expect(told.told).toBe(true)
  await turn.until(event('told'), 'the message waiting')

  const stopped = await post('/cancel')
  expect(await stopped.json()).toEqual({ cancelled: true, queuePaused: true })
  await turn.done

  const queue = await get<UserQueueListResponse>('/queue')
  expect(queue.paused).toBe(true)
  expect(queue.turnActive).toBe(false)
  expect(queue.items).toMatchObject([{ status: 'pending', text: 'Use the newer figures.' }])
  // The model was asked once: the follow-up waits for Resume.
  expect(provider.callCount()).toBe(1)
})

test('Stop while a step runs ends the turn at that step: what was told meanwhile is not read by it', async () => {
  const bodies: string[] = []
  const first = holding(toolCall('bash', { command: 'sleep 60' }), bodies)
  first.go()
  provider.push([first.handler])

  const turn = await startTurn('Run the long job.')
  await turn.until(event('tool_call'), 'the step starting')
  const told = (await (
    await post('/tell', { message: 'Use the newer figures.' })
  ).json()) as TellResponse
  expect(told.told).toBe(true)
  // It would be read once the step has ended: the stop ends the step, and the turn with it.
  await turn.until(event('told'), 'the message waiting')

  const stopped = await post('/cancel')
  expect(await stopped.json()).toEqual({ cancelled: true, queuePaused: true })
  await turn.done

  const queue = await get<UserQueueListResponse>('/queue')
  expect(queue.turnActive).toBe(false)
  expect(queue.paused).toBe(true)
  expect(queue.items).toMatchObject([{ status: 'pending', text: 'Use the newer figures.' }])
  // The model was asked once, and the conversation holds nothing the stopped turn was told.
  expect(provider.callCount()).toBe(1)
  const conversation = await get<SessionMessagesResponse>('/sessions/messages')
  expect(
    conversation.messages
      .filter((message) => message.role === 'user')
      .map((message) => message.content),
  ).toEqual(['Run the long job.'])
})

test('what a turn took and never read is kept even when the queue is full', async () => {
  const paused = await server.cli(['queue', 'pause', agentId])
  expect(paused.exitCode, paused.stderr).toBe(0)
  for (let waiting = 1; waiting <= 20; waiting++)
    expect((await post('/queue', { message: `Follow-up ${waiting}.` })).status).toBe(202)
  // The queue takes no more from anyone who can still be told so.
  expect((await post('/queue', { message: 'One too many.' })).status).toBe(429)

  const first = holding(reply('never said'), [])
  provider.push([first.handler])
  const turn = await startTurn('Start the long job.')
  await first.came
  const told = (await (
    await post('/tell', { message: 'Use the newer figures.' })
  ).json()) as TellResponse
  expect(told.told).toBe(true)
  await turn.until(event('told'), 'the message waiting')
  expect(await (await post('/cancel')).json()).toMatchObject({ cancelled: true })
  await turn.done

  // Its sender was told it was taken: it waits behind the rest, the twenty-first.
  const queue = await get<UserQueueListResponse>('/queue')
  expect(queue.items).toHaveLength(21)
  expect(queue.items.at(-1)).toMatchObject({ status: 'pending', text: 'Use the newer figures.' })
})

test('told to a conversation no turn runs in, a message is a follow-up of that conversation', async () => {
  const paused = await server.cli(['queue', 'pause', agentId])
  expect(paused.exitCode, paused.stderr).toBe(0)
  const started = async () =>
    ((await (await post('/conversations', {})).json()) as { id: string }).id
  const earlier = await started()
  const selected = await started()
  expect(selected).not.toBe(earlier)

  // The one it names, whichever is selected by now.
  const named = await post('/tell', { message: 'For the earlier one.', conversationId: earlier })
  expect(named.status).toBe(202)
  expect(await named.json()).toMatchObject({
    told: false,
    queued: { conversationId: earlier, text: 'For the earlier one.' },
  })
  // None named: the selected one, as a follow-up always was.
  const unnamed = await post('/tell', { message: 'For this one.' })
  expect(await unnamed.json()).toMatchObject({ told: false, queued: { conversationId: selected } })
  // A conversation that is not the Agent's is nobody's to queue for.
  const unknown = await post('/tell', { message: 'For nobody.', conversationId: 'no-such-one' })
  expect(unknown.status).toBe(400)
  expect((await get<UserQueueListResponse>('/queue')).items).toHaveLength(2)
})

test('told while no turn runs, a message is a follow-up, and the CLI says which it was', async () => {
  const paused = await server.cli(['queue', 'pause', agentId])
  expect(paused.exitCode, paused.stderr).toBe(0)

  const direct = await post('/tell', { message: 'Nobody is working.' })
  expect(direct.status).toBe(202)
  expect(await direct.json()).toMatchObject({
    told: false,
    queued: { status: 'pending', text: 'Nobody is working.' },
  })
  expect((await post('/tell', { message: '   ' })).status).toBe(400)

  const told = await server.cli(['agent', 'tell', agentId, '--message', 'From the terminal.'])
  expect(told.exitCode, told.stderr).toBe(0)
  expect(told.stdout).toMatch(/^no turn took it: queued as follow-up [\w-]+\n$/)
  const json = await server.cli(['agent', 'tell', agentId, '--message', 'As JSON.', '--json'])
  expect(JSON.parse(json.stdout)).toMatchObject({ told: false, queued: { text: 'As JSON.' } })

  const watch = await server.cli(['agent', 'watch', agentId])
  expect(watch.exitCode, watch.stderr).toBe(0)
  expect(watch.stdout).toMatch(/is not working in this conversation/)
  expect((await get<UserQueueListResponse>('/queue')).items).toHaveLength(3)
})

test('the CLI follows a running turn from another terminal, and tells it something', async () => {
  const bodies: string[] = []
  const first = holding(toolCall('bash', { command: 'echo step-one' }), bodies, 'Looking')
  const second = holding(reply('Finished.'), bodies)
  provider.push([first.handler, second.handler])
  const turn = await startTurn('Do it.')
  await first.came

  // Read as it prints: the turn is let go once the terminal has joined it.
  const cwd = mkdtempSync(join(tmpdir(), 'bazilion-watch-'))
  const watching = spawn(
    process.execPath,
    [join(import.meta.dirname, '..', 'src', 'index.ts'), 'agent', 'watch', agentId],
    {
      cwd,
      env: {
        ...process.env,
        BAZILION_HOME: server.home,
        BAZILION_SERVER: server.url,
        BAZILION_TOKEN: server.token,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  try {
    let printed = ''
    const joined = gate()
    watching.stdout.on('data', (chunk: Buffer) => {
      printed += chunk.toString('utf8')
      if (printed.includes('Looking')) joined.open()
    })
    const exited = once(watching, 'close')
    await joined.opened
    expect(printed).toMatch(/^Runner \d+ has been working since /)

    const told = await server.cli(['agent', 'tell', agentId, '--message', 'And say when.'])
    expect(told.exitCode, told.stderr).toBe(0)
    expect(told.stdout).toBe('told: the Agent reads it after its current step\n')

    first.go()
    await second.came
    second.go()
    const [code] = await exited
    expect(code).toBe(0)
    expect(printed).toContain('[told, waiting for the current step: And say when.]')
    expect(printed).toContain('[tool: bash')
    expect(printed).toContain('[told: And say when.]')
    expect(printed).toContain('Finished.')
    // In the order it happened: the step, the message read, the reply.
    expect(printed.indexOf('[tool: bash')).toBeLessThan(printed.indexOf('[told: And say when.]'))
    expect(printed.indexOf('[told: And say when.]')).toBeLessThan(printed.indexOf('Finished.'))
  } finally {
    watching.kill()
    rmSync(cwd, { recursive: true, force: true })
  }
  await turn.done
})
