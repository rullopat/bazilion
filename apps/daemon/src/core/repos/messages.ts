import { randomUUID } from 'node:crypto'
import type { Message, MessageFile, MessageState } from '@bazilion/api-types'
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
  state: MessageState
  state_reason: string | null
  state_at: number | null
  taken_by: string | null
}

/** The files a payload names, as `send_message` sent them. */
export function filesOf(payload: string): MessageFile[] {
  try {
    const parsed = JSON.parse(payload) as { files?: unknown } | null
    if (parsed && Array.isArray(parsed.files))
      return parsed.files.flatMap((file: unknown) => {
        const { name, size } = (file ?? {}) as { name?: unknown; size?: unknown }
        return typeof name === 'string' && typeof size === 'number' ? [{ name, size }] : []
      })
  } catch {
    // Plain text: no files.
  }
  return []
}

/** Whether the payload is Bazilion's notice that a request failed, not an Agent's words. */
function noticeOf(payload: string): 'failed' | null {
  try {
    const parsed = JSON.parse(payload) as { notice?: unknown } | null
    if (parsed && parsed.notice === 'failed') return 'failed'
  } catch {
    // Plain text: an Agent's.
  }
  return null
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
    state: r.state,
    stateReason: r.state_reason,
    stateAt: r.state_at,
    files: filesOf(r.payload),
    notice: noticeOf(r.payload),
  }
}

// What changes a message's state says so here, once its transaction is over: `wait_for_reply`
// waits for it (lib/request-states.ts).
const listeners = new Set<(ids: readonly string[]) => void>()

/** Hear of each change to messages' states, and of each new message. */
export function onChange(listener: (ids: readonly string[]) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function changed(ids: readonly string[]): void {
  if (ids.length === 0 || listeners.size === 0) return
  // After the statement's transaction, whichever it is: a listener reads what was kept.
  queueMicrotask(() => {
    for (const listener of listeners) listener(ids)
  })
}

export function send(
  db: BazilionDb,
  input: {
    /** Its id, when its files were put in place for it before it was sent. */
    id?: string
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
  const id = input.id ?? randomUUID()
  const now = Date.now()
  const causalChainId = input.causalChainId ?? id
  const causalHop = input.causalHop ?? 0
  db.raw.run(
    `INSERT INTO messages
       (id, from_agent_id, to_agent_id, reply_to, causal_chain_id, causal_hop, payload, created_at,
        read_at, conversation_id, state, state_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'waiting', ?)`,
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
      now,
    ],
  )
  const changes = [id]
  // An answer to its sender, not Bazilion's notice of a failure nor a message passed on to a
  // third Agent: the message it answers is answered.
  if (input.replyTo && noticeOf(input.payload) === null) {
    const answered = db.raw.run(
      `UPDATE messages SET state = 'answered', state_reason = NULL, state_at = ?,
         read_at = coalesce(read_at, ?)
       WHERE id = ? AND from_agent_id = ? AND to_agent_id = ?
         AND state IN ('waiting','working','ended','failed')`,
      [now, now, input.replyTo, input.to, input.from],
    )
    if (answered.changes > 0) changes.push(input.replyTo)
  }
  changed(changes)
  const sent = get(db, id)
  if (!sent) throw new Error('message not stored')
  return sent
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

/** The exchanges with a message waiting to be read or being worked on. */
export function exchangesWithUnread(db: BazilionDb): string[] {
  return db.raw
    .query<{ causal_chain_id: string }, []>(
      "SELECT DISTINCT causal_chain_id FROM messages WHERE state IN ('waiting','working')",
    )
    .all()
    .map((row) => row.causal_chain_id)
}

/**
 * The owner stopped an exchange: its messages waiting or being worked on are stopped, so they
 * wake no one. How many were still waiting to be read.
 */
export function markExchangeRead(db: BazilionDb, chainId: string): number {
  const now = Date.now()
  return db.raw.transaction(() => {
    const open = db.raw
      .query<{ id: string; state: MessageState }, [string]>(
        `SELECT id, state FROM messages
         WHERE causal_chain_id = ? AND state IN ('waiting','working')`,
      )
      .all(chainId)
    db.raw.run(
      `UPDATE messages SET state = 'stopped', state_reason = NULL, state_at = ?,
         read_at = coalesce(read_at, ?)
       WHERE causal_chain_id = ? AND state IN ('waiting','working')`,
      [now, now, chainId],
    )
    changed(open.map((row) => row.id))
    return open.filter((row) => row.state === 'waiting').length
  })()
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

/** The owner marked it read: it waits no longer, and no turn takes it. */
export function markRead(db: BazilionDb, id: string): void {
  const now = Date.now()
  const result = db.raw.run(
    `UPDATE messages SET read_at = ?, state = 'ended', state_at = ?
     WHERE id = ? AND state = 'waiting'`,
    [now, now, id],
  )
  if (result.changes > 0) changed([id])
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

/**
 * The turn `turnId` takes these messages, those still waiting: they are read and being worked on.
 * The ids it took.
 */
export function take(db: BazilionDb, ids: readonly string[], turnId: string): string[] {
  const now = Date.now()
  const taken = db.raw.transaction(() =>
    ids.filter(
      (id) =>
        db.raw.run(
          `UPDATE messages SET read_at = ?, state = 'working', state_reason = NULL, state_at = ?,
             taken_by = ?
           WHERE id = ? AND state = 'waiting'`,
          [now, now, turnId, id],
        ).changes > 0,
    ),
  )()
  changed(taken)
  return taken
}

/** The messages the turn took that it is still working on. */
export function takenBy(db: BazilionDb, turnId: string): Message[] {
  return db.raw
    .query<RawMessage, [string]>(
      `SELECT * FROM messages WHERE taken_by = ? AND state = 'working'
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(turnId)
    .map(toMessage)
}

/** The turn working on a message, while one is. */
export function takerOf(db: BazilionDb, id: string): string | null {
  return (
    db.raw
      .query<{ taken_by: string | null }, [string]>(
        "SELECT taken_by FROM messages WHERE id = ? AND state = 'working'",
      )
      .get(id)?.taken_by ?? null
  )
}

/** Messages being worked on take the state their turn's end gives them. */
export function settle(
  db: BazilionDb,
  ids: readonly string[],
  state: Extract<MessageState, 'ended' | 'failed' | 'stopped'>,
  reason: string | null = null,
): void {
  const now = Date.now()
  const settled = db.raw.transaction(() =>
    ids.filter(
      (id) =>
        db.raw.run(
          `UPDATE messages SET state = ?, state_reason = ?, state_at = ?
           WHERE id = ? AND state = 'working'`,
          [state, reason, now, id],
        ).changes > 0,
    ),
  )()
  changed(settled)
}

/**
 * Put messages being worked on back to wait: the turn that took them did not get to them (it never
 * started, or the daemon stopped it). The next one takes them again.
 */
export function release(db: BazilionDb, ids: readonly string[]): void {
  const now = Date.now()
  const released = db.raw.transaction(() =>
    ids.filter(
      (id) =>
        db.raw.run(
          `UPDATE messages SET read_at = NULL, state = 'waiting', state_reason = NULL,
             state_at = ?, taken_by = NULL
           WHERE id = ? AND state = 'working'`,
          [now, id],
        ).changes > 0,
    ),
  )()
  changed(released)
}

/**
 * A failed message waits again, as if it had just come: the user tries it again, and the next
 * turn takes it. Whether it was failed.
 */
export function retry(db: BazilionDb, id: string): boolean {
  const done =
    db.raw.run(
      `UPDATE messages SET read_at = NULL, state = 'waiting', state_reason = NULL,
         state_at = ?, taken_by = NULL
       WHERE id = ? AND state = 'failed'`,
      [Date.now(), id],
    ).changes > 0
  if (done) changed([id])
  return done
}

/**
 * At a start, what a turn of the daemon that ran before was working on waits again: that turn is
 * gone, and the message would be neither delivered nor ended. How many.
 */
export function releaseAllWorking(db: BazilionDb): number {
  return Number(
    db.raw.run(
      `UPDATE messages SET read_at = NULL, state = 'waiting', state_reason = NULL, state_at = ?,
         taken_by = NULL
       WHERE state = 'working'`,
      [Date.now()],
    ).changes,
  )
}

/** Its sender withdrew it: waiting or being worked on, it is withdrawn. Whether it was. */
export function withdraw(db: BazilionDb, id: string): boolean {
  const now = Date.now()
  const done =
    db.raw.run(
      `UPDATE messages SET state = 'withdrawn', state_reason = NULL, state_at = ?,
         read_at = coalesce(read_at, ?)
       WHERE id = ? AND state IN ('waiting','working')`,
      [now, now, id],
    ).changes > 0
  if (done) changed([id])
  return done
}

/** What came back to `agentId` for these messages it sent: answers and notices, oldest first. */
export function answersTo(db: BazilionDb, agentId: string, ids: readonly string[]): Message[] {
  if (ids.length === 0) return []
  return db.raw
    .query<RawMessage, string[]>(
      `SELECT * FROM messages WHERE to_agent_id = ? AND reply_to IN (${ids.map(() => '?').join(',')})
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(agentId, ...ids)
    .map(toMessage)
}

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

/**
 * Return the distinct `to_agent_id`s that currently have at least one unread
 * message.
 * Used by the scheduler's message-wake loop so a tick can fan-out auto-
 * delivery turns without walking every agent in the DB. Archived recipients
 * are skipped: their unread mail waits until they are unarchived.
 */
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
 * The messages waiting for `agentId` that wake it, oldest first, each with the conversation it is
 * handled in (null for the selected one). A reply's is the one the Agent sent the question from,
 * while it is still the Agent's; any other's is the conversation of its exchange on the Agent, and
 * `opens` says none is open yet. Mail sent not to wake it is left to its next turn.
 */
function waitingWithConversation(
  db: BazilionDb,
  agentId: string,
): Array<RawMessage & { handled_in: string | null; opens: number }> {
  return db.raw
    .query<RawMessage & { handled_in: string | null; opens: number }, [string]>(
      `SELECT m.*,
         CASE WHEN target.id = selected.conversation_id THEN NULL ELSE target.id END AS handled_in,
         CASE WHEN asked.id IS NULL AND target.id IS NULL THEN 1 ELSE 0 END AS opens
       FROM messages m
       LEFT JOIN messages asked ON asked.id = m.reply_to AND asked.from_agent_id = m.to_agent_id
       LEFT JOIN agent_conversations target ON target.agent_id = m.to_agent_id AND (
         (asked.id IS NOT NULL AND target.id = asked.conversation_id)
         OR (asked.id IS NULL AND target.exchange_id = m.causal_chain_id))
       LEFT JOIN agent_conversation_selection selected ON selected.agent_id = m.to_agent_id
       WHERE m.to_agent_id = ? AND m.state = 'waiting' AND NOT ${QUIET}
       ORDER BY m.created_at ASC, m.rowid ASC`,
    )
    .all(agentId)
}

/**
 * Where the Agent's oldest waiting message that wakes it is handled: a conversation (null for the
 * selected one) with that message, or the message whose exchange needs a conversation of its own
 * first. Undefined when no waiting message wakes it.
 */
export function nextInboxConversation(
  db: BazilionDb,
  agentId: string,
): { conversationId: string | null; first: Message } | { opens: Message } | undefined {
  const oldest = waitingWithConversation(db, agentId)[0]
  if (!oldest) return undefined
  const { handled_in, opens, ...row } = oldest
  return opens ? { opens: toMessage(row) } : { conversationId: handled_in, first: toMessage(row) }
}

/**
 * Take the waiting messages to `agentId` that wake it and are handled in `conversationId` (null:
 * the selected one), oldest first, for the inbox wake `turnId`. In one transaction, so two
 * consumers never take the same message; the others wait for a wake of their own.
 */
export function drainUnreadForAgent(
  db: BazilionDb,
  agentId: string,
  conversationId: string | null,
  turnId: string,
): Message[] {
  return db.raw.transaction(() => {
    const ids = waitingWithConversation(db, agentId)
      .filter((row) => !row.opens && row.handled_in === conversationId)
      .map((row) => row.id)
    const taken = new Set(take(db, ids, turnId))
    return ids.flatMap((id) => {
      const message = taken.has(id) ? get(db, id) : null
      return message ? [message] : []
    })
  })()
}
