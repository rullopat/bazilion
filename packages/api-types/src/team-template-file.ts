// The file a Team template is exported to and imported from, by `bazilion team-template
// export|import` and by Export and Import on Manage → Team templates: the editable part of a
// template, in the words the CLI and the web UI use (an Agent template, About you), whatever the
// HTTP API calls them.

import type { TeamTemplate, TeamTemplateSlot } from './entities.ts'
import type { TeamTemplateInput } from './team-policy.ts'

export interface TeamTemplateFile {
  id: string
  name: string
  aboutYou: string | null
  policyMode: TeamTemplate['policyMode']
  readsAboutYou?: boolean
  slots: Array<Omit<TeamTemplateSlot, 'profileId'> & { agentTemplate: string }>
  edges: TeamTemplate['edges']
}

/** A template as its file reads. */
export function teamTemplateFile(template: TeamTemplate): TeamTemplateFile {
  return {
    id: template.id,
    name: template.name,
    aboutYou: template.userMd,
    policyMode: template.policyMode,
    // A server from before 0.70.1 does not say.
    ...(typeof template.readsAboutYou === 'boolean'
      ? { readsAboutYou: template.readsAboutYou }
      : {}),
    slots: template.slots.map(({ profileId, ...slot }) => ({ agentTemplate: profileId, ...slot })),
    edges: template.edges,
  }
}

/**
 * A file as the API takes it, or why it cannot be one: it has no id, or it was exported before
 * 0.77.0 under the API's names. The rest is checked by the daemon, as for any template.
 */
export function teamTemplateFromFile(
  file: unknown,
): { input: TeamTemplateInput & { id: string } } | { problem: string } {
  if (typeof file !== 'object' || file === null || Array.isArray(file)) {
    return { problem: 'the JSON is not a Team template: it needs an "id"' }
  }
  const given = file as Partial<TeamTemplateFile> & Record<string, unknown>
  if (typeof given.id !== 'string' || !given.id) return { problem: 'the JSON needs an "id"' }
  if (given.slots !== undefined && !Array.isArray(given.slots)) {
    return { problem: '"slots" must be a list' }
  }
  const slots = given.slots
  // Files exported before 0.77.0 used the API's names.
  if (
    'userMd' in given ||
    slots?.some((slot) => typeof slot === 'object' && slot !== null && 'profileId' in slot)
  ) {
    return {
      problem:
        'this file was exported before 0.77.0: rename "userMd" to "aboutYou" and each slot\'s "profileId" to "agentTemplate"',
    }
  }
  return {
    input: {
      id: given.id,
      name: typeof given.name === 'string' ? given.name : given.id,
      ...(given.aboutYou !== undefined ? { userMd: given.aboutYou } : {}),
      ...(given.policyMode !== undefined ? { policyMode: given.policyMode } : {}),
      ...(typeof given.readsAboutYou === 'boolean' ? { readsAboutYou: given.readsAboutYou } : {}),
      ...(slots
        ? {
            slots: slots.map(({ agentTemplate, ...slot }) => ({
              profileId: agentTemplate,
              ...slot,
            })),
          }
        : {}),
      ...(given.edges ? { edges: given.edges } : {}),
    },
  }
}
