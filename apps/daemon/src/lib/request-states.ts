// Where requests between Agents are (BAZ-151). A turn takes the messages it is given (an inbox
// wake's, mail sent not to wake, what `read_inbox` reads, the answers `wait_for_reply` hands
// over), and its end settles them: ended, failed, stopped, or waiting again when it never got to
// them. A failed turn tells the sender of each request it took, in the conversation it asked
// from, as an answer would. A sender withdraws its message, and waits for the next change of
// what it sent.

import type { Message, MessageState } from '@bazilion/api-types'
import { DomainError } from '../core/errors.ts'
import { agentRepo, type BazilionDb, messageRepo } from '../core/index.ts'
import { forgetTurnFailure } from '../core/turn-failures.ts'
import type { RecipientNow } from '../runtime/worker/ipc-protocol.ts'
import { isActiveAgent } from './agent-cancel.ts'
import { isStoppedExchange } from './agent-loop-guard.ts'
import { signalLiveChange } from './live-signal.ts'

/** The inbox wakes running now, by turn: a withdrawal stops the one its message started. */
const wokenTurns = new Map<string, AbortController>()

/** The wakes stopped because the sender withdrew what they were started for. */
const withdrawnFrom = new Set<string>()

export function noteWokenTurn(turnId: string, controller: AbortController): void {
  wokenTurns.set(turnId, controller)
}

export function forgetWokenTurn(turnId: string): void {
  wokenTurns.delete(turnId)
}

/**
 * How a turn ended, for the messages it took: it ran to its end, it failed, someone stopped it,
 * or it was cut short without anyone's doing (the daemon stopping, or it never ran).
 */
export type TurnEnd =
  { kind: 'done' } | { kind: 'failed'; reason: string } | { kind: 'stopped' } | { kind: 'cut' }

/** Whether a message asks its recipient for an answer: not an answer itself, not a notice. */
function asksForAnswer(message: Message): boolean {
  return (
    message.replyTo === null &&
    message.notice === null &&
    messageRepo.deliveryOf(message.payload).reply
  )
}

/** Settle the messages the turn took, as its end leaves them. */
export function endTurnMessages(db: BazilionDb, turnId: string, end: TurnEnd): void {
  const withdrawn = withdrawnFrom.delete(turnId)
  const taken = messageRepo.takenBy(db, turnId)
  if (taken.length === 0) return
  const ids = taken.map((message) => message.id)
  if (end.kind === 'done') {
    messageRepo.settle(db, ids, 'ended')
    return
  }
  // A withdrawal stopped it: the rest of what it took is delivered again.
  if (end.kind === 'cut' || (end.kind === 'stopped' && withdrawn)) {
    messageRepo.release(db, ids)
    return
  }
  if (end.kind === 'stopped') {
    messageRepo.settle(db, ids, 'stopped')
    return
  }
  // Mail sent not to wake came with a turn that was about something else: the next one has it.
  const quiet = taken.filter((message) => !messageRepo.deliveryOf(message.payload).wake)
  messageRepo.release(
    db,
    quiet.map((message) => message.id),
  )
  const failed = taken.filter((message) => !quiet.includes(message))
  db.raw.transaction(() => {
    messageRepo.settle(
      db,
      failed.map((message) => message.id),
      'failed',
      end.reason,
    )
    for (const request of failed.filter(asksForAnswer)) tellSenderItFailed(db, request, end.reason)
  })()
}

/**
 * Bazilion's word to a request's sender that its recipient's turn on it failed: a message from
 * the recipient answering the request, marked as a notice, so it wakes the sender where it asked.
 */
function tellSenderItFailed(db: BazilionDb, request: Message, reason: string): void {
  if (!agentRepo.get(db, request.fromAgentId)) return
  const name = agentRepo.get(db, request.toAgentId)?.name ?? request.toAgentId
  messageRepo.send(db, {
    from: request.toAgentId,
    to: request.fromAgentId,
    payload: JSON.stringify({
      text: `${name}'s turn on your message failed: ${reason}`,
      notice: 'failed',
    }),
    replyTo: request.id,
    causalChainId: request.causalChainId,
    causalHop: request.causalHop + 1,
  })
}

/**
 * The user tries a failed message again: it waits as if it had just come, so its recipient takes
 * it at its next wake, in the conversation it went to the first time, where what that turn did
 * is. Bazilion's word to its sender that it failed goes too while unread: an answer may come yet.
 * Attention no longer lists the failed turn it woke, as a follow-up tried again leaves it.
 */
export function retryMessage(db: BazilionDb, id: string): Message {
  const message = messageRepo.get(db, id)
  if (!message) throw new DomainError(404, `message not found: ${id}`)
  if (message.state !== 'failed')
    throw new DomainError(
      409,
      `message ${id} is ${STATE_WORDS[message.state]}: only a failed one is tried again`,
    )
  if (isStoppedExchange(db, message.causalChainId))
    throw new DomainError(
      409,
      `message ${id} is in an exchange you stopped, so it is not tried again`,
    )
  db.raw.transaction(() => {
    if (!messageRepo.retry(db, id)) return
    for (const notice of messageRepo.answersTo(db, message.fromAgentId, [id]))
      if (notice.notice !== null && notice.state === 'waiting') messageRepo.withdraw(db, notice.id)
  })()
  // The id of the wake it started, which Attention keeps a failure of (scheduler.ts).
  if (forgetTurnFailure(`inbox:${id}`)) signalLiveChange()
  return messageRepo.get(db, id) ?? message
}

/** What the recipient of a message is doing, as its sender is told. */
export function recipientNow(db: BazilionDb, agentId: string): RecipientNow {
  const agent = agentRepo.get(db, agentId)
  if (!agent) return 'gone'
  if (agent.status === 'archived') return 'archived'
  return isActiveAgent(agentId) ? 'busy' : 'free'
}

/** A message the Agent sent, or its refusal in the tool's words. */
function sentBy(db: BazilionDb, agentId: string, id: string, tool: string): Message {
  const message = messageRepo.get(db, id)
  if (!message || message.fromAgentId !== agentId || message.notice !== null)
    throw new Error(`${tool}: you sent no message ${id}`)
  return message
}

/** Withdraw a message the Agent sent; what became of it, in words for the Agent. */
export function withdrawMessage(db: BazilionDb, agentId: string, id: string): string {
  const message = sentBy(db, agentId, id, 'withdraw_message')
  const name = agentRepo.get(db, message.toAgentId)?.name ?? message.toAgentId
  const turn = message.state === 'working' ? messageRepo.takerOf(db, id) : null
  if (!messageRepo.withdraw(db, id))
    return `message ${id} is ${STATE_WORDS[message.state]} already: there is nothing to withdraw`
  if (message.state === 'waiting') return `withdrew message ${id}: ${name} never gets it`
  const woken = turn ? wokenTurns.get(turn) : undefined
  if (turn && woken) {
    withdrawnFrom.add(turn)
    woken.abort()
    return `withdrew message ${id}: ${name}'s turn on it is stopped`
  }
  return `withdrew message ${id}: ${name} already has it in a turn that was not started for it, which goes on`
}

const STATE_WORDS: Record<MessageState, string> = {
  waiting: 'waiting',
  working: 'being worked on',
  answered: 'answered',
  ended: 'ended without an answer',
  failed: 'failed',
  withdrawn: 'withdrawn',
  stopped: 'stopped by the user',
}

/** Where one message the Agent sent is, with what came back for it. */
interface Snapshot {
  message: Message
  /** Answers and notices for it that wait to be read. */
  fresh: Message[]
  recipient: RecipientNow
  recipientName: string
}

function snapshot(db: BazilionDb, agentId: string, ids: readonly string[]): Snapshot[] {
  return ids.map((id) => {
    const message = sentBy(db, agentId, id, 'wait_for_reply')
    return {
      message,
      fresh: messageRepo
        .answersTo(db, agentId, [id])
        .filter((answer) => answer.state === 'waiting'),
      recipient: recipientNow(db, message.toAgentId),
      recipientName: agentRepo.get(db, message.toAgentId)?.name ?? message.toAgentId,
    }
  })
}

/** Whether nothing will change for this message by itself: there is no point in waiting. */
function settled(entry: Snapshot): boolean {
  if (entry.fresh.length > 0) return true
  if (entry.message.state !== 'waiting' && entry.message.state !== 'working') return true
  return entry.recipient === 'archived' || entry.recipient === 'gone'
}

/**
 * Wait until something changes for the messages the Agent sent: one is taken, answered, ended,
 * failed, withdrawn or stopped. At once when one has already, or cannot by itself (its recipient
 * archived). The answers it hands over are taken by `turnId`, so they wake no one later. Ends
 * with `signal` (the turn's), or after `timeoutMs` when the Agent gave one.
 */
export async function waitForChange(
  db: BazilionDb,
  agentId: string,
  ids: readonly string[],
  options: {
    turnId?: string
    signal?: AbortSignal
    timeoutMs?: number
    /** Where the files an answer brought are, as the Agent's file tools name them. */
    fileLines?: (answer: Message) => string[]
  } = {},
): Promise<string> {
  const before = snapshot(db, agentId, ids)
  if (!before.some(settled)) {
    const states = before.map((entry) => entry.message.state).join()
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        stop()
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', aborted)
      }
      const aborted = () => {
        done()
        reject(new Error('wait_for_reply: stopped with the turn'))
      }
      const stop = messageRepo.onChange(() => {
        const now = snapshot(db, agentId, ids)
        if (now.some(settled) || now.map((entry) => entry.message.state).join() !== states) {
          done()
          resolve()
        }
      })
      const timer =
        options.timeoutMs !== undefined
          ? setTimeout(() => {
              done()
              resolve()
            }, options.timeoutMs)
          : undefined
      if (options.signal?.aborted) return aborted()
      options.signal?.addEventListener('abort', aborted, { once: true })
    })
  }
  const after = snapshot(db, agentId, ids)
  if (options.turnId)
    messageRepo.take(
      db,
      after.flatMap((entry) => entry.fresh.map((answer) => answer.id)),
      options.turnId,
    )
  return after.map((entry) => describe(entry, options.fileLines)).join('\n')
}

/** One message the Agent sent, as `wait_for_reply` tells it. */
function describe(entry: Snapshot, fileLines?: (answer: Message) => string[]): string {
  const { message } = entry
  const name = entry.recipientName
  const answers = entry.fresh.map((answer) =>
    answer.notice === 'failed'
      ? `${message.id} failed: ${messageRepo.messageText(answer.payload)}`
      : [
          `reply from ${name} (${answer.fromAgentId}) [${answer.id}] to ${message.id}: ${messageRepo.messageText(answer.payload)}`,
          ...(fileLines?.(answer) ?? []),
        ].join('\n'),
  )
  if (answers.length > 0) return answers.join('\n')
  switch (message.state) {
    case 'waiting':
      return `${message.id}: waiting; ${
        entry.recipient === 'archived'
          ? `${name} is archived and reads it once unarchived`
          : entry.recipient === 'gone'
            ? `${name} was deleted, so it is never read`
            : entry.recipient === 'busy'
              ? `${name} is busy and reads it when its turn ends`
              : `${name} reads it now`
      }`
    case 'working':
      return `${message.id}: ${name} is working on it`
    case 'answered':
      return `${message.id}: answered; you have read the answer already`
    case 'ended':
      return `${message.id}: ${name}'s turn on it ended without an answer; one it sends later wakes you`
    case 'failed':
      return `${message.id} failed: ${message.stateReason ?? 'no reason given'}`
    case 'withdrawn':
      return `${message.id}: you withdrew it`
    case 'stopped':
      return `${message.id}: stopped by the user`
  }
}
