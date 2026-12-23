import { OUTSIDE_TEAM } from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'
import * as messageRepo from '../repos/messages.ts'
import * as teamPolicyRepo from '../repos/teamPolicies.ts'

export type MessageDecision = { allowed: true } | { allowed: false; reason: string }

/**
 * What Team Policy lets one Agent write to another, whatever the message: any message, only
 * answers (one message for each message the other has sent it since `since`, when that became
 * so), or nothing.
 */
export type MessageReach =
  { may: 'message' } | { may: 'answer'; since: number } | { may: 'nothing'; reason: string }

interface Endpoint {
  id: string
  name: string
  team_id: string
  status: string
}

function endpoint(db: BazilionDb, id: string): Endpoint | null {
  return db.raw
    .query<Endpoint, [string]>('SELECT id, name, team_id, status FROM agents WHERE id = ?')
    .get(id)
}

const nothing = (reason: string): MessageReach => ({ may: 'nothing', reason })

/**
 * Team Policy between two Agents. Inside a Team, an open mode needs no edge and a restricted
 * mode needs one; in either, an edge for answers only leaves its sender answers only: it is what
 * an edge between teammates says in an open Team. Between Teams the sender's Team needs
 * `sender -> outside` and the recipient's Team needs `outside -> recipient`, and an edge for
 * answers only on either side leaves the sender answers only, since the later of the two.
 */
export function messageReach(db: BazilionDb, fromId: string, toId: string): MessageReach {
  const from = endpoint(db, fromId)
  const to = endpoint(db, toId)
  if (!from) return nothing(`unknown sender Agent ${fromId}`)
  if (!to) return nothing(`unknown recipient Agent ${toId}`)
  if (from.id === to.id) return nothing('an Agent cannot message itself')
  if (from.status === 'archived' || to.status === 'archived') {
    return nothing('archived Agents cannot send or receive messages')
  }
  if (from.team_id === to.team_id) {
    const edge = teamPolicyRepo.edge(db, from.team_id, from.id, to.id)
    if (edge && edge.answersOnlySince !== null) {
      return { may: 'answer', since: edge.answersOnlySince }
    }
    if (edge || teamPolicyRepo.mode(db, from.team_id) === 'open') return { may: 'message' }
    return nothing(
      `Team ${from.team_id} is restricted and has no edge from ${from.name} to ${to.name}`,
    )
  }
  const out = teamPolicyRepo.edge(db, from.team_id, from.id, OUTSIDE_TEAM)
  if (!out) return nothing(`Team ${from.team_id} has no edge from ${from.name} to other Teams`)
  const into = teamPolicyRepo.edge(db, to.team_id, OUTSIDE_TEAM, to.id)
  if (!into) return nothing(`Team ${to.team_id} has no edge from other Teams to ${to.name}`)
  const since = [out.answersOnlySince, into.answersOnlySince].filter((at) => at !== null)
  return since.length > 0 ? { may: 'answer', since: Math.max(...since) } : { may: 'message' }
}

/** A message that asked for no reply (`reply: false`), in SQL: it is no message to answer. */
const ASKED_NO_REPLY = `COALESCE(
  CASE WHEN json_valid(asked.payload) THEN json_extract(asked.payload, '$.reply') = 0 END, 0)`

/**
 * Bazilion's word that the turn on a request failed, sent as from its recipient: no answer of
 * the recipient's, which may still come once the request is tried again.
 */
const IS_NOTICE = `COALESCE(
  CASE WHEN json_valid(answer.payload) THEN json_extract(answer.payload, '$.notice') IS NOT NULL END, 0)`

/**
 * Team Policy for one Agent-to-Agent message; `replyTo` is the message it says it answers. Where
 * the sender may only answer, the message is allowed as the first answer to a message its
 * recipient sent it since that became so, and that asked for a reply. Nothing else gives it a
 * say: not a message it has answered, not what was sent before, not an answer it gave another
 * Agent.
 */
export function mayMessage(
  db: BazilionDb,
  fromId: string,
  toId: string,
  replyTo: string | null = null,
): MessageDecision {
  const reach = messageReach(db, fromId, toId)
  if (reach.may === 'nothing') return { allowed: false, reason: reach.reason }
  if (reach.may === 'message') return { allowed: true }
  const from = endpoint(db, fromId)?.name ?? fromId
  const to = endpoint(db, toId)?.name ?? toId
  const rule = `${from} can only answer ${to}`
  const next = `It can write when ${to} next writes to it`
  if (!replyTo) {
    // An answer that names no message is refused with the one it most likely answers, so that an
    // Agent that forgot `reply_to` sends it again and does not give up.
    const waiting = db.raw
      .query<{ id: string }, [string, string, number, string, string]>(
        `SELECT asked.id FROM messages AS asked
          WHERE asked.from_agent_id = ? AND asked.to_agent_id = ? AND asked.created_at >= ?
            AND NOT ${ASKED_NO_REPLY}
            AND NOT EXISTS (SELECT 1 FROM messages AS answer
                             WHERE answer.reply_to = asked.id AND NOT ${IS_NOTICE}
                               AND answer.from_agent_id = ? AND answer.to_agent_id = ?)
          ORDER BY asked.created_at DESC, asked.rowid DESC LIMIT 1`,
      )
      .get(toId, fromId, reach.since, fromId, toId)
    return {
      allowed: false,
      reason: waiting
        ? `${rule}: say which message this answers (reply_to). The latest one from ${to} that waits for an answer is ${waiting.id}`
        : `${rule}, and ${to} has sent it nothing that waits for an answer. ${next}`,
    }
  }
  const asked = db.raw
    .query<
      { from_agent_id: string; to_agent_id: string; created_at: number; payload: string },
      [string]
    >('SELECT from_agent_id, to_agent_id, created_at, payload FROM messages WHERE id = ?')
    .get(replyTo)
  if (asked?.from_agent_id !== toId || asked.to_agent_id !== fromId) {
    return { allowed: false, reason: `${rule}, and ${replyTo} is not a message ${to} sent it` }
  }
  if (asked.created_at < reach.since) {
    return {
      allowed: false,
      reason: `${rule}, and ${to} sent message ${replyTo} before that was so. ${next}`,
    }
  }
  if (!messageRepo.deliveryOf(asked.payload).reply) {
    return {
      allowed: false,
      reason: `${rule}, and ${to} asked for no reply to message ${replyTo}`,
    }
  }
  const answered = db.raw
    .query<{ found: number }, [string, string, string]>(
      `SELECT 1 AS found FROM messages AS answer
        WHERE reply_to = ? AND from_agent_id = ? AND to_agent_id = ? AND NOT ${IS_NOTICE} LIMIT 1`,
    )
    .get(replyTo, fromId, toId)
  if (answered) {
    return {
      allowed: false,
      reason: `${rule}, and has answered message ${replyTo} already. ${next}`,
    }
  }
  return { allowed: true }
}
