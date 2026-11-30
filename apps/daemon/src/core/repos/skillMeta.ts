// What the database knows about a skill in the library besides its folder: where an imported
// one came from, and which Agent wrote one that was not imported.

import type { SkillMeta } from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'

interface RawMeta {
  name: string
  source: string | null
  imported_at: number | null
  written_by: string | null
  written_by_name: string | null
  written_at: number | null
  changed_at: number | null
}

function toMeta(r: RawMeta): SkillMeta {
  return {
    name: r.name,
    source: r.source,
    importedAt: r.imported_at,
    writtenBy: r.written_by,
    writtenByName: r.written_by_name,
    writtenAt: r.written_at,
    changedAt: r.changed_at,
  }
}

export function get(db: BazilionDb, name: string): SkillMeta | null {
  const row = db.raw.query<RawMeta, [string]>('SELECT * FROM skill_meta WHERE name = ?').get(name)
  return row ? toMeta(row) : null
}

/** The names of the skills Agents wrote, as opposed to the imported ones. */
export function writtenNames(db: BazilionDb): Set<string> {
  return new Set(
    db.raw
      .query<{ name: string }, []>('SELECT name FROM skill_meta WHERE written_by IS NOT NULL')
      .all()
      .map((row) => row.name),
  )
}

export interface UpsertInput {
  name: string
  source?: string | null
  importedAt?: number | null
}

/** Record an import. A skill of that name an Agent had written is an imported one from now on. */
export function upsert(db: BazilionDb, input: UpsertInput): SkillMeta {
  const existing = get(db, input.name)
  const source = input.source !== undefined ? input.source : (existing?.source ?? null)
  const importedAt =
    input.importedAt !== undefined ? input.importedAt : (existing?.importedAt ?? null)
  db.raw.run(
    `INSERT INTO skill_meta (name, source, imported_at)
     VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET source = excluded.source, imported_at = excluded.imported_at,
       written_by = NULL, written_by_name = NULL, written_at = NULL, changed_at = NULL`,
    [input.name, source, importedAt],
  )
  return {
    name: input.name,
    source,
    importedAt,
    writtenBy: null,
    writtenByName: null,
    writtenAt: null,
    changedAt: null,
  }
}

/**
 * Record that an Agent wrote the skill, now: for the first time, or again. A row left for that
 * name by a skill that is gone (an import whose folder was removed by hand) becomes this one's.
 */
export function recordWritten(
  db: BazilionDb,
  input: { name: string; agentId: string; agentName: string; at?: number },
): void {
  const at = input.at ?? Date.now()
  db.raw.run(
    `INSERT INTO skill_meta (name, written_by, written_by_name, written_at, changed_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       written_at = CASE WHEN skill_meta.written_by = excluded.written_by
         THEN COALESCE(skill_meta.written_at, excluded.written_at)
         ELSE excluded.written_at END,
       written_by = excluded.written_by, written_by_name = excluded.written_by_name,
       changed_at = excluded.changed_at, source = NULL, imported_at = NULL`,
    [input.name, input.agentId, input.agentName, at, at],
  )
}

/** Record that the skill's text changed, now: the owner edited it. */
export function recordChanged(db: BazilionDb, name: string, at = Date.now()): void {
  db.raw.run(
    `INSERT INTO skill_meta (name, changed_at) VALUES (?, ?)
     ON CONFLICT(name) DO UPDATE SET changed_at = excluded.changed_at`,
    [name, at],
  )
}

export function remove(db: BazilionDb, name: string): void {
  db.raw.run('DELETE FROM skill_meta WHERE name = ?', [name])
}
