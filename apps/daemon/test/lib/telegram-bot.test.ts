// The bot's update loop against a stand-in for grammY: nothing reaches Telegram. Stopping ends the
// long poll at once, a slow attachment download holds up no other topic, and a message whose
// download the stop cut short is taken up again at the next start. The answers to commands wait
// their turn in the group's outbound queue: those still waiting go out when Bazilion stops, and
// are dropped on a disconnect.

import { HttpError } from 'grammy'
import type { Update } from 'grammy/types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import { openConfig } from '../../src/core/repos/config.ts'
import { openSecrets } from '../../src/core/repos/secrets.ts'
import * as telegramAclRepo from '../../src/core/repos/telegram-acl.ts'
import * as userQueue from '../../src/core/repos/user-queue.ts'
import { maybeStartTelegramBot, stopTelegramBot } from '../../src/lib/telegram/bot.ts'
import {
  BOT_TOKEN_KEY,
  CHAT_ID_KEY,
  LAST_UPDATE_KEY,
  SERVICE_TOPIC_KEY,
} from '../../src/lib/telegram/config.ts'
import { _resetOutboundQueueForTest, outboundSent } from '../../src/lib/telegram/outbound-queue.ts'
import { _resetRouterStateForTest, heldUpdates } from '../../src/lib/telegram/routing.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

const CHAT_ID = -1003964430972
const PASSWORD = 'the bootstrap token'

/** What the stand-in Bot API answers; each test sets getUpdates. */
const telegram = vi.hoisted(() => ({
  getUpdates: async (_params: { offset?: number }, _signal?: AbortSignal): Promise<unknown[]> => [],
  offsets: [] as number[],
  /** The first line of each message the bot sent. */
  sent: [] as string[],
}))

vi.mock('grammy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('grammy')>()
  class StandInBot {
    readonly api: unknown
    readonly token: string
    constructor(token: string) {
      this.token = token
      this.api = new Proxy(
        {},
        {
          get(_target, name) {
            if (name === 'then') return undefined
            if (name === 'getUpdates')
              return (params: { offset?: number }, signal?: AbortSignal) => {
                telegram.offsets.push(params.offset ?? 0)
                return telegram.getUpdates(params, signal)
              }
            if (name === 'deleteWebhook') return async () => true
            if (name === 'getFile') return async () => ({ file_path: 'voice/file_1.oga' })
            if (name === 'sendMessage')
              return async (_chatId: number, text: string) => {
                telegram.sent.push(text.split('\n')[0] ?? '')
                return { message_id: telegram.sent.length }
              }
            // Activation, reactions and the like fail at once: these tests do not need them.
            return async () => {
              throw new Error(`the stand-in Bot API has no ${String(name)}`)
            }
          },
        },
      )
    }
  }
  return { ...actual, Bot: StandInBot }
})

/** A long poll: nothing comes for 25 s, unless the request is aborted first. */
function longPoll(_params: unknown, signal?: AbortSignal): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve([]), 25_000)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new Error('aborted'))
    })
  })
}

function message(updateId: number, threadId: number, extra: Record<string, unknown>): Update {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: CHAT_ID, type: 'supergroup', title: 'Test' },
      from: { id: 11, is_bot: false, first_name: 'P' },
      message_thread_id: threadId,
      ...extra,
    },
  } as Update
}

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
  vi.stubEnv('BAZILION_HOME', env.home)
  openSecrets(env.db, PASSWORD).set(BOT_TOKEN_KEY, '123456:stand-in')
  openConfig(env.db).set(CHAT_ID_KEY, String(CHAT_ID))
  openConfig(env.db).set('BAZILION_BASH_SANDBOX', 'off')
  telegramAclRepo.add(env.db, { userId: 11, role: 'owner', label: 'P' })
  createProfile(env.db, env.paths, {
    id: 'base',
    defaultModel: 'anthropic:claude-opus-4-6',
    defaultSkills: [],
  })
  telegram.offsets = []
  telegram.sent = []
  _resetRouterStateForTest()
  _resetOutboundQueueForTest()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.useRealTimers()
  await stopTelegramBot()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  env.cleanup()
})

test('stopping does not wait for the long poll', async () => {
  telegram.getUpdates = longPoll
  await maybeStartTelegramBot(env.db, PASSWORD)
  await vi.waitFor(() => expect(telegram.offsets).toHaveLength(1))

  const stopped = await Promise.race([
    stopTelegramBot().then(() => 'stopped'),
    new Promise((resolve) => setTimeout(() => resolve('still polling'), 2_000)),
  ])
  expect(stopped).toBe('stopped')
})

test("answers still waiting for Telegram's pace go out when Bazilion stops, not on a disconnect", async () => {
  const SERVICE_TOPIC = 100
  openConfig(env.db).set(SERVICE_TOPIC_KEY, String(SERVICE_TOPIC))
  const answer = '<b>Your Telegram identity</b>'
  /** A bot that was sent /whoami twice in one batch; resolves once both are handled. */
  const start = async (): Promise<void> => {
    telegram.sent = []
    let batches = 0
    telegram.getUpdates = async (params, signal) => {
      batches += 1
      if (batches === 1) return [1, 2].map((id) => message(id, SERVICE_TOPIC, { text: '/whoami' }))
      return longPoll(params, signal)
    }
    await maybeStartTelegramBot(env.db, PASSWORD)
    await vi.waitFor(() => expect(batches).toBe(2))
  }
  const answers = (): string[] => telegram.sent.filter((line) => line === answer)

  // One message a second in the group: the second answer waits behind the first.
  await start()
  expect(answers()).toHaveLength(1)
  await stopTelegramBot({ finishSending: true })
  expect(answers()).toHaveLength(2)

  // The same again, ended by a disconnect: the answer that waits is never sent.
  _resetOutboundQueueForTest()
  await start()
  expect(answers()).toHaveLength(1)
  await stopTelegramBot()
  await outboundSent()
  expect(answers()).toHaveLength(1)
})

test('a slow download holds up no other topic, and a stop cuts it short without losing it', async () => {
  const slow = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId })
  const other = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId })
  agentRepo.setTelegramTopicId(env.db, slow.id, 42)
  agentRepo.setTelegramTopicId(env.db, other.id, 43)
  const voice = message(1, 42, {
    voice: { file_id: 'voice-1', file_unique_id: 'v', duration: 600, file_size: 4 },
  })
  let batches = 0
  telegram.getUpdates = async (params, signal) => {
    batches += 1
    if (batches === 1) return [voice, message(2, 43, { text: 'meanwhile' })]
    return longPoll(params, signal)
  }
  // The voice note's bytes never come while the first bot runs.
  const downloads: string[] = []
  vi.stubGlobal('fetch', (_url: string, init?: { signal?: AbortSignal }) => {
    downloads.push('started')
    return new Promise((_resolve, reject) =>
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
    )
  })
  await maybeStartTelegramBot(env.db, PASSWORD)

  // The other topic's message is queued while the voice note downloads.
  await vi.waitFor(() =>
    expect(userQueue.list(env.db, other.id).items.map((item) => item.text)).toEqual(['meanwhile']),
  )
  expect(downloads).toEqual(['started'])
  expect(userQueue.list(env.db, slow.id).items).toEqual([])

  // Stopping ends the download at once; Telegram counts the voice note as delivered, so it is
  // kept, and the next start takes it up.
  await stopTelegramBot()
  expect(heldUpdates(env.db).map((update) => update.update_id)).toEqual([1])
  expect(openConfig(env.db).get(LAST_UPDATE_KEY)).toBe('2')

  vi.stubGlobal('fetch', async () => new Response(new Uint8Array([1, 2, 3, 4])))
  telegram.getUpdates = longPoll
  await maybeStartTelegramBot(env.db, PASSWORD)
  await vi.waitFor(() =>
    expect(userQueue.list(env.db, slow.id).items.map((item) => item.attachments.length)).toEqual([
      1,
    ]),
  )
  expect(heldUpdates(env.db)).toEqual([])
  // It polls on from where the first bot left off.
  await vi.waitFor(() => expect(telegram.offsets.at(-1)).toBe(3))
})

test('a time without updates is logged once, with its reason and its end, not at every try', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  // node-fetch's error names the request's URL, and with it the token, before the reason.
  const unreachable = (): HttpError =>
    new HttpError(
      "Network request for 'getUpdates' failed!",
      Object.assign(
        new Error(
          'request to https://api.telegram.org/bot123456:stand-in/getUpdates failed, reason: getaddrinfo ENOTFOUND api.telegram.org',
        ),
        { code: 'ENOTFOUND' },
      ),
    )
  let tries = 0
  telegram.getUpdates = async (params, signal) => {
    tries += 1
    if (tries <= 12) throw unreachable()
    return tries === 13 ? [] : longPoll(params, signal)
  }
  await maybeStartTelegramBot(env.db, PASSWORD)
  // A try every 5 s: twelve that fail, a minute in all, then one Telegram answers.
  for (let i = 0; i < 100 && tries < 14; i++) await vi.advanceTimersByTimeAsync(1_000)
  expect(tries).toBe(14)

  const lines = (spy: unknown): string[] =>
    vi
      .mocked(spy as (...args: unknown[]) => void)
      .mock.calls.map((call) => call.map(String).join(' '))
  const about = (spy: unknown): string[] => lines(spy).filter((line) => line.includes('updates'))
  expect(about(console.error)).toEqual([
    'telegram: no updates from Telegram (getaddrinfo ENOTFOUND api.telegram.org); trying again, and saying here when they come',
  ])
  expect(about(console.warn)).toEqual([])
  expect(about(console.log)).toEqual(['telegram: updates come again, after 1 min without them'])
  const all = [...lines(console.log), ...lines(console.warn), ...lines(console.error)]
  expect(all.join('\n')).not.toContain('123456:stand-in')
})
