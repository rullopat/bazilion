import { readFileSync } from 'node:fs'
import {
  type SaveTeamAsTemplateRequest,
  type SpawnTeamTemplateRequest,
  type SpawnTeamTemplateResponse,
  type Team,
  type TeamPolicy,
  type TeamTemplate,
  type TeamTemplateEndpoint,
  type TeamTemplateInput,
  teamTemplateFile,
  teamTemplateFromFile,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { ApiClientError, createClient } from '../client.ts'
import { columnize } from '../columnize.ts'
import {
  apiPath,
  askFirst,
  jsonFlag,
  positional,
  printJson,
  teamArg,
  yesFlag,
} from '../command-helpers.ts'
import { UsageError } from '../errors.ts'
import { leaveAboutYouOut } from '../team-about-you.ts'
import { edgeMaySend } from './team-policy.ts'

const templateArg = positional('Template id')

function endpointLabel(template: TeamTemplate, end: TeamTemplateEndpoint): string {
  return end === 'outside' ? 'outside' : `${end}:${template.slots[end]?.agentName ?? '?'}`
}

function printTemplate(template: TeamTemplate): void {
  console.log(`# ${template.id} — ${template.name}`)
  console.log(`mode:  ${template.policyMode}`)
  // A server from before 0.70.1 does not say.
  if (template.readsAboutYou === false) {
    console.log('about you: a Team made from it does not read About you')
  }
  if (template.slots.length) {
    console.log('')
    for (const line of columnize([
      ['slot', 'Agent template', 'Agent name', 'model', 'reasoning'],
      ...template.slots.map((slot, index) => [
        String(index),
        slot.profileId,
        slot.agentName,
        slot.modelOverride ?? '-',
        slot.reasoningLevel ?? '-',
      ]),
    ]))
      console.log(line)
  } else console.log('slots: (none)')
  if (template.edges.length) {
    console.log('')
    for (const line of columnize([
      ['from', 'to', 'may send'],
      ...template.edges.map((edge) => [
        endpointLabel(template, edge.from),
        endpointLabel(template, edge.to),
        edgeMaySend(edge),
      ]),
    ]))
      console.log(line)
  }
}

/**
 * The file `export` printed, as the API takes it (`teamTemplateFromFile`, which the web UI's Import
 * uses too); what is wrong with it is said, never thrown as something else.
 */
function fromDocument(text: string): TeamTemplateInput & { id: string } {
  let file: unknown
  try {
    file = JSON.parse(text)
  } catch (error) {
    throw new UsageError(`the file is not JSON: ${(error as Error).message}`)
  }
  const read = teamTemplateFromFile(file)
  if ('problem' in read) throw new UsageError(read.problem)
  return read.input
}

const list = defineCommand({
  meta: { name: 'list', description: 'List Team templates' },
  args: { json: jsonFlag },
  async run({ args }) {
    const rows = await createClient().get<TeamTemplate[]>('/api/team-templates')
    if (args.json) return printJson(rows)
    if (!rows.length) return console.log('(no Team templates)')
    for (const line of columnize([
      ['id', 'slots', 'mode', 'name'],
      ...rows.map((row) => [row.id, String(row.slots.length), row.policyMode, row.name]),
    ]))
      console.log(line)
  },
})

const show = defineCommand({
  meta: { name: 'show', description: 'Show a Team template' },
  args: { id: templateArg, json: jsonFlag },
  async run({ args }) {
    const template = await createClient().get<TeamTemplate>(apiPath('team-templates', args.id))
    if (args.json) printJson(template)
    else printTemplate(template)
  },
})

const create = defineCommand({
  meta: { name: 'create', description: 'Create an empty Team template' },
  args: {
    id: positional('Template slug'),
    name: { type: 'string', description: 'Display name (defaults to the slug)' },
    'about-you': {
      type: 'boolean',
      default: true,
      description:
        'A Team made from it reads About you (default true); --no-about-you for Teams that work for someone else',
    },
  },
  async run({ args }) {
    const body: TeamTemplateInput = {
      id: args.id,
      name: args.name ?? args.id,
      ...(args['about-you'] === false ? { readsAboutYou: false } : {}),
    }
    const created = await createClient().post<TeamTemplate>('/api/team-templates', body)
    // A daemon from before 0.70.1 makes the template without the switch.
    if (args['about-you'] === false && created.readsAboutYou !== false) {
      throw new Error(
        `Team template ${created.id} was created, but this server runs a release before 0.70.1: its templates cannot say that their Teams leave About you out. Update Bazilion.`,
      )
    }
    console.log(`created Team template ${created.id}`)
  },
})

const exportCommand = defineCommand({
  meta: { name: 'export', description: 'Print a Team template as JSON for editing or import' },
  args: { id: templateArg },
  async run({ args }) {
    const template = await createClient().get<TeamTemplate>(apiPath('team-templates', args.id))
    printJson(teamTemplateFile(template))
  },
})

const importCommand = defineCommand({
  meta: {
    name: 'import',
    description: 'Create a Team template from JSON, or replace the one with the same id',
  },
  args: { file: positional('JSON from export') },
  async run({ args }) {
    const body = fromDocument(readFileSync(args.file, 'utf8'))
    const client = createClient()
    const exists = await client.get<TeamTemplate>(apiPath('team-templates', body.id)).then(
      () => true,
      (error: unknown) => {
        if (error instanceof ApiClientError && error.status === 404) return false
        throw error
      },
    )
    const saved = exists
      ? await client.put<TeamTemplate>(apiPath('team-templates', body.id), body)
      : await client.post<TeamTemplate>('/api/team-templates', body)
    console.log(
      `${exists ? 'replaced' : 'created'} Team template ${saved.id} (${saved.slots.length} slots, ${saved.edges.length} edges)`,
    )
  },
})

const rm = defineCommand({
  meta: { name: 'rm', description: 'Delete a Team template (spawned Teams are unaffected)' },
  args: { id: templateArg, yes: yesFlag },
  async run({ args }) {
    if (!(await askFirst(args.yes, `Delete Team template ${args.id}?`)))
      return console.log('nothing was changed')
    await createClient().del(apiPath('team-templates', args.id))
    console.log(`deleted Team template ${args.id}`)
  },
})

const spawn = defineCommand({
  meta: {
    name: 'spawn',
    description: 'Spawn one Agent per slot into a Team; an unknown Team slug creates the Team',
  },
  args: {
    id: templateArg,
    team: positional('Target Team slug'),
    name: {
      type: 'string',
      description:
        'The name of the Team this creates (defaults to its slug); refused for a Team that exists',
    },
    'about-you-file': {
      type: 'string',
      description: "A newly created Team's own notes about you, read from this file",
    },
    'about-you': {
      type: 'boolean',
      description:
        'Whether a newly created Team reads About you: --about-you or --no-about-you; as the template says when neither is given',
    },
  },
  async run({ args }) {
    const body: SpawnTeamTemplateRequest = {
      teamId: args.team,
      ...(args.name !== undefined ? { teamName: args.name } : {}),
      ...(args['about-you-file'] ? { userMd: readFileSync(args['about-you-file'], 'utf8') } : {}),
      ...(typeof args['about-you'] === 'boolean' ? { readsAboutYou: args['about-you'] } : {}),
    }
    const client = createClient()
    // Only a Team that this makes takes the switch: whether it is there already is asked first,
    // for a daemon from before 0.70.1, which makes the Team without hearing the switch.
    const makesTheTeam =
      args['about-you'] === false &&
      (await client.get<Team>(apiPath('teams', args.team)).then(
        () => false,
        (error: unknown) => {
          if (error instanceof ApiClientError && error.status === 404) return true
          throw error
        },
      ))
    const result = await client.post<SpawnTeamTemplateResponse>(
      apiPath('team-templates', args.id, 'spawn'),
      body,
    )
    if (makesTheTeam) {
      await leaveAboutYouOut(await client.get<Team>(apiPath('teams', result.team.teamId)))
    }
    console.log(
      `spawned ${result.agents.length} agent(s) into Team ${result.team.teamId}: ${result.agents.map((agent) => agent.name).join(', ')}`,
    )
  },
})

const save = defineCommand({
  meta: {
    name: 'save',
    description:
      'Save a live Team as a new template: its Agents as they are (an Agent template each), edges, mode, notes about you and whether it reads About you',
  },
  args: {
    team: teamArg,
    id: positional('New template id'),
    name: { type: 'string', description: 'Display name (defaults to the id)' },
    keep: {
      type: 'string',
      description:
        'Agents, by name or id and comma-separated, whose slot names the template they were spawned from instead of a new one',
    },
  },
  async run({ args }) {
    const client = createClient()
    const keep =
      args.keep
        ?.split(',')
        .map((entry) => entry.trim())
        .filter(Boolean) ?? []
    let keepTemplates: string[] | undefined
    if (keep.length > 0) {
      const { members } = await client.get<TeamPolicy>(apiPath('teams', args.team, 'policy'))
      keepTemplates = keep.map((given) => {
        const lower = given.toLowerCase()
        const found = members.filter(
          (agent) => agent.id === given || agent.name.toLowerCase() === lower,
        )
        if (found.length !== 1) {
          throw new UsageError(
            `--keep: ${given} is ${found.length === 0 ? 'not' : 'more than one'} Agent of ${args.team}`,
          )
        }
        return (found[0] as (typeof members)[number]).id
      })
    }
    const body: SaveTeamAsTemplateRequest = {
      id: args.id,
      name: args.name ?? args.id,
      ...(keepTemplates ? { keepTemplates } : {}),
    }
    const saved = await client.post<TeamTemplate>(
      apiPath('teams', args.team, 'policy', 'save-as-template'),
      body,
    )
    console.log(`saved Team ${args.team} as template ${saved.id} (${saved.slots.length} slots)`)
    for (const slot of saved.slots) {
      console.log(`  ${slot.agentName}\tfrom Agent template ${slot.profileId}`)
    }
  },
})

export const teamTemplateCommand = defineCommand({
  meta: { name: 'team-template', description: 'Reusable Team rosters with their allow edges' },
  subCommands: {
    list,
    show,
    create,
    export: exportCommand,
    import: importCommand,
    rm,
    spawn,
    save,
  },
})
