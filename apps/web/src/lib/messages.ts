import type { Message, OpenMessage } from '@bazilion/api-types'
import type { Tone } from './model-facts'

/** The text of a message between Agents: its payload is JSON `{ text }`, or plain text. */
export function messageText(payload: string): string {
  try {
    const parsed = JSON.parse(payload) as { text?: unknown }
    if (typeof parsed.text === 'string') return parsed.text
  } catch {
    // Not JSON: shown as is.
  }
  return payload
}

/** Two Agents as one key, whichever way the message went. */
export const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`)

export interface PairTraffic {
  /** Messages from the first id of the key to the second, and back. */
  forward: number
  back: number
  lastAt: number
}

/** How many messages went each way between each two Agents. */
export function trafficByPair(messages: readonly Message[]): Map<string, PairTraffic> {
  const pairs = new Map<string, PairTraffic>()
  for (const message of messages) {
    const key = pairKey(message.fromAgentId, message.toAgentId)
    const pair = pairs.get(key) ?? { forward: 0, back: 0, lastAt: 0 }
    if (message.fromAgentId < message.toAgentId) pair.forward++
    else pair.back++
    pair.lastAt = Math.max(pair.lastAt, message.createdAt)
    pairs.set(key, pair)
  }
  return pairs
}

/** Where a message between Agents is, in a word, with the tone its chip takes. */
export function messageState(message: Pick<Message, 'state'>): { label: string; tone: Tone } {
  return STATES[message.state]
}

const STATES: Record<Message['state'], { label: string; tone: Tone }> = {
  waiting: { label: 'Unread', tone: 'warning' },
  working: { label: 'Being worked on', tone: 'neutral' },
  answered: { label: 'Answered', tone: 'success' },
  ended: { label: 'Read', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'warning' },
  withdrawn: { label: 'Withdrawn', tone: 'neutral' },
  stopped: { label: 'Stopped', tone: 'neutral' },
}

/** One open message of an exchange, between the two Agents it is between: where it is. */
export function openMessageLine(
  from: string,
  to: string,
  open: Pick<OpenMessage, 'replyTo' | 'state'>,
): string {
  if (open.replyTo)
    return open.state === 'working'
      ? `${to} is reading ${from}'s answer`
      : `${from}'s answer waits for ${to}`
  return open.state === 'working'
    ? `${to} is working on ${from}'s request`
    : `${from}'s request waits for ${to}`
}
