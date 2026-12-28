// An Agent template from a request body, every part checked before anything is written: what
// `POST /api/profiles` creates, and each new template a Team saved as a template makes with it.

import type { CreateProfileRequest, SkillsMode, UpdateProfileRequest } from '@bazilion/api-types'
import { isReasoningLevel } from '@bazilion/api-types'
import { abilityChoices } from '../core/ability-models.ts'
import { DomainError } from '../core/errors.ts'
import { storedFallback } from '../core/fallback.ts'
import type { CreateProfileInput } from '../core/profile/create.ts'
import type { TemplateScheduleFields } from '../core/repos/profileTriggers.ts'
import { repeatingTiming } from './trigger-timing.ts'

export function toSkillsMode(v: unknown): SkillsMode | undefined {
  return v === 'all' || v === 'selected' ? v : undefined
}

export function stringList(v: unknown): string[] | undefined {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : undefined
}

/** A schedule for a template from a request body, every field checked; a 400 says what is wrong. */
export function scheduleFields(raw: unknown): TemplateScheduleFields {
  const body = (raw ?? {}) as Record<string, unknown>
  if (typeof body.message !== 'string' || !body.message.trim()) {
    throw new DomainError(400, 'A schedule needs the message its Agent gets.')
  }
  for (const key of ['enabled', 'notify'] as const) {
    if (body[key] !== undefined && typeof body[key] !== 'boolean') {
      throw new DomainError(400, `${key} is true or false`)
    }
  }
  return {
    ...repeatingTiming(body),
    message: body.message,
    ...(body.enabled === false ? { enabled: false } : {}),
    ...(body.notify === false ? { notify: false } : {}),
  }
}

/** The reasoning level, fallback and models per ability a body names, checked; absent ones are left out. */
export function modelChoices(body: {
  reasoningLevel?: unknown
  fallbackModel?: unknown
  abilityModels?: unknown
}): Pick<UpdateProfileRequest, 'reasoningLevel' | 'fallbackModel' | 'abilityModels'> {
  if (body.reasoningLevel !== undefined && !isReasoningLevel(body.reasoningLevel)) {
    throw new DomainError(400, `invalid reasoningLevel: ${String(body.reasoningLevel)}`)
  }
  const fallback = body.fallbackModel === undefined ? undefined : storedFallback(body.fallbackModel)
  if (fallback && 'problem' in fallback) throw new DomainError(400, fallback.problem)
  return {
    ...(body.reasoningLevel !== undefined ? { reasoningLevel: body.reasoningLevel } : {}),
    ...(fallback ? { fallbackModel: fallback.value } : {}),
    ...(body.abilityModels !== undefined
      ? { abilityModels: abilityChoices(body.abilityModels) }
      : {}),
  }
}

/** A new Agent template as a request describes it; a 400 says what is wrong with it. */
export function profileInput(raw: unknown): CreateProfileInput {
  if (!raw || typeof raw !== 'object') throw new DomainError(400, 'invalid JSON body')
  const body = raw as CreateProfileRequest
  const { id, defaultModel } = body
  if (typeof id !== 'string' || !id || typeof defaultModel !== 'string' || !defaultModel) {
    throw new DomainError(400, 'id and defaultModel are required')
  }

  // BOOTSTRAP.md: a non-empty string overrides, `null` skips the file, and omitting it lets
  // createProfile write the default.
  const templates: { soul?: string; role?: string; identity?: string; bootstrap?: string | null } =
    {}
  if (typeof body.soul === 'string' && body.soul) templates.soul = body.soul
  if (typeof body.role === 'string' && body.role) templates.role = body.role
  if (typeof body.identity === 'string' && body.identity) templates.identity = body.identity
  if (body.bootstrap === null) templates.bootstrap = null
  else if (typeof body.bootstrap === 'string' && body.bootstrap)
    templates.bootstrap = body.bootstrap

  if (body.schedules !== undefined && !Array.isArray(body.schedules)) {
    throw new DomainError(400, 'schedules is a list')
  }
  const name = typeof body.name === 'string' ? body.name : undefined
  const defaultSkills = stringList(body.defaultSkills)
  return {
    id,
    ...(name !== undefined ? { name } : {}),
    defaultModel,
    skillsMode: toSkillsMode(body.skillsMode) ?? 'selected',
    ...(defaultSkills ? { defaultSkills } : {}),
    ...modelChoices(body),
    schedules: (body.schedules ?? []).map(scheduleFields),
    ...(Object.keys(templates).length > 0 ? { templates } : {}),
  }
}
