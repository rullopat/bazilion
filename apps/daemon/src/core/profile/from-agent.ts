// An Agent as a template would hold it (BAZ-140): its files, model, reasoning, fallback, skills and
// repeating schedules. The owner chooses and edits what goes in (`GET /api/agents/:id/as-template`,
// then `POST /api/profiles`); a Team saved as a template makes one of these per Agent as it is.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentAsTemplate, Profile } from '@bazilion/api-types'
import { withoutWhoAdded } from '../agent/role.ts'
import type { BazilionDb } from '../db/client.ts'
import { DomainError } from '../errors.ts'
import type { Paths } from '../paths.ts'
import * as agentRepo from '../repos/agents.ts'
import * as profileRepo from '../repos/profiles.ts'
import { type TemplateScheduleFields, timingOf } from '../repos/profileTriggers.ts'
import * as skillMetaRepo from '../repos/skillMeta.ts'
import * as triggerRepo from '../repos/triggers.ts'
import { discoverSkills } from '../skills/discover.ts'
import { createProfile } from './create.ts'

/** What the Agent holds, read as a template would hold it. */
export function agentAsTemplate(
  db: BazilionDb,
  paths: Paths,
  agentId: string,
): Omit<AgentAsTemplate, 'schedules'> & {
  schedules: Array<TemplateScheduleFields & { setByIt: boolean }>
} {
  const agent = agentRepo.get(db, agentId)
  if (!agent) throw new DomainError(404, `agent not found: ${agentId}`)
  const profile = profileRepo.get(db, agent.profileId)
  if (!profile) throw new Error(`the template of ${agent.name} is missing: ${agent.profileId}`)
  const file = (name: string) => {
    const path = join(paths.agentDir(agent.id), name)
    return existsSync(path) ? readFileSync(path, 'utf8') : ''
  }
  // A skill removed from the library since it was attached is not there to give.
  const installed = new Set(discoverSkills(paths).map((skill) => skill.name))
  const triggers = triggerRepo.listForAgent(db, agent.id)
  return {
    agentId: agent.id,
    name: agent.name,
    defaultModel: agent.modelOverride ?? profile.defaultModel,
    reasoningLevel: agent.reasoningLevel,
    fallbackModel: agent.fallbackModel,
    skills: agentRepo
      .listAttachedSkills(db, agent.id)
      .filter((name) => installed.has(name))
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ name, writtenByIt: skillMetaRepo.get(db, name)?.writtenBy === agent.id })),
    files: { soul: withoutWhoAdded(file('SOUL.md')), identity: file('IDENTITY.md') },
    schedules: triggers.flatMap(
      (trigger): Array<TemplateScheduleFields & { setByIt: boolean }> =>
        trigger.kind === 'once'
          ? []
          : [
              {
                ...timingOf(trigger),
                message: trigger.message,
                enabled: trigger.enabled,
                notify: trigger.notify,
                setByIt: trigger.setBy === 'agent',
              },
            ],
    ),
    onceSchedules: triggers.filter((trigger) => trigger.kind === 'once').length,
  }
}

/**
 * `base`, or `base-2`…: an Agent template id no template has, nor a folder left in the home.
 * `base` is made from a name, so it may be anything: what an id cannot hold becomes a hyphen.
 */
export function freeProfileId(db: BazilionDb, paths: Paths, base: string): string {
  const slug =
    base
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'agent'
  const taken = (id: string) => Boolean(profileRepo.get(db, id)) || existsSync(paths.profileDir(id))
  if (!taken(slug)) return slug
  let suffix = 2
  while (taken(`${slug}-${suffix}`)) suffix++
  return `${slug}-${suffix}`
}

/**
 * A new Agent template made from the Agent as it is, with what the review ticks at first: all but
 * the skills it wrote and the schedules it set for itself, no BOOTSTRAP.md, since it knows who it
 * is.
 */
export function templateFromAgent(
  db: BazilionDb,
  paths: Paths,
  agentId: string,
  input: { id: string; name: string },
): Profile {
  const draft = agentAsTemplate(db, paths, agentId)
  return createProfile(db, paths, {
    id: input.id,
    name: input.name,
    defaultModel: draft.defaultModel,
    reasoningLevel: draft.reasoningLevel,
    fallbackModel: draft.fallbackModel,
    skillsMode: 'selected',
    defaultSkills: draft.skills.filter((skill) => !skill.writtenByIt).map((skill) => skill.name),
    schedules: draft.schedules.filter((schedule) => !schedule.setByIt),
    templates: { soul: draft.files.soul, identity: draft.files.identity, bootstrap: null },
  })
}
