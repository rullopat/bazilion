import type { AbilityChoices, AbilityChoicesPatch } from './config.ts'
import type {
  Profile,
  ReasoningLevel,
  RepeatingTriggerKind,
  SkillsMode,
  TemplateSchedule,
} from './entities.ts'

export interface CreateProfileRequest {
  id: string
  name?: string
  defaultModel: string
  skillsMode?: SkillsMode
  defaultSkills?: string[]
  /** Initial SOUL.md content. Falls back to the built-in template when omitted. */
  soul?: string
  /** Initial ROLE.md content: what its Agents do and the rules they work by. Empty when omitted. */
  role?: string
  /** Initial IDENTITY.md content. Falls back to the built-in template when omitted. */
  identity?: string
  /** Initial BOOTSTRAP.md content. Omit for default; pass null to skip bootstrap entirely. */
  bootstrap?: string | null
  /** `medium` when omitted. */
  reasoningLevel?: ReasoningLevel
  /** `provider:model`, `off` for none; null or omitted for Setup's. */
  fallbackModel?: string | null
  /** Its models for images, video and the rest; an ability left out follows Setup. */
  abilityModels?: AbilityChoicesPatch
  /** The schedules its Agents start with. */
  schedules?: CreateTemplateScheduleRequest[]
}

export interface UpdateProfileRequest {
  name?: string
  defaultModel?: string
  skillsMode?: SkillsMode
  defaultSkills?: string[]
  reasoningLevel?: ReasoningLevel
  /** `provider:model`, `off` for none, or null for Setup's. */
  fallbackModel?: string | null
  /** The abilities to change; the others stay as they are. */
  abilityModels?: AbilityChoicesPatch
}

/** `POST /api/profiles/:id/schedules`: a repeating schedule for the template's Agents. */
export interface CreateTemplateScheduleRequest {
  kind: RepeatingTriggerKind
  /** required when kind='interval' */
  intervalSec?: number
  /** required when kind='cron': 5-field expression ("m h dom mon dow") */
  cronExpr?: string
  message: string
  /** On unless false. */
  enabled?: boolean
  /** Notifies unless false. */
  notify?: boolean
}

/** `PATCH /api/template-schedules/:id`: the timing (kind with its field), message, on, notify. */
export interface UpdateTemplateScheduleRequest {
  kind?: RepeatingTriggerKind
  intervalSec?: number
  cronExpr?: string
  message?: string
  enabled?: boolean
  notify?: boolean
}

export interface ListTemplateSchedulesResponse {
  schedules: TemplateSchedule[]
}

export interface TemplateScheduleResponse {
  schedule: TemplateSchedule
}

/**
 * `GET /api/agents/:id/as-template`: an Agent as a template would hold it (BAZ-140), for the owner
 * to choose and edit what goes in before `POST /api/profiles`.
 */
export interface AgentAsTemplate {
  agentId: string
  /** The Agent's name, which the template takes unless changed. */
  name: string
  /** The model it answers with: its own, else its template's. */
  defaultModel: string
  reasoningLevel: ReasoningLevel
  /** Its own choice: `provider:model`, `off` for none, or null for Setup's. */
  fallbackModel: string | null
  /** The models for its other abilities: its own choices, else its template's. */
  abilityModels: AbilityChoices
  /** The skills attached to it, in name order. */
  skills: AgentAsTemplateSkill[]
  files: { soul: string; role: string; identity: string }
  /** Its repeating schedules, whoever set them. */
  schedules: AgentAsTemplateSchedule[]
  /** Its one-time schedules, which a template cannot hold. */
  onceSchedules: number
}

export interface AgentAsTemplateSkill {
  name: string
  /**
   * The Agent wrote it for itself (`skill_write`). A template that names it keeps its author from
   * rewriting it, so it is left out unless chosen.
   */
  writtenByIt: boolean
}

export interface AgentAsTemplateSchedule extends CreateTemplateScheduleRequest {
  /**
   * The Agent set it for itself (its schedule tools). An Agent spawned from the template would
   * get it as one its owner set, in the owner's words, so it is left out unless chosen.
   */
  setByIt: boolean
}

/** One entry of `GET /api/profiles`. */
export interface ProfileSummary extends Profile {
  agentCount: number
  defaultSkills: string[]
}

/** `GET /api/profiles/_/templates`: the built-in starter text of each template file. */
export interface ProfileTemplates {
  soul: string
  /** Empty: a role is what you give it, never default text. */
  role: string
  identity: string
  bootstrap: string
}

export type ProfileFileName = 'SOUL.md' | 'ROLE.md' | 'IDENTITY.md' | 'BOOTSTRAP.md'

export const PROFILE_FILES: ProfileFileName[] = [
  'SOUL.md',
  'ROLE.md',
  'IDENTITY.md',
  'BOOTSTRAP.md',
]

export interface FileContentResponse {
  content: string
}

export interface PutFileRequest {
  content: string
}
