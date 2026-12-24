// When Pi compacts a conversation: sized to the model's window, for every turn and for what the
// turn may still declare (tool-reach.ts).

import { DEFAULT_COMPACTION_SETTINGS } from '@earendil-works/pi-coding-agent'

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
