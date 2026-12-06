// "Bot saw it" reactions on inbound user messages.
//
// When a Telegram message in a bound agent topic triggers a turn, we react
// to it with 👀 — a Telegram-native equivalent of the user-protocol's
// "read" marker that bots can't access directly. The reaction is cleared
// once the agent's reply lands (the mirror calls clearReactionsFor on the
// first assistant_message / error / fatal frame).
//
// Several messages can wait in the queue while a turn runs; each gets its own 👀 and they all
// clear on the next reply. Reaction failures are silent — the indicator is cosmetic.
//
// A reaction is a call in the group like any other, so it goes through the group's outbound
// queue: it counts in Telegram's pace, and after a 429 it is made again rather than lost, since
// a removal that never went out would leave its 👀 on the message for good. It waits like a
// verbose line (`background`), so it never takes the place of a reply, a prompt or an answer.
// When the bot stops it goes the way of everything that waits: dropped on a disconnect, sent
// while the daemon stops.

import type { ReactionType } from 'grammy/types'
import { type TelegramLive, telegramLive } from './live.ts'
import { enqueueOutbound } from './outbound-queue.ts'

const SEEN_EMOJI = '👀'

interface Pending {
  chatId: number
  messageId: number
}

const _pendingByAgent = new Map<string, Pending[]>()

/**
 * React with 👀 to the user's message + track it so `clearReactionsFor`
 * can remove it when the reply lands. No-op when the bot isn't running.
 */
export function reactSeen(agentId: string, chatId: number, messageId: number): void {
  const live = telegramLive()
  if (!live) return
  const list = _pendingByAgent.get(agentId) ?? []
  list.push({ chatId, messageId })
  _pendingByAgent.set(agentId, list)
  react(live, chatId, messageId, [{ type: 'emoji', emoji: SEEN_EMOJI }])
}

/**
 * Clear every pending 👀 for this agent. Called by the mirror once the first
 * assistant_message / error / fatal frame is queued, so each goes after the reply it waited for.
 */
export function clearReactionsFor(agentId: string): void {
  const list = _pendingByAgent.get(agentId)
  if (!list || list.length === 0) return
  _pendingByAgent.delete(agentId)
  const live = telegramLive()
  if (!live) return
  for (const { chatId, messageId } of list) react(live, chatId, messageId, [])
}

/** Queue a message's reactions behind everything else that waits. Never rejects. */
function react(
  live: TelegramLive,
  chatId: number,
  messageId: number,
  reaction: ReactionType[],
): void {
  void enqueueOutbound(chatId, () => live.api.setMessageReaction(chatId, messageId, reaction), {
    background: true,
  }).catch(() => undefined)
}

/** Drop all pending reactions (test cleanup). */
export function _resetReactionsForTest(): void {
  _pendingByAgent.clear()
}

/** Test helper — current pending count for an agent. */
export function _pendingCountForTest(agentId: string): number {
  return _pendingByAgent.get(agentId)?.length ?? 0
}
