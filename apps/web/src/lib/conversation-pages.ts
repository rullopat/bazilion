// The conversation menu lists an Agent's newest conversations, a page more each time Show older
// is chosen. Whenever the list is read (the menu opens, a turn ends, Show older), the newest ones,
// as many as are shown, are read again whole: a conversation started meanwhile then only pushes
// the oldest one shown under Show older, and none falls between two pages read at other times.

import { CONVERSATION_LIST_LIMIT, type ConversationListResponse } from '@bazilion/api-types'

/** How many conversations the menu shows first, and adds with each Show older. */
export const CONVERSATION_PAGE = 20

/** The most the route lists in one answer. */
export const LIST_LIMIT = CONVERSATION_LIST_LIMIT

export type ConversationList = Pick<
  ConversationListResponse,
  'conversations' | 'usage' | 'total' | 'selectedId'
>

/**
 * The newest `count` conversations, newest first, each once: read from the start in answers of
 * `LIST_LIMIT` at most. A conversation started between two answers moves one row into the next
 * answer, where it is already listed; it is not listed twice, and nothing is left out.
 */
export async function readNewest(
  count: number,
  read: (limit: number, offset: number) => Promise<ConversationList>,
): Promise<ConversationList> {
  const first = await read(Math.min(count, LIST_LIMIT), 0)
  const list: ConversationList = {
    conversations: [...first.conversations],
    usage: { ...first.usage },
    total: first.total,
    selectedId: first.selectedId,
  }
  const seen = new Set(list.conversations.map((conversation) => conversation.id))
  for (
    let offset = LIST_LIMIT;
    offset < count && list.conversations.length < list.total;
    offset += LIST_LIMIT
  ) {
    const page = await read(Math.min(count - offset, LIST_LIMIT), offset)
    for (const conversation of page.conversations) {
      if (seen.has(conversation.id)) continue
      seen.add(conversation.id)
      list.conversations.push(conversation)
    }
    Object.assign(list.usage, page.usage)
    list.total = page.total
    if (page.conversations.length === 0) break
  }
  return list
}
