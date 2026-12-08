// The fallback model in a session (BAZ-128). Once it takes a turn over, each reply it writes is
// marked in the session JSONL, so the conversation shows which failed reply it took over and which
// replies it wrote; the model is told what happened in a message of Bazilion's that nobody is
// shown.

import type { ReplyFailure, ReplyModel } from '@bazilion/api-types'
import { replyFailureLine } from '@bazilion/api-types'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { type AssistantMessage, isContextOverflow } from '@earendil-works/pi-ai'
import type { AgentSession, ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { providerNameFromPi } from '../../core/providers.ts'

/** The mark of a reply the fallback model wrote, kept on the message. */
const BY_FALLBACK = 'bazilionFallback'

/** The type of the message that tells the fallback model it takes the turn over. */
export const TAKE_OVER_MESSAGE = 'bazilion-fallback'

/** Marks each reply written once `on` says the fallback has taken the turn over. */
export function markFallbackReplies(on: () => boolean): ExtensionFactory {
  return (pi) => {
    pi.on('message_end', (event) => {
      if (!on() || event.message.role !== 'assistant') return undefined
      return { message: { ...event.message, [BY_FALLBACK]: true } as AgentMessage }
    })
  }
}

/** Whether the fallback model wrote this reply. */
export function byFallback(message: AgentMessage): boolean {
  return (message as { [BY_FALLBACK]?: unknown })[BY_FALLBACK] === true
}

/** The model that wrote a reply, as the conversation names it. */
export function replyModel(message: AssistantMessage): ReplyModel {
  return {
    ...(message.provider ? { provider: providerNameFromPi(message.provider) } : {}),
    ...(message.model ? { model: message.model } : {}),
  }
}

/** What the fallback model is told as it takes over: the turn is its own from here. */
export function takeOverNote(failure: ReplyFailure, to: ReplyModel): string {
  const who = [to.provider, to.model ? `(${to.model})` : ''].filter(Boolean).join(' ')
  return [
    `[Bazilion] ${replyFailureLine(failure)}`,
    `You${who ? `, ${who},` : ''} answer in its place: go on with the turn from where it stopped.`,
  ].join('\n')
}

/**
 * Whether the reply was refused because the conversation did not fit the model's window, even
 * after a summary: no fallback steps in for that.
 */
export function tooFull(reply: AssistantMessage | null, session: AgentSession): boolean {
  return reply !== null && isContextOverflow(reply, session.model?.contextWindow)
}
