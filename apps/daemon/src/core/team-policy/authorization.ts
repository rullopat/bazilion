import { OUTSIDE_TEAM } from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'
import * as teamPolicyRepo from '../repos/teamPolicies.ts'

export type MessageDecision = { allowed: true } | { allowed: false; reason: string }

/**
 * What Team Policy lets one Agent write to another, whatever the message: any message, only
 * answers (one message for each message the other sent it), or nothing.
 */
export type MessageReach =
  | { may: 'message' }
  | { may: 'answer' }
  | { may: 'nothing'; reason: string }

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
 * Team Policy between two Agents. Inside a Team, an open mode allows every message and a
 * restricted mode needs an edge. Between Teams the sender's Team needs `sender -> outside` and
 * the recipient's Team needs `outside -> recipient`. An edge that allows answers only, on either
 * side, leaves the sender answers only.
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
    if (teamPolicyRepo.mode(db, from.team_id) === 'open') return { may: 'message' }
    const edge = teamPolicyRepo.edgeReach(db, from.team_id, from.id, to.id)
    if (edge) return { may: edge }
    return nothing(
      `Team ${from.team_id} is restricted and has no edge from ${from.name} to ${to.name}`,
    )
  }
  const out = teamPolicyRepo.edgeReach(db, from.team_id, from.id, OUTSIDE_TEAM)
  if (!out) return nothing(`Team ${from.team_id} has no edge from ${from.name} to other Teams`)
  const into = teamPolicyRepo.edgeReach(db, to.team_id, OUTSIDE_TEAM, to.id)
  if (!into) return nothing(`Team ${to.team_id} has no edge from other Teams to ${to.name}`)
  return { may: out === 'answer' || into === 'answer' ? 'answer' : 'message' }
}

/**
 * Team Policy for one Agent-to-Agent message; `replyTo` is the message it says it answers. Where
 * the sender may only answer, the message is allowed as the first answer to a message its
 * recipient sent it, and to nothing else: a message that was answered gives no further say.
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
  if (!replyTo) {
    const waiting = db.raw
      .query<{ id: string }, [string, string, string]>(
        `SELECT asked.id FROM messages AS asked
          WHERE asked.from_agent_id = ? AND asked.to_agent_id = ?
            AND NOT EXISTS (SELECT 1 FROM messages AS answer
                             WHERE answer.reply_to = asked.id AND answer.from_agent_id = ?)
          ORDER BY asked.created_at DESC, asked.rowid DESC LIMIT 1`,
      )
      .get(toId, fromId, fromId)
    return {
      allowed: false,
      reason: waiting
        ? `${rule}: say which message this answers (reply_to). The latest one from ${to} without an answer is ${waiting.id}`
        : `${rule}, and ${to} has sent it nothing that is not answered yet. It can write when ${to} next writes to it`,
    }
  }
  const asked = db.raw
    .query<{ from_agent_id: string; to_agent_id: string }, [string]>(
      'SELECT from_agent_id, to_agent_id FROM messages WHERE id = ?',
    )
    .get(replyTo)
  if (asked?.from_agent_id !== toId || asked.to_agent_id !== fromId) {
    return {
      allowed: false,
      reason: `${rule}, and ${replyTo} is not a message ${to} sent it`,
    }
  }
  const answered = db.raw
    .query<{ found: number }, [string, string]>(
      'SELECT 1 AS found FROM messages WHERE reply_to = ? AND from_agent_id = ? LIMIT 1',
    )
    .get(replyTo, fromId)
  if (answered) {
    return {
      allowed: false,
      reason: `${rule}, and has answered message ${replyTo} already. It can write again when ${to} next writes to it`,
    }
  }
  return { allowed: true }
}
