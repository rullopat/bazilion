// Mail another Agent sent without waking the Agent (`wake: false`) comes in full with the Agent's
// next turn, whatever starts it, and is read once that turn has run. The worker is a stand-in that
// yields the frames a turn would.
import type { ChatFrame } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  createProfile,
  messageRepo,
  providerStateRepo,
  spawnAgent,
  webTokenRepo,
} from '../../src/core/index.ts'
import * as providerModels from '../../src/core/repos/providerModels.ts'
import type { TurnRequest } from '../../src/lib/turn-preparation.ts'
import type { QuietMail } from '../../src/runtime/pi/message-notes.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
let token: string
let agentId: string
let senderId: string
const spawnWorkerTurn = vi.hoisted(() => vi.fn())
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: token }),
}))
vi.mock('../../src/runtime/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/runtime/index.ts')>()),
  spawnWorkerTurn,
}))

beforeEach(() => {
  env = makeTestEnv()
  token = webTokenRepo.create(env.db, 'test', { kind: 'bootstrap' }).token
  providerStateRepo.setEnabled(env.db, 'lmstudio', true)
  providerModels.replace(env.db, 'lmstudio', ['test'])
  createProfile(env.db, env.paths, { id: 'test', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, {
    profileId: 'test',
    teamId: env.teamId,
    name: 'Vera',
  }).id
  senderId = spawnAgent(env.db, env.paths, {
    profileId: 'test',
    teamId: env.teamId,
    name: 'Trip Planner',
  }).id
})
afterEach(() => {
  env.cleanup()
  spawnWorkerTurn.mockReset()
})

const done: ChatFrame = {
  kind: 'done',
  messages: [
    { role: 'user', content: 'Good morning.', at: 1 },
    { role: 'assistant', content: 'Morning.', at: 1 },
  ],
}

/** The quiet mail each turn's worker was given. */
const given: QuietMail[][] = []
function worker(fails?: Error) {
  spawnWorkerTurn.mockImplementation(async function* (input: { quietMail?: QuietMail[] }) {
    given.push(input.quietMail ?? [])
    if (fails) throw fails
    yield done
  })
}

async function run(request: Partial<TurnRequest> = {}) {
  const { prepareAgentTurn, runAgentTurn } = await import('../../src/lib/agent-turn.ts')
  const turn = await prepareAgentTurn({
    attemptId: `attempt-${Math.random()}`,
    agentId,
    message: 'Good morning.',
    attachments: [],
    origin: 'http',
    bashApprovalMode: 'auto_deny',
    ...request,
  } as TurnRequest)
  try {
    for await (const _frame of runAgentTurn(turn)) {
      // The frames go nowhere.
    }
  } catch {
    // The route and the scheduler report a thrown turn themselves.
  }
}

function quiet(text: string, extra: Record<string, unknown> = {}) {
  return messageRepo.send(env.db, {
    from: senderId,
    to: agentId,
    payload: JSON.stringify({ text, wake: false, ...extra }),
  })
}

test('the next turn is given the quiet mail in full, and the mail is read once it has run', async () => {
  given.length = 0
  const brief = quiet('The owner will write to you about the brief; no need to answer.', {
    reply: false,
  })
  const moved = quiet('FYI: the launch moved to Monday.')
  worker()
  await run()
  expect(given[0]).toEqual([
    {
      id: brief.id,
      from: senderId,
      fromName: 'Trip Planner',
      sentAt: brief.createdAt,
      text: 'The owner will write to you about the brief; no need to answer.',
      replyTo: null,
      reply: false,
      files: [],
    },
    expect.objectContaining({
      id: moved.id,
      text: 'FYI: the launch moved to Monday.',
      reply: true,
    }),
  ])
  expect(messageRepo.unreadQuiet(env.db, agentId)).toEqual([])
  expect(messageRepo.get(env.db, brief.id)?.readAt).not.toBeNull()
  // The turn that read it has ended, so it has too.
  expect(messageRepo.get(env.db, brief.id)?.state).toBe('ended')
  // The turn after is given nothing again.
  await run()
  expect(given[1]).toEqual([])
})

test('a turn that fails leaves the mail unread, and the next turn is given it again', async () => {
  given.length = 0
  const moved = quiet('FYI: the launch moved to Monday.')
  worker(new Error('the provider is down'))
  await run()
  expect(given[0]?.map((m) => m.id)).toEqual([moved.id])
  // About something else, the turn failed: the mail is not, and waits again.
  expect(messageRepo.get(env.db, moved.id)?.readAt).toBeNull()
  expect(messageRepo.get(env.db, moved.id)?.state).toBe('waiting')
  worker()
  await run()
  expect(given[1]?.map((m) => m.id)).toEqual([moved.id])
  expect(messageRepo.get(env.db, moved.id)?.readAt).not.toBeNull()
})

test("a helper's turn is not the Agent's: it is given no mail and leaves it unread", async () => {
  given.length = 0
  const { startConversation } = await import('../../src/lib/conversation-target.ts')
  const parent = startConversation(env.db, env.paths, agentId).id
  const moved = quiet('FYI: the launch moved to Monday.')
  worker()
  await run({
    origin: 'helper',
    helper: { controller: new AbortController(), parentConversationId: parent },
  } as Partial<TurnRequest>)
  expect(given[0]).toEqual([])
  expect(messageRepo.get(env.db, moved.id)?.readAt).toBeNull()
})
