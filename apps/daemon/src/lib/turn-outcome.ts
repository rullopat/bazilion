import type { ChatFrame, ProviderMessage } from '@bazilion/api-types'

/**
 * How a turn ended, read from its frames as they pass. The last thing that went wrong is why a
 * turn stopped, not the first; and a turn that ended with a reply that did not fail did not
 * fail, whatever went wrong on the way (a request the provider refused and Pi made again).
 * `failure` is the frame's own text: callers shorten it with `turnFailureReason`.
 */
export function followTurn(): { see(frame: ChatFrame): void; readonly failure: string | null } {
  let failure: string | null = null
  return {
    see(frame) {
      if (frame.kind === 'done' && lastReplyFailed(frame.messages) === false) failure = null
      failure = turnFrameFailure(frame) ?? failure
    },
    get failure() {
      return failure
    },
  }
}

/**
 * Whether the turn's last word failed: its last reply after the last message the Agent was
 * given. Null when it said nothing. An error on the way is not the turn's end: Pi tries a
 * refused request again by itself, and the reply that follows is the turn's.
 */
export function lastReplyFailed(messages: readonly ProviderMessage[]): boolean | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (!message || message.role === 'user') return null
    if (message.role === 'assistant') return message.stopped === 'failed'
  }
  return null
}

/**
 * Return the turn-level failure carried by a frame, if any.
 *
 * Pi reports provider failures as a normal `event:error` followed by `done`,
 * while worker/process failures use `fatal`. Tool errors are deliberately not
 * included: the model can observe and recover from those within a successful
 * turn.
 */
export function turnFrameFailure(frame: ChatFrame): string | null {
  if (frame.kind === 'fatal') return frame.error
  if (frame.kind === 'event' && frame.event.type === 'error') return frame.event.error
  return null
}

/**
 * A turn's failure as the owner reads it later (trigger history, the follow-up queue): the real
 * reason on one line, at most 500 characters. Frames are already redacted for the turn's
 * credentials.
 */
export function turnFailureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (message === 'cancelled') return 'Agent turn cancelled.'
  return message.replace(/\s+/g, ' ').trim().slice(0, 500) || 'Agent turn failed.'
}
