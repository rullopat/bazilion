// The models Agent templates and Agents choose for the media abilities (images, video, music and
// sound, transcription, speech). One row per ability that has a choice; a row whose two parts both
// follow is no choice, and is removed.

import type {
  AbilityChoice,
  AbilityChoices,
  AbilityChoicesPatch,
  MediaAbility,
} from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'

interface RawChoice {
  owner: string
  ability: string
  model: string | null
  fallback_model: string | null
}

/** Where a choice is kept: a template's or an Agent's table, and the column that names it. */
const TABLES = {
  template: { table: 'profile_ability_models', owner: 'profile_id' },
  agent: { table: 'agent_ability_models', owner: 'agent_id' },
} as const
export type ChoiceOwner = keyof typeof TABLES

function byOwner(rows: readonly RawChoice[]): Map<string, AbilityChoices> {
  const all = new Map<string, AbilityChoices>()
  for (const row of rows) {
    const choices = all.get(row.owner) ?? {}
    choices[row.ability as MediaAbility] = { model: row.model, fallback: row.fallback_model }
    all.set(row.owner, choices)
  }
  return all
}

/** The choices of one template or Agent. */
export function get(db: BazilionDb, kind: ChoiceOwner, id: string): AbilityChoices {
  const { table, owner } = TABLES[kind]
  const rows = db.raw
    .query<RawChoice, [string]>(
      `SELECT ${owner} AS owner, ability, model, fallback_model FROM ${table} WHERE ${owner} = ?`,
    )
    .all(id)
  return byOwner(rows).get(id) ?? {}
}

/** The choices of every template, or of every Agent, by its id. */
export function all(db: BazilionDb, kind: ChoiceOwner): Map<string, AbilityChoices> {
  const { table, owner } = TABLES[kind]
  return byOwner(
    db.raw
      .query<RawChoice, []>(
        `SELECT ${owner} AS owner, ability, model, fallback_model FROM ${table}`,
      )
      .all(),
  )
}

/** Change some choices; a part left out stays as it is, and null follows again. */
export function set(
  db: BazilionDb,
  kind: ChoiceOwner,
  id: string,
  patch: AbilityChoicesPatch,
): void {
  const { table, owner } = TABLES[kind]
  db.raw.transaction(() => {
    const current = get(db, kind, id)
    for (const [ability, change] of Object.entries(patch) as [
      MediaAbility,
      Partial<AbilityChoice>,
    ][]) {
      const next: AbilityChoice = { model: null, fallback: null, ...current[ability], ...change }
      if (next.model === null && next.fallback === null) {
        db.raw.run(`DELETE FROM ${table} WHERE ${owner} = ? AND ability = ?`, [id, ability])
      } else {
        db.raw.run(
          `INSERT INTO ${table} (${owner}, ability, model, fallback_model) VALUES (?, ?, ?, ?)
           ON CONFLICT (${owner}, ability)
           DO UPDATE SET model = excluded.model, fallback_model = excluded.fallback_model`,
          [id, ability, next.model, next.fallback],
        )
      }
    }
  })()
}
