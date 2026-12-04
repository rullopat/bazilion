// `bazilion telegram` — the CLI side of the web Telegram page: credentials, setup checks, owner
// pairing, the member allowlist, the bot, and agent topic bindings.

import type {
  Agent,
  TelegramAllowedUser,
  TelegramBindResponse,
  TelegramConfigState,
  TelegramHealth,
  TelegramPairingChallenge,
  TelegramPairingStatus,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import { agentArg, apiPath, askFirst, askSecret, positional, yesFlag } from '../command-helpers.ts'
import { noticesSetCmd, noticesShowCmd } from './notification.ts'

const telegramUserArg = positional('Numeric Telegram user id')

const setCmd = defineCommand({
  meta: {
    name: 'set',
    description: 'Save bot token + supergroup chat ID (paired write)',
  },
  args: {
    token: {
      type: 'string',
      description: 'Bot token from @BotFather (asked for, without echo, when left out)',
    },
    chat: { type: 'string', required: true, description: 'Numeric supergroup chat ID' },
  },
  async run({ args }) {
    const client = createClient()
    const state = await client.put<TelegramConfigState>('/api/config/telegram', {
      botToken: args.token ?? (await askSecret('Bot token from @BotFather (not shown): ')).trim(),
      chatId: args.chat,
    })
    console.log(`saved · token ${state.botTokenPreview} · chat ${state.chatId}`)
  },
})

const clearCmd = defineCommand({
  meta: {
    name: 'clear',
    description: 'Remove stored bot token + chat ID',
  },
  async run() {
    const client = createClient()
    await client.del('/api/config/telegram')
    console.log('cleared')
  },
})

const showCmd = defineCommand({
  meta: {
    name: 'show',
    description: 'Show what credentials are stored (token is masked)',
  },
  async run() {
    const client = createClient()
    const state = await client.get<TelegramConfigState>('/api/config/telegram')
    if (!state.configured) {
      console.log('(no credentials saved — run `bazilion telegram config set --token … --chat …`)')
      return
    }
    console.log(`token: ${state.botTokenPreview}`)
    console.log(`chat:  ${state.chatId}`)
    if (state.migratedChatId) {
      console.log(
        `⚠ supergroup migrated → ${state.migratedChatId}. Run \`bazilion telegram reconnect\` to apply.`,
      )
    }
  },
})

const reconnectCmd = defineCommand({
  meta: {
    name: 'reconnect',
    description: 'Apply a pending supergroup chat-id migration + re-activate the bot',
  },
  async run() {
    const client = createClient()
    const state = await client.post<TelegramConfigState>('/api/config/telegram/reconnect')
    console.log(`reconnected · chat ${state.chatId}`)
  },
})

const configCmd = defineCommand({
  meta: {
    name: 'config',
    description: 'Manage Telegram credentials (bot token + chat ID)',
  },
  subCommands: {
    set: setCmd,
    clear: clearCmd,
    show: showCmd,
  },
})

const healthCmd = defineCommand({
  meta: {
    name: 'health',
    description: 'Run the four-step preflight against the Telegram Bot API',
  },
  async run() {
    const h = await createClient().get<TelegramHealth>('/api/config/telegram/health')
    // Like `bot status`, an unconfigured bridge is a status report on stdout, not an error.
    if (!h.configured) {
      console.log('not configured — run `bazilion telegram config set` first')
      process.exitCode = 1
      return
    }
    if (h.error) throw new Error(`${h.error.step} failed: ${h.error.message}`)
    if (!h.preflight) throw new Error('preflight returned no data')
    const p = h.preflight
    const line = (ok: boolean, label: string, detail: string): string =>
      `${ok ? '✓' : '✕'} ${label.padEnd(30)} ${detail}`
    console.log(line(p.botUsername.length > 0, 'bot identity', `@${p.botUsername}`))
    console.log(line(p.chatTitle.length > 0, 'supergroup reachable', p.chatTitle))
    console.log(line(p.isForum, 'forum topics enabled', String(p.isForum)))
    console.log(line(p.hasManageTopics, 'can_manage_topics', String(p.hasManageTopics)))
    console.log(line(p.privacyModeOff, 'Privacy Mode is OFF', String(p.privacyModeOff)))
    console.log(line(p.chatIsPrivate, 'supergroup is private', String(p.chatIsPrivate)))
    // Everyone in the group can read the agents' replies, so this is worth a look.
    console.log(`  ${'group members'.padEnd(30)} ${p.memberCount ?? 'unknown'}`)
    if (p.ownerPresent !== null) {
      console.log(line(p.ownerPresent, 'paired owner is present', String(p.ownerPresent)))
    }
    const allOk =
      p.botUsername.length > 0 &&
      p.chatTitle.length > 0 &&
      p.isForum &&
      p.hasManageTopics &&
      p.privacyModeOff &&
      p.chatIsPrivate &&
      p.ownerPresent !== false
    if (!allOk) process.exitCode = 1
  },
})

const botStatusCmd = defineCommand({
  meta: {
    name: 'status',
    description: 'Show polling state of the live bot',
  },
  async run() {
    const client = createClient()
    const h = await client.get<TelegramHealth>('/api/config/telegram/health')
    if (!h.polling) {
      console.log('bot: not running')
      process.exitCode = 1
      return
    }
    const p = h.polling
    const startedAt = p.startedAt ? new Date(p.startedAt).toISOString() : '(never)'
    const lastPoll = p.lastSuccessfulPollAt
      ? new Date(p.lastSuccessfulPollAt).toISOString()
      : '(never)'
    console.log(`running:            ${p.running}`)
    console.log(`activated:          ${p.activated}`)
    console.log(`started at:         ${startedAt}`)
    console.log(`last update id:     ${p.lastUpdateId ?? '(none)'}`)
    console.log(`last successful:    ${lastPoll}`)
    if (p.error) console.log(`error:              ${p.error}`)
    if (!p.running) process.exitCode = 1
  },
})

const botRestartCmd = defineCommand({
  meta: {
    name: 'restart',
    description: 'Force-restart the bot (tears down + brings up from current creds)',
  },
  async run() {
    const client = createClient()
    await client.post('/api/config/telegram/restart')
    console.log('restart requested')
  },
})

const botCmd = defineCommand({
  meta: {
    name: 'bot',
    description: 'Inspect / control the live polling bot',
  },
  subCommands: {
    status: botStatusCmd,
    restart: botRestartCmd,
  },
})

const bindCmd = defineCommand({
  meta: {
    name: 'bind',
    description: 'Create a Telegram topic for an agent (manual fallback for /talk)',
  },
  args: { agent: agentArg },
  async run({ args }) {
    const result = await createClient().post<TelegramBindResponse>(
      apiPath('agents', args.agent, 'telegram', 'bind'),
    )
    const verb = result.created ? 'created topic' : 'already bound to'
    console.log(`${verb} #${result.topicId} for agent ${result.agent.name} (${result.agent.id})`)
    console.log(`  ${result.deepLink}`)
  },
})

const unbindCmd = defineCommand({
  meta: {
    name: 'unbind',
    description: "Clear an agent's Telegram topic binding (topic stays in Telegram as orphan)",
  },
  args: { agent: agentArg },
  async run({ args }) {
    await createClient().del(apiPath('agents', args.agent, 'telegram', 'binding'))
    console.log(`unbound agent ${args.agent}`)
  },
})

const listBindingsCmd = defineCommand({
  meta: {
    name: 'list',
    description: 'List agents and their Telegram topic bindings',
  },
  async run() {
    const client = createClient()
    const agents = await client.get<Agent[]>('/api/agents')
    const bound = agents.filter((a) => a.telegramTopicId !== null)
    const unbound = agents.filter((a) => a.telegramTopicId === null)
    if (bound.length === 0 && unbound.length === 0) {
      console.log('(no agents)')
      return
    }
    if (bound.length > 0) {
      console.log('bound:')
      for (const a of bound) {
        console.log(`  #${a.telegramTopicId}\t${a.name}\t(team: ${a.teamId})`)
      }
    }
    if (unbound.length > 0) {
      console.log('unbound:')
      for (const a of unbound) {
        console.log(`  —\t${a.name}\t(team: ${a.teamId})`)
      }
    }
  },
})

const allowCmd = defineCommand({
  meta: { name: 'allow', description: 'Add a Telegram user id to the allowlist' },
  args: {
    userId: telegramUserArg,
    label: { type: 'string', description: 'Optional human label' },
  },
  async run({ args }) {
    const client = createClient()
    const u = await client.post<TelegramAllowedUser>('/api/config/telegram/acl', {
      userId: Number(args.userId),
      label: args.label ?? null,
      role: 'member',
    })
    console.log(`allowed ${u.userId} (${u.role})`)
  },
})

const denyCmd = defineCommand({
  meta: { name: 'deny', description: 'Remove a Telegram user id from the allowlist' },
  args: { userId: telegramUserArg },
  async run({ args }) {
    const client = createClient()
    await client.del(`/api/config/telegram/acl/${Number(args.userId)}`)
    console.log(`removed ${args.userId}`)
  },
})

const allowedCmd = defineCommand({
  meta: { name: 'allowed', description: 'List allowlisted Telegram users' },
  async run() {
    const client = createClient()
    const users = await client.get<TelegramAllowedUser[]>('/api/config/telegram/acl')
    if (users.length === 0) {
      console.log('(allowlist empty — unpaired and closed)')
      return
    }
    for (const u of users) {
      const who = u.label ?? (u.username ? `@${u.username}` : '—')
      console.log(`${u.userId}\t${u.role}\t${who}`)
    }
  },
})

const pairingCreateCmd = defineCommand({
  meta: { name: 'create', description: 'Generate a one-time Telegram owner pairing code' },
  async run() {
    const result = await createClient().post<TelegramPairingChallenge>(
      '/api/config/telegram/pairing/challenge',
    )
    console.log(`pairing code: ${result.code}`)
    console.log(`expires: ${new Date(result.expiresAt).toISOString()}`)
    console.log('send `/pair <code>` in the configured ⚙ bazilion service topic')
  },
})

const pairingStatusCmd = defineCommand({
  meta: { name: 'status', description: 'Show Telegram owner pairing status' },
  async run() {
    const result = await createClient().get<TelegramPairingStatus>('/api/config/telegram/pairing')
    console.log(`paired: ${result.paired}`)
    console.log(`owner: ${result.ownerUserId ?? '(none)'}`)
    console.log(`challenge active: ${result.challengeActive}`)
    if (result.challengeExpiresAt)
      console.log(`expires: ${new Date(result.challengeExpiresAt).toISOString()}`)
  },
})

const pairingCancelCmd = defineCommand({
  meta: { name: 'cancel', description: 'Cancel the active Telegram pairing code' },
  async run() {
    await createClient().del('/api/config/telegram/pairing/challenge')
    console.log('pairing challenge cancelled')
  },
})

const pairingResetCmd = defineCommand({
  meta: { name: 'reset', description: 'Revoke the Telegram owner and require re-pairing' },
  args: { yes: yesFlag },
  async run({ args }) {
    const question = 'Forget the Telegram owner? Nobody can use the bot until you pair again.'
    if (!(await askFirst(args.yes, question))) return console.log('nothing was changed')
    await createClient().post('/api/config/telegram/pairing/reset', { confirm: true })
    console.log('Telegram owner reset; ingress is closed until re-paired')
  },
})

const pairingCmd = defineCommand({
  meta: { name: 'pairing', description: 'Manage single-owner Telegram pairing' },
  subCommands: {
    create: pairingCreateCmd,
    status: pairingStatusCmd,
    cancel: pairingCancelCmd,
    reset: pairingResetCmd,
  },
})

const noticesCmd = defineCommand({
  meta: { name: 'notices', description: 'New Attention items posted to the service topic' },
  subCommands: { show: noticesShowCmd, set: noticesSetCmd },
})

export const telegramCommand = defineCommand({
  meta: {
    name: 'telegram',
    description: 'Telegram: credentials, health, the bot, topics, who may use it, notices',
  },
  subCommands: {
    config: configCmd,
    health: healthCmd,
    bot: botCmd,
    reconnect: reconnectCmd,
    bind: bindCmd,
    unbind: unbindCmd,
    list: listBindingsCmd,
    allow: allowCmd,
    deny: denyCmd,
    allowed: allowedCmd,
    pairing: pairingCmd,
    notices: noticesCmd,
  },
})
