// What an Agent asked the owner and still waits for (BAZ-161): a command or a tool to allow, a
// question, something to do, a secret to give. Kept from the moment it is asked until it is
// answered or its turn is stopped, so that a restart loses none.

import type { BazilionDb } from '../db/client.ts'

export type AskKind = 'approval' | 'question'

interface Raw {
  id: string
  ask_json: string
}

/** Keep the ask, or what has changed of it (a card answered question by question). */
export function save(
  db: BazilionDb,
  kind: AskKind,
  ask: { id: string; agentId: string; createdAt: number },
): void {
  db.raw.run(
    `INSERT INTO waiting_asks (id, kind, agent_id, ask_json, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET ask_json = excluded.ask_json`,
    [ask.id, kind, ask.agentId, JSON.stringify(ask), ask.createdAt],
  )
}

export function remove(db: BazilionDb, id: string): void {
  db.raw.run('DELETE FROM waiting_asks WHERE id = ?', [id])
}

/** Those of one kind, oldest first; one that cannot be read is removed. */
export function list<Ask>(db: BazilionDb, kind: AskKind): Ask[] {
  const asks: Ask[] = []
  for (const raw of db.raw
    .query<Raw, [AskKind]>(
      'SELECT id, ask_json FROM waiting_asks WHERE kind = ? ORDER BY created_at, rowid',
    )
    .all(kind)) {
    try {
      asks.push(JSON.parse(raw.ask_json) as Ask)
    } catch {
      remove(db, raw.id)
    }
  }
  return asks
}
