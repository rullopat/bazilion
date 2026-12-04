// The conversation menu lists an Agent's newest conversations and loads older ones a page at a
// time (Show older). The newest page is read again whenever the menu opens or a turn ends; the
// older pages stay as loaded, so a conversation started meanwhile shifts them: each conversation
// is listed once, where it was first found.

import type { Conversation, ConversationListResponse, ConversationUsage } from '@bazilion/api-types'

/** How many conversations one page holds: only how much the menu asks for at a time. */
export const CONVERSATION_PAGE = 20

export interface ConversationPages {
  conversations: Conversation[]
  /** What each listed conversation used, by id. */
  usage: Record<string, ConversationUsage>
  /** How many conversations the Agent has. */
  total: number
}

/** `page` added after what was listed, without a conversation twice. */
export function addPage(
  listed: ConversationPages | null,
  page: Pick<ConversationListResponse, 'conversations' | 'usage' | 'total'>,
): ConversationPages {
  const seen = new Set(listed?.conversations.map((conversation) => conversation.id))
  return {
    conversations: [
      ...(listed?.conversations ?? []),
      ...page.conversations.filter((conversation) => !seen.has(conversation.id)),
    ],
    usage: { ...listed?.usage, ...page.usage },
    total: page.total,
  }
}

/** The newest page as it reads now, then the older pages loaded after it. */
export function listedConversations(
  newest: Pick<ConversationListResponse, 'conversations' | 'usage' | 'total'> | undefined,
  older: ConversationPages | null,
): ConversationPages {
  const first = addPage(null, newest ?? { conversations: [], usage: {}, total: 0 })
  if (!older) return first
  const all = addPage(first, older)
  return {
    conversations: all.conversations,
    // The newest page was read last: what it says is the latest.
    usage: { ...older.usage, ...first.usage },
    total: Math.max(first.total, older.total),
  }
}

/** The pages with one conversation's title changed. */
export function renamedIn(pages: ConversationPages, id: string, title: string): ConversationPages {
  return {
    ...pages,
    conversations: pages.conversations.map((conversation) =>
      conversation.id === id ? { ...conversation, title } : conversation,
    ),
  }
}
