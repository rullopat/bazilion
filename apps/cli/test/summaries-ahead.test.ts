// A long conversation's summary is made ahead of time (BAZ-163): once its next turn is likely to
// fill the model's window, the real daemon asks the model for the summary right after a turn,
// holding the Agent meanwhile as a turn does, and the next turn starts from it. The model is a
// stand-in of the owner's own server, which says how much each reply read.

import type {
  ActivityResponse,
  ChatFrame,
  SessionMessagesResponse,
  UsageReport,
  UserQueueListResponse,
} from '@bazilion/api-types'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import {
  type CannedResponse,
  FIXTURE_WINDOW,
  type MockLlm,
  reply,
  startLmStudioMock,
} from './fixtures/mock-lmstudio.ts'
import { holding, reading } from './fixtures/turns.ts'
import { extractAgentId } from './helpers.ts'
import { restartTestServer, startTestServer, type TestServer } from './server-fixture.ts'

let server: TestServer
let provider: MockLlm
let agentId: string
let made = 0

/** About 10,000 tokens as Pi counts them: more than a compaction keeps of the stand-in's window. */
const LONG = (letter: string) => letter.repeat(40_000)

const serverEnv = () => ({
  LMSTUDIO_URL: provider.url,
  BAZILION_BASH_SANDBOX: 'off',
  BAZILION_SCHEDULER: 'off',
  BAZILION_BROWSER_ENABLED: 'false',
})

beforeAll(async () => {
  // The numbers below are for this window: Pi compacts a turn past three quarters of it.
  expect(FIXTURE_WINDOW).toBe(32_768)
  provider = await startLmStudioMock()
  server = await startTestServer(serverEnv())
  const template = await server.cli([
    'agent-template',
    'create',
    'longwinded',
    '--model',
    'lmstudio:test-model',
  ])
  expect(template.exitCode, template.stderr).toBe(0)
})
afterAll(async () => {
  await server?.stop()
  await provider?.stop()
})
beforeEach(async () => {
  provider.reset()
  const spawned = await server.cli([
    'agent',
    'spawn',
    '--template',
    'longwinded',
    '--name',
    `Talker ${++made}`,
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

/** One turn, to its end. */
async function turn(message: string): Promise<ChatFrame[]> {
  const response = await post('/chat', { message })
  expect(response.status).toBe(200)
  const read = reading<ChatFrame>(response)
  await read.done
  expect(read.frames.filter((frame) => frame.kind === 'fatal')).toEqual([])
  return read.frames
}

/** A reply after which the model says its window holds `tokens`. */
function saying(content: string, tokens: number): CannedResponse {
  return {
    ...reply(content),
    usage: { prompt_tokens: tokens - 100, completion_tokens: 100, total_tokens: tokens },
  }
}

/** A request answered at once, its body kept. */
function answering(canned: CannedResponse, bodies: string[]) {
  const request = holding(canned, bodies)
  request.go()
  return request
}

async function until<T>(what: string, found: () => Promise<T | undefined | null | false>) {
  const deadline = Date.now() + 20_000
  for (;;) {
    const value = await found()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

const conversation = () => get<SessionMessagesResponse>('/sessions/messages')
const summarized = () =>
  until('the summary to join the conversation', async () => {
    const now = await conversation()
    return now.compactions.length > 0 && now
  })

/** Two turns of a conversation, the second of which leaves the window nearly full. */
async function twoLongTurns(bodies: string[]) {
  provider.push([
    answering(saying('Noted, the harbour.', 12_000), bodies).handler,
    answering(saying('Noted, the ferry.', 23_000), bodies).handler,
  ])
  await turn(`The harbour: ${LONG('x')}`)
  await turn(`The ferry: ${LONG('y')}`)
}

test('a conversation whose next turn would fill the window is summarized after a turn, and goes on from the summary', async () => {
  const bodies: string[] = []
  const summary = answering(saying('The owner described the old harbour.', 9_000), bodies)
  provider.push([
    answering(saying('Noted, the harbour.', 12_000), bodies).handler,
    // Far from the window, and no turn has been long yet: nothing is asked after it.
  ])
  await turn(`The harbour: ${LONG('x')}`)
  provider.push([answering(saying('Noted, the ferry.', 23_000), bodies).handler, summary.handler])
  // The turn ends as any other: its reader waits for no summary.
  await turn(`The ferry: ${LONG('y')}`)
  expect((await conversation()).context.tokens).toBe(23_000)

  // Asked of the model by the daemon itself, of what a compaction would not keep.
  await summary.came
  const now = await summarized()
  expect(bodies).toHaveLength(3)
  expect(bodies[2]).toContain('xxxxxxxxxxxxxxxx')
  expect(bodies[2]).not.toContain('yyyyyyyyyyyyyyyy')
  expect(now.compactions).toHaveLength(1)
  expect(now.compactions[0]).toMatchObject({ index: 2, tokensBefore: 23_000 })
  expect(now.compactions[0]?.summary).toContain('The owner described the old harbour.')
  // Every message is still the conversation's, for whoever reads it.
  expect(now.messages.map((message) => message.role)).toEqual([
    'user',
    'assistant',
    'user',
    'assistant',
  ])
  expect((await get<UserQueueListResponse>('/queue')).turnActive).toBe(false)
  // What the summary cost is in the usage report with the two replies, as any compaction's is.
  const used = await fetch(`${server.url}/api/usage?days=1&agent=${agentId}`, { headers: auth() })
  expect(used.status).toBe(200)
  expect(((await used.json()) as UsageReport).totals).toMatchObject({
    calls: 3,
    totalTokens: 12_000 + 23_000 + 9_000,
  })

  // The next turn starts from the summary and what it kept, with no compaction of its own.
  provider.push([answering(saying('A harbour and a ferry.', 13_000), bodies).handler])
  const frames = await turn('What have I told you?')
  expect(JSON.stringify(frames)).toContain('A harbour and a ferry.')
  expect(bodies).toHaveLength(4)
  expect(bodies[3]).toContain('The owner described the old harbour.')
  expect(bodies[3]).toContain('yyyyyyyyyyyyyyyy')
  expect(bodies[3]).not.toContain('xxxxxxxxxxxxxxxx')
  // It is far from its window again: nothing more is asked.
  expect((await conversation()).compactions).toHaveLength(1)
  expect(provider.callCount()).toBe(4)
})

const queue = () => get<UserQueueListResponse>('/queue')
const free = () =>
  until('the Agent to be free', async () => {
    const now = await queue()
    return !now.turnActive && now
  })

test('a summary holds its Agent while it is made: a message sent meanwhile waits, and is answered from the summary', async () => {
  const bodies: string[] = []
  const summary = holding(saying('The owner described the old harbour.', 9_000), bodies)
  provider.push([
    answering(saying('Noted, the harbour.', 12_000), bodies).handler,
    answering(saying('Noted, the ferry.', 23_000), bodies).handler,
    summary.handler,
  ])
  await turn(`The harbour: ${LONG('x')}`)
  await turn(`The ferry: ${LONG('y')}`)
  await summary.came

  // The Agent is at work, and says on what: it is no turn anyone could join or tell.
  const busy = await queue()
  expect(busy).toMatchObject({ turnActive: true, summarizing: true, paused: false })
  expect(busy.turn).toBeUndefined()
  const activity = await fetch(`${server.url}/api/activity`, { headers: auth() })
  expect(
    ((await activity.json()) as ActivityResponse).agents.find((agent) => agent.agentId === agentId),
  ).toMatchObject({ working: true, summarizing: true })
  const listed = await server.cli(['activity'])
  expect(listed.stdout).toContain('working: summarizing its conversation')

  // A turn is refused as a busy Agent refuses one, and is told with what.
  const refused = await post('/chat', { message: 'And the timetable?' })
  expect(refused.status).toBe(409)
  expect(await refused.json()).toMatchObject({
    error: 'The Agent is busy summarizing its conversation.',
    code: 'agent_turn_active',
  })
  // So the message waits as a follow-up, as it does behind a turn; told, it waits too.
  expect((await post('/queue', { message: 'And the timetable?' })).status).toBe(202)
  const told = await post('/tell', { message: 'And the fares?' })
  expect(await told.json()).toMatchObject({ told: false, queued: { text: 'And the fares?' } })
  expect((await queue()).items.map((item) => item.status)).toEqual(['pending', 'pending'])
  expect(provider.callCount()).toBe(3)

  // The summary is written, and what waited is answered from it, one after the other.
  provider.push([
    answering(saying('Every hour.', 13_500), bodies).handler,
    answering(saying('Two coins.', 14_000), bodies).handler,
  ])
  summary.go()
  const now = await summarized()
  expect(now.compactions[0]?.summary).toContain('The owner described the old harbour.')
  await until('both follow-ups to be answered', async () => {
    const waiting = await queue()
    return waiting.items.length === 0 && !waiting.turnActive
  })
  expect(bodies).toHaveLength(5)
  for (const body of bodies.slice(3)) {
    expect(body).toContain('The owner described the old harbour.')
    expect(body).not.toContain('xxxxxxxxxxxxxxxx')
  }
  expect(bodies[3]).toContain('And the timetable?')
  expect(bodies[4]).toContain('And the fares?')
  const after = await conversation()
  expect(after.compactions).toHaveLength(1)
  expect(after.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Two coins.' })
})

test('Stop ends a summary being made: nothing joins the conversation, what waits is not paused, and only the next turn asks again', async () => {
  const bodies: string[] = []
  const first = holding(reply('never written'), bodies)
  provider.push([
    answering(saying('Noted, the harbour.', 12_000), bodies).handler,
    answering(saying('Noted, the ferry.', 23_000), bodies).handler,
    first.handler,
  ])
  await turn(`The harbour: ${LONG('x')}`)
  await turn(`The ferry: ${LONG('y')}`)
  await first.came

  const stopped = await post('/cancel')
  expect(stopped.status).toBe(200)
  // Nobody's turn was stopped: the follow-ups are not held back for it.
  expect(await stopped.json()).toEqual({ cancelled: true, queuePaused: false })
  const idle = await free()
  expect(idle.summarizing).toBeUndefined()
  expect(idle.paused).toBe(false)
  expect((await conversation()).compactions).toEqual([])
  // With nothing to stop, Stop says so.
  expect((await post('/cancel')).status).toBe(409)

  // The conversation's next turn is sent it whole, and a summary is asked after it: the fifth
  // request the model gets, so none was made in between.
  const second = answering(saying('A harbour was described.', 9_000), bodies)
  provider.push([answering(saying('Every hour.', 23_500), bodies).handler, second.handler])
  const frames = await turn('And the timetable?')
  expect(JSON.stringify(frames)).toContain('Every hour.')
  expect(bodies[3]).toContain('xxxxxxxxxxxxxxxx')
  await second.came
  const now = await summarized()
  expect(now.compactions).toHaveLength(1)
  expect(now.compactions[0]?.summary).toContain('A harbour was described.')
  expect(now.compactions[0]).toMatchObject({ tokensBefore: 23_500 })
  await free()
  expect(provider.callCount()).toBe(5)
})

test('the owner’s own Compact takes the place of a summary being made: one compaction, theirs', async () => {
  const bodies: string[] = []
  const first = holding(reply('never written'), bodies)
  provider.push([
    answering(saying('Noted, the harbour.', 12_000), bodies).handler,
    answering(saying('Noted, the ferry.', 23_000), bodies).handler,
    first.handler,
  ])
  await turn(`The harbour: ${LONG('x')}`)
  await turn(`The ferry: ${LONG('y')}`)
  await first.came
  provider.push([answering(reply('Compacted by hand.'), bodies).handler])
  const compacted = await server.cli(['agent', 'chat-compact', agentId, '--yes'])
  expect(compacted.exitCode, compacted.stderr).toBe(0)
  const now = await conversation()
  expect(now.compactions.map((compaction) => compaction.summary)).toEqual([
    expect.stringContaining('Compacted by hand.'),
  ])
  // Nothing is asked for a conversation that was just summarized.
  provider.push([answering(saying('Still here.', 13_000), bodies).handler])
  await turn('Are you there?')
  expect((await conversation()).compactions).toHaveLength(1)
  expect(provider.callCount()).toBe(5)
})

test('switched off, a conversation is summarized only when a turn gets to the end of the window', async () => {
  const off = await server.cli(['config', 'set', 'BAZILION_SUMMARIES_AHEAD', 'false'])
  expect(off.exitCode, off.stderr).toBe(0)
  try {
    const bodies: string[] = []
    await twoLongTurns(bodies)
    provider.push([answering(saying('Every hour.', 23_500), bodies).handler])
    await turn('And the timetable?')
    expect((await conversation()).compactions).toEqual([])
    expect(provider.callCount()).toBe(3)
    // `bazilion config` lists it with the installation's other settings, and what it takes.
    const listed = await server.cli(['config', 'list'])
    expect(listed.stdout).toMatch(/conversations\s+BAZILION_SUMMARIES_AHEAD\s+config\s+false/)
    expect(listed.stdout).toContain('BAZILION_SUMMARIES_AHEAD: true or false')
  } finally {
    const on = await server.cli(['config', 'set', 'BAZILION_SUMMARIES_AHEAD', 'true'])
    expect(on.exitCode, on.stderr).toBe(0)
  }
})

test('a stop of Bazilion gives up a summary being made: nothing of it is kept, and the next start holds the Agent for nothing', async () => {
  const bodies: string[] = []
  const first = holding(reply('never written'), bodies)
  provider.push([
    answering(saying('Noted, the harbour.', 12_000), bodies).handler,
    answering(saying('Noted, the ferry.', 23_000), bodies).handler,
    first.handler,
  ])
  await turn(`The harbour: ${LONG('x')}`)
  await turn(`The ferry: ${LONG('y')}`)
  await first.came
  expect(await queue()).toMatchObject({ turnActive: true, summarizing: true })

  // Stopped as a restart stops it: the daemon does not wait for the summary, and ends.
  await server.stop({ keepHome: true, signal: 'SIGTERM' })
  server = await restartTestServer(server, serverEnv())

  // No turn was cut, so none goes on: the Agent is free, and the conversation is as it was.
  const idle = await queue()
  expect(idle).toMatchObject({ turnActive: false, paused: false, items: [] })
  expect(idle.summarizing).toBeUndefined()
  const kept = await conversation()
  expect(kept.compactions).toEqual([])
  expect(kept.messages.map((message) => message.role)).toEqual([
    'user',
    'assistant',
    'user',
    'assistant',
  ])
  expect(provider.callCount()).toBe(3)

  // Nothing asks for it again by itself; the conversation's next turn does, when it ends.
  const second = answering(saying('A harbour was described.', 9_000), bodies)
  provider.push([answering(saying('Every hour.', 23_500), bodies).handler, second.handler])
  const frames = await turn('And the timetable?')
  expect(JSON.stringify(frames)).toContain('Every hour.')
  expect(bodies[3]).toContain('xxxxxxxxxxxxxxxx')
  await second.came
  const now = await summarized()
  expect(now.compactions).toHaveLength(1)
  expect(now.compactions[0]?.summary).toContain('A harbour was described.')
  await free()
  expect(provider.callCount()).toBe(5)
})
