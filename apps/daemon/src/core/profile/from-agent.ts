// An Agent as a template would hold it (BAZ-140): its files, model, reasoning, fallback, skills and
// repeating schedules. The owner chooses and edits what goes in (`GET /api/agents/:id/as-template`)
// before anything is made: `POST /api/profiles`, or a Team saved as a template with it.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type AbilityChoices, type AgentAsTemplate, MEDIA_ABILITIES } from '@bazilion/api-types'
import { withoutWhoAdded } from '../agent/role.ts'
import type { BazilionDb } from '../db/client.ts'
import { DomainError } from '../errors.ts'
import type { Paths } from '../paths.ts'
import * as abilityModelRepo from '../repos/abilityModels.ts'
import * as agentRepo from '../repos/agents.ts'
import * as profileRepo from '../repos/profiles.ts'
import { type TemplateScheduleFields, timingOf } from '../repos/profileTriggers.ts'
import * as skillMetaRepo from '../repos/skillMeta.ts'
import * as triggerRepo from '../repos/triggers.ts'
import { discoverSkills } from '../skills/discover.ts'

/** What was chosen for each ability: the Agent's own, else its template's. */
function chosenModels(own: AbilityChoices, template: AbilityChoices): AbilityChoices {
  const chosen: AbilityChoices = {}
  for (const ability of MEDIA_ABILITIES) {
    const model = own[ability]?.model ?? template[ability]?.model ?? null
    const fallback = own[ability]?.fallback ?? template[ability]?.fallback ?? null
    if (model !== null || fallback !== null) chosen[ability] = { model, fallback }
  }
  return chosen
}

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
    abilityModels: chosenModels(abilityModelRepo.get(db, 'agent', agent.id), profile.abilityModels),
    skills: agentRepo
      .listAttachedSkills(db, agent.id)
      .filter((name) => installed.has(name))
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ name, writtenByIt: skillMetaRepo.get(db, name)?.writtenBy === agent.id })),
    files: {
      soul: file('SOUL.md'),
      role: withoutWhoAdded(file('ROLE.md')),
      identity: file('IDENTITY.md'),
    },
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
