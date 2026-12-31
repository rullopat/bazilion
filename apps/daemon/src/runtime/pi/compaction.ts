// When Pi compacts a conversation: sized to the model's window, for every turn and for what the
// turn may still declare (tool-reach.ts).

import {
  calculateContextTokens,
  DEFAULT_COMPACTION_SETTINGS,
  type SessionEntry,
  shouldCompact,
} from '@earendil-works/pi-coding-agent'

/**
 * Pi's compaction, sized to the model's window. Pi's defaults (compact within 16,384 tokens of the
 * window, keep the last 20,000 verbatim) assume a large one: in a 32,768 window, the kept messages
 * and the instructions alone are past that point, so every turn would compact again and Pi would
 * leave the reply almost no room. A smaller window keeps at most a quarter of it each way.
 */
export function compactionFor(window: number): {
  enabled: true
  reserveTokens: number
  keepRecentTokens: number
} {
  const quarter = Math.floor(window / 4)
  return {
    enabled: true,
    reserveTokens: Math.min(DEFAULT_COMPACTION_SETTINGS.reserveTokens, quarter),
    keepRecentTokens: Math.min(DEFAULT_COMPACTION_SETTINGS.keepRecentTokens, quarter),
  }
}

/**
 * How a conversation's turns filled the window since its latest compaction, read entry by entry:
 * the model says what it read with each reply.
 */
export interface TurnGrowth {
  /** How full the window is after the latest reply; null while none has said. */
  now: number | null
  /** How much the longest turn added to it. */
  longest: number
  /** Where the turn being read started (null until its first reply says), and the one before it ended. */
  start: number | null
  ended: number | null
}

export function noGrowth(): TurnGrowth {
  return { now: null, longest: 0, start: null, ended: null }
}

/** One more entry of the branch. */
export function growthWith(growth: TurnGrowth, entry: SessionEntry): void {
  if (entry.type === 'compaction') {
    Object.assign(growth, noGrowth())
    return
  }
  if (entry.type !== 'message') return
  const message = entry.message
  if (message.role === 'user') {
    // A turn starts from where the one before it ended.
    growth.ended = growth.now
    growth.start = null
    return
  }
  if (message.role !== 'assistant') return
  if (message.stopReason === 'aborted' || message.stopReason === 'error') return
  const tokens = calculateContextTokens(message.usage)
  if (!(tokens > 0)) return
  // The first turn after a compaction starts from what its first request read.
  growth.start ??= growth.ended ?? tokens - message.usage.output
  growth.now = tokens
  growth.longest = Math.max(growth.longest, tokens - growth.start)
}

/** `growthWith` over a whole branch. */
export function turnGrowth(branch: readonly SessionEntry[]): TurnGrowth {
  const growth = noGrowth()
  for (const entry of branch) growthWith(growth, entry)
  return growth
}

/**
 * Whether the conversation's next turn is likely to reach the point where Pi compacts it: a turn
 * as long as the longest one since its latest compaction would. Then its summary is worth making
 * now, between two turns (BAZ-163). Never for a model that reports no token counts.
 */
export function nearsCompaction(growth: TurnGrowth, window: number): boolean {
  if (growth.now === null) return false
  return shouldCompact(growth.now + growth.longest, window, compactionFor(window))
}
