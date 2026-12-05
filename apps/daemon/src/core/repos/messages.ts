import { randomUUID } from 'node:crypto'
import type { Message } from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'

interface RawMessage {
  id: string
  from_agent_id: string
  to_agent_id: string
  reply_to: string | null
  causal_chain_id: string
  causal_hop: number
  payload: string
  created_at: number
  read_at: number | null
  conversation_id: string | null
}

function toMessage(r: RawMessage): Message {
  return {
    id: r.id,
    fromAgentId: r.from_agent_id,
    toAgentId: r.to_agent_id,
    replyTo: r.reply_to,
    causalChainId: r.causal_chain_id,
    causalHop: r.causal_hop,
    payload: r.payload,
    createdAt: r.created_at,
    readAt: r.read_at,
  }
}

export function send(
  db: BazilionDb,
  input: {
    from: string
    to: string
    payload: string
    replyTo?: string | null
    causalChainId?: string
    causalHop?: number
    /** The conversation of the sender's turn: a reply to this message is handled there. */
    conversationId?: string | null
  },
): Message {
  const id = randomUUID()
  const now = Date.now()
  const causalChainId = input.causalChainId ?? id
  const causalHop = input.causalHop ?? 0
  db.raw.run(
    `INSERT INTO messages
       (id, from_agent_id, to_agent_id, reply_to, causal_chain_id, causal_hop, payload, created_at,
        read_at, conversation_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    [
      id,
      input.from,
      input.to,
      input.replyTo ?? null,
      causalChainId,
      causalHop,
      input.payload,
      now,
      input.conversationId ?? null,
    ],
  )
  return {
    id,
    fromAgentId: input.from,
    toAgentId: input.to,
    replyTo: input.replyTo ?? null,
    causalChainId,
    causalHop,
    payload: input.payload,
    createdAt: now,
    readAt: null,
  }
}

/** A message's text: the `text` of its JSON payload, or the payload itself. */
export function messageText(payload: string): string {
  try {
    const parsed = JSON.parse(payload) as { text?: unknown } | null
    if (parsed && typeof parsed.text === 'string') return parsed.text
  } catch {
    // Not JSON: the payload is the text.
  }
  return payload
}

/** An exchange's messages in the order they were sent. */
export function listExchange(db: BazilionDb, chainId: string): Message[] {
  return db.raw
    .query<RawMessage, [string]>(
      'SELECT * FROM messages WHERE causal_chain_id = ? ORDER BY causal_hop ASC, created_at ASC, rowid ASC',
    )
    .all(chainId)
    .map(toMessage)
}

/** The exchanges with a message no Agent has read yet: each will wake its recipient. */
export function exchangesWithUnread(db: BazilionDb): string[] {
  return db.raw
    .query<{ causal_chain_id: string }, []>(
      'SELECT DISTINCT causal_chain_id FROM messages WHERE read_at IS NULL',
    )
    .all()
    .map((row) => row.causal_chain_id)
}

/** Mark an exchange's unread messages read, so they wake no one; how many there were. */
export function markExchangeRead(db: BazilionDb, chainId: string): number {
  return Number(
    db.raw.run('UPDATE messages SET read_at = ? WHERE causal_chain_id = ? AND read_at IS NULL', [
      Date.now(),
      chainId,
    ]).changes,
  )
}

export function get(db: BazilionDb, id: string): Message | null {
  const row = db.raw.query<RawMessage, [string]>('SELECT * FROM messages WHERE id = ?').get(id)
  return row ? toMessage(row) : null
}

export function listInbox(
  db: BazilionDb,
  agentId: string,
  opts?: { unreadOnly?: boolean },
): Message[] {
  const sql = opts?.unreadOnly
    ? 'SELECT * FROM messages WHERE to_agent_id = ? AND read_at IS NULL ORDER BY created_at ASC, rowid ASC'
    : 'SELECT * FROM messages WHERE to_agent_id = ? ORDER BY created_at ASC, rowid ASC'
  return db.raw.query<RawMessage, [string]>(sql).all(agentId).map(toMessage)
}

/** Messages a member of the Team sent or received, newest first; sent in one millisecond, last sent first. */
export function listForTeam(db: BazilionDb, teamId: string, limit: number): Message[] {
  return db.raw
    .query<RawMessage, [string, string, number]>(
      `SELECT m.* FROM messages m
       WHERE m.from_agent_id IN (SELECT id FROM agents WHERE team_id = ?)
          OR m.to_agent_id IN (SELECT id FROM agents WHERE team_id = ?)
       ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`,
    )
    .all(teamId, teamId, limit)
    .map(toMessage)
}

export function markRead(db: BazilionDb, id: string): void {
  db.raw.run('UPDATE messages SET read_at = ? WHERE id = ? AND read_at IS NULL', [Date.now(), id])
}

/** What a message's payload says of how it is delivered: `wake` and `reply`, true unless false. */
export function deliveryOf(payload: string): { wake: boolean; reply: boolean } {
  try {
    const parsed = JSON.parse(payload) as { wake?: unknown; reply?: unknown } | null
    if (parsed && typeof parsed === 'object')
      return { wake: parsed.wake !== false, reply: parsed.reply !== false }
  } catch {
    // Plain text: delivered as any message is.
  }
  return { wake: true, reply: true }
}

/** The same payload, sent so that it starts no turn for its recipient (`wake: false`). */
export function quietPayload(payload: string): string {
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown> | null
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      return JSON.stringify({ ...parsed, wake: false })
  } catch {
    // Plain text becomes the message's text.
  }
  return JSON.stringify({ text: payload, wake: false })
}

/**
 * The unread messages to `agentId` sent not to wake it (`wake: false`), oldest first: what its next
 * turn is given to read.
 */
export function unreadQuiet(db: BazilionDb, agentId: string): Message[] {
  return db.raw
    .query<RawMessage, [string]>(
      `SELECT m.* FROM messages m
       WHERE m.to_agent_id = ? AND m.read_at IS NULL AND ${QUIET}
       ORDER BY m.created_at ASC, m.rowid ASC`,
    )
    .all(agentId)
    .map(toMessage)
}

/** Mark these messages read, those still unread: a turn was given them. */
export function markReadIds(db: BazilionDb, ids: readonly string[]): void {
  const now = Date.now()
  db.raw.transaction(() => {
    for (const id of ids)
      db.raw.run('UPDATE messages SET read_at = ? WHERE id = ? AND read_at IS NULL', [now, id])
  })()
}

/** Put just-claimed messages back in the unread inbox: their wake turn never started (the scheduler retries with backoff). */
export function releaseClaimed(db: BazilionDb, ids: readonly string[]): void {
  db.raw.transaction(() => {
    for (const id of ids) {
      db.raw.run('UPDATE messages SET read_at = NULL WHERE id = ?', [id])
    }
  })()
}

/**
 * Return the distinct `to_agent_id`s that currently have at least one unread
 * message.
 * Used by the scheduler's message-wake loop so a tick can fan-out auto-
 * delivery turns without walking every agent in the DB. Archived recipients
 * are skipped: their unread mail waits until they are unarchived.
 */
/** Whether a message was sent with `wake: false`: it waits to be read, and starts no turn. */
const QUIET = `coalesce(
  CASE WHEN json_valid(m.payload) THEN json_extract(m.payload, '$.wake') = 0 END, 0)`

/** How many messages addressed to the Agent are unread. */
export function unreadCount(db: BazilionDb, agentId: string): number {
  return (
    db.raw
      .query<{ n: number }, [string]>(
        'SELECT COUNT(*) AS n FROM messages WHERE to_agent_id = ? AND read_at IS NULL',
      )
      .get(agentId)?.n ?? 0
  )
}

/**
 * How many unread messages to the Agent were sent with `wake: false`: what its prompt tells it to
 * read when they bear on its work. The others start a turn of their own, in their conversation.
 */
export function unreadQuietCount(db: BazilionDb, agentId: string): number {
  return (
    db.raw
      .query<{ n: number }, [string]>(
        `SELECT COUNT(*) AS n FROM messages m
         WHERE m.to_agent_id = ? AND m.read_at IS NULL AND ${QUIET}`,
      )
      .get(agentId)?.n ?? 0
  )
}

export function listRecipientsWithUnread(db: BazilionDb): string[] {
  const rows = db.raw
    .query<{ to_agent_id: string }, []>(
      // A message sent with wake: false waits for the recipient's next turn instead.
      `SELECT DISTINCT m.to_agent_id FROM messages m
       JOIN agents a ON a.id = m.to_agent_id
       WHERE m.read_at IS NULL AND a.status != 'archived'
         AND NOT ${QUIET}
       ORDER BY m.to_agent_id`,
    )
    .all()
  return rows.map((r) => r.to_agent_id)
}

/**
 * The unread messages to `agentId`, oldest first, each with the conversation it is handled in: a
 * reply's is the one the Agent sent the question from, while that conversation is still the
 * Agent's and not the selected one; null for the rest, which go to the selected conversation.
 */
function unreadWithConversation(
  db: BazilionDb,
  agentId: string,
): Array<RawMessage & { handled_in: string | null; quiet: number }> {
  return db.raw
    .query<RawMessage & { handled_in: string | null; quiet: number }, [string]>(
      `SELECT m.*, ${QUIET} AS quiet,
         CASE WHEN c.id = selected.conversation_id THEN NULL ELSE c.id END AS handled_in
       FROM messages m
       LEFT JOIN messages asked ON asked.id = m.reply_to AND asked.from_agent_id = m.to_agent_id
       LEFT JOIN agent_conversations c
         ON c.agent_id = m.to_agent_id AND c.id = asked.conversation_id
       LEFT JOIN agent_conversation_selection selected ON selected.agent_id = m.to_agent_id
       WHERE m.to_agent_id = ? AND m.read_at IS NULL
       ORDER BY m.created_at ASC, m.rowid ASC`,
    )
    .all(agentId)
}

/**
 * Where the Agent's oldest unread message that wakes it is handled: a conversation id, null for
 * the selected one, undefined when no unread message wakes it.
 */
export function nextInboxConversation(db: BazilionDb, agentId: string): string | null | undefined {
  const oldest = unreadWithConversation(db, agentId).find((row) => !row.quiet)
  return oldest ? oldest.handled_in : undefined
}

/**
 * Atomically fetch and mark read the unread messages to `agentId` that are handled in
 * `conversationId` (null: the selected one), oldest first, for one wake-up prompt. In a
 * transaction, so two consumers never take the same message; the others wait for a wake of
 * their own.
 */
export function drainUnreadForAgent(
  db: BazilionDb,
  agentId: string,
  conversationId: string | null,
): Message[] {
  return db.raw.transaction(() => {
    const rows = unreadWithConversation(db, agentId).filter(
      (row) => row.handled_in === conversationId,
    )
    if (rows.length === 0) return []
    const now = Date.now()
    for (const row of rows) {
      db.raw.run('UPDATE messages SET read_at = ? WHERE id = ? AND read_at IS NULL', [now, row.id])
    }
    return rows.map(({ handled_in: _, quiet: __, ...row }) => toMessage({ ...row, read_at: now }))
  })()
}
