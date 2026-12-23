import { randomUUID } from 'node:crypto'
import type { Message, MessageFile } from '@bazilion/api-types'
import { DomainError } from '../core/errors.ts'
import { agentRepo, type BazilionDb, mayMessage, messageRepo } from '../core/index.ts'
import { ExchangeStoppedError, guardExchange, resolveMessageCausality } from './agent-loop-guard.ts'
import { type MessageFileCopy, placeMessageFiles, removeMessageFiles } from './message-files.ts'

/** A message Team Policy does not allow; the reason goes back to the tool or HTTP caller. */
export class CommunicationDeniedError extends DomainError {
  constructor(reason: string) {
    super(403, `Team Policy denied this message: ${reason}`, 'communication_denied')
  }
}

export interface SendAgentMessageInput {
  from: string
  to: string
  payload: string
  replyTo?: string | null
  causalParentMessageId?: string | null
  /** The conversation of the sender's turn, where a reply to the message is handled. */
  conversationId?: string | null
  /** Files it brings: the copies the sender's worker made, moved among the recipient's uploads. */
  files?: { copies: readonly MessageFileCopy[]; incomingDir: string }
  origin: string
}

/**
 * A `reply_to` that names no message, or an answer to a message its sender withdrew. Naming a
 * message to pass on to a third Agent (the one a request came with) is allowed.
 */
function checkAnswered(db: BazilionDb, input: SendAgentMessageInput): void {
  if (!input.replyTo) return
  const asked = messageRepo.get(db, input.replyTo)
  if (!asked || asked.notice !== null)
    throw new DomainError(400, `reply_to: there is no message ${input.replyTo}`)
  if (
    asked.state === 'withdrawn' &&
    asked.fromAgentId === input.to &&
    asked.toAgentId === input.from
  ) {
    const name = agentRepo.get(db, input.to)?.name ?? input.to
    throw new DomainError(409, `reply_to: ${name} withdrew message ${input.replyTo}`)
  }
}

/**
 * The payload as stored: what its sender said, with the files the daemon placed. `files` and
 * `notice` are the daemon's to write, so a sender's own are dropped: a list of files nobody
 * copied, or a message passing as Bazilion's notice that a request failed.
 */
function withFiles(payload: string, files: readonly MessageFile[]): string {
  let said: Record<string, unknown> = { text: payload }
  try {
    const parsed = JSON.parse(payload) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      said = parsed as Record<string, unknown>
  } catch {
    // Plain text becomes the message's text.
  }
  const { files: _files, notice: _notice, ...kept } = said
  if (files.length === 0 && !('files' in said) && !('notice' in said)) return payload
  return JSON.stringify(files.length > 0 ? { ...kept, files } : kept)
}

/**
 * Send one Agent-to-Agent message after its exchange and Team Policy allow it. Policy is asked
 * in the transaction that stores the message: along a connection for answers only, a message is
 * answered once, and two answers at once are one after the other here.
 */
export function sendAgentMessage(db: BazilionDb, input: SendAgentMessageInput): Message {
  checkAnswered(db, input)
  const id = randomUUID()
  const recipientDir = input.files ? agentRepo.get(db, input.to)?.dir : undefined
  let placed = false
  const outcome = db.raw.transaction(
    (): {
      message?: Message
      denied?: string
      refused?: 'repeated_message' | 'stopped'
    } => {
      const causality = resolveMessageCausality(db, input)
      // A refusal for repetition is recorded, so the transaction ends normally.
      const refused = guardExchange(db, {
        from: input.from,
        to: input.to,
        payload: input.payload,
        origin: input.origin,
        causality,
      })
      if (refused) return { refused }
      const decision = mayMessage(db, input.from, input.to, input.replyTo ?? null)
      if (!decision.allowed) return { denied: decision.reason }
      // An answer to a message that asked for none reaches its sender at its next turn: it starts
      // no turn of its own, so a courtesy reply costs the sender nothing.
      const answered = input.replyTo ? messageRepo.get(db, input.replyTo) : null
      const said =
        answered && !messageRepo.deliveryOf(answered.payload).reply
          ? messageRepo.quietPayload(input.payload)
          : input.payload
      // Its files are in place before it is stored; a failure below takes them away again.
      let files: MessageFile[] = []
      if (input.files && recipientDir) {
        placed = true
        files = placeMessageFiles(recipientDir, id, input.files.copies, input.files.incomingDir)
      }
      return {
        message: messageRepo.send(db, {
          id,
          from: input.from,
          to: input.to,
          payload: withFiles(said, files),
          replyTo: input.replyTo ?? null,
          conversationId: input.conversationId ?? null,
          causalChainId: causality.causalChainId,
          causalHop: causality.causalHop,
        }),
      }
    },
  )
  let ran: ReturnType<typeof outcome>
  try {
    ran = outcome()
  } catch (error) {
    if (placed && recipientDir) removeMessageFiles(recipientDir, id)
    throw error
  }
  if (!ran.message && placed && recipientDir) removeMessageFiles(recipientDir, id)
  return delivered(db, input, ran)
}

function delivered(
  db: BazilionDb,
  input: SendAgentMessageInput,
  outcome: { message?: Message; denied?: string; refused?: 'repeated_message' | 'stopped' },
): Message {
  if (outcome.refused) {
    throw new ExchangeStoppedError(outcome.refused, agentRepo.get(db, input.to)?.name ?? input.to)
  }
  if (outcome.denied !== undefined) {
    console.warn(
      JSON.stringify({
        event: 'team_policy_denied',
        from: input.from,
        to: input.to,
        origin: input.origin,
        reason: outcome.denied,
      }),
    )
    throw new CommunicationDeniedError(outcome.denied)
  }
  if (!outcome.message) throw new Error('communication transaction produced no result')
  return outcome.message
}
