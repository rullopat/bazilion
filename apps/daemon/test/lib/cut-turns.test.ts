// Turns a stop of the daemon cut short (BAZ-162) and what waited for the owner then (BAZ-161):
// what the turn that goes on is told, which turns a start holds until the owner answers and
// which it goes on with at once, and how the work they were ends. The turns are stand-ins; the
// home, the registries of what waits and the Agents' registry are the daemon's own.

import type { AgentQuestion, AgentQuestionItem, CommandApproval } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import type { KeptTurn, RunningTurn } from '../../src/core/repos/runningTurns.ts'
import * as runningTurnRepo from '../../src/core/repos/runningTurns.ts'
import * as triggerDispatchRepo from '../../src/core/repos/triggerDispatches.ts'
import * as triggerRepo from '../../src/core/repos/triggers.ts'
import * as queue from '../../src/core/repos/user-queue.ts'
import * as waitingAskRepo from '../../src/core/repos/waitingAsks.ts'
import { forgetTurnFailures, rememberedTurnFailures } from '../../src/core/turn-failures.ts'
import {
  _resetAgentTurnsForTest,
  AgentTurnActiveError,
  isActiveAgent,
  ownsActiveAgent,
  registerAgent,
  stopAgentTurns,
} from '../../src/lib/agent-cancel.ts'
import { commandApprovalRegistry } from '../../src/lib/bash-approval.ts'
import { resolveConversationTarget } from '../../src/lib/conversation-target.ts'
import {
  type Answered,
  goingOnMessage,
  holdCutTurns,
  turnsWaitingForOwner,
} from '../../src/lib/cut-turns.ts'
import { questionRegistry } from '../../src/lib/questions.ts'
import { stopAgentTurn } from '../../src/lib/user-queue.ts'
import { WAKE_PREFIX } from '../../src/lib/wakes.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
const mocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  run: vi.fn(),
  askAgain: vi.fn(),
  voiceReply: vi.fn(),
}))
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: 'test' }),
}))
vi.mock('../../src/lib/agent-turn.ts', () => ({
  prepareAgentTurn: mocks.prepare,
  runAgentTurn: mocks.run,
}))
vi.mock('../../src/lib/telegram/waiting.ts', () => ({ askAgainInTelegram: mocks.askAgain }))
vi.mock('../../src/lib/telegram/voice-reply.ts', () => ({ sendVoiceReply: mocks.voiceReply }))

beforeEach(() => {
  env = makeTestEnv()
  createProfile(env.db, env.paths, { id: 'worker', defaultModel: 'lmstudio:test' })
  mocks.prepare.mockReset().mockImplementation(async () => ({ controller: new AbortController() }))
  mocks.run.mockReset().mockImplementation(async function* () {
    yield { kind: 'done', messages: [] }
  })
  mocks.askAgain.mockReset()
  mocks.voiceReply.mockReset()
  // Each decision about a command is logged: not this file's subject.
  vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  // What still waits is the daemon's, not the next test's: gone before its home is.
  for (const approval of commandApprovalRegistry.list()) commandApprovalRegistry.drop(approval.id)
  for (const question of questionRegistry.list()) questionRegistry.drop(question.id)
  _resetAgentTurnsForTest()
  forgetTurnFailures()
  vi.restoreAllMocks()
  env.cleanup()
})

interface TestAgent {
  agentId: string
  conversationId: string
}

function newAgent(): TestAgent {
  const agentId = spawnAgent(env.db, env.paths, { profileId: 'worker', teamId: env.teamId }).id
  return { agentId, conversationId: resolveConversationTarget(env.db, env.paths, agentId).id }
}

let sent = 8

/** A follow-up of the Agent's that runs: claimed, as the turn that was cut found it. */
function runningFollowUp(
  agent: TestAgent,
  from: 'http' | 'telegram' | 'voice note' = 'http',
): string {
  // One Telegram message is queued once: each has a number of its own.
  const origin = { chatId: -100, threadId: 7, messageId: ++sent, userId: 1 }
  const item = queue.add(env.db, {
    ...agent,
    message: 'Carry on with the report.',
    attachments: [],
    ...(from === 'http'
      ? {}
      : {
          telegram: {
            key: `-100:${origin.messageId}`,
            origin: from === 'voice note' ? { ...origin, voice: true } : origin,
          },
        }),
  })
  if (!item) throw new Error('the follow-up was not queued')
  expect(queue.claim(env.db, agent.agentId)?.item.id).toBe(item.id)
  return item.id
}

/** A run of one of the Agent's schedules that has started. */
function runningDispatch(agent: TestAgent): string {
  const trigger = triggerRepo.insert(env.db, {
    agentId: agent.agentId,
    kind: 'interval',
    intervalSec: 60,
    message: 'Check the inbox.',
  })
  const dispatch = triggerDispatchRepo.materialize(env.db, {
    conversationId: agent.conversationId,
    triggerId: trigger.id,
    agentId: agent.agentId,
    scheduledAt: 1_000,
  })
  expect(triggerDispatchRepo.start(env.db, dispatch.id)).toBe(true)
  return dispatch.id
}

/** A turn of the Agent's as a start finds it written down: cut by the stop before. */
function cutTurn(agent: TestAgent, id: string, was: KeptTurn): RunningTurn {
  runningTurnRepo.start(env.db, { id, ...agent, kept: was, resumed: false })
  const turn = runningTurnRepo.get(env.db, id)
  if (!turn) throw new Error('the turn was not written down')
  return turn
}

let asked = 0

function approval(
  agent: TestAgent,
  turnId: string,
  also: Partial<CommandApproval> = {},
): CommandApproval {
  return {
    id: `approval-${++asked}`,
    turnId,
    toolCallId: `call-${asked}`,
    agentId: agent.agentId,
    teamId: env.teamId,
    command: 'git push origin main',
    risks: [],
    status: 'pending',
    createdAt: asked,
    ...also,
  }
}

function card(agent: TestAgent, turnId: string, questions: AgentQuestionItem[]): AgentQuestion {
  return {
    id: `card-${++asked}`,
    ...agent,
    turnId,
    question: { questions },
    createdAt: asked,
  }
}

/** Something that waited for the owner when the daemon stopped, as the home kept it. */
function kept<Ask extends CommandApproval | AgentQuestion>(ask: Ask): Ask {
  waitingAskRepo.save(env.db, 'status' in ask ? 'approval' : 'question', ask)
  return ask
}

const COLOUR: AgentQuestionItem = {
  prompt: 'Which colour?',
  choices: [{ label: 'Red' }, { label: 'Blue' }],
}

const CHAT: KeptTurn = { origin: 'http', approvals: 'interactive' }

/** What the stand-in for `prepareAgentTurn` was asked, call by call. */
const requests = () => mocks.prepare.mock.calls.map(([request]) => request)

/** Waited for: what a turn that goes on does by itself, on a computer that may be busy. */
const soon = (check: () => void) => vi.waitFor(check, { timeout: 10_000 })

// --- What the turn that goes on is told ---

const CUT =
  'Bazilion was stopped while you were working in this conversation, and has started again. Nothing the conversation holds was lost, but the step you were at did not finish: what it had done until then may be there, and its result is not.'
const ANSWERED_SINCE = 'What waited for the user when it stopped has been answered since:'
const WAY_ON =
  'Look at where you were, check what an unfinished step left before you do it again, and carry on with the work.'
const SOMEONE_WAITS = 'The user still waits for what they asked: nothing new was asked.'
const NOBODY_WAITS = 'Nobody asked for anything new.'

/** A turn written down, without a home: what `goingOnMessage` reads of one. */
function written(turn: KeptTurn = CHAT): RunningTurn {
  return {
    id: 'turn-1',
    agentId: 'agent-1',
    conversationId: 'conversation-1',
    kept: turn,
    resumed: false,
    progressed: false,
    steps: [],
    cutAt: [],
    startedAt: 1,
  }
}

/** What a message says was answered: its lines between the cut and the way on. */
function answeredIn(message: string): string[] {
  const lines = message.split('\n')
  const from = lines.indexOf(ANSWERED_SINCE)
  const to = lines.findIndex((line) => line.startsWith(WAY_ON))
  expect(from).toBeGreaterThan(-1)
  expect(to).toBeGreaterThan(from)
  return lines.slice(from + 1, to).filter((line) => line !== '')
}

const decided = (also: Partial<CommandApproval>): Answered => ({
  kind: 'approval',
  approval: {
    id: 'approval-1',
    turnId: 'turn-1',
    toolCallId: 'call-1',
    agentId: 'agent-1',
    teamId: 'team-1',
    command: 'git push origin main',
    risks: [],
    status: 'allowed',
    createdAt: 1,
    ...also,
  },
})

test.each([
  ['a chat', CHAT, SOMEONE_WAITS],
  ['a follow-up', { ...CHAT, followUp: 'item-1' }, SOMEONE_WAITS],
  ['a Telegram message', { origin: 'telegram', followUp: 'item-1' }, SOMEONE_WAITS],
  ["a schedule's run", { origin: 'trigger', dispatch: 'run-1', forOwner: true }, NOBODY_WAITS],
  ['an update of its own work', { origin: 'wake', forOwner: true }, NOBODY_WAITS],
] as const)(
  '%s that was cut is told of the cut as an update, and whether someone still waits for it',
  (_what, turn, waits) => {
    const message = goingOnMessage(written(turn), [])
    // An update in the conversation, not a message of the owner's.
    expect(message.startsWith(WAKE_PREFIX)).toBe(true)
    expect(message).toBe(
      [`${WAKE_PREFIX}Bazilion started again`, '', CUT, '', `${WAY_ON} ${waits}`].join('\n'),
    )
  },
)

test('a command the owner allowed meanwhile is to be run again as it was, and one they refused is not', () => {
  expect(goingOnMessage(written(), [decided({ status: 'allowed' })])).toBe(
    [
      `${WAKE_PREFIX}Bazilion started again`,
      '',
      CUT,
      '',
      ANSWERED_SINCE,
      '',
      'You wanted to run this command, and it waited for the user:',
      'git push origin main',
      'They allowed it. It was not run: do it again exactly as it was, and it will not ask a second time.',
      '',
      `${WAY_ON} ${SOMEONE_WAITS}`,
    ].join('\n'),
  )
  expect(answeredIn(goingOnMessage(written(), [decided({ status: 'denied' })]))).toEqual([
    'You wanted to run this command, and it waited for the user:',
    'git push origin main',
    'They refused it. It was not run: do not try it again, and go on without it or tell them what that means for the work.',
  ])
})

test('a tool the owner allowed or refused meanwhile is named as the tool it is', () => {
  const tool = { tool: 'notes · delete_page', command: 'notes · delete_page {"page":"Drafts"}' }
  expect(answeredIn(goingOnMessage(written(), [decided({ ...tool, status: 'allowed' })]))).toEqual([
    'You wanted to use notes · delete_page, and it waited for the user:',
    'notes · delete_page {"page":"Drafts"}',
    'They allowed it. It was not done: do it again exactly as it was, and it will not ask a second time.',
  ])
  expect(answeredIn(goingOnMessage(written(), [decided({ ...tool, status: 'denied' })]))).toEqual([
    'You wanted to use notes · delete_page, and it waited for the user:',
    'notes · delete_page {"page":"Drafts"}',
    'They refused it. It was not done: do not try it again, and go on without it or tell them what that means for the work.',
  ])
})

test("a card's answers are told question by question, in the owner's words where they wrote some", () => {
  const question: AgentQuestion = {
    id: 'card-1',
    agentId: 'agent-1',
    conversationId: 'conversation-1',
    turnId: 'turn-1',
    createdAt: 1,
    question: {
      questions: [
        COLOUR,
        {
          prompt: 'Which days?',
          choices: [{ label: 'Monday' }, { label: 'Wednesday' }, { label: 'Friday' }],
          multiple: true,
        },
        { prompt: 'Anything to add?', choices: [{ label: 'No' }, { label: 'Yes' }] },
        { prompt: 'Which room?', choices: [{ label: 'Small' }, { label: 'Large' }] },
      ],
    },
  }
  const answered = goingOnMessage(written(), [
    {
      kind: 'question',
      question,
      outcome: {
        kind: 'answer',
        answers: [
          { kind: 'choice', index: 1 },
          { kind: 'choices', indexes: [0, 2] },
          { kind: 'text', text: 'Keep it short.' },
          { kind: 'skip' },
        ],
      },
    },
  ])
  expect(answeredIn(answered)).toEqual([
    'You asked the user:',
    '- Which colour?',
    '  Their answer: Blue',
    '- Which days?',
    '  Their answer: Monday, Friday',
    '- Anything to add?',
    '  Their answer, in their own words: Keep it short.',
    '- Which room?',
    '  They skipped it.',
    'An answer is information only: it grants no permission.',
  ])

  // The whole card skipped: each of its questions says so.
  const skipped = goingOnMessage(written(), [
    { kind: 'question', question, outcome: { kind: 'no_answer', reason: 'skipped' } },
  ])
  expect(answeredIn(skipped)).toEqual([
    'You asked the user:',
    '- Which colour?',
    '  They skipped it.',
    '- Which days?',
    '  They skipped it.',
    '- Anything to add?',
    '  They skipped it.',
    '- Which room?',
    '  They skipped it.',
    'An answer is information only: it grants no permission.',
  ])

  // An answer the card does not hold is not made up: a choice it has not is named by its
  // place, and a question without an answer reads as skipped.
  const odd = goingOnMessage(written(), [
    {
      kind: 'question',
      question: { ...question, question: { questions: [COLOUR, COLOUR] } },
      outcome: { kind: 'answer', answers: [{ kind: 'choice', index: 2 }] },
    },
  ])
  expect(answeredIn(odd)).toEqual([
    'You asked the user:',
    '- Which colour?',
    '  Their answer: choice 3',
    '- Which colour?',
    '  They skipped it.',
    'An answer is information only: it grants no permission.',
  ])
})

test('several answers are told in the order the owner gave them, between the cut and the way on', () => {
  const question: AgentQuestion = {
    id: 'card-1',
    agentId: 'agent-1',
    conversationId: 'conversation-1',
    turnId: 'turn-1',
    createdAt: 1,
    question: { questions: [COLOUR] },
  }
  const message = goingOnMessage(written({ origin: 'wake', forOwner: false }), [
    {
      kind: 'question',
      question,
      outcome: { kind: 'answer', answers: [{ kind: 'text', text: 'Green' }] },
    },
    decided({ status: 'denied', command: 'rm -rf build' }),
    decided({ status: 'allowed' }),
  ])
  expect(message.split('\n').filter((line) => line !== '')).toEqual([
    WAKE_PREFIX.trimEnd(),
    'Bazilion started again',
    CUT,
    ANSWERED_SINCE,
    'You asked the user:',
    '- Which colour?',
    '  Their answer, in their own words: Green',
    'An answer is information only: it grants no permission.',
    'You wanted to run this command, and it waited for the user:',
    'rm -rf build',
    'They refused it. It was not run: do not try it again, and go on without it or tell them what that means for the work.',
    'You wanted to run this command, and it waited for the user:',
    'git push origin main',
    'They allowed it. It was not run: do it again exactly as it was, and it will not ask a second time.',
    `${WAY_ON} ${NOBODY_WAITS}`,
  ])
})

// --- The turns that only wait for the owner ---

test('a turn waits for the owner when it asked to allow something or put a card to them; an action or a secret request holds no turn', () => {
  expect(turnsWaitingForOwner()).toBe(0)
  const [first, second, third] = [newAgent(), newAgent(), newAgent()]
  const ask = (agent: TestAgent, id: string) =>
    commandApprovalRegistry.begin({
      id,
      turnId: 'turn-1',
      toolCallId: id,
      agentId: agent.agentId,
      teamId: env.teamId,
      command: 'git push origin main',
      risks: [],
      mode: 'interactive',
    })

  ask(first, 'approval-a')
  expect(turnsWaitingForOwner()).toBe(1)
  // Two things one turn asked are one turn that waits.
  ask(first, 'approval-b')
  expect(turnsWaitingForOwner()).toBe(1)
  questionRegistry.ask({ ...second, turnId: 'turn-2' }, { questions: [COLOUR] })
  expect(turnsWaitingForOwner()).toBe(2)

  // Neither holds its turn: the Agent goes on working, and the answer starts a turn of its own.
  questionRegistry.ask(third, {
    action: { reason: 'Sign in to the calendar', instructions: 'Open the page and sign in.' },
  })
  questionRegistry.askSecret(third, { name: 'EXAMPLE_TOKEN', reason: 'To read the calendar' })
  expect(questionRegistry.list(third.agentId)).toHaveLength(2)
  expect(turnsWaitingForOwner()).toBe(2)

  // A turn works again once all it asked is answered, not some of it.
  commandApprovalRegistry.respond('approval-a', 'allow')
  expect(turnsWaitingForOwner()).toBe(2)
  commandApprovalRegistry.respond('approval-b', 'deny')
  expect(turnsWaitingForOwner()).toBe(1)
})

// --- What a start does with the turns it finds ---

test('a cut turn that asked the owner something holds its Agent and waits; allowed, it goes on with a pass for exactly that', async () => {
  const agent = newAgent()
  const followUp = runningFollowUp(agent)
  cutTurn(agent, 'turn-1', { ...CHAT, followUp })
  const waiting = kept(approval(agent, 'turn-1'))

  holdCutTurns()

  // As before the stop: the Agent is busy, the command waits, and nothing runs meanwhile.
  expect(isActiveAgent(agent.agentId)).toBe(true)
  expect(() => registerAgent(agent.agentId, new AbortController())).toThrow(AgentTurnActiveError)
  expect(commandApprovalRegistry.list(agent.agentId)).toEqual([waiting])
  expect(turnsWaitingForOwner()).toBe(1)
  expect(waitingAskRepo.list(env.db, 'approval')).toEqual([waiting])
  expect(mocks.prepare).not.toHaveBeenCalled()
  expect(queue.get(env.db, agent.agentId, followUp)?.status).toBe('running')

  expect(commandApprovalRegistry.respond(waiting.id, 'allow')?.status).toBe('allowed')
  await soon(() => expect(queue.get(env.db, agent.agentId, followUp)?.status).toBe('completed'))

  // The same turn, in the same conversation, as the follow-up it was, held by what held it.
  expect(requests()).toHaveLength(1)
  const [request] = requests()
  expect(request).toMatchObject({
    attemptId: 'turn-1',
    ...agent,
    origin: 'http',
    bashApprovalMode: 'interactive',
    attachments: [],
    work: { followUp },
  })
  expect(ownsActiveAgent(agent.agentId, request.resumes.controller)).toBe(true)
  expect(answeredIn(request.message)).toEqual([
    'You wanted to run this command, and it waited for the user:',
    'git push origin main',
    'They allowed it. It was not run: do it again exactly as it was, and it will not ask a second time.',
  ])
  // Nothing waits any more, here or in the home.
  expect(commandApprovalRegistry.list()).toEqual([])
  expect(waitingAskRepo.list(env.db, 'approval')).toEqual([])
  expect(turnsWaitingForOwner()).toBe(0)
  // What was allowed runs once without asking, and nothing else of the turn does.
  const pass = { agentId: agent.agentId, turnId: 'turn-1', command: 'git push origin main' }
  expect(commandApprovalRegistry.takePass({ ...pass, command: 'git push --force' })).toBe(false)
  expect(commandApprovalRegistry.takePass(pass)).toBe(true)
  expect(commandApprovalRegistry.takePass(pass)).toBe(false)
})

test('what a held turn asked is asked in its topic again: a turn of the topic at once, the rest of a turn nothing of', () => {
  const chat = newAgent()
  const topic = newAgent()
  const free = newAgent()
  cutTurn(chat, 'turn-chat', CHAT)
  cutTurn(topic, 'turn-topic', { origin: 'telegram', followUp: runningFollowUp(topic, 'telegram') })
  cutTurn(free, 'turn-free', CHAT)
  const command = kept(approval(chat, 'turn-chat'))
  const question = kept(card(chat, 'turn-chat', [COLOUR]))
  const fromTopic = kept(approval(topic, 'turn-topic'))
  // Something to do holds no turn, and keeps the message it has there.
  kept({
    id: 'action-1',
    ...free,
    question: { action: { reason: 'Sign in', instructions: 'Open the page and sign in.' } },
    createdAt: 9,
  } as AgentQuestion)

  holdCutTurns()

  expect(mocks.askAgain.mock.calls.map(([asks]) => asks)).toEqual([
    { approvals: [{ approval: command, fromTopic: false }], cards: [question] },
    { approvals: [{ approval: fromTopic, fromTopic: true }], cards: [] },
  ])
})

test('a chat that could put a card to the owner still can when it goes on, and a follow-up still cannot', async () => {
  const chat = newAgent()
  const followed = newAgent()
  cutTurn(chat, 'turn-chat', { ...CHAT, questions: true })
  cutTurn(followed, 'turn-followed', { ...CHAT, followUp: runningFollowUp(followed) })

  holdCutTurns()

  await soon(() => expect(requests()).toHaveLength(2))
  const byTurn = new Map(requests().map((request) => [request.attemptId, request]))
  expect(byTurn.get('turn-chat')).toMatchObject({ origin: 'http', questionMode: 'web' })
  expect(byTurn.get('turn-followed').questionMode).toBeUndefined()
})

test('refused, it goes on told so, and nothing passes without asking', async () => {
  const agent = newAgent()
  const followUp = runningFollowUp(agent)
  cutTurn(agent, 'turn-1', { ...CHAT, followUp })
  const waiting = kept(approval(agent, 'turn-1'))

  holdCutTurns()
  commandApprovalRegistry.respond(waiting.id, 'deny')
  await soon(() => expect(queue.get(env.db, agent.agentId, followUp)?.status).toBe('completed'))

  expect(answeredIn(requests()[0].message).at(-1)).toMatch(/^They refused it\./)
  expect(
    commandApprovalRegistry.takePass({
      agentId: agent.agentId,
      turnId: 'turn-1',
      command: 'git push origin main',
    }),
  ).toBe(false)
})

test('a turn that asked several things goes on when the last is answered, told each answer in the order it came', async () => {
  const agent = newAgent()
  // A Telegram message's turn asks both in its topic.
  const followUp = runningFollowUp(agent, 'telegram')
  cutTurn(agent, 'turn-1', { origin: 'telegram', followUp })
  const command = kept(approval(agent, 'turn-1'))
  const question = kept(card(agent, 'turn-1', [COLOUR]))
  // Another turn's, which is not written down any more: not this one's to wait for.
  kept(approval(agent, 'turn-0'))

  holdCutTurns()
  expect(commandApprovalRegistry.list(agent.agentId)).toEqual([command])
  expect(questionRegistry.list(agent.agentId)).toEqual([question])

  expect(
    questionRegistry.answer(agent.agentId, question.id, {
      kind: 'answers',
      answers: [{ kind: 'choice', index: 1 }],
    }),
  ).toBe(true)
  // The command still waits: so does the turn.
  await Promise.resolve()
  expect(mocks.prepare).not.toHaveBeenCalled()
  expect(turnsWaitingForOwner()).toBe(1)
  expect(isActiveAgent(agent.agentId)).toBe(true)

  commandApprovalRegistry.respond(command.id, 'allow')
  await soon(() => expect(queue.get(env.db, agent.agentId, followUp)?.status).toBe('completed'))
  expect(requests()).toHaveLength(1)
  expect(requests()[0]).toMatchObject({ origin: 'telegram', work: { followUp } })
  expect(answeredIn(requests()[0].message)).toEqual([
    'You asked the user:',
    '- Which colour?',
    '  Their answer: Blue',
    'An answer is information only: it grants no permission.',
    'You wanted to run this command, and it waited for the user:',
    'git push origin main',
    'They allowed it. It was not run: do it again exactly as it was, and it will not ask a second time.',
  ])
  commandApprovalRegistry.forgetPasses(agent.agentId, 'turn-1')
})

test('Stop on a turn that is held ends it: what it asked is gone, and its follow-up is cancelled', async () => {
  const agent = newAgent()
  const followUp = runningFollowUp(agent, 'telegram')
  cutTurn(agent, 'turn-1', { origin: 'telegram', followUp })
  const command = kept(approval(agent, 'turn-1'))
  const question = kept(card(agent, 'turn-1', [COLOUR]))
  holdCutTurns()

  expect(stopAgentTurn(env.db, agent.agentId)).toEqual({ cancelled: true, queuePaused: false })

  await soon(() =>
    expect(queue.get(env.db, agent.agentId, followUp)).toMatchObject({
      status: 'cancelled',
      diagnostic: 'Agent turn cancelled.',
    }),
  )
  expect(isActiveAgent(agent.agentId)).toBe(false)
  expect(runningTurnRepo.get(env.db, 'turn-1')).toBeNull()
  expect(commandApprovalRegistry.list()).toEqual([])
  expect(questionRegistry.list()).toEqual([])
  expect(waitingAskRepo.list(env.db, 'approval')).toEqual([])
  expect(waitingAskRepo.list(env.db, 'question')).toEqual([])
  expect(turnsWaitingForOwner()).toBe(0)
  // An answer that comes after is nobody's: nothing goes on.
  expect(commandApprovalRegistry.respond(command.id, 'allow')).toBeUndefined()
  expect(questionRegistry.answer(agent.agentId, question.id, { kind: 'skip' })).toBe(false)
  expect(mocks.prepare).not.toHaveBeenCalled()
})

test('a stop of the daemon leaves a held turn and what it asked as they are, for the next start', () => {
  const agent = newAgent()
  const followUp = runningFollowUp(agent, 'telegram')
  cutTurn(agent, 'turn-1', { origin: 'telegram', followUp })
  const command = kept(approval(agent, 'turn-1'))
  const question = kept(card(agent, 'turn-1', [COLOUR]))
  holdCutTurns()

  void stopAgentTurns()

  // The Agent is let go, so that the stop does not wait for it; nothing else changes.
  expect(isActiveAgent(agent.agentId)).toBe(false)
  expect(runningTurnRepo.get(env.db, 'turn-1')).toMatchObject({ resumed: false })
  expect(waitingAskRepo.list(env.db, 'approval')).toEqual([command])
  expect(waitingAskRepo.list(env.db, 'question')).toEqual([question])
  expect(queue.get(env.db, agent.agentId, followUp)?.status).toBe('running')
  expect(mocks.prepare).not.toHaveBeenCalled()
})

test('what a turn nothing goes on with asked is asked of nobody; an action and a secret request wait as they did', () => {
  const agent = newAgent()
  // Their turn went on once and was cut again, or ended as the daemon stopped: not written down.
  kept(approval(agent, 'turn-gone'))
  kept(card(agent, 'turn-gone', [COLOUR]))
  // Neither holds a turn: the owner's answer starts one.
  const action = kept<AgentQuestion>({
    id: 'action-1',
    ...agent,
    question: {
      action: { reason: 'Sign in to the calendar', instructions: 'Open the page and sign in.' },
    },
    createdAt: 5,
  })
  const secret = kept<AgentQuestion>({
    id: 'secret-1',
    ...agent,
    question: { secret: { name: 'EXAMPLE_TOKEN', reason: 'To read the calendar' } },
    createdAt: 6,
  })

  holdCutTurns()

  expect(commandApprovalRegistry.list()).toEqual([])
  expect(waitingAskRepo.list(env.db, 'approval')).toEqual([])
  expect(questionRegistry.list(agent.agentId)).toEqual([action, secret])
  expect(waitingAskRepo.list(env.db, 'question')).toEqual([action, secret])
  // No turn is held for them, and none goes on.
  expect(isActiveAgent(agent.agentId)).toBe(false)
  expect(turnsWaitingForOwner()).toBe(0)
  expect(mocks.prepare).not.toHaveBeenCalled()
})

test('a cut turn that asked nothing goes on at once, as the work it was, and its end is the end of that work', async () => {
  const chat = newAgent()
  const telegram = newAgent()
  const schedule = newAgent()
  const wake = newAgent()
  const message = runningFollowUp(telegram, 'telegram')
  const dispatch = runningDispatch(schedule)
  cutTurn(chat, 'turn-chat', { origin: 'http', approvals: 'auto_deny' })
  cutTurn(telegram, 'turn-telegram', { origin: 'telegram', followUp: message })
  cutTurn(schedule, 'turn-schedule', { origin: 'trigger', dispatch, forOwner: false })
  const woken = cutTurn(wake, 'turn-wake', { origin: 'wake', forOwner: true })

  holdCutTurns()

  await soon(() => {
    expect(queue.get(env.db, telegram.agentId, message)?.status).toBe('completed')
    expect(triggerDispatchRepo.get(env.db, dispatch)).toMatchObject({
      status: 'succeeded',
      error: null,
    })
  })
  const byTurn = new Map(requests().map((request) => [request.attemptId, request]))
  expect([...byTurn.keys()]).toEqual(['turn-chat', 'turn-telegram', 'turn-schedule', 'turn-wake'])
  for (const [agent, id] of [
    [chat, 'turn-chat'],
    [telegram, 'turn-telegram'],
    [schedule, 'turn-schedule'],
    [wake, 'turn-wake'],
  ] as const) {
    const request = byTurn.get(id)
    expect(request).toMatchObject({ ...agent, attachments: [] })
    // Each arrives holding its Agent, as the turn it goes on with did.
    expect(ownsActiveAgent(agent.agentId, request.resumes.controller)).toBe(true)
  }
  // A chat asks as the first one could, and is nobody's follow-up.
  expect(byTurn.get('turn-chat')).toMatchObject({ origin: 'http', bashApprovalMode: 'auto_deny' })
  expect(byTurn.get('turn-chat').work).toBeUndefined()
  expect(byTurn.get('turn-telegram')).toMatchObject({
    origin: 'telegram',
    work: { followUp: message },
  })
  // What the scheduler started comes with its claim on the Agent, as the scheduler's turns do.
  for (const id of ['turn-schedule', 'turn-wake']) {
    const request = byTurn.get(id)
    expect(request.claim.controller).toBe(request.resumes.controller)
  }
  expect(byTurn.get('turn-schedule')).toMatchObject({
    origin: 'trigger',
    forOwner: false,
    work: { dispatch },
  })
  expect(byTurn.get('turn-wake')).toMatchObject({ origin: 'wake', forOwner: true })
  expect(byTurn.get('turn-wake').message).toBe(goingOnMessage(woken, []))
  expect(byTurn.get('turn-chat').message).toContain(SOMEONE_WAITS)
  expect(rememberedTurnFailures()).toEqual([])
})

test('a voice note whose turn went on is answered by voice too, with what the turn said last', async () => {
  const spoken = newAgent()
  const written = newAgent()
  const failed = newAgent()
  const voiceNote = runningFollowUp(spoken, 'voice note')
  const text = runningFollowUp(written, 'telegram')
  const lost = runningFollowUp(failed, 'voice note')
  cutTurn(spoken, 'turn-spoken', { origin: 'telegram', followUp: voiceNote })
  cutTurn(written, 'turn-written', { origin: 'telegram', followUp: text })
  cutTurn(failed, 'turn-failed', { origin: 'telegram', followUp: lost })
  mocks.run.mockImplementation(async function* (turn: { request: { attemptId: string } }) {
    if (turn.request.attemptId === 'turn-failed') {
      yield { kind: 'event', event: { type: 'error', error: 'The provider gave up.' } }
      yield { kind: 'done', messages: [] }
      return
    }
    yield { kind: 'event', event: { type: 'assistant_message', text: 'Looking at where I was.' } }
    yield { kind: 'event', event: { type: 'assistant_message', text: 'The report is ready.' } }
    yield { kind: 'done', messages: [] }
  })
  mocks.prepare.mockImplementation(async (request: { attemptId: string }) => ({
    request,
    controller: new AbortController(),
  }))

  holdCutTurns()

  await soon(() => {
    expect(queue.get(env.db, spoken.agentId, voiceNote)?.status).toBe('completed')
    expect(queue.get(env.db, written.agentId, text)?.status).toBe('completed')
    expect(queue.get(env.db, failed.agentId, lost)?.status).toBe('failed')
  })
  // The one that was a voice note and got its answer: no other.
  expect(mocks.voiceReply.mock.calls).toEqual([[spoken.agentId, 'The report is ready.']])
})

test('a turn that went on and ends without a reply, stopped or refused fails or cancels its work, with why', async () => {
  const silent = newAgent()
  const stopped = newAgent()
  const refused = newAgent()
  const unread = newAgent()
  const silentItem = runningFollowUp(silent)
  const stoppedItem = runningFollowUp(stopped)
  const dispatch = runningDispatch(refused)
  cutTurn(silent, 'turn-silent', { ...CHAT, followUp: silentItem })
  cutTurn(stopped, 'turn-stopped', { ...CHAT, followUp: stoppedItem })
  cutTurn(refused, 'turn-refused', { origin: 'trigger', dispatch, forOwner: true })
  cutTurn(unread, 'turn-unread', { origin: 'wake', forOwner: false })
  mocks.run.mockImplementation(async function* (prepared: { id: string }) {
    if (prepared.id === 'turn-silent') return
    if (prepared.id === 'turn-stopped') {
      yield { kind: 'event', event: { type: 'error', error: 'cancelled' } }
      yield { kind: 'done', messages: [] }
    } else yield { kind: 'fatal', error: 'The provider refused\n  the request.' }
  })
  mocks.prepare.mockImplementation(async (request: { attemptId: string }) => ({
    id: request.attemptId,
    controller: new AbortController(),
  }))

  holdCutTurns()

  await soon(() => {
    expect(queue.get(env.db, silent.agentId, silentItem)).toMatchObject({
      status: 'failed',
      diagnostic: 'The turn ended without a reply.',
    })
    expect(queue.get(env.db, stopped.agentId, stoppedItem)).toMatchObject({
      status: 'cancelled',
      diagnostic: 'Agent turn cancelled.',
    })
    expect(triggerDispatchRepo.get(env.db, dispatch)).toMatchObject({
      status: 'failed',
      error: 'The provider refused the request.',
    })
    // Nobody reads a turn of neither as it runs: its failure is kept for Attention.
    expect(rememberedTurnFailures()).toMatchObject([
      {
        id: 'turn-unread',
        agentId: unread.agentId,
        origin: 'wake',
        reason: 'The provider refused the request.',
      },
    ])
  })
})

test('a turn that cannot start again is given up: no longer written down, its pass forgotten, its work failed with why', async () => {
  const agent = newAgent()
  const followUp = runningFollowUp(agent)
  cutTurn(agent, 'turn-1', { ...CHAT, followUp })
  const waiting = kept(approval(agent, 'turn-1'))
  mocks.prepare.mockRejectedValue(new Error('The Agent is archived: restore it to talk to it.'))

  holdCutTurns()
  commandApprovalRegistry.respond(waiting.id, 'allow')

  await soon(() =>
    expect(queue.get(env.db, agent.agentId, followUp)).toMatchObject({
      status: 'failed',
      diagnostic: 'The Agent is archived: restore it to talk to it.',
    }),
  )
  expect(mocks.run).not.toHaveBeenCalled()
  expect(runningTurnRepo.get(env.db, 'turn-1')).toBeNull()
  expect(
    commandApprovalRegistry.takePass({
      agentId: agent.agentId,
      turnId: 'turn-1',
      command: 'git push origin main',
    }),
  ).toBe(false)
})

test("a turn that went on and is cut again by the daemon's stop is left as it is: the next start decides", async () => {
  const agent = newAgent()
  const followUp = runningFollowUp(agent)
  cutTurn(agent, 'turn-1', { ...CHAT, followUp })
  let ran = false
  mocks.prepare.mockImplementation(
    async (request: { resumes: { controller: AbortController } }) => ({
      controller: request.resumes.controller,
    }),
  )
  mocks.run.mockImplementation(async function* () {
    // The daemon stops while the turn works: its worker ends without a last frame.
    void stopAgentTurns()
    ran = true
    yield { kind: 'event', event: { type: 'assistant_delta', delta: 'Looking at' } }
  })

  holdCutTurns()

  await soon(() => expect(ran).toBe(true))
  // Long enough for an end to be written, were one written.
  await new Promise((resolve) => setImmediate(resolve))
  expect(queue.get(env.db, agent.agentId, followUp)).toMatchObject({
    status: 'running',
    diagnostic: null,
  })
  expect(runningTurnRepo.get(env.db, 'turn-1')).not.toBeNull()
  expect(rememberedTurnFailures()).toEqual([])
})

test('a turn nothing can hold goes on with nothing: a second one of an Agent, one whose Agent is gone', async () => {
  const agent = newAgent()
  const dispatch = runningDispatch(agent)
  const followUp = runningFollowUp(agent)
  cutTurn(agent, 'turn-first', { origin: 'trigger', dispatch, forOwner: true })
  cutTurn(agent, 'turn-second', { ...CHAT, followUp })
  const asked = kept(approval(agent, 'turn-second'))
  // A row its Agent's removal left behind, as only a database written without its checks has.
  const gone = newAgent()
  cutTurn(gone, 'turn-gone', { origin: 'wake', forOwner: true })
  env.db.raw.exec('PRAGMA foreign_keys = OFF')
  agentRepo.remove(env.db, gone.agentId)
  env.db.raw.exec('PRAGMA foreign_keys = ON')

  holdCutTurns()

  // The Agent's first turn goes on, to its end.
  await soon(() => expect(triggerDispatchRepo.get(env.db, dispatch)?.status).toBe('succeeded'))
  expect(requests().map((request) => request.attemptId)).toEqual(['turn-first'])
  // Its second is ended and so is the follow-up it was, with what it asked: asked of nobody.
  expect(runningTurnRepo.list(env.db).map((turn) => turn.id)).toEqual(['turn-first'])
  expect(queue.get(env.db, agent.agentId, followUp)).toMatchObject({
    status: 'failed',
    diagnostic: 'The Agent is busy with another turn.',
  })
  expect(commandApprovalRegistry.get(asked.id)).toBeUndefined()
  expect(waitingAskRepo.list(env.db, 'approval')).toEqual([])
  expect(turnsWaitingForOwner()).toBe(0)
  expect(rememberedTurnFailures()).toMatchObject([
    { id: 'turn-gone', agentId: gone.agentId, origin: 'wake', reason: 'the Agent is gone' },
  ])
})
