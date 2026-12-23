// Daemon-side `MessagingHost` implementation backed by the local SQLite handle.
//
// Two consumers:
//   1. In-process callers (compact / context / truncate endpoints) that build
//      a Bazilion session for inspection and want messaging tools enumerated
//      with the same shape the chat path sees.
//   2. The IPC handler that services messaging requests issued by worker
//      subprocesses. Workers no longer hold a SQLite handle of their own —
//      they call `process.send({type: 'rpc', ...})` and the parent dispatches
//      through this host.

import { join } from 'node:path'
import { chosenName, type Message } from '@bazilion/api-types'
import { agentRepo, type BazilionDb, loadIdentityFromFile, messageRepo } from '../core/index.ts'
import type { MessagingHost } from '../runtime/index.ts'
import { cardFor, cardText } from './agent-card.ts'
import { sendAgentMessage } from './communication.ts'
import { messageFileLines } from './message-files.ts'
import { noteAskedForOwner } from './owner-work.ts'
import { recipientNow, waitForChange, withdrawMessage } from './request-states.ts'

/**
 * The Agent `ref` names for a message from `from`: an id, else a name of the sender's Team (any
 * case), else a name or id prefix unique across Teams.
 */
export function recipientOf(
  db: BazilionDb,
  from: string,
  ref: string,
  tool = 'send_message',
): string {
  const wanted = ref.trim()
  const exact = db.raw
    .query<{ id: string }, [string]>('SELECT id FROM agents WHERE id = ?')
    .get(wanted)
  if (exact) return exact.id
  const sender = agentRepo.get(db, from)
  if (sender) {
    // Compared in JavaScript: SQLite's lower() leaves letters outside ASCII as they are.
    const key = wanted.toLowerCase()
    const team = agentRepo.list(db).filter((agent) => agent.teamId === sender.teamId)
    const teammates = team.filter((agent) => agent.name.trim().toLowerCase() === key)
    if (teammates.length === 1 && teammates[0]) return teammates[0].id
    if (teammates.length > 1) {
      throw new Error(`${tool}: more than one teammate is named "${wanted}"; use the id`)
    }
    // The name a teammate gave itself ("Juniper" for the Trip Planner) reaches it too.
    const calling = team.filter(
      (agent) =>
        chosenName({
          name: agent.name,
          identity: loadIdentityFromFile(join(agent.dir, 'IDENTITY.md')),
        })?.toLowerCase() === key,
    )
    if (calling.length === 1 && calling[0]) return calling[0].id
  }
  const found = agentRepo.get(db, wanted)
  if (found) return found.id
  throw new Error(
    `${tool}: no Agent "${wanted}". Use an id or an exact name from your teammates list.`,
  )
}

/** What a messaging host needs of the turn it serves. */
export interface MessagingTurn {
  /** The turn's Agent: every call is its own, whatever the worker says. */
  agentId: string
  /** The turn's attempt: the messages it reads are its to work on (lib/request-states.ts). */
  turnId?: string
  causalParentMessageId?: string | null
  /** The turn works for the owner: a reply to what it sends is news for them (owner-work.ts). */
  forOwner?: boolean
  /** The turn's conversation (a helper's: the one it was started from): replies come back there. */
  conversationId?: string
  /** Where the worker's copies of the files it sends are (`Paths.resultsIncomingDir`). */
  incomingDir?: string
  /** The turn runs in Docker: the files messages bring are named as `/inputs` holds them. */
  docker?: boolean
}

export function createDbMessagingHost(db: BazilionDb, turn: MessagingTurn): MessagingHost {
  const self = turn.agentId
  const ownDir = () => agentRepo.get(db, self)?.dir
  const fileLines = (message: Message) => {
    const dir = ownDir()
    return dir ? messageFileLines(dir, message.id, message.files, turn.docker === true) : []
  }
  return {
    sendMessage(input) {
      const to = recipientOf(db, self, input.to)
      if (input.files?.length && !turn.incomingDir)
        throw new Error('send_message: files cannot be sent from this turn')
      const m = sendAgentMessage(db, {
        from: self,
        to,
        payload: input.payload,
        replyTo: input.replyTo,
        ...(input.files?.length && turn.incomingDir
          ? { files: { copies: input.files, incomingDir: turn.incomingDir } }
          : {}),
        causalParentMessageId: turn.causalParentMessageId,
        conversationId: turn.conversationId ?? null,
        origin: 'agent_tool',
      })
      if (turn.forOwner) noteAskedForOwner(m.id)
      return {
        messageId: m.id,
        // Quiet as sent, or made quiet as the answer to a message that asked for none.
        quiet: !messageRepo.deliveryOf(m.payload).wake,
        recipient: recipientNow(db, to),
        recipientName: agentRepo.get(db, to)?.name ?? to,
      }
    },
    agentCard({ agent }) {
      const card = cardFor(db, self, recipientOf(db, self, agent, 'agent_card'))
      return cardText(card, agentRepo.get(db, self)?.teamId === card.teamId)
    },
    readInbox({ includeRead }) {
      const messages = messageRepo.listInbox(db, self, { unreadOnly: !includeRead })
      if (messages.length === 0) return '(no messages)'
      // What it had not read is the turn's to work on now: no wake brings it again.
      const waiting = messages.filter((m) => m.state === 'waiting').map((m) => m.id)
      if (turn.turnId) messageRepo.take(db, waiting, turn.turnId)
      else for (const id of waiting) messageRepo.markRead(db, id)
      return messages
        .map((m) =>
          [
            `from ${m.fromAgentId} [${m.id}]${m.replyTo ? ` (reply to ${m.replyTo})` : ''}: ${messageRepo.messageText(m.payload)}`,
            ...fileLines(m),
          ].join('\n'),
        )
        .join('\n')
    },
    waitForReply({ ids, timeoutMs }, signal) {
      return waitForChange(db, self, ids, {
        ...(turn.turnId ? { turnId: turn.turnId } : {}),
        ...(signal ? { signal } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        fileLines,
      })
    },
    withdrawMessage({ id }) {
      return withdrawMessage(db, self, id)
    },
  }
}
