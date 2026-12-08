// Router classification + side-effect tests. Each test feeds a Telegram-
// shaped Update object to routeUpdate(); the mock ReplyApi records every
// sendMessage / createForumTopic call so we can assert the right thing was
// sent in reply. What the router posts goes through the group's outbound queue: without
// Telegram's pace here, except in the tests of the pace.

import type { Update } from 'grammy/types'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import { openConfig } from '../../src/core/repos/config.ts'
import * as telegramAclRepo from '../../src/core/repos/telegram-acl.ts'
import * as userQueue from '../../src/core/repos/user-queue.ts'
import { registerAgent, unregisterAgent } from '../../src/lib/agent-cancel.ts'
import {
  _resetOutboundQueueForTest,
  dropWaitingOutbound,
  enqueueOutbound,
  outboundSent,
} from '../../src/lib/telegram/outbound-queue.ts'
import {
  _resetRouterStateForTest,
  heldUpdates,
  type ReplyApi,
  type RouteOutcome,
  type RouterDeps,
  routeUpdate as routeUpdateAlone,
  settleTelegramIngress,
} from '../../src/lib/telegram/routing.ts'
import { _resetSpawnStateForTest } from '../../src/lib/telegram/spawn-state.ts'
import * as queueAdmission from '../../src/lib/user-queue.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

const CHAT_ID = -1003964430972
const SERVICE_TOPIC = 100

/** Route an update, then let what the router queued for the group go out: it does not wait. */
async function routeUpdate(deps: RouterDeps, update: Update): Promise<RouteOutcome> {
  const outcome = await routeUpdateAlone(deps, update)
  await outboundSent()
  return outcome
}

/**
 * The answer of a command that makes or closes a topic comes when its turn in the group does,
 * which the router does not wait for: wait for it, and for it to go out.
 */
async function answered(): Promise<void> {
  await settleTelegramIngress()
  await outboundSent()
}

function tooManyRequests(retryAfter: number): Error {
  return Object.assign(new Error(`Too Many Requests: retry after ${retryAfter}`), {
    error_code: 429,
    parameters: { retry_after: retryAfter },
  })
}

function makeReplyApi(): {
  api: ReplyApi
  sends: { chatId: number; text: string; opts: unknown }[]
  creates: { chatId: number; name: string; opts: unknown }[]
  edits: { chatId: number; messageId: number; text: string; opts: unknown }[]
  acks: { id: string; opts: unknown }[]
} {
  const sends: { chatId: number; text: string; opts: unknown }[] = []
  const creates: { chatId: number; name: string; opts: unknown }[] = []
  const edits: { chatId: number; messageId: number; text: string; opts: unknown }[] = []
  const acks: { id: string; opts: unknown }[] = []
  let nextMessageId = 100
  let nextTopicId = 200
  const api: ReplyApi = {
    async sendMessage(chatId, text, opts) {
      sends.push({ chatId, text, opts })
      return { message_id: nextMessageId++ }
    },
    async createForumTopic(chatId, name, opts) {
      creates.push({ chatId, name, opts })
      return { message_thread_id: nextTopicId++ }
    },
    async editMessageText(chatId, messageId, text, opts) {
      edits.push({ chatId, messageId, text, opts: opts ?? {} })
      return true
    },
    async answerCallbackQuery(id, opts) {
      acks.push({ id, opts: opts ?? {} })
      return true
    },
    async closeForumTopic() {
      return true
    },
    async getFile() {
      return {}
    },
  }
  return { api, sends, creates, edits, acks }
}

function messageUpdate(opts: {
  updateId?: number
  chatId?: number
  text?: string
  threadId?: number
  fromUserId?: number
  fromUsername?: string
  fromIsBot?: boolean
}): Update {
  return {
    update_id: opts.updateId ?? 1,
    message: {
      message_id: 1,
      date: Math.floor(Date.now() / 1000),
      chat: { id: opts.chatId ?? CHAT_ID, type: 'supergroup', title: 'Test' } as never,
      from: {
        id: opts.fromUserId ?? 11,
        is_bot: opts.fromIsBot ?? false,
        first_name: 'P',
        username: opts.fromUsername ?? 'rullopat',
      },
      ...(opts.threadId !== undefined ? { message_thread_id: opts.threadId } : {}),
      ...(opts.text !== undefined ? { text: opts.text } : {}),
    },
  } as Update
}

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
  vi.stubEnv('BAZILION_TELEGRAM_BOT_TOKEN', 'bot')
  vi.stubEnv('BAZILION_TELEGRAM_CHAT_ID', String(CHAT_ID))
  // Stash the service topic id so routing can recognize the ⚙ bazilion chat.
  openConfig(env.db).set('TELEGRAM_SERVICE_TOPIC_ID', String(SERVICE_TOPIC))
  // A home past first run: it has been said where commands run.
  openConfig(env.db).set('BAZILION_BASH_SANDBOX', 'off')
  createProfile(env.db, env.paths, {
    id: 'base',
    defaultModel: 'anthropic:claude-opus-4-6',
    defaultSkills: [],
  })
  _resetRouterStateForTest()
  _resetSpawnStateForTest()
  _resetOutboundQueueForTest({ paced: false })
  // Seed the default sender (user 11) as the paired owner. ACL-specific tests
  // clear the list to exercise pairing and denial.
  telegramAclRepo.add(env.db, { userId: 11, role: 'owner', label: 'P' })
})
afterEach(() => {
  vi.useRealTimers()
  _resetOutboundQueueForTest()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  env.cleanup()
})

describe('routeUpdate classification', () => {
  test('members chat and control the queue with /queue, /stop and /resume', async () => {
    const agent = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId })
    agentRepo.setTelegramTopicId(env.db, agent.id, 42)
    const { api, sends } = makeReplyApi()
    const deps = { db: env.db, paths: env.paths, api, chatId: CHAT_ID, botToken: 'bot' }
    telegramAclRepo.add(env.db, { userId: 22, role: 'member' })
    expect(
      await routeUpdate(
        deps,
        messageUpdate({ threadId: 42, text: 'from a member', fromUserId: 22 }),
      ),
    ).toMatchObject({ kind: 'agent_topic', queued: true })
    await routeUpdate(deps, messageUpdate({ threadId: 42, text: '/queue', fromUserId: 22 }))
    expect(sends.at(-1)?.text).toContain('1. pending · from a member')
    const controller = new AbortController()
    registerAgent(agent.id, controller)
    try {
      await routeUpdate(deps, messageUpdate({ threadId: 42, text: '/stop', fromUserId: 22 }))
      expect(controller.signal.aborted).toBe(true)
      expect(userQueue.isPaused(env.db, agent.id)).toBe(true)
      await routeUpdate(deps, messageUpdate({ threadId: 42, text: '/queue drop 1' }))
      expect(userQueue.pendingCount(env.db, agent.id)).toBe(0)
      await routeUpdate(deps, messageUpdate({ threadId: 42, text: '/resume' }))
      expect(userQueue.isPaused(env.db, agent.id)).toBe(false)
    } finally {
      unregisterAgent(agent.id)
    }
  })
  test('only an owner can /allow and /deny', async () => {
    const { api, sends } = makeReplyApi()
    const deps = { db: env.db, paths: env.paths, api, chatId: CHAT_ID, botToken: 'bot' }
    telegramAclRepo.add(env.db, { userId: 22, role: 'member' })
    const command = (text: string, fromUserId: number) =>
      routeUpdate(deps, messageUpdate({ threadId: SERVICE_TOPIC, text, fromUserId }))

    await command('/allow 99', 22)
    expect(sends.at(-1)?.text).toBe('Only an owner can manage the allowlist.')
    expect(telegramAclRepo.get(env.db, 99)).toBeNull()
    await command('/deny 11', 22)
    expect(sends.at(-1)?.text).toBe('Only an owner can manage the allowlist.')
    expect(telegramAclRepo.get(env.db, 11)?.role).toBe('owner')

    await command('/allow 99', 11)
    expect(telegramAclRepo.get(env.db, 99)?.role).toBe('member')
    await command('/deny 99', 11)
    expect(telegramAclRepo.get(env.db, 99)).toBeNull()
  })
  test('Telegram ingress retains complete media in the follow-up queue', async () => {
    const agent = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId })
    agentRepo.setTelegramTopicId(env.db, agent.id, 42)
    const { api, sends } = makeReplyApi()
    let lookups = 0
    api.getFile = async () => {
      lookups++
      return { file_path: 'secret.jpg' }
    }
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array([1, 2, 3, 4])))
    const update = messageUpdate({ threadId: 42 })
    ;(
      update.message as never as {
        photo: Array<{ file_id: string; file_size: number; width: number; height: number }>
      }
    ).photo = [{ file_id: 'secret', file_size: 4, width: 1, height: 1 }]
    try {
      const outcome = await routeUpdate(
        { db: env.db, paths: env.paths, botToken: 'bot', api, chatId: CHAT_ID },
        update,
      )
      // Downloaded off the update loop, then queued.
      expect(outcome).toMatchObject({ kind: 'agent_topic_held' })
      await settleTelegramIngress()
      expect(heldUpdates(env.db)).toEqual([])
      expect(lookups).toBe(1)
      const item = userQueue.list(env.db, agent.id).items[0]
      if (!item) throw new Error('Expected retained input')
      expect(item.status).toBe('pending')
      expect(item.attachments).toHaveLength(1)
      // The 👀 reaction is the only acknowledgement.
      expect(sends).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('a slow download holds up only the messages after it in its topic', async () => {
    const slow = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId })
    const other = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId })
    agentRepo.setTelegramTopicId(env.db, slow.id, 42)
    agentRepo.setTelegramTopicId(env.db, other.id, 43)
    const { api } = makeReplyApi()
    api.getFile = async () => ({ file_path: 'voice/file_1.oga' })
    // A 20 MB voice note on a slow line: its bytes come when the test says.
    const download = Promise.withResolvers<Response>()
    vi.stubGlobal('fetch', () => download.promise)
    const deps = { db: env.db, paths: env.paths, botToken: 'bot', api, chatId: CHAT_ID }
    const voice = messageUpdate({ updateId: 1, threadId: 42 })
    ;(voice.message as never as { message_id: number }).message_id = 10
    ;(voice.message as never as { voice: unknown }).voice = {
      file_id: 'voice-1',
      file_unique_id: 'v',
      duration: 600,
      file_size: 4,
    }
    const later = messageUpdate({ updateId: 3, threadId: 42, text: 'and this, after it' })
    ;(later.message as never as { message_id: number }).message_id = 12

    const routed = await Promise.race([
      routeUpdate(deps, voice),
      new Promise((resolve) => setTimeout(() => resolve('still downloading'), 1_000)),
    ])
    // The update loop goes on at once: the download is off it.
    expect(routed).toMatchObject({ kind: 'agent_topic_held', agentId: slow.id })
    expect(heldUpdates(env.db).map((update) => update.update_id)).toEqual([1])

    // Another topic is not held up by it.
    const elsewhere = messageUpdate({ updateId: 2, threadId: 43, text: 'meanwhile' })
    ;(elsewhere.message as never as { message_id: number }).message_id = 11
    expect(await routeUpdate(deps, elsewhere)).toMatchObject({
      kind: 'agent_topic',
      queued: true,
    })
    expect(userQueue.list(env.db, other.id).items.map((item) => item.text)).toEqual(['meanwhile'])
    // A message after the voice note in its own topic waits for it, to keep their order.
    expect(await routeUpdate(deps, later)).toMatchObject({ kind: 'agent_topic_held' })
    expect(userQueue.list(env.db, slow.id).items).toEqual([])

    download.resolve(new Response(new Uint8Array([1, 2, 3, 4])))
    await settleTelegramIngress()
    const queued = userQueue.list(env.db, slow.id).items
    expect(queued.map((item) => [item.text, item.attachments.length])).toEqual([
      ['', 1],
      ['and this, after it', 0],
    ])
    expect(heldUpdates(env.db)).toEqual([])
  })

  test('non-message updates flow through with kind=non_message', async () => {
    const { api, sends } = makeReplyApi()
    const u: Update = { update_id: 1, my_chat_member: {} as never }
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('non_message')
    expect(sends.length).toBe(0)
  })

  test('inbound from a bot account is dropped before any classification', async () => {
    // Another bot posting in a bound agent topic must NOT drive an agent turn.
    const agent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'r1',
    })
    agentRepo.setTelegramTopicId(env.db, agent.id, 42)
    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: 42, text: 'hi from another bot', fromIsBot: true })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('ignored_bot')
    expect(sends.length).toBe(0)
  })

  test('edited and anonymous messages cannot enqueue an Agent turn', async () => {
    const agent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'identity-bound',
    })
    agentRepo.setTelegramTopicId(env.db, agent.id, 42)
    const enqueue = vi.spyOn(queueAdmission, 'enqueueUserInput')
    enqueue.mockClear()
    const { api, sends } = makeReplyApi()

    const edited = messageUpdate({ threadId: 42, text: 'changed after delivery' }) as Update
    if (!edited.message) throw new Error('fixture did not create a message')
    edited.edited_message = {
      ...edited.message,
      edit_date: Math.floor(Date.now() / 1000),
    }
    delete edited.message
    expect(
      await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, edited),
    ).toEqual({ kind: 'ignored_edit' })

    const anonymous = messageUpdate({ threadId: 42, text: 'anonymous admin' }) as Update
    const anonymousMessage = anonymous.message as unknown as {
      from?: unknown
      sender_chat?: unknown
      chat: unknown
    }
    anonymousMessage.from = undefined
    anonymousMessage.sender_chat = anonymousMessage.chat
    expect(
      await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, anonymous),
    ).toEqual({ kind: 'unauthorized', userId: 0 })

    expect(enqueue).not.toHaveBeenCalled()
    expect(sends).toEqual([])
  })

  test('ACL: an empty allowlist remains closed until a one-time code is paired', async () => {
    env.db.raw.run('DELETE FROM telegram_allowed_users')
    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: SERVICE_TOPIC, text: '/help', fromUserId: 7 })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('pairing_required')
    expect(telegramAclRepo.get(env.db, 7)).toBeNull()
    expect(sends[0]?.text).toMatch(/not paired/i)

    const { telegramPairingRepo } = await import('../../src/core/index.ts')
    const challenge = telegramPairingRepo.create(env.db)
    const paired = await routeUpdate(
      { db: env.db, paths: env.paths, api, chatId: CHAT_ID },
      messageUpdate({ threadId: SERVICE_TOPIC, text: `/pair ${challenge.code}`, fromUserId: 7 }),
    )
    expect(paired.kind).toBe('paired_owner')
    expect(telegramAclRepo.get(env.db, 7)?.role).toBe('owner')
  })

  test('ACL: a non-allowlisted user is denied once enforcement is active', async () => {
    // user 11 is the seeded owner; user 99 is not on the list.
    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: SERVICE_TOPIC, text: '/help', fromUserId: 99 })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('unauthorized')
    if (outcome.kind === 'unauthorized') expect(outcome.userId).toBe(99)
    // The id the owner needs for /allow comes with the refusal.
    expect(sends[0]?.text).toMatch(/not authorized.*\/allow 99/i)
  })

  test('ACL: an allowlisted member passes the gate', async () => {
    telegramAclRepo.add(env.db, { userId: 42, role: 'member' })
    const { api } = makeReplyApi()
    const u = messageUpdate({ threadId: SERVICE_TOPIC, text: '/help', fromUserId: 42 })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('service_command')
  })

  test('migrate_to_chat_id stashes the new chat id and returns chat_migrated', async () => {
    const { api } = makeReplyApi()
    const u: Update = {
      update_id: 1,
      message: {
        message_id: 1,
        date: 0,
        chat: { id: CHAT_ID, type: 'supergroup', title: 'T' },
        from: { id: 11, is_bot: false, first_name: 'P' },
        migrate_to_chat_id: -1009999999999,
      },
    } as Update
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('chat_migrated')
    if (outcome.kind === 'chat_migrated') expect(outcome.toChatId).toBe(-1009999999999)
    expect(openConfig(env.db).get('TELEGRAM_MIGRATED_CHAT_ID')).toBe('-1009999999999')
  })

  test('foreign chat (private DM with the bot) is recognized but ignored', async () => {
    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ chatId: 11, text: 'hi' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('foreign_chat')
    expect(sends.length).toBe(0)
  })

  test('General topic (no thread_id) triggers a redirect once, then suppresses for 60s', async () => {
    const { api, sends } = makeReplyApi()
    const deps = { db: env.db, paths: env.paths, api, chatId: CHAT_ID }

    const first = await routeUpdate(deps, messageUpdate({ text: 'hello' }))
    expect(first.kind).toBe('general_redirect')
    if (first.kind === 'general_redirect') expect(first.suppressed).toBe(false)
    expect(sends.length).toBe(1)

    const second = await routeUpdate(deps, messageUpdate({ text: 'hello again', updateId: 2 }))
    expect(second.kind).toBe('general_redirect')
    if (second.kind === 'general_redirect') expect(second.suppressed).toBe(true)
    // No additional sendMessage call within the suppression window.
    expect(sends.length).toBe(1)
  })

  test('service-chat plain text gets a "/help" nudge', async () => {
    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: SERVICE_TOPIC, text: 'random chatter' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('service_plain_text')
    expect(sends.length).toBe(1)
    expect(sends[0]?.text).toMatch(/\/help/)
  })

  test('service-chat slash command dispatches /help', async () => {
    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: SERVICE_TOPIC, text: '/help' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('service_command')
    if (outcome.kind === 'service_command') {
      expect(outcome.name).toBe('help')
      expect(outcome.handled).toBe(true)
    }
    expect(sends.length).toBe(1)
    expect(sends[0]?.text).toMatch(/bazilion/i)
    expect(sends[0]?.text).toMatch(/\/talk/)
  })

  test('service-chat unknown command surfaces with a hint', async () => {
    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: SERVICE_TOPIC, text: '/nope' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('service_unknown_command')
    if (outcome.kind === 'service_unknown_command') expect(outcome.name).toBe('nope')
    expect(sends[0]?.text).toMatch(/Unknown command/)
  })

  test('service-chat /talk creates a topic for an existing agent', async () => {
    const agent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'r1',
    })
    const { api, sends, creates } = makeReplyApi()
    const u = messageUpdate({ threadId: SERVICE_TOPIC, text: '/talk r1' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('service_command')
    await answered()
    // The createForumTopic API call landed.
    expect(creates.length).toBe(1)
    // The reply confirms creation and includes the "Open topic" URL button.
    expect(sends[0]?.text).toMatch(/Created topic for/)
    const opts = sends[0]?.opts as { reply_markup?: { inline_keyboard?: unknown[][] } }
    expect(opts.reply_markup?.inline_keyboard?.[0]).toBeDefined()
    // And the binding persisted.
    expect(agentRepo.getTelegramTopicId(env.db, agent.id)).not.toBeNull()
  })

  test('/spawn <profile> <name> in <team> spawns into the named team', async () => {
    const { registerTeam } = await import('../../src/core/team/register.ts')
    registerTeam(env.db, { id: 'work', name: 'Work' }, env.paths)
    const { api, creates } = makeReplyApi()
    const u = messageUpdate({ threadId: SERVICE_TOPIC, text: '/spawn base teammate in work' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('service_command')
    await answered()
    const created = agentRepo.list(env.db).find((a) => a.name === 'teammate')
    expect(created?.teamId).toBe('work')
    expect(creates.length).toBe(1)
  })

  test('/spawn into an unknown team is rejected with a hint', async () => {
    const { api, creates } = makeReplyApi()
    const u = messageUpdate({ threadId: SERVICE_TOPIC, text: '/spawn base x in nope' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('service_command')
    await answered()
    expect(creates.length).toBe(0)
    expect(agentRepo.list(env.db).find((a) => a.name === 'x')).toBeUndefined()
  })

  test('agent-topic input joins the queue without a reply', async () => {
    const agent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'r1',
    })
    agentRepo.setTelegramTopicId(env.db, agent.id, 42)
    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: 42, text: 'hi agent' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('agent_topic')
    if (outcome.kind === 'agent_topic') expect(outcome.agentId).toBe(agent.id)
    expect(sends).toEqual([])
    expect(userQueue.pendingCount(env.db, agent.id)).toBe(1)
  })

  test('unknown topic (not service, not bound) gets a "not bound" reply', async () => {
    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: 9999, text: 'lost' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('unknown_topic')
    if (outcome.kind === 'unknown_topic') expect(outcome.topicId).toBe(9999)
    expect(sends[0]?.text).toMatch(/isn.+t bound/)
  })

  test('callback_query for spawn:profile:<id> stores pending state + edits the picker', async () => {
    const { api, edits, acks } = makeReplyApi()
    const u: Update = {
      update_id: 9000,
      callback_query: {
        id: 'cb1',
        from: { id: 11, is_bot: false, first_name: 'P' },
        chat_instance: 'x',
        message: {
          message_id: 555,
          date: 0,
          chat: { id: CHAT_ID, type: 'supergroup', title: 'T' },
          from: { id: 999, is_bot: true, first_name: 'Bot' },
        } as never,
        data: 'spawn:profile:base',
      } as never,
    }
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('callback_spawn_profile')
    // The picker message gets edited in place with the name prompt.
    expect(edits.length).toBe(1)
    expect(edits[0]?.messageId).toBe(555)
    expect(edits[0]?.text).toMatch(/Reply with a name/)
    // Callback is acked so Telegram's spinner stops.
    expect(acks.length).toBe(1)
    expect(acks[0]?.id).toBe('cb1')
  })

  test('plain text from a user with pending-spawn state completes the spawn', async () => {
    // /spawn always lands new agents in the 'default' team; register it so
    // spawnAgent's fallback resolves.
    const { registerTeam } = await import('../../src/core/team/register.ts')
    registerTeam(env.db, { id: 'default', name: 'Default' }, env.paths)

    // Stash pending state directly (simulating a prior callback_query tap).
    const { setPendingSpawn } = await import('../../src/lib/telegram/spawn-state.ts')
    setPendingSpawn(CHAT_ID, 11, 'base')

    const { api, sends, creates } = makeReplyApi()
    const u = messageUpdate({ threadId: SERVICE_TOPIC, text: 'orpheus', fromUserId: 11 })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('spawn_name_input')
    if (outcome.kind === 'spawn_name_input') {
      expect(outcome.profileId).toBe('base')
      expect(outcome.spawned).toBe(true)
    }
    await answered()
    // createForumTopic ran (auto-bind after spawn).
    expect(creates.length).toBe(1)
    // Reply is the spawn confirmation with deep-link.
    expect(sends[0]?.text).toMatch(/Spawned/)
    expect(sends[0]?.text).toMatch(/orpheus/)
    // And the new agent is in the DB with the requested name.
    const all = agentRepo.list(env.db)
    const created = all.find((a) => a.name === 'orpheus')
    expect(created).toBeDefined()
  })

  test('callback_query without configured-chat message context is denied', async () => {
    const { api, acks, edits, sends } = makeReplyApi()
    const u: Update = {
      update_id: 1,
      callback_query: {
        id: 'cb2',
        from: { id: 11, is_bot: false, first_name: 'P' },
        chat_instance: 'x',
        data: 'something-else',
      } as never,
    }
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('unauthorized')
    expect(acks.length).toBe(1)
    expect(edits.length).toBe(0)
    expect(sends.length).toBe(0)
  })

  // ─── Step 5: topic-context commands ────────────────────────────────

  test('/close in an agent topic dispatches as a topic command', async () => {
    const agent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'r1',
    })
    agentRepo.setTelegramTopicId(env.db, agent.id, 42)
    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: 42, text: '/close' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('agent_topic_command')
    if (outcome.kind === 'agent_topic_command') {
      expect(outcome.name).toBe('close')
      expect(outcome.agentId).toBe(agent.id)
    }
    await answered()
    // Reply explains the topic was closed; sent into the topic.
    expect(sends[0]?.text).toMatch(/Topic closed/)
  })

  test('/unbind clears the topic binding and updates the directory', async () => {
    const agent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'r1',
    })
    agentRepo.setTelegramTopicId(env.db, agent.id, 42)
    const { api } = makeReplyApi()
    const u = messageUpdate({ threadId: 42, text: '/unbind' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('agent_topic_command')
    expect(agentRepo.getTelegramTopicId(env.db, agent.id)).toBeNull()
  })

  test('/rebind swaps the topic to a different agent when target is unbound', async () => {
    const sourceAgent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'source',
    })
    const targetAgent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'target',
    })
    agentRepo.setTelegramTopicId(env.db, sourceAgent.id, 42)

    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: 42, text: '/rebind target' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('agent_topic_command')
    expect(agentRepo.getTelegramTopicId(env.db, sourceAgent.id)).toBeNull()
    expect(agentRepo.getTelegramTopicId(env.db, targetAgent.id)).toBe(42)
    expect(sends[0]?.text).toMatch(/rebound/)
  })

  test('/rebind refuses when the target agent already has a topic', async () => {
    const sourceAgent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'source',
    })
    const targetAgent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'target',
    })
    agentRepo.setTelegramTopicId(env.db, sourceAgent.id, 42)
    agentRepo.setTelegramTopicId(env.db, targetAgent.id, 99)

    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: 42, text: '/rebind target' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('agent_topic_command')
    // Source still bound to 42; target still bound to 99 — no swap happened.
    expect(agentRepo.getTelegramTopicId(env.db, sourceAgent.id)).toBe(42)
    expect(agentRepo.getTelegramTopicId(env.db, targetAgent.id)).toBe(99)
    expect(sends[0]?.text).toMatch(/already bound/)
  })

  test('/spawn in an agent topic is rejected (wrong surface)', async () => {
    const agent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'r1',
    })
    agentRepo.setTelegramTopicId(env.db, agent.id, 42)
    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: 42, text: '/spawn base' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    // Service-only command dispatched in topic context → routes as unknown.
    expect(outcome.kind).toBe('agent_topic_unknown_command')
    expect(sends[0]?.text).toMatch(/Unknown command/)
  })

  test('/help in an agent topic returns the topic-contextualized body', async () => {
    const agent = spawnAgent(env.db, env.paths, {
      profileId: 'base',
      teamId: env.teamId,
      name: 'r1',
    })
    agentRepo.setTelegramTopicId(env.db, agent.id, 42)
    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: 42, text: '/help' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('agent_topic_command')
    expect(sends[0]?.text).toContain("You're in")
    expect(sends[0]?.text).toContain('<code>r1</code>')
  })

  test('/close in service chat is rejected (wrong surface)', async () => {
    const { api, sends } = makeReplyApi()
    const u = messageUpdate({ threadId: SERVICE_TOPIC, text: '/close' })
    const outcome = await routeUpdate({ db: env.db, paths: env.paths, api, chatId: CHAT_ID }, u)
    expect(outcome.kind).toBe('service_unknown_command')
    expect(sends[0]?.text).toMatch(/Unknown command/)
  })
})

describe("what the router posts keeps Telegram's pace", () => {
  /** How the answer to /whoami begins. */
  const WHOAMI = '<b>Your Telegram identity</b>'

  /** The group's queue at Telegram's pace, on a clock the test moves; `order` is what went out. */
  function paced(): { api: ReplyApi; deps: RouterDeps; order: string[] } {
    vi.useFakeTimers()
    _resetOutboundQueueForTest()
    const { api } = makeReplyApi()
    const order: string[] = []
    api.sendMessage = async (_chatId, text) => {
      order.push(text.split('\n')[0] ?? '')
      return { message_id: 1 }
    }
    return { api, deps: { db: env.db, paths: env.paths, api, chatId: CHAT_ID }, order }
  }

  test("a command's answer goes out in its turn, ahead of verbose lines, and the next update is not kept waiting", async () => {
    const { deps, order } = paced()
    // An Agent's reply in three parts and its verbose lines are on their way.
    for (const part of ['part 1', 'part 2', 'part 3'])
      void enqueueOutbound(CHAT_ID, async () => order.push(part))
    void enqueueOutbound(CHAT_ID, async () => order.push('verbose lines'), { background: true })

    // The clock stands still: the router is done with the update before its answer is sent.
    expect(
      await routeUpdateAlone(deps, messageUpdate({ threadId: SERVICE_TOPIC, text: '/whoami' })),
    ).toMatchObject({ kind: 'service_command', name: 'whoami' })
    expect(order).toEqual(['part 1'])

    // One message a second: the reply's parts, then the answer.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(order).toEqual(['part 1', 'part 2', 'part 3'])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(order).toEqual(['part 1', 'part 2', 'part 3', WHOAMI])
    await vi.advanceTimersByTimeAsync(3_000)
    expect(order.at(-1)).toBe('verbose lines')
  })

  test("an answer Telegram's flood control refuses is sent again after its retry_after", async () => {
    const { api, deps, order } = paced()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const send = api.sendMessage
    const attempts: number[] = []
    const start = Date.now()
    api.sendMessage = async (...args) => {
      attempts.push(Date.now() - start)
      if (attempts.length === 1) throw tooManyRequests(7)
      return send(...args)
    }

    await expect(
      routeUpdateAlone(deps, messageUpdate({ threadId: SERVICE_TOPIC, text: '/whoami' })),
    ).resolves.toMatchObject({ kind: 'service_command' })
    await vi.advanceTimersByTimeAsync(6_999)
    expect(attempts).toEqual([0])
    await vi.advanceTimersByTimeAsync(1)
    expect(attempts).toEqual([0, 7_000])
    expect(order).toEqual([WHOAMI])
  })

  test('a notice goes the same way as an answer', async () => {
    const { deps, order } = paced()
    void enqueueOutbound(CHAT_ID, async () => order.push('reply'))
    expect(
      await routeUpdateAlone(deps, messageUpdate({ threadId: 9999, text: 'lost' })),
    ).toMatchObject({ kind: 'unknown_topic' })
    expect(order).toEqual(['reply'])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(order).toHaveLength(2)
    expect(order[1]).toMatch(/isn.+t bound/)
  })

  test('/close closes the topic in its turn, and its answer follows', async () => {
    const { api, deps, order } = paced()
    const agent = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId })
    agentRepo.setTelegramTopicId(env.db, agent.id, 42)
    api.closeForumTopic = async () => {
      order.push('closed')
      return true
    }
    void enqueueOutbound(CHAT_ID, async () => order.push('reply'))

    const routed = routeUpdateAlone(deps, messageUpdate({ threadId: 42, text: '/close' }))
    await vi.advanceTimersByTimeAsync(999)
    expect(order).toEqual(['reply'])
    await vi.advanceTimersByTimeAsync(1)
    expect(order).toEqual(['reply', 'closed'])
    expect(await routed).toMatchObject({ kind: 'agent_topic_command', name: 'close' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(order).toHaveLength(3)
    expect(order[2]).toMatch(/^Topic closed/)
  })

  test('a /close still waiting when the bot stops closes nothing and answers nothing', async () => {
    const { api, deps, order } = paced()
    const agent = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId })
    agentRepo.setTelegramTopicId(env.db, agent.id, 42)
    api.closeForumTopic = async () => {
      order.push('closed')
      return true
    }
    void enqueueOutbound(CHAT_ID, async () => order.push('reply'))

    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    // The update loop is done with the command at once: its turn in the group is waited for
    // elsewhere.
    expect(
      await routeUpdateAlone(deps, messageUpdate({ threadId: 42, text: '/close' })),
    ).toMatchObject({ kind: 'agent_topic_command', name: 'close' })
    await vi.advanceTimersByTimeAsync(500)
    dropWaitingOutbound()
    await settleTelegramIngress()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(order).toEqual(['reply'])
    // A stop is no failure: nothing is printed for it.
    expect(said).not.toHaveBeenCalled()
  })

  test('a command that waits for its turn in the group does not keep the next message waiting', async () => {
    const { api, deps, order } = paced()
    const made: string[] = []
    api.createForumTopic = async (_chatId, name) => {
      made.push(name)
      order.push('topic made')
      return { message_thread_id: 77, name, icon_color: 0 }
    }
    spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId, name: 'r1' })
    const busy = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId })
    agentRepo.setTelegramTopicId(env.db, busy.id, 42)
    // An Agent's reply is on its way: the group's next call has to wait a second for its turn.
    void enqueueOutbound(CHAT_ID, async () => order.push('part 1'))
    void enqueueOutbound(CHAT_ID, async () => order.push('part 2'))

    // The clock stands still, and the router is done with /talk: no topic is made yet.
    expect(
      await routeUpdateAlone(deps, messageUpdate({ threadId: SERVICE_TOPIC, text: '/talk r1' })),
    ).toMatchObject({ kind: 'service_command', name: 'talk' })
    expect(made).toEqual([])
    // A message for another Agent, which came after it, is taken at once.
    expect(
      await routeUpdateAlone(deps, messageUpdate({ threadId: 42, text: 'Any news?' })),
    ).toMatchObject({ kind: 'agent_topic', agentId: busy.id, queued: true })
    expect(userQueue.list(env.db, busy.id).items.map((item) => item.text)).toEqual(['Any news?'])
    expect(made).toEqual([])

    // Its turn comes: the topic is made, and the command is answered.
    await vi.advanceTimersByTimeAsync(5_000)
    await settleTelegramIngress()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(made).toHaveLength(1)
    expect(order.slice(0, 3)).toEqual(['part 1', 'part 2', 'topic made'])
    expect(order.at(-1)).toMatch(/^Created topic for agent/)
  })

  test('an Agent whose topic could not be made is said to be there', async () => {
    const { api, deps, order } = paced()
    const { registerTeam } = await import('../../src/core/team/register.ts')
    registerTeam(env.db, { id: 'default', name: 'Default' }, env.paths)
    api.createForumTopic = async () => {
      throw new Error('Bad Request: not enough rights to create a topic')
    }
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    await routeUpdateAlone(
      deps,
      messageUpdate({ threadId: SERVICE_TOPIC, text: '/spawn base orpheus' }),
    )
    await settleTelegramIngress()
    await vi.advanceTimersByTimeAsync(5_000)
    // The Agent was made before its topic was asked for: nobody is told to spawn it again.
    expect(agentRepo.list(env.db).some((agent) => agent.name === 'orpheus')).toBe(true)
    expect(order).toEqual([
      'Spawned <code>orpheus</code>, but topic auto-create failed (Bad Request: not enough rights to create a topic).',
    ])
    expect(said).not.toHaveBeenCalled()
  })

  test('a Team some of whose topics could not be made is said to be there, with how many have one', async () => {
    const { api, deps } = paced()
    const { teamTemplateRepo } = await import('../../src/core/index.ts')
    teamTemplateRepo.create(env.db, 'crew', {
      name: 'Crew',
      slots: [
        { profileId: 'base', agentName: 'Lead' },
        { profileId: 'base', agentName: 'Second' },
        { profileId: 'base', agentName: 'Third' },
      ],
    })
    const sent: string[] = []
    api.sendMessage = async (_chatId, text) => {
      sent.push(text)
      return { message_id: 1 }
    }
    // The first topic is made, and the bot's right to make them is taken away.
    let asked = 0
    api.createForumTopic = async (_chatId, name) => {
      if (++asked > 1) throw new Error('Bad Request: not enough rights to create a topic')
      return { message_thread_id: 77, name, icon_color: 0 }
    }
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    await routeUpdateAlone(
      deps,
      messageUpdate({ threadId: SERVICE_TOPIC, text: '/spawn_team crew in crew' }),
    )
    for (let turns = 0; turns < 4; turns++) await vi.advanceTimersByTimeAsync(2_000)
    await settleTelegramIngress()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(agentRepo.list(env.db).filter((agent) => agent.teamId === 'crew')).toHaveLength(3)
    // What stopped the second would stop the third: it is not asked for.
    expect(asked).toBe(2)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('Spawned 3 agents into <code>crew</code>: Lead, Second, Third.')
    expect(sent[0]).toContain(
      'Topics were made for 1 of them, then topic auto-create failed (Bad Request: not enough rights to create a topic).',
    )
    expect(said).not.toHaveBeenCalled()
  })

  test('a command that fails after waiting is said in the chat, and printed', async () => {
    const { api, deps, order } = paced()
    api.createForumTopic = async () => {
      throw new Error('Bad Request: not enough rights to create a topic')
    }
    spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId, name: 'r1' })
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    await routeUpdateAlone(deps, messageUpdate({ threadId: SERVICE_TOPIC, text: '/talk r1' }))
    await settleTelegramIngress()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(order).toEqual(['That did not work: Bad Request: not enough rights to create a topic'])
    expect(said).toHaveBeenCalledWith(
      'telegram: a command failed:',
      'Bad Request: not enough rights to create a topic',
    )
  })

  test('the picker a tap answers is edited in its turn, and the tap is answered at once', async () => {
    const { api, deps, order } = paced()
    const acks: string[] = []
    api.answerCallbackQuery = async (id) => {
      acks.push(id)
      return true
    }
    api.editMessageText = async () => {
      order.push('picker edited')
      return true
    }
    void enqueueOutbound(CHAT_ID, async () => order.push('reply'))

    const tap = {
      update_id: 9000,
      callback_query: {
        id: 'cb1',
        from: { id: 11, is_bot: false, first_name: 'P' },
        chat_instance: 'x',
        message: { message_id: 555, date: 0, chat: { id: CHAT_ID, type: 'supergroup' } },
        data: 'spawn:profile:base',
      },
    } as unknown as Update
    expect(await routeUpdateAlone(deps, tap)).toMatchObject({ kind: 'callback_spawn_profile' })
    expect(acks).toEqual(['cb1'])
    expect(order).toEqual(['reply'])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(order).toEqual(['reply', 'picker edited'])
  })

  test('an answer still waiting when the bot stops is dropped without a word', async () => {
    const { deps, order } = paced()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    void enqueueOutbound(CHAT_ID, async () => order.push('reply'))
    await routeUpdateAlone(deps, messageUpdate({ threadId: SERVICE_TOPIC, text: '/whoami' }))

    dropWaitingOutbound()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(order).toEqual(['reply'])
    expect(error).not.toHaveBeenCalled()
  })

  test('an answer Telegram refuses is logged without the token, and the update is done', async () => {
    const { api, deps } = paced()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    api.sendMessage = async () => {
      throw new Error("Call to 'sendMessage' failed! (https://api.telegram.org/bot123456:AbC-dEf/)")
    }
    await expect(
      routeUpdateAlone(deps, messageUpdate({ threadId: SERVICE_TOPIC, text: '/whoami' })),
    ).resolves.toMatchObject({ kind: 'service_command' })
    await vi.advanceTimersByTimeAsync(0)
    expect(error).toHaveBeenCalledOnce()
    const line = error.mock.calls[0]?.join(' ') ?? ''
    expect(line).toContain('bot[redacted]')
    expect(line).not.toContain('AbC-dEf')
  })
})
