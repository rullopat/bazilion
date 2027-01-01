// Outbound mirror: renders each ChatFrame of an Agent's turn into the Agent's forum topic, when
// it has one and the bot is running.
//
// Mirror policy is per-agent via `agents.telegram_mirror_mode`:
//   - 'minimal' (default): only `assistant_message` events + terminal
//                          errors/fatal frames. Clean conversation feel.
//   - 'verbose':           also surfaces concise tool-call summary lines
//                          so the operator can see the agent's steps.
// Images, delivered files and questions always go out.
//
// Sends route through the per-supergroup outbound queue, which keeps to Telegram's pace for the
// group. Everything a frame sends is queued before `mirrorAgentTurnFrame` returns, so the frames
// of a turn go out in the order they came and the parts of a long reply stay together. Verbose
// lines give way to everything else, and those that wait for their turn go out together in one
// message. Errors are logged but never fail the turn. A topic deleted in Telegram clears
// `agents.telegram_topic_id` on the next failed send.

import {
  type ChatFrame,
  fallbackLine,
  picturesUnreadLine,
  type TelegramMirrorMode,
  type ToolResultImage,
} from '@bazilion/api-types'
import { InputFile } from 'grammy'
import { agentRepo } from '../../core/index.ts'
import { SPEECH_ROUTES } from '../../core/media-routes.ts'
import * as results from '../../core/repos/results.ts'
import { type ProgressStep, progressCard } from '../../runtime/tools/workspace.ts'
import { scheduleApprovalPrompt } from './approvals.ts'
import { type TelegramLive, telegramLive } from './live.ts'
import {
  clip,
  renderTelegramMessages,
  stripTelegramHtml,
  TELEGRAM_SAFE_BUDGET,
} from './markdown.ts'
import { enqueueOutbound, isFloodWait, OutboundDropped } from './outbound-queue.ts'
import { sendQuestionPrompt } from './questions.ts'
import { clearReactionsFor } from './reactions.ts'

/**
 * Mirror one frame. Safe to call for every yielded frame — silently no-ops when the agent isn't
 * bound or the bot isn't running. Never rejects for Telegram failures.
 *
 * Not `async` on purpose: every send of the frame is queued before this returns, in the order
 * they go out, so a caller that does not wait for one frame before mirroring the next still gets
 * them in order.
 */
export function mirrorAgentTurnFrame(
  agentId: string,
  frame: ChatFrame,
  /** The turn answers a message from the topic: an approval goes there at once. */
  options: { fromTopic?: boolean } = {},
): Promise<void> {
  const live = telegramLive()
  if (!live) return Promise.resolve()
  const agent = agentRepo.get(live.db, agentId)
  const topicId = agent ? agentRepo.getTelegramTopicId(live.db, agent.id) : null
  if (!agent || topicId === null) return Promise.resolve()
  const topic: Topic = { live, agentId: agent.id, topicId }
  const sends: Promise<unknown>[] = []

  // Images (browser screenshots, MCP image results) are deliverables, not tool noise: a
  // minimal-mode user who asks for a screenshot must still receive it.
  const imagePayload = frameToolResultImages(frame)
  if (imagePayload) sends.push(...mirrorImages(topic, imagePayload))

  if (frame.kind === 'event' && frame.event.type === 'file') {
    sends.push(mirrorFile(topic, frame.event))
  }
  // An approval is sent here with Allow and Deny: at once when the turn answers a message from
  // the topic, else once it has waited half a minute in the web chat.
  if (frame.kind === 'event' && frame.event.type === 'command_approval') {
    scheduleApprovalPrompt(frame.event.approval, options.fromTopic ? 0 : undefined)
    return settled(sends)
  }
  if (frame.kind === 'event' && frame.event.type === 'agent_question') {
    sends.push(
      sendQuestionPrompt(live, topicId, frame.event.question).catch((e) =>
        logMirrorAdapterFailure('telegram_mirror_question_failed', agent.id, e),
      ),
    )
    return settled(sends)
  }
  // A progress card is one message, edited as the task moves on (BAZ-097).
  if (
    frame.kind === 'event' &&
    frame.event.type === 'tool_call' &&
    frame.event.name === 'progress'
  ) {
    sends.push(mirrorProgress(topic, frame.event.id, frame.event.arguments))
    return settled(sends)
  }

  const text = renderFrame(frame, agent.telegramMirrorMode)
  if (!text) return settled(sends)

  if (isVerboseLine(frame)) {
    sends.push(mirrorVerboseLine(topic, clip(text, TELEGRAM_SAFE_BUDGET)))
    return settled(sends)
  }

  // Only the agent's own reply is Markdown (rendered to Telegram HTML like the web UI).
  // Scaffolding lines may contain bare `<`/`>`, so they go out as plain text.
  const isAssistant = frame.kind === 'event' && frame.event.type === 'assistant_message'
  const chunks = isAssistant
    ? renderTelegramMessages(text, TELEGRAM_SAFE_BUDGET)
    : [clip(text, TELEGRAM_SAFE_BUDGET)]

  for (const chunk of chunks) {
    if (!chunk) continue
    const send = isAssistant
      ? async () => {
          try {
            return await live.api.sendMessage(live.chatId, chunk, {
              message_thread_id: topicId,
              parse_mode: 'HTML',
            })
          } catch (e) {
            // A malformed entity makes Telegram reject the message; resend that chunk as plain
            // text so a converter glitch never costs the user their reply.
            if (!isParseEntitiesError(e)) throw e
            return await live.api.sendMessage(live.chatId, stripTelegramHtml(chunk), {
              message_thread_id: topicId,
            })
          }
        }
      : () => live.api.sendMessage(live.chatId, chunk, { message_thread_id: topicId })
    sends.push(
      toTopic(topic, send).catch((e) =>
        logMirrorAdapterFailure('telegram_mirror_text_failed', agent.id, e),
      ),
    )
  }
  // The agent is replying: the reply replaces the 👀 on the user's messages. They are taken off
  // once the reply is queued, so that it goes out first.
  if (isReplyFrame(frame)) clearReactionsFor(agent.id)
  return settled(sends)
}

/** Where a frame's sends go: the topic the Agent had when the frame came. */
interface Topic {
  live: TelegramLive
  agentId: string
  topicId: number
}

function settled(sends: Promise<unknown>[]): Promise<void> {
  return Promise.allSettled(sends).then(() => undefined)
}

/**
 * Queue one call for the Agent's topic. When its turn comes (`onTurn`) it is skipped if the topic
 * is no longer the Agent's (deleted, unbound or given to another Agent meanwhile); a topic
 * Telegram says is gone is unbound. Resolves to null when nothing was sent for those reasons.
 */
function toTopic<T>(
  { live, agentId, topicId }: Topic,
  send: () => Promise<T>,
  opts: { background?: boolean; onTurn?: () => void } = {},
): Promise<T | null> {
  return enqueueOutbound(
    live.chatId,
    async () => {
      opts.onTurn?.()
      return agentRepo.getTelegramTopicId(live.db, agentId) === topicId ? await send() : null
    },
    { background: opts.background === true },
  ).catch((e) => {
    if (!isThreadGoneError(e)) throw e
    if (agentRepo.getTelegramTopicId(live.db, agentId) === topicId) {
      console.warn(
        `telegram mirror: topic ${topicId} for agent ${agentId} is gone — clearing binding`,
      )
      agentRepo.setTelegramTopicId(live.db, agentId, null)
    }
    return null
  })
}

// ─── verbose lines ──────────────────────────────────────────────────────

/** Verbose lines waiting for their turn, by chat and topic; lines that come meanwhile join them. */
const waitingLines = new Map<string, { lines: string[]; sent: Promise<unknown> }>()

/**
 * A tool line of verbose mode. It goes after every other send that waits, and while it waits the
 * lines that follow join it, up to what one message holds, so a busy Agent's steps arrive as a
 * few messages at the pace Telegram allows rather than many that fall behind.
 */
function mirrorVerboseLine(topic: Topic, line: string): Promise<unknown> {
  const key = `${topic.live.chatId}:${topic.topicId}`
  const waiting = waitingLines.get(key)
  if (waiting && [...waiting.lines, line].join('\n').length <= TELEGRAM_SAFE_BUDGET) {
    waiting.lines.push(line)
    return waiting.sent
  }
  const lines = [line]
  const entry = { lines, sent: Promise.resolve() as Promise<unknown> }
  waitingLines.set(key, entry)
  entry.sent = toTopic(
    topic,
    () =>
      topic.live.api.sendMessage(topic.live.chatId, lines.join('\n'), {
        message_thread_id: topic.topicId,
      }),
    {
      background: true,
      // From here on the text is what goes out, also when a 429 has it sent again.
      onTurn: () => {
        if (waitingLines.get(key) === entry) waitingLines.delete(key)
      },
    },
  ).catch((e) => logMirrorAdapterFailure('telegram_mirror_text_failed', topic.agentId, e))
  return entry.sent
}

// ─── image mirroring ────────────────────────────────────────────────────

// Telegram caption cap is 1024 chars.
const CAPTION_BUDGET = 1000

/** Extract tool-result images + a caption from a frame, or null. */
function frameToolResultImages(
  frame: ChatFrame,
): { images: ToolResultImage[]; caption: string } | null {
  if (frame.kind !== 'event') return null
  const ev = frame.event
  if (ev.type !== 'tool_result' || !ev.images || ev.images.length === 0) return null
  // Caption = the first non-empty line of the result text. For a screenshot
  // that's exactly "Screenshot of <url>" — the same line the web tool view
  // shows — and it keeps captions tidy for verbose multi-line tool results.
  const firstLine = ev.result
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean)
  return { images: ev.images, caption: firstLine || ev.name }
}

/**
 * Send each image as a Telegram photo. Falls back to sendDocument when the
 * photo is rejected (Telegram caps photo dimensions, so full-page screenshots
 * can fail as photos but go through as files). Never rejects.
 */
function mirrorImages(
  topic: Topic,
  payload: { images: ToolResultImage[]; caption: string },
): Promise<unknown>[] {
  const { live, topicId } = topic
  const caption = clip(payload.caption, CAPTION_BUDGET)
  return payload.images.flatMap((img) => {
    // A turn's events carry the bytes; only history gives an address instead.
    if (!img.data) return []
    const buf = Buffer.from(img.data, 'base64')
    const ext = img.mimeType.includes('jpeg') ? 'jpg' : 'png'
    // InputFile wraps a Buffer as a single-use stream — build a fresh one per
    // send attempt (the photo try + the document fallback).
    const file = (): InputFile => new InputFile(buf, `screenshot.${ext}`)
    const send = async () => {
      try {
        return await live.api.sendPhoto(live.chatId, file(), {
          message_thread_id: topicId,
          caption,
        })
      } catch (e) {
        if (isFloodWait(e) || isThreadGoneError(e)) throw e
        return await live.api.sendDocument(live.chatId, file(), {
          message_thread_id: topicId,
          caption,
        })
      }
    }
    return [
      toTopic(topic, send).catch((e) =>
        logMirrorAdapterFailure('telegram_mirror_image_failed', topic.agentId, e),
      ),
    ]
  })
}

/** The most a bot may upload to Telegram, as its Bot API documents (50 MB). */
const TELEGRAM_UPLOAD_BYTES = 50 * 1000 * 1000

/** How a saved file goes out: a video, a voice note (speech), a song, or a document. */
export function telegramKind(
  mimeType: string,
  model: string | null,
): 'video' | 'voice' | 'audio' | 'document' {
  if (mimeType === 'video/mp4') return 'video'
  const voiceFormat = ['audio/mpeg', 'audio/ogg', 'audio/mp4'].includes(mimeType)
  if (voiceFormat && model && SPEECH_ROUTES.some((route) => route.model === model)) return 'voice'
  if (mimeType === 'audio/mpeg' || mimeType === 'audio/mp4') return 'audio'
  return 'document'
}

/**
 * Send an agent-delivered file, read from the saved results when its turn comes: a video plays,
 * speech is a voice note, a song is in the player, anything else is a document. Never rejects.
 */
function mirrorFile(
  topic: Topic,
  ev: { name: string; result: { resultId: string } },
): Promise<unknown> {
  const { live, topicId } = topic
  const send = (): Promise<unknown> => {
    const saved = results.get(live.db, ev.result.resultId)
    if (saved && saved.byteLength > TELEGRAM_UPLOAD_BYTES) {
      return live.api.sendMessage(
        live.chatId,
        `${ev.name} is larger than the 50 MB a bot may send; it is under Files in Bazilion.`,
        { message_thread_id: topicId },
      )
    }
    const file = new InputFile(results.read(live.db, ev.result.resultId), ev.name)
    const options = { message_thread_id: topicId, caption: ev.name }
    const kind = telegramKind(saved?.mimeType ?? '', saved?.model ?? null)
    return kind === 'video'
      ? live.api.sendVideo(live.chatId, file, { ...options, supports_streaming: true })
      : kind === 'voice'
        ? live.api.sendVoice(live.chatId, file, { message_thread_id: topicId })
        : kind === 'audio'
          ? live.api.sendAudio(live.chatId, file, options)
          : live.api.sendDocument(live.chatId, file, options)
  }
  return toTopic(topic, send).catch((e) =>
    logMirrorAdapterFailure('telegram_mirror_file_failed', topic.agentId, e),
  )
}

// ─── progress cards ─────────────────────────────────────────────────────

const STEP_MARK: Record<ProgressStep['state'], string> = {
  todo: '▫️',
  doing: '⏳',
  done: '✅',
  failed: '❌',
}

/** The message each progress card is in, by Agent and card id; a restart starts a new message. */
const progressMessages = new Map<string, number>()
/** A card's newest text while its send or edit waits: later updates change it in place. */
const waitingCards = new Map<string, { text: string; sent: Promise<unknown> }>()

/** A progress card as a Telegram message: its title, how far it got, a line per step. */
export function progressText(card: { task: string; steps: ProgressStep[] }): string {
  const done = card.steps.filter((step) => step.state === 'done').length
  const lines = card.steps.map(
    (step) => `${STEP_MARK[step.state]} ${step.step}${step.note ? ` — ${step.note}` : ''}`,
  )
  return clip(
    [`📋 ${card.task} (${done}/${card.steps.length})`, ...lines].join('\n'),
    TELEGRAM_SAFE_BUDGET,
  )
}

function mirrorProgress(topic: Topic, toolCallId: string, rawArgs: string): Promise<unknown> {
  const { live, agentId, topicId } = topic
  let card: ReturnType<typeof progressCard>
  try {
    card = progressCard(JSON.parse(rawArgs) as Record<string, unknown>)
  } catch {
    return Promise.resolve() // The tool refuses it too; nothing to show.
  }
  const key = `${agentId}:${card.id ?? toolCallId}`
  const waiting = waitingCards.get(key)
  if (waiting) {
    waiting.text = progressText(card)
    return waiting.sent
  }
  const entry = { text: progressText(card), sent: Promise.resolve() as Promise<unknown> }
  waitingCards.set(key, entry)
  const send = async (): Promise<void> => {
    const known = progressMessages.get(key)
    if (known !== undefined) {
      try {
        await live.api.editMessageText(live.chatId, known, entry.text)
        return
      } catch (e) {
        if (isFloodWait(e)) throw e
        // The same text again is not an edit; anything else sends the card anew.
        if (e instanceof Error && e.message.toLowerCase().includes('message is not modified'))
          return
      }
    }
    const sent = await live.api.sendMessage(live.chatId, entry.text, {
      message_thread_id: topicId,
    })
    progressMessages.set(key, sent.message_id)
  }
  const onTurn = (): void => {
    if (waitingCards.get(key) === entry) waitingCards.delete(key)
  }
  entry.sent = toTopic(topic, send, { onTurn }).catch((e) =>
    logMirrorAdapterFailure('telegram_mirror_progress_failed', agentId, e),
  )
  return entry.sent
}

function logMirrorAdapterFailure(event: string, agentId: string, error: unknown): void {
  // A send still waiting when the bot stopped was never made; that is no failure.
  if (error instanceof OutboundDropped) return
  // Grammy errors can embed the Bot API URL, including the bot token. Keep
  // adapter diagnostics metadata-only at this Bazilion-authored log boundary.
  console.warn(JSON.stringify({ event, agentId, failure: 'telegram_adapter_failed' }))
}

// ─── frame → text rendering ─────────────────────────────────────────────

function renderFrame(frame: ChatFrame, mode: TelegramMirrorMode): string | null {
  if (frame.kind === 'fatal') {
    return `💥 Turn crashed: ${frame.error}`
  }
  if (frame.kind === 'done') {
    return null
  }
  // frame.kind === 'event'
  const ev = frame.event
  switch (ev.type) {
    case 'assistant_message':
      return ev.text || null
    case 'error':
      // A refused reply's line says who did not reply and why.
      return ev.failure ? `❌ ${ev.error}` : `❌ Error: ${ev.error}`
    case 'fallback':
      // The same note the conversation shows, on one line (BAZ-128).
      return `↪️ ${fallbackLine(ev.failure, ev.to)}`
    case 'pictures_unread':
      return `⚠️ ${picturesUnreadLine(ev.model)}`
    case 'tool_call':
      return mode === 'verbose' ? `🔧 ${ev.name}(${truncateArgs(ev.arguments)})` : null
    case 'tool_result':
      return mode === 'verbose' ? `✓ ${ev.name} → ${clip(ev.result, 200)}` : null
    case 'tool_error':
      return mode === 'verbose' ? `✕ ${ev.name}: ${ev.error}` : null
    case 'compaction':
      if (ev.state === 'failed') return `⚠️ Could not summarize older messages: ${ev.error ?? ''}`
      if (mode !== 'verbose') return null
      return ev.state === 'running'
        ? 'Summarizing older messages to make room…'
        : 'Older messages summarized to make room.'
    case 'command_approval':
      // A waiting command gets its own prompt (approvals.ts); its outcome needs no line.
      return null
    case 'file':
    case 'agent_question':
    case 'tool_progress':
    case 'user_message':
    case 'told':
    case 'assistant_delta':
    // What the model is at changes many times in a turn: a topic is sent none of it.
    case 'model':
      return null
  }
}

function truncateArgs(rawArgs: string): string {
  // Args come in as a JSON string. Pretty-print attempt: parse and join
  // key-value pairs (short truncation per value). On parse failure, fall
  // back to a raw clip.
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>
    const pairs = Object.entries(parsed).map(
      ([k, v]) => `${k}=${clip(typeof v === 'string' ? v : JSON.stringify(v), 40)}`,
    )
    return clip(pairs.join(', '), 120)
  } catch {
    return clip(rawArgs, 120)
  }
}

/** The agent's reply or a failure the user must see: it clears 👀. */
function isReplyFrame(frame: ChatFrame): boolean {
  if (frame.kind === 'fatal') return true
  if (frame.kind === 'done') return false
  const t = frame.event.type
  return t === 'assistant_message' || t === 'error'
}

/** A line only verbose mode shows: it gives way to replies, prompts and files. */
function isVerboseLine(frame: ChatFrame): boolean {
  if (frame.kind !== 'event') return false
  const ev = frame.event
  return (
    ev.type === 'tool_call' ||
    ev.type === 'tool_result' ||
    ev.type === 'tool_error' ||
    (ev.type === 'compaction' && ev.state !== 'failed')
  )
}

function isThreadGoneError(e: unknown): boolean {
  if (!(e instanceof Error)) return false
  const msg = e.message.toLowerCase()
  return (
    msg.includes('message thread not found') ||
    msg.includes('topic_closed') ||
    msg.includes('topic_deleted') ||
    msg.includes('chat not found')
  )
}

/**
 * True when Telegram rejected the HTML body it couldn't parse (unbalanced or
 * unsupported entity). grammY surfaces this as a 400 GrammyError whose
 * description mentions entities — match the message defensively.
 */
function isParseEntitiesError(e: unknown): boolean {
  if (!(e instanceof Error)) return false
  const msg = e.message.toLowerCase()
  return (
    msg.includes("can't parse entities") ||
    msg.includes('can not parse entities') ||
    msg.includes('unsupported start tag') ||
    msg.includes('unmatched end tag') ||
    msg.includes('cant find end tag') ||
    msg.includes("can't find end")
  )
}

// ─── typing indicator ───────────────────────────────────────────────────
//
// Telegram's "typing..." bubble lasts about 5 s, so it is re-sent every 4 s while a turn runs.
// runAgentTurn's `finally` stops it on every exit path.

const TYPING_REFIRE_MS = 4_000

const _typingIntervals = new Map<string, ReturnType<typeof setInterval>>()

/** Start the typing indicator in the agent's topic. Idempotent per agent. */
export function mirrorTypingStart(agentId: string): void {
  const live = telegramLive()
  if (!live) return
  const topicId = agentRepo.getTelegramTopicId(live.db, agentId)
  if (topicId === null) return
  mirrorTypingStop(agentId)
  const fire = (): void => {
    // Losing the bubble is cosmetic; a stopped bot gets no more of them.
    const current = telegramLive()
    current?.api
      .sendChatAction(current.chatId, 'typing', { message_thread_id: topicId })
      .catch(() => {})
  }
  fire()
  _typingIntervals.set(agentId, setInterval(fire, TYPING_REFIRE_MS))
}

/** Stop the typing indicator. Safe to call even when none is running. */
export function mirrorTypingStop(agentId: string): void {
  const interval = _typingIntervals.get(agentId)
  if (interval) {
    clearInterval(interval)
    _typingIntervals.delete(agentId)
  }
}

/** Test-only. */
export function _resetMirrorForTest(): void {
  for (const interval of _typingIntervals.values()) clearInterval(interval)
  _typingIntervals.clear()
  progressMessages.clear()
  waitingCards.clear()
  waitingLines.clear()
}
