// A turn while it runs: what is told to it (BAZ-159) and what a reader that joins it is sent
// (BAZ-160).

import type { Attachment, CompactionMark, ContextUse, EarlierPart } from './chat.ts'
import type { ChatFrame, ProviderMessage, SessionEvent } from './events.ts'
import type { UserQueueItem } from './user-queue.ts'

/** The Agent's running turn. */
export interface RunningTurn {
  /** A request's id, a follow-up's, a schedule's occurrence: what its origin calls it. */
  id: string
  /** The conversation it works in. */
  conversationId: string
  /** When it began, in milliseconds since the epoch. */
  startedAt: number
}

/** A message for an Agent that is working: it joins the work once the step in progress is done. */
export interface TellRequest {
  message: string
  attachments?: Attachment[]
  /** The conversation the message is for: only a turn of that one is told. */
  conversationId?: string
}

/**
 * The message went to the running turn (`told`, with the id its `user_message` event carries
 * once the Agent has it), or waits as a follow-up: no turn of that conversation runs, or the one
 * that did takes no more.
 */
export type TellResponse = { told: true; id: string } | { told: false; queued: UserQueueItem }

/**
 * What a reader that joins a running turn is sent first: the conversation as a turn's last frame
 * gives it (what follows the messages the reader said it shows, `from`; else as it opens), and
 * what is on its way and in no message yet. The turn's frames follow, as its own client gets
 * them, to its last one.
 */
export interface JoinedFrame {
  kind: 'joined'
  turn: RunningTurn
  messages: ProviderMessage[]
  from?: number
  earlier?: EarlierPart[]
  compactions?: CompactionMark[]
  context?: ContextUse
  /** The reply being written, the steps running and what they have printed so far. */
  live: SessionEvent[]
}

/** A line of `GET /api/agents/:id/turn`. */
export type TurnFrame = ChatFrame | JoinedFrame

/**
 * The setting that has a long conversation's summary made ahead of time, between two turns
 * (BAZ-163): on unless it is switched off.
 */
export const SUMMARIES_AHEAD_SETTING = 'BAZILION_SUMMARIES_AHEAD'
