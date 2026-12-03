import type { Api } from 'grammy'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { acknowledgeAttention } from '../../src/core/attention.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import { openConfig } from '../../src/core/repos/config.ts'
import * as conversations from '../../src/core/repos/conversations.ts'
import * as settings from '../../src/core/repos/notifications.ts'
import { sendAttentionNotifications } from '../../src/lib/notifications.ts'
import { setTelegramLive } from '../../src/lib/telegram/live.ts'
import { _resetOutboundQueueForTest } from '../../src/lib/telegram/outbound-queue.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
let agentId: string
const sendMessage = vi.fn()
const all = ['schedule_failure', 'exchange_stopped', 'queue_interrupted'] as const
const CONVERSATION = '11111111-1111-4111-8111-111111111111'

/** A schedule's run that failed at `at`. */
function failSchedule(id: string, at: number): void {
  env.db.raw.run(
    `INSERT INTO agent_triggers (id,agent_id,kind,interval_sec,message,created_at)
    VALUES (?,?,'interval',60,'run',1)`,
    [`trigger-${id}`, agentId],
  )
  env.db.raw.run(
    `INSERT INTO trigger_dispatches (id,trigger_id,agent_id,conversation_id,scheduled_at,status,finished_at,error)
    VALUES (?,?,?,?,?,'failed',?,'PRIVATE_ERROR')`,
    [id, `trigger-${id}`, agentId, CONVERSATION, at, at],
  )
}

beforeEach(() => {
  env = makeTestEnv()
  createProfile(env.db, env.paths, { id: 'notices', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'notices', teamId: env.teamId }).id
  conversations.create(env.db, agentId, CONVERSATION)
  openConfig(env.db).set('TELEGRAM_SERVICE_TOPIC_ID', '7')
  sendMessage.mockReset().mockResolvedValue({ message_id: 99 })
  setTelegramLive({
    api: { sendMessage } as unknown as Api,
    chatId: -100,
    db: env.db,
    paths: env.paths,
  })
  settings.save(
    env.db,
    { enabled: true, kinds: [...all], timezone: 'UTC', quietHours: null },
    1_000,
  )
})
afterEach(() => {
  setTelegramLive(null)
  _resetOutboundQueueForTest()
  env.cleanup()
})

test('each new open item goes to the service topic once', async () => {
  failSchedule('run', 2_000)
  await sendAttentionNotifications(env.db, 3_000)
  await sendAttentionNotifications(env.db, 4_000)
  expect(sendMessage).toHaveBeenCalledOnce()
  const [chatId, text, opts] = sendMessage.mock.calls[0] ?? []
  expect(chatId).toBe(-100)
  expect(opts).toMatchObject({ message_thread_id: 7, parse_mode: 'HTML' })
  expect(text).toContain('Scheduled trigger failed')
  expect(text).not.toContain('PRIVATE_ERROR')
  // Sending never resolves the item.
  expect(
    env.db.raw.query<{ n: number }, []>('SELECT COUNT(*) n FROM attention_acknowledgements').get()
      ?.n,
  ).toBe(0)
})

test('items from before switching on, unselected kinds and resolved items are not sent', async () => {
  failSchedule('old', 500)
  failSchedule('acknowledged', 2_000)
  acknowledgeAttention(env.db, 'schedule_failure:acknowledged', true)
  settings.save(env.db, {
    enabled: true,
    kinds: ['exchange_stopped'],
    timezone: 'UTC',
    quietHours: null,
  })
  failSchedule('unselected', 2_000)
  await sendAttentionNotifications(env.db, 3_000)
  expect(sendMessage).not.toHaveBeenCalled()
})

test('quiet hours and a failed send defer the notice to a later tick', async () => {
  settings.save(env.db, {
    enabled: true,
    kinds: [...all],
    timezone: 'UTC',
    quietHours: { start: '00:00', end: '06:00' },
  })
  failSchedule('run', 2_000)
  const night = Date.UTC(2026, 0, 1, 2, 0)
  await sendAttentionNotifications(env.db, night)
  expect(sendMessage).not.toHaveBeenCalled()
  sendMessage.mockRejectedValueOnce(new Error('network down'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await sendAttentionNotifications(env.db, night + 6 * 3_600_000)
  await sendAttentionNotifications(env.db, night + 7 * 3_600_000)
  expect(sendMessage).toHaveBeenCalledTimes(2)
  await sendAttentionNotifications(env.db, night + 8 * 3_600_000)
  expect(sendMessage).toHaveBeenCalledTimes(2)
})

test('an item that closes and opens again is sent again; nothing goes out while off or stopped', async () => {
  failSchedule('run', 2_000)
  await sendAttentionNotifications(env.db, 3_000)
  acknowledgeAttention(env.db, 'schedule_failure:run', true)
  await sendAttentionNotifications(env.db, 4_000)
  acknowledgeAttention(env.db, 'schedule_failure:run', false)
  await sendAttentionNotifications(env.db, 5_000)
  expect(sendMessage).toHaveBeenCalledTimes(2)

  failSchedule('later', 6_000)
  setTelegramLive(null)
  await sendAttentionNotifications(env.db, 7_000)
  settings.save(env.db, { enabled: false, kinds: [...all], timezone: 'UTC', quietHours: null })
  await sendAttentionNotifications(env.db, 8_000)
  expect(sendMessage).toHaveBeenCalledTimes(2)
})
