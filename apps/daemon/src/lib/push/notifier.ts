// What the owner's devices are told while Bazilion is closed (BAZ-116), and when:
//  - an Agent starts waiting for them: a question, a secret or an action it asks for, a command
//    or a tool to approve;
//  - an Agent ends a turn of a conversation with them: their own message or follow-up, or what
//    the Agent went on with by itself afterwards (a wake). Not a turn they stopped, and not what
//    Agents say to each other or do on a schedule.
// Nothing goes out while a Bazilion page has the focus on any device (lib/presence.ts): what a
// page shows needs no notification. It is held back instead, and sent once nobody is looking:
// an Agent that still waits then, and a finished turn that no page was there for (a phone
// locked without a word is believed to be looking for a while longer).

import { createHash } from 'node:crypto'
import type {
  AttentionItem,
  ProviderMessage,
  PushMessage,
  PushTestResponse,
} from '@bazilion/api-types'
import { bounded } from '../../core/attention.ts'
import type { BazilionDb } from '../../core/db/client.ts'
import * as subscriptions from '../../core/repos/pushSubscriptions.ts'
import { waitingAttention } from '../attention-waiting.ts'
import { getCtx } from '../ctx.ts'
import { onLiveChange } from '../live-signal.ts'
import { lastSeenLooking, onPresenceChange, someoneLooking } from '../presence.ts'
import { type PushDelivery, sendPush } from './send.ts'
import { vapidKeys } from './vapid.ts'

/** How long a push service keeps a notification for a device that is off. */
const KEEP_SECONDS = 24 * 60 * 60
/** Several signals in a row (a question asked, its turn's step) make one look. */
const SETTLE_MS = 25
/**
 * How long nobody must have been looking before what was held back is sent. A page that is
 * loaded again, or left for a moment, says "no longer" and "looking" a second apart: what it
 * shows is not announced in between.
 */
export const RELEASE_AFTER_MS = 5_000
/** What a notification shows of a reply or a reason: its beginning, on one line. */
const BODY_CHARACTERS = 240

/** One line of text an Agent or a tool wrote: no control characters, cut to what a banner shows. */
export function notificationLine(value: string): string {
  const line = Array.from(value, (character) => {
    const code = character.codePointAt(0) ?? 0
    return code < 32 || (code >= 127 && code <= 159) ? ' ' : character
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
  const characters = Array.from(line)
  return characters.length > BODY_CHARACTERS
    ? `${characters.slice(0, BODY_CHARACTERS - 1).join('')}…`
    : line
}

/** A topic a push service takes: 32 characters of the base64url alphabet. */
function topicOf(tag: string): string {
  return createHash('sha256').update(tag).digest('base64url').slice(0, 32)
}

/**
 * Send one notification to every device, or to the one named. Each answer is kept with its
 * device; one the push service no longer knows is removed.
 */
export async function deliverToDevices(
  db: BazilionDb,
  message: PushMessage,
  delivery: PushDelivery,
  only?: string,
): Promise<PushTestResponse> {
  const devices = subscriptions.live(db).filter((device) => !only || device.id === only)
  const outcome: PushTestResponse = { sent: 0, failed: [] }
  if (devices.length === 0) return outcome
  const keys = vapidKeys(db, getCtx().authToken)
  await Promise.all(
    devices.map(async (device) => {
      const result = await sendPush(keys, device, message, delivery)
      if (result.ok) {
        subscriptions.noteResult(db, device.id, null)
        outcome.sent++
        return
      }
      if (result.gone) subscriptions.remove(db, device.id)
      else subscriptions.noteResult(db, device.id, result.error)
      outcome.failed.push({ id: device.id, label: device.label, error: result.error })
    }),
  )
  return outcome
}

/** Hand a notification to every device. Never throws: a failure is kept with its device. */
function send(db: BazilionDb, message: PushMessage, delivery: PushDelivery): void {
  deliverToDevices(db, message, delivery)
    .then((outcome) => {
      for (const failure of outcome.failed)
        console.warn(JSON.stringify({ event: 'push_notification_failed', error: failure.error }))
    })
    .catch((error) =>
      console.warn('push notifications:', error instanceof Error ? error.message : error),
    )
}

/** A notification held back because a page had the focus when it was due. */
type Held = { at: number } & (
  | { kind: 'waiting'; key: string }
  | { kind: 'turn_end'; message: PushMessage; delivery: PushDelivery }
)

const heldKey = Symbol.for('bazilion.push.held')

function held(): Held[] {
  const holder = globalThis as unknown as Record<symbol, Held[] | undefined>
  holder[heldKey] ??= []
  return holder[heldKey]
}

/**
 * Send what was held back, now that the pages may have changed (lib/presence.ts says when).
 *  - A finished turn is dropped as soon as a page is known to have had the focus after it: it
 *    was on a screen. One that no page was heard from after is sent when the last page stops
 *    being believed.
 *  - An Agent that waits is sent when nobody is looking any more, if it still waits.
 */
export function releaseHeld(db: BazilionDb, now = Date.now()): void {
  const waitingFor = held()
  if (waitingFor.length === 0) return
  const seenAt = lastSeenLooking()
  const kept = waitingFor.filter((entry) => entry.kind !== 'turn_end' || entry.at > seenAt)
  waitingFor.length = 0
  if (someoneLooking(now)) {
    waitingFor.push(...kept)
    return
  }
  const waiting = new Map(waitingAttention(db).map((item) => [item.key, item]))
  for (const entry of kept) {
    if (entry.kind === 'turn_end') send(db, entry.message, entry.delivery)
    else {
      const item = waiting.get(entry.key)
      if (item) send(db, waitingMessage(item), { ttlSeconds: waitingSeconds(item, now) })
    }
  }
}

function waitingMessage(item: AttentionItem): PushMessage {
  return {
    title: notificationLine(item.title),
    body: notificationLine(item.diagnostic),
    tag: item.key,
    url: item.href,
  }
}

/** A waiting item is kept for a device that is off until it stops waiting. */
function waitingSeconds(item: AttentionItem, now: number): number {
  return item.expiresAt === undefined
    ? KEEP_SECONDS
    : Math.min(KEEP_SECONDS, Math.max(0, Math.ceil((item.expiresAt - now) / 1000)))
}

export interface TurnEnd {
  agentId: string
  agentName: string
  /** Why the turn failed, or null when it ended as it should. */
  failure: string | null
  /** The Agent's last words of the turn; empty when it said nothing. */
  reply: string
}

/**
 * What the Agent last said in the turn that just ended: its last words after the last message
 * it was given. Empty when it said nothing (it only used tools, or the turn failed first).
 */
export function turnReply(messages: readonly ProviderMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (!message || message.role === 'user') return ''
    if (message.role === 'assistant' && message.content.trim()) return message.content
  }
  return ''
}

/**
 * Whether the turn's last word failed: its last reply after the last message the Agent was
 * given. Null when it said nothing. An error on the way is not the turn's end: Pi tries a
 * refused request again by itself, and the reply that follows is the turn's.
 */
export function lastReplyFailed(messages: readonly ProviderMessage[]): boolean | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (!message || message.role === 'user') return null
    if (message.role === 'assistant') return message.stopped === 'failed'
  }
  return null
}

/** The notification for a turn that ended. */
export function turnEndMessage(end: TurnEnd): PushMessage {
  const name = notificationLine(end.agentName) || 'An Agent'
  return {
    title: end.failure === null ? `${name} has finished` : `${name} stopped`,
    body:
      end.failure === null
        ? notificationLine(bounded(end.reply, 'Its reply is in the conversation.'))
        : notificationLine(bounded(end.failure, 'The turn failed.')),
    // One per Agent: its next one takes this one's place.
    tag: `turn_end:${end.agentId}`,
    url: `/?${new URLSearchParams({ agent: end.agentId })}`,
  }
}

/** A turn of a conversation with the owner ended (lib/agent-turn.ts). */
export function notifyTurnEnd(end: TurnEnd, now = Date.now()): void {
  const { db } = getCtx()
  const message = turnEndMessage(end)
  const delivery = { ttlSeconds: KEEP_SECONDS, topic: topicOf(message.tag) }
  if (!someoneLooking(now)) {
    send(db, message, delivery)
    return
  }
  // One per Agent, as on the device: its next one takes this one's place.
  const waitingFor = held()
  const earlier = waitingFor.findIndex(
    (entry) => entry.kind === 'turn_end' && entry.message.tag === message.tag,
  )
  if (earlier >= 0) waitingFor.splice(earlier, 1)
  waitingFor.push({ kind: 'turn_end', at: now, message, delivery })
}

const pumpKey = Symbol.for('bazilion.push.notifier')
const registry = globalThis as typeof globalThis & { [pumpKey]?: { stop(): void } }

/**
 * Watch for Agents that start waiting, and for the pages that come and go; one per process,
 * starting it again replaces the last. What already waits when it starts is not announced.
 * `releaseAfterMs` is for tests that do not wait.
 */
export function startPushNotifier(
  db: BazilionDb,
  releaseAfterMs = RELEASE_AFTER_MS,
): { stop(): void } {
  registry[pumpKey]?.stop()
  let known = new Set(waitingAttention(db).map((item) => item.key))
  let settle: NodeJS.Timeout | undefined
  let release: NodeJS.Timeout | undefined
  const look = () => {
    settle = undefined
    let waiting: AttentionItem[]
    try {
      waiting = waitingAttention(db)
    } catch (error) {
      console.warn('push notifications:', error instanceof Error ? error.message : error)
      return
    }
    const fresh = waiting.filter((item) => !known.has(item.key))
    known = new Set(waiting.map((item) => item.key))
    // What was held back for an Agent that no longer waits is forgotten, however long a page
    // keeps the focus.
    const waitingFor = held()
    const stillDue = waitingFor.filter((entry) => entry.kind !== 'waiting' || known.has(entry.key))
    waitingFor.length = 0
    waitingFor.push(...stillDue)
    const now = Date.now()
    for (const item of fresh) {
      if (someoneLooking(now)) held().push({ kind: 'waiting', at: now, key: item.key })
      else send(db, waitingMessage(item), { ttlSeconds: waitingSeconds(item, now) })
    }
  }
  const unsignal = onLiveChange(() => {
    settle ??= setTimeout(look, SETTLE_MS)
  })
  const releaseNow = (now: number) => {
    try {
      releaseHeld(db, now)
    } catch (error) {
      console.warn('push notifications:', error instanceof Error ? error.message : error)
    }
  }
  const unwatch = onPresenceChange((now) => {
    clearTimeout(release)
    release = undefined
    // Someone looks: only what a page has now shown is dropped. Nobody does: what was held
    // back is sent, unless a page looks again before long.
    if (someoneLooking(now)) releaseNow(now)
    else {
      release = setTimeout(() => {
        release = undefined
        releaseNow(Date.now())
      }, releaseAfterMs)
      release.unref()
    }
  })
  const pump = {
    stop() {
      unsignal()
      unwatch()
      clearTimeout(settle)
      clearTimeout(release)
      held().length = 0
      if (registry[pumpKey] === pump) delete registry[pumpKey]
    },
  }
  registry[pumpKey] = pump
  return pump
}
