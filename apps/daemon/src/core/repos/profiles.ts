import { join } from 'node:path'
import type { AbilityChoices, Profile, ReasoningLevel, SkillsMode } from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'
import * as abilityModelRepo from './abilityModels.ts'

interface RawProfile {
  id: string
  name: string
  default_model: string
  skills_mode: string
  created_at: number
  updated_at: number
  reasoning_level: string
  fallback_model: string | null
}

function toProfile(db: BazilionDb, r: RawProfile, abilityModels: AbilityChoices): Profile {
  return {
    id: r.id,
    name: r.name,
    dir: join(db.home, 'profiles', r.id),
    defaultModel: r.default_model,
    skillsMode: r.skills_mode as SkillsMode,
    reasoningLevel: r.reasoning_level as ReasoningLevel,
    fallbackModel: r.fallback_model,
    abilityModels,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

export function insert(
  db: BazilionDb,
  input: Omit<
    Profile,
    'dir' | 'createdAt' | 'updatedAt' | 'reasoningLevel' | 'fallbackModel' | 'abilityModels'
  > &
    Partial<Pick<Profile, 'reasoningLevel' | 'fallbackModel'>>,
): Profile {
  const p = {
    ...input,
    reasoningLevel: input.reasoningLevel ?? 'medium',
    fallbackModel: input.fallbackModel ?? null,
  }
  const now = Date.now()
  db.raw.run(
    `INSERT INTO profiles
       (id, name, default_model, skills_mode, reasoning_level, fallback_model, created_at,
        updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [p.id, p.name, p.defaultModel, p.skillsMode, p.reasoningLevel, p.fallbackModel, now, now],
  )
  return {
    ...p,
    abilityModels: {},
    dir: join(db.home, 'profiles', p.id),
    createdAt: now,
    updatedAt: now,
  }
}

export function get(db: BazilionDb, id: string): Profile | null {
  const row = db.raw.query<RawProfile, [string]>('SELECT * FROM profiles WHERE id = ?').get(id)
  return row ? toProfile(db, row, abilityModelRepo.get(db, 'template', id)) : null
}

export function list(db: BazilionDb): Profile[] {
  const chosen = abilityModelRepo.all(db, 'template')
  return db.raw
    .query<RawProfile, []>('SELECT * FROM profiles ORDER BY created_at ASC')
    .all()
    .map((row) => toProfile(db, row, chosen.get(row.id) ?? {}))
}

export function remove(db: BazilionDb, id: string): void {
  db.raw.run('DELETE FROM profiles WHERE id = ?', [id])
}

export function update(
  db: BazilionDb,
  id: string,
  fields: Pick<
    Profile,
    'name' | 'defaultModel' | 'skillsMode' | 'reasoningLevel' | 'fallbackModel'
  >,
): void {
  db.raw.run(
    `UPDATE profiles
     SET name = ?, default_model = ?, skills_mode = ?, reasoning_level = ?, fallback_model = ?,
       updated_at = ?
     WHERE id = ?`,
    [
      fields.name,
      fields.defaultModel,
      fields.skillsMode,
      fields.reasoningLevel,
      fields.fallbackModel,
      Date.now(),
      id,
    ],
  )
}

export function setDefaultSkills(db: BazilionDb, profileId: string, skills: string[]): void {
  const tx = db.raw.transaction(() => {
    db.raw.run('DELETE FROM profile_default_skills WHERE profile_id = ?', [profileId])
    const stmt = db.raw.query(
      'INSERT INTO profile_default_skills (profile_id, skill_name) VALUES (?, ?)',
    )
    for (const s of skills) stmt.run(profileId, s)
  })
  tx()
}

export function getDefaultSkills(db: BazilionDb, profileId: string): string[] {
  return db.raw
    .query<{ skill_name: string }, [string]>(
      'SELECT skill_name FROM profile_default_skills WHERE profile_id = ? ORDER BY skill_name',
    )
    .all(profileId)
    .map((r) => r.skill_name)
}

/**
 * Whether a template names this skill among the ones it attaches to the Agents it spawns; case
 * is not told apart.
 */
export function choosesSkill(db: BazilionDb, skillName: string): boolean {
  return (
    db.raw
      .query<{ found: number }, [string]>(
        'SELECT 1 AS found FROM profile_default_skills WHERE skill_name = ? COLLATE NOCASE LIMIT 1',
      )
      .get(skillName) !== null
  )
}
