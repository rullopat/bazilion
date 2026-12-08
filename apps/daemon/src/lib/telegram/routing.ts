// Inbound update router. Classifies each update by (chat, topic) and dispatches it:
//
//   service topic   the ⚙ bazilion topic → slash commands (/talk, /spawn, ...)
//   agent topic     a topic bound to an agent → topic commands, question answers, or the
//                   agent's follow-up queue
//   General         no thread / thread ≤ 1 → a redirect to the service topic (once a minute)
//   unknown topic   a topic with no agent → a hint to bind it with /talk
//
// Only allowlisted users (the paired owner and the members they add) get past the sender gate.
//
// A message with an attachment is downloaded off the update loop: button taps, commands, question
// answers and other topics go on meanwhile, and only the messages after it in its topic wait for
// it, so an Agent's queue takes its messages in the order they were sent. Until such a message
// has joined the queue its update is kept (HELD_UPDATES_KEY), and the bot takes it up again when
// it starts, as Telegram would have sent it again.
//
// What the router posts itself (the answer to a command, a notice) joins the group's outbound
// queue, and the update loop does not wait for it there: while the queue is long, or held by a
// 429, the next tap, command or message is taken at once. Only a command that makes or closes a
// topic waits for that call's turn, as its answer says how it went. The answer to a button tap
// (`answerCallbackQuery`) posts nothing in the group and is expected within seconds: it goes
// straight to Telegram.

import type { Agent, Attachment } from '@bazilion/api-types'
import type { CallbackQuery, InlineKeyboardMarkup, Message, Update, User } from 'grammy/types'
import type { BazilionDb } from '../../core/db/client.ts'
import { agentRepo, openConfig, profileRepo, telegramPairingRepo } from '../../core/index.ts'
import type { Paths } from '../../core/paths.ts'
import * as userQueue from '../../core/repos/user-queue.ts'
import { enqueueUserInput } from '../user-queue.ts'
import { approvalCallback, decideFromTelegram } from './approvals.ts'
import { dispatchCommand, parseCommand } from './commands/index.ts'
import { namePrompt, SPAWN_PROFILE_CALLBACK_PREFIX, spawnAndBind } from './commands/spawn.ts'
import { SPAWN_TEAM_CALLBACK_PREFIX, spawnTeamAndBind } from './commands/spawn-team.ts'
import type { CommandApi, CommandResult, LaterResult } from './commands/types.ts'
import { HELD_UPDATES_KEY, MIGRATED_CHAT_KEY, readServiceTopicId, redactToken } from './config.ts'
import { htmlEscape } from './html.ts'
import { downloadMediaBytes, extractMedia } from './media.ts'
import { isTelegramSenderAllowed } from './origin.ts'
import { enqueueOutbound, isFloodWait, OutboundDropped } from './outbound-queue.ts'
import {
  answerActionFromTelegram,
  answerFromTelegram,
  isSecretPromptReply,
  questionCallback,
  questionReply,
  replyAnswer,
} from './questions.ts'
import { reactSeen } from './reactions.ts'
import { setPendingSpawn, takePendingSpawn } from './spawn-state.ts'

/**
 * Send surface the router uses to reply. Real wiring passes
 * `bot.api.sendMessage`-style invocation; tests can substitute a recording
 * spy.
 */
export interface ReplyApi extends CommandApi {
  /** For a reply that may hold a secret; refused without the right to delete messages. */
  deleteMessage?(chatId: number, messageId: number): Promise<unknown>
  sendMessage(
    chatId: number,
    text: string,
    opts: {
      message_thread_id?: number
      parse_mode?: 'HTML' | 'MarkdownV2'
      disable_web_page_preview?: boolean
      reply_markup?: InlineKeyboardMarkup
    },
  ): Promise<{ message_id: number }>
  /** Used by the `/spawn` keyboard flow to update the picker message after a tap. */
  editMessageText(
    chatId: number,
    messageId: number,
    text: string,
    opts: { parse_mode?: 'HTML' | 'MarkdownV2'; reply_markup?: InlineKeyboardMarkup },
  ): Promise<unknown>
  /** Acknowledge a callback_query so Telegram stops the loading spinner. */
  answerCallbackQuery(
    callbackQueryId: string,
    opts?: { text?: string; show_alert?: boolean },
  ): Promise<unknown>
  /** Resolve a file_id to a downloadable file_path (inbound media). */
  getFile(fileId: string): Promise<{ file_path?: string; file_size?: number }>
}

export interface RouterDeps {
  db: BazilionDb
  paths: Paths
  api: ReplyApi
  chatId: number
  /** Bot token — needed to download inbound media. */
  botToken?: string
  /**
   * Aborted when the bot stops: a download under way ends, and its message (with those after it
   * in its topic) is taken up again when the bot next starts.
   */
  signal?: AbortSignal
}

export type RouteOutcome =
  | { kind: 'question_answer' }
  | { kind: 'approval_decision' }
  | { kind: 'service_command'; name: string; handled: boolean }
  | { kind: 'service_unknown_command'; name: string }
  | { kind: 'service_plain_text' }
  | { kind: 'spawn_name_input'; profileId: string; spawned: boolean }
  | { kind: 'agent_topic'; agentId: string; topicId: number; queued: boolean }
  /** It joins the queue once its attachment, or one sent before it in the topic, is downloaded. */
  | { kind: 'agent_topic_held'; agentId: string; topicId: number }
  | {
      kind: 'agent_topic_command'
      agentId: string
      topicId: number
      name: string
      handled: boolean
    }
  | { kind: 'agent_topic_unknown_command'; agentId: string; topicId: number; name: string }
  | { kind: 'general_redirect'; suppressed: boolean }
  | { kind: 'unknown_topic'; topicId: number }
  | { kind: 'callback_spawn_profile'; profileId: string }
  | { kind: 'callback_spawn_team'; templateId: string }
  | { kind: 'callback_unknown' }
  | { kind: 'non_message' }
  | { kind: 'ignored_bot' }
  | { kind: 'ignored_edit' }
  | { kind: 'unauthorized'; userId: number }
  | { kind: 'pairing_required' }
  | { kind: 'paired_owner'; userId: number }
  | { kind: 'chat_migrated'; toChatId: number }
  | { kind: 'foreign_chat'; chatId: number }

/** Suppress duplicate General-topic redirects per chat. */
const GENERAL_REDIRECT_SUPPRESS_MS = 60_000
const _lastGeneralRedirectByChat = new Map<number, number>()

/** Suppress repeated "not authorized" replies per user. */
const UNAUTHORIZED_SUPPRESS_MS = 60_000
const _lastUnauthorizedNoticeByUser = new Map<number, number>()

function shouldNotifyUnauthorized(userId: number): boolean {
  const now = Date.now()
  const last = _lastUnauthorizedNoticeByUser.get(userId) ?? 0
  if (now - last < UNAUTHORIZED_SUPPRESS_MS) return false
  _lastUnauthorizedNoticeByUser.set(userId, now)
  return true
}

/** The sender gate for messages and button taps. */
function allowedSender(db: BazilionDb, from: User | undefined): boolean {
  return !!from && !from.is_bot && isTelegramSenderAllowed(db, from.id)
}

/**
 * Dispatch a single update. Returns an outcome describing what the router
 * did so the bot lifecycle can log it (and tests can assert on it).
 */
export async function routeUpdate(deps: RouterDeps, update: Update): Promise<RouteOutcome> {
  if (update.callback_query) return routeCallback(deps, update.callback_query)

  // An edit reuses an old message identity with new content; it is not new input.
  if (update.edited_message) return { kind: 'ignored_edit' }

  const m = update.message ?? null
  if (!m) return { kind: 'non_message' }

  // Telegram never redelivers the bot's own messages, so this drops other bots in the group:
  // they must not drive agent turns.
  if (m.from?.is_bot) return { kind: 'ignored_bot' }

  // Supergroup migration: Telegram fires `migrate_to_chat_id` in the OLD chat when a basic
  // group is upgraded. Stash the new id; the operator confirms the switch (reconnect).
  if (typeof m.migrate_to_chat_id === 'number') {
    openConfig(deps.db).set(MIGRATED_CHAT_KEY, String(m.migrate_to_chat_id))
    return { kind: 'chat_migrated', toChatId: m.migrate_to_chat_id }
  }

  // Any other chat, including private chats with the bot. The new chat after a migration also
  // lands here (its messages carry `migrate_from_chat_id === our old id`).
  if (m.chat.id !== deps.chatId) {
    if (m.migrate_from_chat_id === deps.chatId) {
      openConfig(deps.db).set(MIGRATED_CHAT_KEY, String(m.chat.id))
      return { kind: 'chat_migrated', toChatId: m.chat.id }
    }
    return { kind: 'foreign_chat', chatId: m.chat.id }
  }

  // Anonymous admins and channel posts (sender_chat) never reach commands, downloads or turns.
  if (!m.from || m.sender_chat) return { kind: 'unauthorized', userId: m.from?.id ?? 0 }

  const serviceTopicId = readServiceTopicId(deps.db)
  const threadId = m.message_thread_id ?? null
  if (!telegramPairingRepo.status(deps.db).paired) {
    return handleUnpaired(deps, m, m.from, threadId, serviceTopicId)
  }
  if (!allowedSender(deps.db, m.from)) {
    if (shouldNotifyUnauthorized(m.from.id)) {
      send(
        deps,
        `You're not authorized to use this bot. Ask the owner to run /allow ${m.from.id}.`,
        { message_thread_id: threadId ?? undefined },
      )
    }
    return { kind: 'unauthorized', userId: m.from.id }
  }

  // A reply to a request for a secret may hold it: it is removed and never reaches the Agent.
  if (isSecretPromptReply(m)) {
    await removeAtOnce(deps, m.message_id)
    reply(
      deps,
      threadId ?? undefined,
      'That reply was not passed on, and it was deleted if the bot could: a Telegram message is not private. Store the secret in Bazilion or with bazilion agent secret set.',
    )
    return { kind: 'question_answer' }
  }
  // A reply to a waiting question answers it instead of queueing behind the turn that asks.
  const replied = questionReply(m)
  if (replied && m.text && !parseCommand(m.text)) {
    reply(
      deps,
      threadId ?? undefined,
      answerFromTelegram(
        replied.questionId,
        replied.index,
        replyAnswer(replied.questionId, replied.index, m.text),
      ),
    )
    return { kind: 'question_answer' }
  }

  // Inbound sometimes carries phantom thread ids ≤ 1 for General: treat them as no thread.
  if (threadId === null || threadId <= 1) return handleGeneral(deps)
  if (serviceTopicId !== null && threadId === serviceTopicId)
    return handleServiceChat(deps, m, m.from)

  const agent = agentRepo.findByTelegramTopicId(deps.db, threadId)
  if (!agent) {
    send(
      deps,
      "This topic isn't bound to a bazilion agent. Run /talk &lt;agent&gt; in the ⚙ bazilion topic to bind one.",
      { message_thread_id: threadId, parse_mode: 'HTML' },
    )
    return { kind: 'unknown_topic', topicId: threadId }
  }
  const parsed = parseCommand(m.text ?? m.caption ?? undefined)
  if (parsed)
    return handleAgentTopicCommand(deps, m.from, agent, threadId, parsed.name, parsed.args)
  return handleAgentTopicMessage(deps, update, m, m.from, agent, threadId)
}

/** Before pairing only `/pair <code>` in the service topic does anything. */
async function handleUnpaired(
  deps: RouterDeps,
  m: Message,
  from: User,
  threadId: number | null,
  serviceTopicId: number | null,
): Promise<RouteOutcome> {
  const parsed = parseCommand(m.text ?? undefined)
  if (serviceTopicId !== null && threadId === serviceTopicId && parsed?.name === 'pair') {
    const code = parsed.args.trim()
    const label = [from.first_name, from.last_name].filter(Boolean).join(' ') || null
    const paired =
      code.length > 0 &&
      telegramPairingRepo.consume(deps.db, {
        code,
        userId: from.id,
        username: from.username ?? null,
        label,
      })
    send(
      deps,
      paired
        ? '🔐 Telegram owner paired. Other people need /allow from you before they can use the bot.'
        : 'Pairing was not accepted. Generate a fresh code in authenticated Bazilion settings.',
      { message_thread_id: threadId },
    )
    return paired ? { kind: 'paired_owner', userId: from.id } : { kind: 'pairing_required' }
  }
  if (shouldNotifyUnauthorized(from.id)) {
    send(
      deps,
      'Telegram is not paired. Generate a one-time owner code in authenticated Bazilion settings.',
      { message_thread_id: threadId ?? undefined },
    )
  }
  return { kind: 'pairing_required' }
}

/** Per Agent, the messages taken off the update loop that have not joined its queue yet. */
const _ingress = new Map<string, Promise<void>>()

/**
 * Plain input in an agent topic joins the agent's follow-up queue; 👀 marks it as seen. One with
 * an attachment, and any that follows one still downloading, joins it off the update loop.
 */
async function handleAgentTopicMessage(
  deps: RouterDeps,
  update: Update,
  m: Message,
  from: User,
  agent: Agent,
  topicId: number,
): Promise<RouteOutcome> {
  const text = m.text ?? m.caption ?? ''
  const media = extractMedia(m)
  // Stickers and the like carry neither.
  if (!text && !media) return { kind: 'agent_topic', agentId: agent.id, topicId, queued: false }
  const before = _ingress.get(agent.id)
  if (!media && !before) {
    const queued = await takeIn(deps, m, from, agent, topicId)
    return { kind: 'agent_topic', agentId: agent.id, topicId, queued }
  }
  holdUpdate(deps.db, update)
  const work = (before ?? Promise.resolve())
    .then(async () => {
      // A stopped bot leaves the update held: its next start takes it up.
      if (deps.signal?.aborted) return
      const queued = await takeIn(deps, m, from, agent, topicId)
      if (queued || !deps.signal?.aborted) releaseHeldUpdate(deps.db, update.update_id)
    })
    .catch((error) => {
      releaseHeldUpdate(deps.db, update.update_id)
      console.error(
        'telegram: a held message could not be queued:',
        error instanceof Error ? error.name : 'unknown',
      )
    })
  _ingress.set(agent.id, work)
  void work.finally(() => {
    if (_ingress.get(agent.id) === work) _ingress.delete(agent.id)
  })
  return { kind: 'agent_topic_held', agentId: agent.id, topicId }
}

/** Download the message's attachment, if any, and queue it; false when it was not queued. */
async function takeIn(
  deps: RouterDeps,
  m: Message,
  from: User,
  agent: Agent,
  topicId: number,
): Promise<boolean> {
  const text = m.text ?? m.caption ?? ''
  const media = extractMedia(m)
  const attachments: Attachment[] = []
  if (media) {
    const downloaded = deps.botToken
      ? await downloadMediaBytes(deps.api, deps.botToken, media, deps.signal)
      : null
    if (downloaded && !downloaded.ok && downloaded.stopped) return false
    if (!downloaded?.ok) {
      reply(
        deps,
        topicId,
        'The attachment could not be downloaded, so this message was not queued. Send it again.',
      )
      return false
    }
    attachments.push({
      mimeType: downloaded.mimeType,
      data: downloaded.data,
      ...(downloaded.name ? { name: downloaded.name } : {}),
    })
  }
  try {
    await enqueueUserInput(
      agent.id,
      {
        message: text,
        attachments,
        telegram: {
          chatId: deps.chatId,
          threadId: topicId,
          messageId: m.message_id,
          userId: from.id,
          ...(media?.kind === 'voice' ? { voice: true } : {}),
        },
      },
      deps,
    )
  } catch (error) {
    reply(
      deps,
      topicId,
      error instanceof userQueue.QueueCapacityError
        ? 'The queue is full, so this message was not queued. Check /queue.'
        : 'This message could not be queued. Check /queue.',
    )
    return false
  }
  reactSeen(agent.id, deps.chatId, m.message_id)
  return true
}

/** The answers of commands that wait for their place among the group's paced calls. */
const _answers = new Set<Promise<void>>()

/**
 * Resolves once every message taken off the update loop has joined its queue or ended, and
 * every command's answer that was waited for is sent or given up.
 */
export async function settleTelegramIngress(): Promise<void> {
  while (_ingress.size > 0 || _answers.size > 0) {
    await Promise.all([..._ingress.values(), ..._answers])
  }
}

function readHeldUpdates(db: BazilionDb): Record<string, Update> {
  try {
    return JSON.parse(openConfig(db).get(HELD_UPDATES_KEY) ?? '{}') as Record<string, Update>
  } catch {
    return {}
  }
}

function writeHeldUpdates(db: BazilionDb, held: Record<string, Update>): void {
  if (Object.keys(held).length === 0) openConfig(db).remove(HELD_UPDATES_KEY)
  else openConfig(db).set(HELD_UPDATES_KEY, JSON.stringify(held))
}

function holdUpdate(db: BazilionDb, update: Update): void {
  writeHeldUpdates(db, { ...readHeldUpdates(db), [update.update_id]: update })
}

/** Forget a held update: it joined its queue, failed, or is about to be routed again. */
export function releaseHeldUpdate(db: BazilionDb, updateId: number): void {
  const held = readHeldUpdates(db)
  if (!(updateId in held)) return
  delete held[updateId]
  writeHeldUpdates(db, held)
}

/** The updates still held when the bot last stopped, oldest first. */
export function heldUpdates(db: BazilionDb): Update[] {
  return Object.values(readHeldUpdates(db)).sort((a, b) => a.update_id - b.update_id)
}

async function handleServiceChat(deps: RouterDeps, m: Message, from: User): Promise<RouteOutcome> {
  const parsed = parseCommand(m.text ?? m.caption ?? undefined)

  // A user who just tapped a profile button in /spawn is expected to send the name next.
  if (!parsed && m.text) {
    const pending = takePendingSpawn(deps.chatId, from.id)
    if (pending) {
      return await resumePendingSpawn(deps, m, pending.profileId, m.text)
    }
  }

  if (!parsed) {
    send(deps, 'Run /help for the command list.', {
      message_thread_id: m.message_thread_id ?? undefined,
      parse_mode: 'HTML',
    })
    return { kind: 'service_plain_text' }
  }

  const result = await dispatchCommand(
    parsed,
    { db: deps.db, paths: deps.paths, api: deps.api, chatId: deps.chatId, from },
    'service',
  )

  if ('unknown' in result) {
    send(
      deps,
      `Unknown command <code>/${htmlEscape(parsed.name)}</code>. Run /help for the command list.`,
      { message_thread_id: m.message_thread_id ?? undefined, parse_mode: 'HTML' },
    )
    return { kind: 'service_unknown_command', name: parsed.name }
  }

  sendAnswer(deps, m.message_thread_id ?? undefined, result)
  return { kind: 'service_command', name: parsed.name, handled: true }
}

async function handleAgentTopicCommand(
  deps: RouterDeps,
  from: User,
  agent: Agent,
  topicId: number,
  name: string,
  args: string,
): Promise<RouteOutcome> {
  const result = await dispatchCommand(
    { name, args },
    {
      db: deps.db,
      paths: deps.paths,
      api: deps.api,
      chatId: deps.chatId,
      from,
      agent,
      topicId,
    },
    'topic',
  )

  if ('unknown' in result) {
    send(
      deps,
      `Unknown command <code>/${htmlEscape(name)}</code> for this topic. Run /help for the command list.`,
      { message_thread_id: topicId, parse_mode: 'HTML' },
    )
    return { kind: 'agent_topic_unknown_command', agentId: agent.id, topicId, name }
  }

  sendAnswer(deps, topicId, result)
  return { kind: 'agent_topic_command', agentId: agent.id, topicId, name, handled: true }
}

async function handleGeneral(deps: RouterDeps): Promise<RouteOutcome> {
  const now = Date.now()
  const last = _lastGeneralRedirectByChat.get(deps.chatId) ?? 0
  if (now - last < GENERAL_REDIRECT_SUPPRESS_MS) {
    return { kind: 'general_redirect', suppressed: true }
  }
  _lastGeneralRedirectByChat.set(deps.chatId, now)
  send(
    deps,
    'Commands run in the ⚙ bazilion topic, not in General. Pop over there and try /help.',
    // No message_thread_id — Telegram rejects message_thread_id=1 for General.
    {},
  )
  return { kind: 'general_redirect', suppressed: false }
}

/**
 * Complete the `/spawn` keyboard flow: the user has just typed the new agent's name (or `-` for
 * an automatic one) after picking a profile. Shares `spawnAndBind` with the typed-args path.
 */
async function resumePendingSpawn(
  deps: RouterDeps,
  m: Message,
  profileId: string,
  rawName: string,
): Promise<RouteOutcome> {
  const profile = profileRepo.get(deps.db, profileId)
  if (!profile) {
    send(
      deps,
      `Agent template <code>${htmlEscape(profileId)}</code> was removed while waiting for the name — start over with /spawn.`,
      { message_thread_id: m.message_thread_id ?? undefined, parse_mode: 'HTML' },
    )
    return { kind: 'spawn_name_input', profileId, spawned: false }
  }
  const later = spawnAndBind(
    {
      db: deps.db,
      paths: deps.paths,
      api: deps.api,
      chatId: deps.chatId,
    },
    profile,
    rawName.trim(),
  )
  sendAnswer(deps, m.message_thread_id ?? undefined, { later })
  return { kind: 'spawn_name_input', profileId, spawned: true }
}

/** Inline-keyboard taps: question answers, command approvals and the /spawn pickers. */
async function routeCallback(deps: RouterDeps, q: CallbackQuery): Promise<RouteOutcome> {
  const callbackChatId = q.message?.chat.id
  if (callbackChatId !== deps.chatId || !allowedSender(deps.db, q.from)) {
    await deps.api
      .answerCallbackQuery(q.id, { text: 'Not authorized.', show_alert: true })
      .catch(() => undefined)
    return callbackChatId === undefined || callbackChatId === deps.chatId
      ? { kind: 'unauthorized', userId: q.from.id }
      : { kind: 'foreign_chat', chatId: callbackChatId }
  }
  const data = q.data ?? ''

  const answer = questionCallback(data)
  if (answer) {
    const text =
      'action' in answer
        ? answerActionFromTelegram(answer.questionId, answer.action)
        : answerFromTelegram(answer.questionId, answer.index, answer.answer)
    await deps.api.answerCallbackQuery(q.id, { text }).catch(() => undefined)
    return { kind: 'question_answer' }
  }

  const decision = approvalCallback(data)
  if (decision) {
    await deps.api
      .answerCallbackQuery(q.id, {
        text: decideFromTelegram(deps.db, q.from.id, decision.approvalId, decision.decision),
      })
      .catch(() => undefined)
    return { kind: 'approval_decision' }
  }

  // Spawn-team picker: tapping a team template spawns it at once (names come from the template).
  if (data.startsWith(SPAWN_TEAM_CALLBACK_PREFIX)) {
    await deps.api.answerCallbackQuery(q.id, {}).catch(() => undefined)
    const templateId = data.slice(SPAWN_TEAM_CALLBACK_PREFIX.length)
    const later = spawnTeamAndBind(
      { db: deps.db, paths: deps.paths, api: deps.api, chatId: deps.chatId },
      templateId,
      null,
    )
    sendAnswer(deps, q.message?.message_thread_id ?? undefined, { later })
    return { kind: 'callback_spawn_team', templateId }
  }

  if (!data.startsWith(SPAWN_PROFILE_CALLBACK_PREFIX)) {
    await deps.api.answerCallbackQuery(q.id, {}).catch(() => undefined)
    return { kind: 'callback_unknown' }
  }

  const profileId = data.slice(SPAWN_PROFILE_CALLBACK_PREFIX.length)
  const profile = profileRepo.get(deps.db, profileId)
  if (!profile) {
    await deps.api
      .answerCallbackQuery(q.id, {
        text: `Agent template ${profileId} no longer exists.`,
        show_alert: true,
      })
      .catch(() => undefined)
    return { kind: 'callback_unknown' }
  }

  // The next plain-text message from this user is the new agent's name.
  setPendingSpawn(deps.chatId, q.from.id, profile.id)

  // Update the picker message in place — buttons go away, prompt appears.
  if (q.message) {
    const picker = q.message
    void enqueueOutbound(deps.chatId, () =>
      deps.api.editMessageText(deps.chatId, picker.message_id, namePrompt(profile), {
        parse_mode: 'HTML',
      }),
    ).catch((e) => {
      if (e instanceof OutboundDropped) return
      // Editing can fail if the message was deleted or is too old; fall
      // back to a fresh prompt message so the user still sees it.
      console.warn(
        'telegram: editMessageText for spawn picker failed, sending fresh prompt:',
        redactToken(e instanceof Error ? e.message : String(e)),
      )
      send(deps, namePrompt(profile), {
        ...(picker.message_thread_id !== undefined
          ? { message_thread_id: picker.message_thread_id }
          : {}),
        parse_mode: 'HTML',
      })
    })
  }

  await deps.api.answerCallbackQuery(q.id, {}).catch(() => undefined)
  return { kind: 'callback_spawn_profile', profileId: profile.id }
}

/**
 * Remove a message that may hold a secret: at once, ahead of whatever waits to be sent. When
 * Telegram refuses that for the pace, it is removed in the group's queue once Telegram allows,
 * so that it is not left there.
 */
async function removeAtOnce(deps: RouterDeps, messageId: number): Promise<void> {
  const remove = async (): Promise<unknown> => deps.api.deleteMessage?.(deps.chatId, messageId)
  try {
    await remove()
  } catch (e) {
    // Any other refusal stands: the bot may not have the right to delete messages.
    if (isFloodWait(e)) void enqueueOutbound(deps.chatId, remove).catch(() => undefined)
  }
}

/**
 * Post a message of the router's own. It joins the group's outbound queue, ahead of verbose
 * lines and behind what was queued before it, keeps to Telegram's pace there and goes again
 * after a 429. Nobody waits for it here; one Telegram refuses is logged.
 */
function send(deps: RouterDeps, text: string, opts: Parameters<ReplyApi['sendMessage']>[2]): void {
  void enqueueOutbound(deps.chatId, () => deps.api.sendMessage(deps.chatId, text, opts)).catch(
    (e) => {
      // One still waiting when the bot stopped was never sent; that is no failure.
      if (e instanceof OutboundDropped) return
      console.error(
        'telegram: a message of the bot could not be sent:',
        redactToken(e instanceof Error ? e.message : String(e)),
      )
    },
  )
}

function reply(deps: RouterDeps, threadId: number | undefined, text: string): void {
  send(deps, text, threadId !== undefined ? { message_thread_id: threadId } : {})
}

/**
 * Send a command's answer: at once, or when it is there. A command that makes or closes a topic
 * waits for its place among the group's paced calls, and the update loop does not wait with it:
 * while it did, no other message, and no tap on Approve, was taken.
 */
function sendAnswer(
  deps: RouterDeps,
  threadId: number | undefined,
  result: CommandResult | LaterResult,
): void {
  if (!('later' in result)) {
    sendCommandResult(deps, threadId, result)
    return
  }
  const sent = result.later.then(
    (settled) => sendCommandResult(deps, threadId, settled),
    (error) => {
      // The bot stopped while the command waited: nothing to answer, and nobody to answer to.
      if (error instanceof OutboundDropped) return
      const why = redactToken(error instanceof Error ? error.message : String(error), deps.botToken)
      console.error('telegram: a command failed:', why)
      reply(deps, threadId, `That did not work: ${why}`)
    },
  )
  _answers.add(sent)
  void sent.finally(() => _answers.delete(sent))
}

function sendCommandResult(
  deps: RouterDeps,
  threadId: number | undefined,
  result: CommandResult,
): void {
  send(deps, result.text, {
    ...(threadId !== undefined ? { message_thread_id: threadId } : {}),
    ...(result.parseMode ? { parse_mode: result.parseMode } : {}),
    ...(result.disableWebPagePreview ? { disable_web_page_preview: true } : {}),
    ...(result.replyMarkup ? { reply_markup: result.replyMarkup } : {}),
  })
}

/** Test-only — clear the in-memory redirect and notice suppression maps. */
export function _resetRouterStateForTest(): void {
  _lastGeneralRedirectByChat.clear()
  _lastUnauthorizedNoticeByUser.clear()
  _ingress.clear()
  _answers.clear()
}
