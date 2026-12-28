import type { AbilityChoicesPatch, Profile, ReasoningLevel, SkillsMode } from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'
import { DomainError } from '../errors.ts'
import * as abilityModelRepo from '../repos/abilityModels.ts'
import * as profileRepo from '../repos/profiles.ts'
import { templateName } from './validate.ts'

export interface UpdateProfileInput {
  name?: string
  defaultModel?: string
  skillsMode?: SkillsMode
  defaultSkills?: string[]
  reasoningLevel?: ReasoningLevel
  /** `provider:model`, `off` for none, or null for Setup's; undefined keeps it. */
  fallbackModel?: string | null
  /** The abilities to change. */
  abilityModels?: AbilityChoicesPatch
}

/** Update a profile's settings. Its template files are edited separately. */
export function updateProfile(db: BazilionDb, id: string, input: UpdateProfileInput): Profile {
  const existing = profileRepo.get(db, id)
  if (!existing) throw new DomainError(404, `profile not found: ${id}`)

  profileRepo.update(db, id, {
    name: input.name === undefined ? existing.name : templateName(input.name),
    defaultModel: input.defaultModel ?? existing.defaultModel,
    skillsMode: input.skillsMode ?? existing.skillsMode,
    reasoningLevel: input.reasoningLevel ?? existing.reasoningLevel,
    fallbackModel: input.fallbackModel === undefined ? existing.fallbackModel : input.fallbackModel,
  })

  if (input.abilityModels) abilityModelRepo.set(db, 'template', id, input.abilityModels)

  if (input.defaultSkills !== undefined) {
    profileRepo.setDefaultSkills(db, id, input.defaultSkills)
  }

  const updated = profileRepo.get(db, id)
  if (!updated) throw new Error(`profile vanished after update: ${id}`)
  return updated
}
