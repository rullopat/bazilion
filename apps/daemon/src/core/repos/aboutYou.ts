// About you: what every Team's Agents are told about the owner. One text for the home, beside
// each Team's own notes (`teams.user_md`); a Team can be set not to read it.

import type { AboutYou } from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'

export function get(db: BazilionDb): AboutYou {
  const row = db.raw
    .query<{ text: string; updated_at: number }, []>(
      'SELECT text, updated_at FROM about_you WHERE id = 1',
    )
    .get()
  return row ? { text: row.text, updatedAt: row.updated_at } : { text: '', updatedAt: null }
}

export function set(db: BazilionDb, text: string): AboutYou {
  const updatedAt = Date.now()
  db.raw.run(
    `INSERT INTO about_you (id, text, updated_at) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`,
    [text, updatedAt],
  )
  return { text, updatedAt }
}
