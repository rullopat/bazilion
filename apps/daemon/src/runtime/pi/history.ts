// A conversation as people read it: every message of its branch, those a compaction summarized
// included, with where each compaction happened. The model's view (Pi's buildSessionContext)
// keeps only the latest summary and what follows it; the session file keeps everything.

import type { CompactionMark, ContextUse, EarlierPart } from '@bazilion/api-types'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import {
  calculateContextTokens,
  type FileEntry,
  type SessionEntry,
} from '@earendil-works/pi-coding-agent'
import { isShownMessage, writtenTime } from './events.ts'
import { withImageRefs } from './session-file.ts'

export interface ConversationHistory {
  /** The branch's messages, oldest first; Pi's system-prompt entries are not among them. */
  messages: AgentMessage[]
  compactions: CompactionMark[]
}

/** The entries from the first to the leaf (the last entry), the path Pi builds a context from. */
export function branchOf(entries: readonly FileEntry[]): SessionEntry[] {
  const all = entries.filter((entry): entry is SessionEntry => entry.type !== 'session')
  const byId = new Map(all.map((entry) => [entry.id, entry]))
  const path: SessionEntry[] = []
  const seen = new Set<string>()
  for (let entry = all.at(-1); entry && !seen.has(entry.id); ) {
    seen.add(entry.id)
    path.push(entry)
    entry = entry.parentId ? byId.get(entry.parentId) : undefined
  }
  return path.reverse()
}

/**
 * The branch's messages and compactions. Messages are the ones the truncate route counts (every
 * message entry but the system prompt's), so a position here is a position there.
 */
export function conversationHistory(branch: readonly SessionEntry[]): ConversationHistory {
  const messages: AgentMessage[] = []
  const position = new Map<string, number>()
  const compactions: CompactionMark[] = []
  for (const read of branch) {
    // What a conversation shows carries no picture's bytes: each says where it is.
    const entry = withImageRefs(read)
    position.set(entry.id, messages.length)
    if (entry.type === 'message' && entry.message.role !== 'system') {
      const message = entry.message
      // Session files are read without validation; a message without content still counts.
      messages.push(
        'content' in message && message.content == null ? { ...message, content: [] } : message,
      )
    } else if (entry.type === 'compaction') {
      compactions.push({
        // The part kept verbatim starts at firstKeptEntryId; the summary stands for what precedes.
        index: position.get(entry.firstKeptEntryId) ?? messages.length,
        summary: entry.summary,
        tokensBefore: entry.tokensBefore,
        at: Date.parse(entry.timestamp) || 0,
      })
    }
  }
  return { messages, compactions }
}

/**
 * The parts of a conversation of `count` messages that its compactions summarized, oldest first:
 * the messages before the first compaction kept the conversation from, then those from one
 * compaction to the next. What follows the last part is what the latest compaction kept, which
 * the model still reads as it was written. `at` says when the message at a position was written.
 */
export function earlierParts(
  count: number,
  compactions: readonly CompactionMark[],
  at: (position: number) => number | undefined,
): EarlierPart[] {
  const ends = [...new Set(compactions.map((mark) => Math.min(mark.index, count)))]
    .filter((end) => end > 0)
    .sort((a, b) => a - b)
  const parts: EarlierPart[] = []
  let from = 0
  for (const to of ends) {
    const firstAt = at(from)
    const lastAt = at(to - 1)
    parts.push({
      from,
      to,
      ...(firstAt === undefined ? {} : { firstAt }),
      ...(lastAt === undefined ? {} : { lastAt }),
    })
    from = to
  }
  return parts
}

/**
 * The earlier parts a reader is not given at first: all of them, or all but the last. A
 * compaction can keep a turn from its middle on, and the message that asked for that turn is
 * then in the part before: that part is given too, so that the reader's last message, the one
 * they can edit, is among what they are given. One part and no more: a turn compacted several
 * times while it ran is as long as the conversation, and is not given whole each time it is
 * opened. `lastOwn` is that message's position, -1 when the conversation holds none.
 */
export function partsNotGiven(parts: EarlierPart[], lastOwn: number): EarlierPart[] {
  const before = parts.at(-1)
  return before && lastOwn >= before.from && lastOwn < before.to ? parts.slice(0, -1) : parts
}

/**
 * A conversation from its latest compaction on (or from the one before, `partsNotGiven`), with
 * where its earlier parts are: what a reader is given first. Whole, with no earlier part, when
 * it was never compacted, and when it holds a message the history does not show: positions then
 * are not the reader's.
 */
export function latestPart(history: ConversationHistory): {
  messages: AgentMessage[]
  earlier: EarlierPart[]
} {
  const { messages, compactions } = history
  if (!messages.every(isShownMessage)) return { messages, earlier: [] }
  const earlier = partsNotGiven(
    earlierParts(messages.length, compactions, (position) => {
      const message = messages[position]
      return message && writtenTime(message)
    }),
    messages.findLastIndex((message) => message.role === 'user'),
  )
  return { messages: messages.slice(earlier.at(-1)?.to ?? 0), earlier }
}

/**
 * How full the window is: what the model reported reading for its last reply after the latest
 * compaction (null when it has not replied since), and the window it was given.
 */
export function contextUse(branch: readonly SessionEntry[], window: number | null): ContextUse {
  const latestCompaction = branch.findLastIndex((entry) => entry.type === 'compaction')
  for (let i = branch.length - 1; i > latestCompaction; i--) {
    const entry = branch[i]
    if (entry?.type !== 'message' || entry.message.role !== 'assistant') continue
    if (entry.message.stopReason === 'aborted' || entry.message.stopReason === 'error') continue
    const tokens = calculateContextTokens(entry.message.usage)
    if (tokens > 0) return { tokens, window }
  }
  return { tokens: null, window }
}
