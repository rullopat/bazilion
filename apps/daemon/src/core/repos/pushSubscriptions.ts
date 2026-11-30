// The browsers that get notifications while Bazilion is closed (BAZ-116). A subscription is what
// the browser's push service gave it: an address to send to and the keys to encrypt for it. It
// belongs to the browser session that asked for it.

import { randomUUID } from 'node:crypto'
import type { PushDevice } from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'

export interface PushSubscription {
  id: string
  endpoint: string
  /** The browser's public key and its authentication secret, base64url, as it gave them. */
  p256dh: string
  auth: string
  sessionId: string
  label: string
  createdAt: number
  lastSentAt: number | null
  lastError: string | null
}

interface Row {
  id: string
  endpoint: string
  p256dh: string
  auth: string
  session_id: string
  label: string
  created_at: number
  last_sent_at: number | null
  last_error: string | null
}

// As a session is live (repos/webSessions.ts): unexpired, its token neither revoked nor expired.
// A subscription whose session is not gets nothing, though its row may still be there.
const LIVE = `FROM push_subscriptions p
  JOIN web_sessions s ON s.id = p.session_id
  JOIN web_tokens t ON t.id = s.token_id
  WHERE s.expires_at > ? AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > ?)`

function toSubscription(row: Row): PushSubscription {
  return {
    id: row.id,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    sessionId: row.session_id,
    label: row.label,
    createdAt: row.created_at,
    lastSentAt: row.last_sent_at,
    lastError: row.last_error,
  }
}

/** Every subscription of a live session, the oldest first. */
export function live(db: BazilionDb, now = Date.now()): PushSubscription[] {
  return db.raw
    .query<Row, [number, number]>(`SELECT p.* ${LIVE} ORDER BY p.created_at, p.id`)
    .all(now, now)
    .map(toSubscription)
}

export function toDevice(subscription: PushSubscription, currentSessionId?: string): PushDevice {
  return {
    id: subscription.id,
    label: subscription.label,
    createdAt: subscription.createdAt,
    lastSentAt: subscription.lastSentAt,
    lastError: subscription.lastError,
    current: subscription.sessionId === currentSessionId,
  }
}

/**
 * Keep a browser's subscription under the session that sends it. The same address again (the
 * page says it at every load) keeps its row and its history, with the keys and the session of
 * now: a browser that logged in again is the same device.
 */
export function save(
  db: BazilionDb,
  input: { endpoint: string; p256dh: string; auth: string; sessionId: string; label: string },
  now = Date.now(),
): PushSubscription {
  db.raw.run(
    `INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, session_id, label, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
       session_id = excluded.session_id, label = excluded.label`,
    [randomUUID(), input.endpoint, input.p256dh, input.auth, input.sessionId, input.label, now],
  )
  // A browser has one subscription: what the same session held under another address is the one
  // its push service replaced.
  db.raw.run('DELETE FROM push_subscriptions WHERE session_id = ? AND endpoint <> ?', [
    input.sessionId,
    input.endpoint,
  ])
  const row = db.raw
    .query<Row, [string]>('SELECT * FROM push_subscriptions WHERE endpoint = ?')
    .get(input.endpoint)
  if (!row) throw new Error('the subscription was not saved')
  return toSubscription(row)
}

export function remove(db: BazilionDb, id: string): boolean {
  return db.raw.run('DELETE FROM push_subscriptions WHERE id = ?', [id]).changes > 0
}

/** The subscription a session holds, when it holds one. */
export function removeForSession(db: BazilionDb, sessionId: string): boolean {
  return db.raw.run('DELETE FROM push_subscriptions WHERE session_id = ?', [sessionId]).changes > 0
}

/** What the push service answered: taken (`error` null) or why not. */
export function noteResult(
  db: BazilionDb,
  id: string,
  error: string | null,
  now = Date.now(),
): void {
  if (error === null)
    db.raw.run('UPDATE push_subscriptions SET last_sent_at = ?, last_error = NULL WHERE id = ?', [
      now,
      id,
    ])
  else db.raw.run('UPDATE push_subscriptions SET last_error = ? WHERE id = ?', [error, id])
}
