// A turn the daemon's stop cuts short goes on at the next start (BAZ-162), and what an Agent asked
// the owner waits through the restart, to be answered all the same (BAZ-161). The real daemon and
// the real worker, stopped in the middle of a turn and started again on the same home.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  AgentQuestion,
  ChatFrame,
  CommandApproval,
  SessionMessagesResponse,
  UserQueueItem,
  UserQueueListResponse,
} from '@bazilion/api-types'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { openDb, resolveAgent, resolvePaths } from '../../daemon/src/core/index.ts'
import {
  type MockLlm,
  reply,
  replyKeeping,
  startLmStudioMock,
  toolCall,
} from './fixtures/mock-lmstudio.ts'
import { event, holding, reading, sentMessages } from './fixtures/turns.ts'
import { extractAgentId } from './helpers.ts'
import { restartTestServer, startTestServer, type TestServer } from './server-fixture.ts'

let server: TestServer
let provider: MockLlm
let agentId: string
let made = 0

const serverEnv = () => ({
  LMSTUDIO_URL: provider.url,
  BAZILION_BASH_SANDBOX: 'off',
  BAZILION_SCHEDULER: 'off',
  BAZILION_BROWSER_ENABLED: 'false',
})

beforeAll(async () => {
  provider = await startLmStudioMock()
  server = await startTestServer(serverEnv())
  const template = await server.cli([
    'agent-template',
    'create',
    'lasting',
    '--model',
    'lmstudio:test-model',
  ])
  expect(template.exitCode, template.stderr).toBe(0)
  // A risky command waits for the owner.
  const asks = await server.cli(['config', 'set', 'BAZILION_BASH_APPROVAL', 'ask'])
  expect(asks.exitCode, asks.stderr).toBe(0)
})
afterAll(async () => {
  await server?.stop()
  await provider?.stop()
})
// An Agent of its own for each test: what one leaves is not the next one's.
beforeEach(async () => {
  provider.reset()
  const spawned = await server.cli([
    'agent',
    'spawn',
    '--template',
    'lasting',
    '--name',
    `Laster ${++made}`,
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

async function startTurn(body: Record<string, unknown>) {
  const response = await post('/chat', body)
  expect(response.status).toBe(200)
  return reading<ChatFrame>(response)
}

/** Stop the daemon as a restart does, and start it again on the same home. */
async function restart(): Promise<void> {
  await server.stop({ keepHome: true, signal: 'SIGTERM' })
  server = await restartTestServer(server, serverEnv())
}

/** Wait until `found` gives something, looking again every few milliseconds. */
async function until<T>(what: string, found: () => Promise<T | undefined | null | false>) {
  const deadline = Date.now() + 20_000
  for (;;) {
    const value = await found()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** The Agent has no turn: none running, none held for the owner. */
const free = () =>
  until('the Agent to be free', async () => {
    const queue = await get<UserQueueListResponse>('/queue')
    return !queue.turnActive && queue
  })

/** What the home's database holds, read beside the daemon or after it stopped. */
function home<T>(read: (db: ReturnType<typeof openDb>) => T): T {
  const db = openDb(resolvePaths(server.home).db)
  try {
    return read(db)
  } finally {
    db.close()
  }
}
const runningTurns = () =>
  home((db) =>
    db.raw
      .query<{ id: string; request_json: string; resumed: number; progressed: number }, [string]>(
        'SELECT id, request_json, resumed, progressed FROM running_turns WHERE agent_id = ?',
      )
      .all(agentId),
  )
const waitingAsks = () =>
  home((db) =>
    db.raw
      .query<{ id: string; kind: string }, [string]>(
        'SELECT id, kind FROM waiting_asks WHERE agent_id = ?',
      )
      .all(agentId),
  )

/** The words of what the model was last asked: the conversation's latest message of the user's. */
function lastUserMessage(body: string | undefined): string {
  return (
    sentMessages(body ?? '{"messages":[]}')
      .filter((message) => message.role === 'user')
      .at(-1)?.text ?? ''
  )
}

test('a follow-up whose turn the stop cut short goes on at the next start, and ends with that turn', async () => {
  const bodies: string[] = []
  const first = holding(reply('First answer.'), bodies)
  const second = holding(toolCall('bash', { command: 'echo never-answered' }), bodies)
  provider.push([first.handler, second.handler])

  const turn = await startTurn({ message: 'Start with this.' })
  await first.came
  const queued = await post('/queue', { message: 'Then count the files.' })
  expect(queued.status).toBe(202)
  const item = (await queued.json()) as UserQueueItem
  first.go()
  await turn.done
  // The follow-up's turn asks the model, which never answers: the daemon stops meanwhile.
  await second.came
  expect(runningTurns()).toMatchObject([{ id: item.id, resumed: 0 }])
  expect(JSON.parse(runningTurns()[0]?.request_json ?? '{}')).toEqual({
    origin: 'http',
    approvals: 'interactive',
    followUp: item.id,
  })

  provider.push([replyKeeping('Three files.', bodies)])
  await restart()

  // Nobody asked for anything: the turn goes on by itself, and the follow-up ends with it.
  const queue = await free()
  expect(queue.paused).toBe(false)
  expect(queue.items).toEqual([])
  expect(runningTurns()).toEqual([])
  expect(
    home((db) =>
      db.raw
        .query<{ status: string; diagnostic: string | null }, [string]>(
          'SELECT status, diagnostic FROM user_queue_items WHERE id = ?',
        )
        .get(item.id),
    ),
  ).toEqual({ status: 'completed', diagnostic: null })

  // What it was told is Bazilion's word about the cut, after everything the conversation held.
  const told = lastUserMessage(bodies.at(-1))
  expect(told).toContain('Bazilion started again')
  expect(told).toContain('the step you were at did not finish')
  expect(told).toContain('The user still waits for what they asked')
  // Each message comes with the time it was sent, on a line of its own before its words.
  expect(
    sentMessages(bodies.at(-1) ?? '')
      .filter((message) => message.role === 'user')
      .map((message) => message.text.split('\n')[1]),
  ).toEqual(['Start with this.', 'Then count the files.', '[[bazilion:wake]]'])

  const saved = await get<SessionMessagesResponse>('/sessions/messages')
  expect(saved.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Three files.' })
})

test('a turn that went on and is cut again before a step of its own ended is not taken up a second time', async () => {
  const bodies: string[] = []
  const first = holding(reply('never'), bodies)
  provider.push([first.handler])
  const turn = await startTurn({ message: 'Work on this.' })
  await first.came
  const again = holding(reply('never either'), bodies)
  provider.push([again.handler])
  await restart()
  await turn.done.catch(() => {})

  // It goes on, asks the model, and is cut once more before anything of it ended.
  await again.came
  expect(runningTurns()).toMatchObject([{ resumed: 1, progressed: 0 }])
  const calls = provider.callCount()
  await restart()

  const queue = await free()
  expect(queue.items).toEqual([])
  expect(runningTurns()).toEqual([])
  expect(provider.callCount()).toBe(calls)
  // The Agent is free for what its owner asks next.
  provider.push([reply('Here again.')])
  const next = await startTurn({ message: 'Are you there?' })
  await next.done
  expect(JSON.stringify(next.frames)).toContain('Here again.')
})

/** A command the owner is asked about, which leaves a file when it runs. */
function riskyCommand(proof: string): string {
  const paths = resolvePaths(server.home)
  const agent = home((db) => resolveAgent(db, paths, agentId))
  // A credential-shaped read, of a file made for this test.
  const target = join(agent.agent.dir, '.env')
  writeFileSync(target, 'SYNTHETIC_NON_PERSONAL_APPROVAL_FIXTURE\n')
  return `cat '${target}' >/dev/null 2>&1; printf executed > ${proof}`
}
const proofPath = (proof: string) =>
  join(home((db) => resolveAgent(db, resolvePaths(server.home), agentId)).team.path, proof)

/** A turn whose command waits for the owner, cut by a restart while it waits. */
async function cutWhileItWaits(proof: string) {
  const command = riskyCommand(proof)
  provider.push([toolCall('bash', { command })])
  const turn = await startTurn({ message: 'Run it.', bashApprovalMode: 'interactive' })
  const asked = await turn.until(
    event('command_approval', (shown) => shown.approval.status === 'pending'),
    'the command waiting',
  )
  expect(waitingAsks()).toEqual([{ id: asked.event.approval.id, kind: 'approval' }])
  await restart()
  await turn.done.catch(() => {})
  return { command, approval: asked.event.approval }
}

test('a command that waits for the owner waits through a restart, and their answer goes on with the turn', async () => {
  const { command, approval } = await cutWhileItWaits('allowed-after-restart.txt')
  const calls = provider.callCount()

  // It waits as before: listed, on the Agent that is held for it, with nothing asked of the model.
  const listed = await fetch(`${server.url}/api/shell-approvals?agentId=${agentId}`, {
    headers: auth(),
  })
  expect(((await listed.json()) as { approvals: CommandApproval[] }).approvals).toMatchObject([
    { id: approval.id, status: 'pending', command },
  ])
  const shown = await server.cli(['approval', 'list'])
  expect(shown.stdout).toContain(approval.id.slice(0, 8))
  expect(shown.stdout).toContain('waiting since')
  expect(shown.stdout).not.toContain('expires')
  const queue = await get<UserQueueListResponse>('/queue')
  expect(queue.turnActive).toBe(true)
  expect(queue.turn).toBeUndefined()
  expect(provider.callCount()).toBe(calls)
  expect(existsSync(proofPath('allowed-after-restart.txt'))).toBe(false)

  // The owner allows it: the turn goes on, is told so, runs it again, and nobody is asked twice.
  const bodies: string[] = []
  const goesOn = holding(toolCall('bash', { command }), bodies)
  provider.push([goesOn.handler, replyKeeping('It ran.', bodies)])
  const allowed = await server.cli(['approval', 'allow', approval.id.slice(0, 8)])
  expect(allowed.exitCode, allowed.stderr).toBe(0)
  await goesOn.came
  const told = lastUserMessage(bodies[0])
  expect(told).toContain('Bazilion started again')
  expect(told).toContain('You wanted to run this command, and it waited for the user:')
  expect(told).toContain(command)
  expect(told).toContain('They allowed it.')
  expect(told).toContain('it will not ask a second time')
  goesOn.go()

  await free()
  expect(readFileSync(proofPath('allowed-after-restart.txt'), 'utf8')).toBe('executed')
  expect(waitingAsks()).toEqual([])
  expect(runningTurns()).toEqual([])
  const saved = await get<SessionMessagesResponse>('/sessions/messages')
  expect(saved.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'It ran.' })
})

test('a command refused after a restart is not run, and the turn is told so', async () => {
  const { approval } = await cutWhileItWaits('refused-after-restart.txt')
  const bodies: string[] = []
  provider.push([replyKeeping('Left as it was.', bodies)])
  const denied = await server.cli(['approval', 'deny', approval.id.slice(0, 8)])
  expect(denied.exitCode, denied.stderr).toBe(0)
  await free()
  expect(lastUserMessage(bodies[0])).toContain('They refused it.')
  expect(existsSync(proofPath('refused-after-restart.txt'))).toBe(false)
  expect(waitingAsks()).toEqual([])
})

test('Stop ends a turn that waits for the owner after a restart, and nothing of it waits any more', async () => {
  await cutWhileItWaits('stopped-after-restart.txt')
  const calls = provider.callCount()
  const stopped = await post('/cancel')
  expect(stopped.status).toBe(200)
  expect(await stopped.json()).toMatchObject({ cancelled: true })
  const queue = await free()
  expect(queue.items).toEqual([])
  expect(waitingAsks()).toEqual([])
  expect(runningTurns()).toEqual([])
  expect((await server.cli(['approval', 'list'])).stdout).toContain(
    '(nothing waiting for approval)',
  )
  expect(provider.callCount()).toBe(calls)
})

test('a question waits through a restart, and its answer goes on with the turn', async () => {
  const question = {
    questions: [{ prompt: 'Which colour?', choices: [{ label: 'Blue' }, { label: 'Green' }] }],
  }
  provider.push([toolCall('ask_user', question)])
  const turn = await startTurn({ message: 'Paint it.', questionMode: 'web' })
  const asked = await turn.until(event('agent_question'), 'the question')
  expect(asked.event.question).not.toHaveProperty('expiresAt')
  expect(waitingAsks()).toEqual([{ id: asked.event.question.id, kind: 'question' }])
  await restart()
  await turn.done.catch(() => {})

  const waiting = await get<{ questions: AgentQuestion[] }>('/questions')
  expect(waiting.questions).toMatchObject([{ id: asked.event.question.id, question }])
  const listed = await server.cli(['question', 'list', agentId])
  expect(listed.stdout).toContain('a question, waiting since')
  expect(listed.stdout).toContain('Which colour?')

  const bodies: string[] = []
  provider.push([replyKeeping('Blue it is.', bodies)])
  const answered = await server.cli([
    'question',
    'answer',
    agentId,
    asked.event.question.id,
    '--choice',
    '1',
  ])
  expect(answered.exitCode, answered.stderr).toBe(0)
  await free()
  const told = lastUserMessage(bodies[0])
  expect(told).toContain('You asked the user:')
  expect(told).toContain('- Which colour?')
  expect(told).toContain('Their answer: Blue')
  expect(waitingAsks()).toEqual([])
  expect(runningTurns()).toEqual([])
  const saved = await get<SessionMessagesResponse>('/sessions/messages')
  expect(saved.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Blue it is.' })
})

test('something an Agent asked the owner to do waits through a restart', async () => {
  const action = { action: { reason: 'Sign in to the shop', instructions: 'Log in, then say so.' } }
  provider.push([toolCall('ask_user', action), reply('I wait for you to sign in.')])
  const turn = await startTurn({ message: 'Order it.', questionMode: 'web' })
  await turn.done
  const before = await get<{ questions: AgentQuestion[] }>('/questions')
  expect(before.questions).toMatchObject([{ question: action }])
  await restart()

  // It held no turn: the Agent is free, and what it asked still waits.
  expect((await get<UserQueueListResponse>('/queue')).turnActive).toBe(false)
  const after = await get<{ questions: AgentQuestion[] }>('/questions')
  expect(after.questions).toEqual(before.questions)
  const listed = await server.cli(['question', 'list', agentId])
  expect(listed.stdout).toContain('an action, waiting since')
  const done = await server.cli([
    'question',
    'answer',
    agentId,
    before.questions[0]?.id ?? '',
    '--done',
  ])
  expect(done.exitCode, done.stderr).toBe(0)
  expect(waitingAsks()).toEqual([])
})
