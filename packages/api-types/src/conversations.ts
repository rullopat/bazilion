import type { CompactionMark, EarlierPart } from './chat.ts'
import type { ProviderMessage } from './events.ts'
import type { ConversationUsage } from './usage.ts'

/** Conversation metadata. Pi's session file `<id>.jsonl` holds the transcript. */
export interface Conversation {
  id: string
  agentId: string
  title: string
  createdAt: number
  updatedAt: number
  /**
   * The Agent whose request opened it (BAZ-151), and the exchange whose messages go there; null
   * for a conversation with the owner.
   */
  fromAgentId: string | null
  exchangeId: string | null
}

/** The longest a conversation's title may be. */
export const CONVERSATION_TITLE_MAX = 200

/** The most `GET /api/agents/:id/conversations` lists in one answer (its `limit`). */
export const CONVERSATION_LIST_LIMIT = 100

export interface ConversationListResponse {
  conversations: Conversation[]
  /** The conversation new turns write to; null before the Agent's first turn. */
  selectedId: string | null
  total: number
  offset: number
  limit: number
  /** What each listed conversation used, by id; one no model call was made in is left out. */
  usage: Record<string, ConversationUsage>
}

/**
 * `GET /api/agents/:id/conversations/:conversationId`: a conversation, to read. With
 * `part=latest`, a compacted one is given from its latest compaction on, and `earlier` says where
 * the parts before `messages` are (`EarlierPart`).
 */
export interface ConversationReadResponse {
  conversation: Conversation
  messages: ProviderMessage[]
  earlier?: EarlierPart[]
  compactions: CompactionMark[]
  /** What the conversation used; null when no model call was made in it. */
  usage: ConversationUsage | null
}

/** A message holding every word searched for, in what a conversation shows. */
export interface ConversationSearchHit {
  agentId: string
  agentName: string
  teamId: string
  teamName: string
  archived: boolean
  conversationId: string
  conversationTitle: string
  /** The conversation new turns write to. */
  active: boolean
  role: 'user' | 'assistant'
  /** When the message was written, if the history says. */
  at: number | null
  /** The message around the first word found, on one line. */
  snippet: string
  /** Which of its conversation's matching messages it is, oldest first, from 0. */
  nth: number
}

export interface ConversationSearchResponse {
  /** The words looked for, lower-cased. */
  words: string[]
  /** Newest first. */
  hits: ConversationSearchHit[]
  /** More messages matched than were returned. */
  truncated: boolean
  /** Conversations whose history could not be read, and so were not searched. */
  unreadable: number
}

export interface NewConversationInput {
  title?: string
}

/** The conversation a turn writes to, passed to the worker. Its transcript is `<id>.jsonl`. */
export interface ConversationTarget {
  id: string
}
