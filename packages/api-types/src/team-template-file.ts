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

/** An object, not null and not a list. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type InputSlot = NonNullable<TeamTemplateInput['slots']>[number]

/**
 * A file as the API takes it, or why it cannot be one, in the file's own words: it is not an
 * object, it has no id, it was exported before 0.77.0 under the API's names, or a field of its own
 * (its name, About you, a slot's Agent template and Agent name) is not what it must be. The rest
 * (a slot's model, reasoning and place, the mode, the edges) is checked by the daemon, as for any
 * template, which says which slot or edge is wrong.
 */
export function teamTemplateFromFile(
  file: unknown,
): { input: TeamTemplateInput & { id: string } } | { problem: string } {
  if (!isRecord(file)) return { problem: 'the JSON is not a Team template: it needs an "id"' }
  if (typeof file.id !== 'string' || !file.id) return { problem: 'the JSON needs an "id"' }
  const { slots, edges, aboutYou } = file
  if (slots !== undefined && !Array.isArray(slots)) return { problem: '"slots" must be a list' }
  // Files exported before 0.77.0 used the API's names.
  if ('userMd' in file || slots?.some((slot) => isRecord(slot) && 'profileId' in slot)) {
    return {
      problem:
        'this file was exported before 0.77.0: rename "userMd" to "aboutYou" and each slot\'s "profileId" to "agentTemplate"',
    }
  }
  if (file.name !== undefined && typeof file.name !== 'string') {
    return { problem: '"name" must be text' }
  }
  if (aboutYou !== undefined && aboutYou !== null && typeof aboutYou !== 'string') {
    return { problem: '"aboutYou" must be text or null' }
  }
  if (file.readsAboutYou !== undefined && typeof file.readsAboutYou !== 'boolean') {
    return { problem: '"readsAboutYou" must be true or false' }
  }
  if (edges !== undefined && !Array.isArray(edges)) return { problem: '"edges" must be a list' }
  const read: InputSlot[] = []
  for (const [index, slot] of (slots ?? []).entries()) {
    if (!isRecord(slot)) return { problem: `slot ${index} must be an object` }
    const { agentTemplate, agentName, ...rest } = slot
    if (typeof agentTemplate !== 'string' || !agentTemplate) {
      return { problem: `slot ${index} needs "agentTemplate": the ID of an Agent template` }
    }
    if (typeof agentName !== 'string') return { problem: `slot ${index} needs "agentName"` }
    // Its model, reasoning and place go as they are: the daemon says when one is wrong.
    read.push({ ...rest, profileId: agentTemplate, agentName } as InputSlot)
  }
  return {
    input: {
      id: file.id,
      name: typeof file.name === 'string' ? file.name : file.id,
      ...(aboutYou !== undefined ? { userMd: aboutYou as string | null } : {}),
      ...(file.policyMode !== undefined
        ? { policyMode: file.policyMode as TeamTemplateInput['policyMode'] }
        : {}),
      ...(typeof file.readsAboutYou === 'boolean' ? { readsAboutYou: file.readsAboutYou } : {}),
      ...(slots ? { slots: read } : {}),
      ...(edges ? { edges: edges as TeamTemplateInput['edges'] } : {}),
    },
  }
}
