// What waited for the owner when the daemon stopped is asked again in the Agent's topic once
// the bot runs (BAZ-161): the stop took the buttons off what was posted there.

import { randomUUID } from 'node:crypto'
import type { AgentQuestion, CommandApproval } from '@bazilion/api-types'
import type { Api } from 'grammy'
import type { Message, Update } from 'grammy/types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import { setTelegramTopicId } from '../../src/core/repos/agents.ts'
import { openSecrets } from '../../src/core/repos/secrets.ts'
import * as acl from '../../src/core/repos/telegram-acl.ts'
import { _resetAgentTurnsForTest, stopAgentTurns } from '../../src/lib/agent-cancel.ts'
import { commandApprovalRegistry } from '../../src/lib/bash-approval.ts'
import { type QuestionOutcome, questionRegistry } from '../../src/lib/questions.ts'
import { sendApprovalPrompt } from '../../src/lib/telegram/approvals.ts'
import { setTelegramLive, type TelegramLive } from '../../src/lib/telegram/live.ts'
import { _resetOutboundQueueForTest } from '../../src/lib/telegram/outbound-queue.ts'
import {
  _resetQuestionPromptsForTest,
  isSecretPromptReply,
  sendQuestionPrompt,
} from '../../src/lib/telegram/questions.ts'
import { type ReplyApi, routeUpdate } from '../../src/lib/telegram/routing.ts'
import {
  _resetWaitingAsksForTest,
  askAgainInTelegram,
  postWaitingAsks,
} from '../../src/lib/telegram/waiting.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { seedRegisteredConversation } from '../fixtures/conversation.ts'

const PASSWORD = 'test-only'
const CHAT = -100
let env: TestEnv
let agentId: string
let conversationId: string
let live: TelegramLive
const waiting: string[] = []
const sendMessage = vi.fn()
const editMessageText = vi.fn()
const acks: { text?: string }[] = []
const api = {
  async sendMessage() {
    return { message_id: 900 }
  },
  async answerCallbackQuery(_id: string, opts?: { text?: string }) {
    acks.push(opts ?? {})
    return true
  },
} as unknown as ReplyApi
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: PASSWORD }),
}))

beforeEach(() => {
  env = makeTestEnv()
  createProfile(env.db, env.paths, { id: 'telegram-waiting', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, {
    profileId: 'telegram-waiting',
    teamId: env.teamId,
    name: 'Dev',
  }).id
  setTelegramTopicId(env.db, agentId, 42)
  acl.add(env.db, { userId: 123, role: 'owner' })
  conversationId = seedRegisteredConversation(env.db, env.paths, agentId).id
  acks.length = 0
  sendMessage.mockReset().mockResolvedValue({ message_id: 50 })
  editMessageText.mockReset().mockResolvedValue(true)
  live = {
    api: { sendMessage, editMessageText } as unknown as Api,
    chatId: CHAT,
    db: env.db,
    paths: env.paths,
  }
  _resetOutboundQueueForTest({ paced: false })
})
afterEach(() => {
  vi.useRealTimers()
  for (const id of waiting.splice(0)) {
    commandApprovalRegistry.drop(id)
    questionRegistry.drop(id)
  }
  setTelegramLive(null)
  _resetWaitingAsksForTest()
  _resetQuestionPromptsForTest()
  _resetOutboundQueueForTest()
  _resetAgentTurnsForTest()
  env.cleanup()
})

/** A command that waited when the daemon stopped, as a start puts it back. */
function putBack(also: Partial<CommandApproval> = {}): {
  approval: CommandApproval
  decided: CommandApproval[]
} {
  const approval: CommandApproval = {
    id: randomUUID(),
    turnId: 't1',
    toolCallId: 'call1',
    agentId,
    teamId: env.teamId,
    command: 'rm -rf build/',
    risks: [
      {
        code: 'broad-destructive-operation',
        message: 'Deletes files recursively.',
        span: { start: 0, end: 6 },
      },
    ],
    status: 'pending',
    createdAt: Date.now() - 120_000,
    ...also,
  }
  const decided: CommandApproval[] = []
  commandApprovalRegistry.restore(approval, (result) => decided.push(result))
  waiting.push(approval.id)
  return { approval, decided }
}

/** A card that waited when the daemon stopped, as a start puts it back. */
function putCardBack(also: Partial<AgentQuestion> = {}): {
  card: AgentQuestion
  outcomes: QuestionOutcome[]
} {
  const card: AgentQuestion = {
    id: randomUUID(),
    agentId,
    conversationId,
    turnId: 't1',
    question: {
      questions: [
        { prompt: 'Format?', choices: [{ label: 'Text' }, { label: 'JSON' }] },
        { prompt: 'Where to?', choices: [{ label: 'Desk' }, { label: 'Archive' }] },
      ],
    },
    createdAt: Date.now() - 120_000,
    ...also,
  }
  const outcomes: QuestionOutcome[] = []
  questionRegistry.restore(card, (outcome) => outcomes.push(outcome))
  waiting.push(card.id)
  return { card, outcomes }
}

const route = (update: Partial<Update>) =>
  routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT }, {
    update_id: 1,
    ...update,
  } as Update)
const tap = (data: string): Partial<Update> => ({
  callback_query: {
    id: 'tap',
    from: { id: 123, is_bot: false, first_name: 'P' },
    data,
    chat_instance: 'c',
    message: { message_id: 50, message_thread_id: 42, chat: { id: CHAT }, date: 1 },
  } as never,
})

test('a command put back at a start is asked in its topic once the bot runs, and allowed there', async () => {
  const { approval, decided } = putBack()
  askAgainInTelegram({ approvals: [{ approval, fromTopic: true }], cards: [] })
  // The bot starts after the turns are held: nothing can go out before.
  expect(sendMessage).not.toHaveBeenCalled()

  setTelegramLive(live)
  postWaitingAsks()
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
  const [chat, body, opts] = sendMessage.mock.calls[0] ?? []
  expect(chat).toBe(CHAT)
  expect(body).toContain('Dev wants to run a command that needs your approval')
  expect(body).toContain('rm -rf build/')
  expect(opts).toMatchObject({
    message_thread_id: 42,
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'Allow once', callback_data: `ba:${approval.id}:a` },
          { text: 'Deny', callback_data: `ba:${approval.id}:d` },
        ],
      ],
    },
  })

  expect(await route(tap(`ba:${approval.id}:a`))).toEqual({ kind: 'approval_decision' })
  expect(acks.at(-1)).toEqual({ text: 'Allowed once.' })
  expect(decided).toMatchObject([{ id: approval.id, status: 'allowed' }])
  await vi.waitFor(() => expect(editMessageText).toHaveBeenCalledOnce())
  expect(editMessageText.mock.calls[0]?.[2]).toContain('Allowed once.')

  // Asked once: the bot starting again posts nothing more.
  postWaitingAsks()
  await Promise.resolve()
  expect(sendMessage).toHaveBeenCalledOnce()
})

test('a command of a web or terminal chat goes to Telegram once it has waited half a minute in all', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  setTelegramLive(live)
  const { approval } = putBack({ createdAt: Date.now() - 10_000 })
  askAgainInTelegram({ approvals: [{ approval, fromTopic: false }], cards: [] })
  await vi.advanceTimersByTimeAsync(18_000)
  expect(sendMessage).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2_500)
  vi.useRealTimers()
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
})

test('what was answered before the bot runs is not asked, nor is anything of an Agent without a topic', async () => {
  const first = putBack()
  const { card } = putCardBack()
  const other = spawnAgent(env.db, env.paths, {
    profileId: 'telegram-waiting',
    teamId: env.teamId,
    name: 'Quiet',
  }).id
  const quiet = putBack({ agentId: other })
  const quietCard = putCardBack({ agentId: other })
  askAgainInTelegram({
    approvals: [
      { approval: first.approval, fromTopic: true },
      { approval: quiet.approval, fromTopic: true },
    ],
    cards: [card, quietCard.card],
  })
  commandApprovalRegistry.respond(first.approval.id, 'deny')
  questionRegistry.answer(agentId, card.id, { kind: 'skip' })

  setTelegramLive(live)
  postWaitingAsks()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(sendMessage).not.toHaveBeenCalled()
  expect(first.decided).toMatchObject([{ status: 'denied' }])
})

test('a command that spelled out a stored credential is asked without it', async () => {
  openSecrets(env.db, PASSWORD).set('BRAVE_API_KEY', 'brave-key-4f9a2c71d0e3')
  const { approval } = putBack({
    command: 'curl -H "X-Token: brave-key-4f9a2c71d0e3" https://example.com/search',
  })
  setTelegramLive(live)
  askAgainInTelegram({ approvals: [{ approval, fromTopic: true }], cards: [] })
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
  const body = String(sendMessage.mock.calls[0]?.[1])
  expect(body).toContain('https://example.com/search')
  expect(body).not.toContain('brave-key-4f9a2c71d0e3')
  // What waits is the command as it is: the turn that goes on runs exactly that.
  expect(commandApprovalRegistry.get(approval.id)?.command).toContain('brave-key-4f9a2c71d0e3')
})

test('a card put back at a start is asked again, without the questions answered before the stop', async () => {
  const { card, outcomes } = putCardBack({ answered: [{ kind: 'choice', index: 1 }, null] })
  askAgainInTelegram({ approvals: [], cards: [card] })
  setTelegramLive(live)
  postWaitingAsks()
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
  const [, body, opts] = sendMessage.mock.calls[0] ?? []
  expect(body).toContain('Where to?')
  expect(opts).toMatchObject({
    message_thread_id: 42,
    reply_markup: {
      inline_keyboard: [
        [{ text: '1. Desk', callback_data: `bq:${card.id}:1:0` }],
        [{ text: '2. Archive', callback_data: `bq:${card.id}:1:1` }],
        [{ text: 'Skip', callback_data: `bq:${card.id}:1:s` }],
      ],
    },
  })

  expect(await route(tap(`bq:${card.id}:1:0`))).toEqual({ kind: 'question_answer' })
  expect(outcomes).toEqual([
    {
      kind: 'answer',
      answers: [
        { kind: 'choice', index: 1 },
        { kind: 'choice', index: 0 },
      ],
    },
  ])
  await vi.waitFor(() => expect(editMessageText).toHaveBeenCalledOnce())
  expect(editMessageText.mock.calls[0]?.[2]).toContain('Answered: Desk')
})

test('a prompt whose turn the stop of the daemon cut says that Bazilion was stopped, not that the turn ended', async () => {
  setTelegramLive(live)
  const turn = new AbortController()
  const { approval, settled } = commandApprovalRegistry.begin(
    {
      id: randomUUID(),
      turnId: 't1',
      toolCallId: 'call1',
      agentId,
      teamId: env.teamId,
      command: 'rm -rf build/',
      risks: [],
      mode: 'interactive',
    },
    turn.signal,
  )
  const asked = questionRegistry.ask(
    { agentId, conversationId },
    { questions: [{ prompt: 'Format?', choices: [{ label: 'Text' }, { label: 'JSON' }] }] },
    turn.signal,
  )
  expect(await sendApprovalPrompt(approval)).toBe(true)
  await sendQuestionPrompt(live, 42, asked.question)

  void stopAgentTurns()
  turn.abort()
  expect((await settled).status).toBe('cancelled')
  await asked.result
  await vi.waitFor(() => expect(editMessageText).toHaveBeenCalledTimes(2))
  for (const call of editMessageText.mock.calls) {
    expect(call[2]).toContain('Bazilion was stopped before an answer.')
    expect(call[2]).not.toContain('The turn ended')
  }
})

test('a reply to a request for a secret posted before the daemon last started is still told from any other', () => {
  const reply = (asked: Partial<Message>) =>
    ({ message_id: 70, text: 'hunter2-hunter2', reply_to_message: asked }) as Message
  const request =
    '🔑 The Agent asks for a secret: HARBOUR_TOKEN\n\nTo read the bookings.\n\nFor its commands only.'
  expect(
    isSecretPromptReply(
      reply({ message_id: 7, from: { id: 1, is_bot: true }, text: request } as never),
    ),
  ).toBe(true)
  // The same words written by a person are no request of the bot's.
  expect(
    isSecretPromptReply(
      reply({ message_id: 8, from: { id: 123, is_bot: false }, text: request } as never),
    ),
  ).toBe(false)
  expect(
    isSecretPromptReply(
      reply({ message_id: 9, from: { id: 1, is_bot: true }, text: 'Booked for Tuesday.' } as never),
    ),
  ).toBe(false)
  expect(isSecretPromptReply({ message_id: 71, text: 'hello' } as Message)).toBe(false)
})
