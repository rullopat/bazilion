// /api/profiles: Agent templates (profiles) and their template files.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type AgentAsTemplate,
  type CreateProfileRequest,
  type FileContentResponse,
  isReasoningLevel,
  type ListTemplateSchedulesResponse,
  PROFILE_FILES,
  type ProfileFileName,
  type ProfileSummary,
  type ProfileTemplates,
  type PutFileRequest,
  type SkillsMode,
  type TemplateScheduleResponse,
  type UpdateProfileRequest,
  type UpdateTemplateScheduleRequest,
} from '@bazilion/api-types'
import type { Context } from 'hono'
import { DomainError } from '../core/errors.ts'
import { storedFallback } from '../core/fallback.ts'
import {
  agentAsTemplate,
  agentRepo,
  createProfile,
  DEFAULT_BOOTSTRAP,
  DEFAULT_IDENTITY,
  DEFAULT_SOUL,
  deleteProfile,
  loadProfile,
  profileRepo,
  profileTriggerRepo,
  updateProfile,
} from '../core/index.ts'
import type { TemplateScheduleFields } from '../core/repos/profileTriggers.ts'
import { getCtx } from '../lib/ctx.ts'
import { repeatingTiming } from '../lib/trigger-timing.ts'
import { jsonBody, newRouter, routeAgent } from './http.ts'

export const profilesRouter = newRouter()

profilesRouter.get('/', (c) => {
  const { db } = getCtx()
  // Each profile carries what the list shows (agent count, default skills), so the UI needs no
  // request per row.
  const profiles = profileRepo.list(db).map(
    (p): ProfileSummary => ({
      ...p,
      agentCount: agentRepo.countByProfile(db, p.id),
      defaultSkills: profileRepo.getDefaultSkills(db, p.id),
    }),
  )
  return c.json(profiles)
})

// Built-in defaults for every seeded markdown file; the underscore keeps it clear of `/:id`.
// Read by the profile and Team Template create forms.
profilesRouter.get('/_/templates', (c) =>
  c.json({
    soul: DEFAULT_SOUL,
    identity: DEFAULT_IDENTITY,
    bootstrap: DEFAULT_BOOTSTRAP,
  } satisfies ProfileTemplates),
)

function toSkillsMode(v: unknown): SkillsMode | undefined {
  return v === 'all' || v === 'selected' ? v : undefined
}

function stringList(v: unknown): string[] | undefined {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : undefined
}

/** A schedule for a template from a request body, every field checked; a 400 says what is wrong. */
function scheduleFields(raw: unknown): TemplateScheduleFields {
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

/** The reasoning level and fallback a body names, checked; absent ones are left out. */
function modelChoices(body: {
  reasoningLevel?: unknown
  fallbackModel?: unknown
}): Pick<UpdateProfileRequest, 'reasoningLevel' | 'fallbackModel'> {
  if (body.reasoningLevel !== undefined && !isReasoningLevel(body.reasoningLevel)) {
    throw new DomainError(400, `invalid reasoningLevel: ${String(body.reasoningLevel)}`)
  }
  const fallback = body.fallbackModel === undefined ? undefined : storedFallback(body.fallbackModel)
  if (fallback && 'problem' in fallback) throw new DomainError(400, fallback.problem)
  return {
    ...(body.reasoningLevel !== undefined ? { reasoningLevel: body.reasoningLevel } : {}),
    ...(fallback ? { fallbackModel: fallback.value } : {}),
  }
}

profilesRouter.post('/', async (c) => {
  const body = await jsonBody<CreateProfileRequest>(c)
  if (!body) return c.json({ error: 'invalid JSON body' }, 400)
  const { id, defaultModel } = body
  if (typeof id !== 'string' || !id || typeof defaultModel !== 'string' || !defaultModel) {
    return c.json({ error: 'id and defaultModel are required' }, 400)
  }

  // BOOTSTRAP.md: a non-empty string overrides, `null` skips the file, and omitting it lets
  // createProfile write the default.
  const templates: { soul?: string; identity?: string; bootstrap?: string | null } = {}
  if (typeof body.soul === 'string' && body.soul) templates.soul = body.soul
  if (typeof body.identity === 'string' && body.identity) templates.identity = body.identity
  if (body.bootstrap === null) templates.bootstrap = null
  else if (typeof body.bootstrap === 'string' && body.bootstrap)
    templates.bootstrap = body.bootstrap

  if (body.schedules !== undefined && !Array.isArray(body.schedules)) {
    return c.json({ error: 'schedules is a list' }, 400)
  }
  // Every part is checked before anything is written.
  const schedules = (body.schedules ?? []).map(scheduleFields)
  const choices = modelChoices(body)

  const { db, paths } = getCtx()
  const profile = createProfile(db, paths, {
    id,
    name: typeof body.name === 'string' ? body.name : undefined,
    defaultModel,
    skillsMode: toSkillsMode(body.skillsMode) ?? 'selected',
    defaultSkills: stringList(body.defaultSkills),
    ...choices,
    schedules,
    ...(Object.keys(templates).length > 0 ? { templates } : {}),
  })
  return c.json(profile, 201)
})

profilesRouter.get('/:id', (c) => c.json(loadProfile(getCtx().db, c.req.param('id'))))

profilesRouter.patch('/:id', async (c) => {
  const body = await jsonBody<UpdateProfileRequest>(c)
  if (!body) return c.json({ error: 'invalid JSON body' }, 400)
  const input: UpdateProfileRequest = {}
  if (typeof body.name === 'string') input.name = body.name
  if (typeof body.defaultModel === 'string' && body.defaultModel) {
    input.defaultModel = body.defaultModel
  }
  const skillsMode = toSkillsMode(body.skillsMode)
  if (skillsMode) input.skillsMode = skillsMode
  const defaultSkills = stringList(body.defaultSkills)
  if (defaultSkills) input.defaultSkills = defaultSkills
  return c.json(updateProfile(getCtx().db, c.req.param('id'), { ...input, ...modelChoices(body) }))
})

profilesRouter.get('/:id/schedules', (c) => {
  const { db } = getCtx()
  const id = c.req.param('id')
  if (!profileRepo.get(db, id)) return c.json({ error: `profile not found: ${id}` }, 404)
  return c.json({
    schedules: profileTriggerRepo.listForProfile(db, id),
  } satisfies ListTemplateSchedulesResponse)
})

profilesRouter.post('/:id/schedules', async (c) => {
  const body = await jsonBody(c)
  if (!body) return c.json({ error: 'invalid JSON body' }, 400)
  const { db } = getCtx()
  const id = c.req.param('id')
  if (!profileRepo.get(db, id)) return c.json({ error: `profile not found: ${id}` }, 404)
  const schedule = profileTriggerRepo.insert(db, { ...scheduleFields(body), profileId: id })
  return c.json({ schedule } satisfies TemplateScheduleResponse, 201)
})

profilesRouter.delete('/:id', (c) => {
  deleteProfile(getCtx().db, c.req.param('id'))
  return c.body(null, 204)
})

/** The template file `:file` of the existing profile `:id`, or an error response. */
function profileFile(c: Context): string | Response {
  const { db, paths } = getCtx()
  const id = c.req.param('id') ?? ''
  const file = c.req.param('file') ?? ''
  if (!profileRepo.get(db, id)) return c.json({ error: `profile not found: ${id}` }, 404)
  if (!(PROFILE_FILES as readonly string[]).includes(file)) {
    return c.json({ error: `unsupported file: ${file}` }, 400)
  }
  return join(paths.profilesDir, id, file as ProfileFileName)
}

profilesRouter.get('/:id/files/:file', (c) => {
  const path = profileFile(c)
  if (typeof path !== 'string') return path
  if (!existsSync(path)) return c.json({ error: `file not present: ${c.req.param('file')}` }, 404)
  return c.json({ content: readFileSync(path, 'utf8') } satisfies FileContentResponse)
})

profilesRouter.put('/:id/files/:file', async (c) => {
  const body = await jsonBody<PutFileRequest>(c)
  if (typeof body?.content !== 'string') return c.json({ error: 'content is required' }, 400)
  const path = profileFile(c)
  if (typeof path !== 'string') return path
  writeFileSync(path, body.content)
  return c.body(null, 204)
})

/** /api/template-schedules/:id: one schedule of a template, read, changed or deleted. */
export const templateSchedulesRouter = newRouter()

templateSchedulesRouter.get('/:id', (c) => {
  const id = c.req.param('id')
  const schedule = profileTriggerRepo.get(getCtx().db, id)
  if (!schedule) return c.json({ error: `schedule not found: ${id}` }, 404)
  return c.json({ schedule } satisfies TemplateScheduleResponse)
})

templateSchedulesRouter.patch('/:id', async (c) => {
  const body = await jsonBody<UpdateTemplateScheduleRequest>(c)
  if (!body) return c.json({ error: 'invalid JSON body' }, 400)
  const { db } = getCtx()
  const id = c.req.param('id')
  if (!profileTriggerRepo.get(db, id)) return c.json({ error: `schedule not found: ${id}` }, 404)
  // Everything is checked before anything changes.
  const timing = body.kind !== undefined ? repeatingTiming(body) : null
  if (body.message !== undefined && (typeof body.message !== 'string' || !body.message.trim())) {
    return c.json({ error: 'message cannot be empty' }, 400)
  }
  for (const key of ['enabled', 'notify'] as const) {
    if (body[key] !== undefined && typeof body[key] !== 'boolean') {
      return c.json({ error: `${key} is true or false` }, 400)
    }
  }
  if (timing) profileTriggerRepo.setTiming(db, id, timing)
  if (typeof body.message === 'string') profileTriggerRepo.setMessage(db, id, body.message)
  if (typeof body.enabled === 'boolean') profileTriggerRepo.setEnabled(db, id, body.enabled)
  if (typeof body.notify === 'boolean') profileTriggerRepo.setNotify(db, id, body.notify)
  return c.json({ schedule: profileTriggerRepo.get(db, id) } as TemplateScheduleResponse)
})

templateSchedulesRouter.delete('/:id', (c) => {
  const { db } = getCtx()
  const id = c.req.param('id')
  if (!profileTriggerRepo.get(db, id)) return c.json({ error: `schedule not found: ${id}` }, 404)
  profileTriggerRepo.remove(db, id)
  return c.body(null, 204)
})

/** /api/agents/:id/as-template: the Agent as a template would hold it (BAZ-140). */
export const agentAsTemplateRouter = newRouter()

agentAsTemplateRouter.get('/:id/as-template', (c) => {
  const { db, paths } = getCtx()
  const draft: AgentAsTemplate = agentAsTemplate(db, paths, routeAgent(c).id)
  return c.json(draft)
})
