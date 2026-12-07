// `/close` — topic-context command. Closes the current forum topic in
// Telegram while preserving the agent ↔ topic binding so the operator can
// reopen the topic (manually in Telegram, or by recreating via /talk if
// the original topic was also deleted).
//
// Telegram's `closeForumTopic` is idempotent on already-closed topics so
// repeat calls are safe.

import { htmlEscape } from '../html.ts'
import { enqueueOutbound, OutboundDropped } from '../outbound-queue.ts'
import type { CommandHandler } from './types.ts'

export const handle: CommandHandler = async (ctx) => {
  const { topicId } = ctx
  if (!ctx.agent || topicId === undefined) {
    // Defensive — the router should never call /close outside a bound
    // agent topic. If it ever happens (e.g. future routing change), reply
    // gracefully instead of crashing.
    return {
      text: '/close is a topic-context command — run it inside an agent topic.',
      parseMode: 'HTML',
    }
  }
  try {
    // In the group's outbound queue, as every call that changes the group.
    await enqueueOutbound(ctx.chatId, () => ctx.api.closeForumTopic(ctx.chatId, topicId))
  } catch (e) {
    // The bot stopped while it waited: there is nothing to answer, and nobody to answer to.
    if (e instanceof OutboundDropped) throw e
    return {
      text: `Couldn't close the topic: ${htmlEscape(e instanceof Error ? e.message : String(e))}`,
      parseMode: 'HTML',
    }
  }
  return {
    text:
      `Topic closed. Agent <code>${htmlEscape(ctx.agent.name)}</code> stays bound — ` +
      'reopen this topic in Telegram, or run /talk to recreate it from the service chat.',
    parseMode: 'HTML',
  }
}
