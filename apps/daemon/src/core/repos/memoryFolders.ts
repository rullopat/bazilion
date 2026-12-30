// What each folder of a Team's memory holds (0.94.0). The search index is made again from the
// notes whenever it is gone: this is where the descriptions are kept.

import type { MemoryFolder } from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'

/** A Team's described folders, by path. */
export function list(db: BazilionDb, teamId: string): MemoryFolder[] {
  return db.raw
    .query<{ path: string; description: string }, [string]>(
      'SELECT path, description FROM memory_folders WHERE team_id = ? ORDER BY path',
    )
    .all(teamId)
}

/** A folder's description, or none (`null`). */
export function set(
  db: BazilionDb,
  teamId: string,
  path: string,
  description: string | null,
): void {
  if (description === null) {
    db.raw.run('DELETE FROM memory_folders WHERE team_id = ? AND path = ?', [teamId, path])
    return
  }
  db.raw.run(
    `INSERT INTO memory_folders (team_id, path, description, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(team_id, path) DO UPDATE SET
       description = excluded.description, updated_at = excluded.updated_at`,
    [teamId, path, description, Date.now()],
  )
}
