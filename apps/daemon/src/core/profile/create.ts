import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AbilityChoicesPatch, Profile, ReasoningLevel, SkillsMode } from '@bazilion/api-types'
import { type BazilionDb, inTx } from '../db/client.ts'
import { DomainError } from '../errors.ts'
import type { Paths } from '../paths.ts'
import * as abilityModelRepo from '../repos/abilityModels.ts'
import * as profileRepo from '../repos/profiles.ts'
import * as profileTriggerRepo from '../repos/profileTriggers.ts'
import { DEFAULT_BOOTSTRAP, DEFAULT_IDENTITY, DEFAULT_SOUL } from './templates.ts'
import { templateName, validateSlug } from './validate.ts'

export interface CreateProfileInput {
  id: string
  name?: string
  defaultModel: string
  skillsMode?: SkillsMode
  defaultSkills?: string[]
  /** `medium` when omitted. */
  reasoningLevel?: ReasoningLevel
  /** `provider:model`, `off` for none, or null (the default) for Setup's. */
  fallbackModel?: string | null
  /** Its models for images, video and the rest; one left out follows Setup. */
  abilityModels?: AbilityChoicesPatch
  schedules?: readonly profileTriggerRepo.TemplateScheduleFields[]
  templates?: {
    soul?: string
    role?: string
    identity?: string
    /** undefined = default bootstrap, null = skip bootstrap, string = override */
    bootstrap?: string | null
  }
}

export function createProfile(db: BazilionDb, paths: Paths, input: CreateProfileInput): Profile {
  validateSlug(input.id)
  // Checked before anything is written, so that a refusal leaves nothing behind.
  const name = input.name === undefined ? input.id : templateName(input.name)
  // Checked before any file is written: the templates below would overwrite its files.
  if (profileRepo.get(db, input.id))
    throw new DomainError(400, `profile already exists: ${input.id}`)

  const dir = paths.profileDir(input.id)
  // A folder left by something else is not this call's to remove when it fails.
  const made = !existsSync(dir)
  try {
    return inTx(db, () => {
      mkdirSync(dir, { recursive: true })

      const soul = input.templates?.soul ?? DEFAULT_SOUL
      const identity = input.templates?.identity ?? DEFAULT_IDENTITY
      // What its Agents do is what you write: no default text (BAZ-152).
      const role = input.templates?.role ?? ''
      // SOUL + ROLE + IDENTITY are always written. BOOTSTRAP is default-on
      // (undefined → default template, null → skip, string → override).
      const bootstrap =
        input.templates?.bootstrap === null
          ? null
          : (input.templates?.bootstrap ?? DEFAULT_BOOTSTRAP)

      writeFileSync(join(dir, 'SOUL.md'), soul)
      writeFileSync(join(dir, 'ROLE.md'), role)
      writeFileSync(join(dir, 'IDENTITY.md'), identity)
      if (bootstrap !== null) {
        writeFileSync(join(dir, 'BOOTSTRAP.md'), bootstrap)
      }

      const skillsMode: SkillsMode = input.skillsMode ?? 'selected'
      const profile = profileRepo.insert(db, {
        id: input.id,
        name,
        defaultModel: input.defaultModel,
        skillsMode,
        reasoningLevel: input.reasoningLevel ?? 'medium',
        fallbackModel: input.fallbackModel ?? null,
      })

      if (skillsMode === 'selected' && input.defaultSkills && input.defaultSkills.length > 0) {
        profileRepo.setDefaultSkills(db, input.id, input.defaultSkills)
      }
      for (const schedule of input.schedules ?? []) {
        profileTriggerRepo.insert(db, { ...schedule, profileId: input.id })
      }
      if (!input.abilityModels) return profile
      abilityModelRepo.set(db, 'template', input.id, input.abilityModels)
      return { ...profile, abilityModels: abilityModelRepo.get(db, 'template', input.id) }
    })
  } catch (error) {
    if (made) rmSync(dir, { recursive: true, force: true })
    throw error
  }
}
