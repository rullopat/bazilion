import { readFileSync } from 'node:fs'
import type {
  AgentAsTemplate,
  CreateProfileRequest,
  FileContentResponse,
  LoadedProfile,
  Profile,
  ProfileFileName,
  PutFileRequest,
  SkillsMode,
  UpdateProfileRequest,
} from '@bazilion/api-types'
import { PROFILE_FILES } from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { ABILITY_ARGS, abilityFlags, abilityLines } from '../ability-choices.ts'
import { createClient } from '../client.ts'
import {
  agentArg,
  apiPath,
  askFirst,
  editInEditor,
  givenText,
  positional,
  printRows,
  textFlags,
  yesFlag,
} from '../command-helpers.ts'
import { UsageError } from '../errors.ts'
import { agentTemplateScheduleCommand, scheduleSpec } from './agent-template-schedule.ts'

const templateArg = positional('Agent template id')

export function splitCsv(v: string | undefined): string[] | undefined {
  if (!v) return undefined
  const out = v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return out.length > 0 ? out : undefined
}

/** What its Agents start with besides files and skills, as `bazilion agent edit` names them. */
const MODEL_CHOICE_ARGS = {
  'fallback-model': {
    type: 'string',
    description:
      'The model its Agents fall back to when a provider refuses a reply: provider:model, off for none, or "" for Setup\'s',
  },
  reasoning: {
    type: 'string',
    description:
      'Reasoning level its Agents start with: default (the model’s own)|off|minimal|low|medium|high|xhigh|max',
  },
  ...ABILITY_ARGS,
} as const

function modelChoices(
  args: {
    'fallback-model'?: string
    reasoning?: string
  },
  rawArgs: readonly string[],
): Pick<UpdateProfileRequest, 'fallbackModel' | 'reasoningLevel' | 'abilityModels'> {
  const abilityModels = abilityFlags(rawArgs)
  return {
    ...(abilityModels ? { abilityModels } : {}),
    ...(args['fallback-model'] !== undefined
      ? { fallbackModel: args['fallback-model'] === '' ? null : args['fallback-model'] }
      : {}),
    ...(args.reasoning !== undefined
      ? { reasoningLevel: args.reasoning as UpdateProfileRequest['reasoningLevel'] }
      : {}),
  }
}

function parseSkillsMode(v: string | undefined): SkillsMode | undefined {
  if (v === undefined) return undefined
  if (v === 'all' || v === 'selected') return v
  throw new Error(`--skills-mode must be 'all' or 'selected', got '${v}'`)
}

const createCmd = defineCommand({
  meta: { name: 'create', description: 'Create an Agent template' },
  args: {
    id: positional('Agent template id, a slug'),
    name: { type: 'string', description: 'Display name (defaults to slug)' },
    model: {
      type: 'string',
      required: true,
      description: 'Default model, e.g. anthropic:claude-opus-4-8',
    },
    'skills-mode': {
      type: 'string',
      description: "'all' (attach every discovered skill) or 'selected' (default)",
    },
    skills: {
      type: 'string',
      description: 'Default skills, comma-separated (skills-mode=selected)',
    },
    'soul-file': {
      type: 'string',
      description: 'Path to custom SOUL.md content (defaults to the built-in template)',
    },
    'role-file': {
      type: 'string',
      description:
        'Path to ROLE.md content: what its Agents do and the rules they keep (empty without it)',
    },
    'identity-file': {
      type: 'string',
      description: 'Path to custom IDENTITY.md content (defaults to the built-in template)',
    },
    'bootstrap-file': {
      type: 'string',
      description: 'Path to custom BOOTSTRAP.md content (defaults to the built-in template)',
    },
    'skip-bootstrap': {
      type: 'boolean',
      description: 'Skip the bootstrap file entirely (no first-run intro)',
    },
    ...MODEL_CHOICE_ARGS,
  },
  async run({ args, rawArgs }) {
    const skillsMode = parseSkillsMode(args['skills-mode'])
    const readTemplate = (path: string | undefined): string | undefined =>
      path ? readFileSync(path, 'utf8') : undefined
    const body: CreateProfileRequest = {
      id: args.id,
      name: args.name,
      defaultModel: args.model,
      skillsMode,
      defaultSkills: splitCsv(args.skills),
      soul: readTemplate(args['soul-file']),
      role: readTemplate(args['role-file']),
      identity: readTemplate(args['identity-file']),
      bootstrap: args['skip-bootstrap'] ? null : readTemplate(args['bootstrap-file']),
      ...modelChoices(args, rawArgs),
    }
    const profile = await createClient().post<Profile>('/api/profiles', body)
    console.log(`created Agent template ${profile.id} at ${profile.dir}`)
  },
})

const listCmd = defineCommand({
  meta: { name: 'list', description: 'List Agent templates' },
  async run() {
    const list = await createClient().get<Profile[]>('/api/profiles')
    printRows(
      list.map((p) => [p.id, p.defaultModel, p.name]),
      '(no Agent templates)',
    )
  },
})

const showCmd = defineCommand({
  meta: { name: 'show', description: 'Show an Agent template' },
  args: { id: templateArg },
  async run({ args }) {
    const loaded = await createClient().get<LoadedProfile>(apiPath('profiles', args.id))
    console.log(`# ${loaded.profile.id}`)
    console.log(`name:           ${loaded.profile.name}`)
    console.log(`dir:            ${loaded.profile.dir}`)
    console.log(`default model:  ${loaded.profile.defaultModel}`)
    console.log(`fallback model: ${loaded.profile.fallbackModel ?? "(Setup's)"}`)
    for (const line of abilityLines(loaded.profile.abilityModels)) console.log(line)
    console.log(`reasoning:      ${loaded.profile.reasoningLevel}`)
    console.log(`skills mode:    ${loaded.profile.skillsMode}`)
    console.log(
      `default skills: ${
        loaded.defaultSkills.length === 0 ? '(none)' : loaded.defaultSkills.join(', ')
      }`,
    )
    console.log(`bootstrap: ${loaded.files.bootstrap !== null ? 'yes' : 'no'}`)
    console.log(
      `schedules: ${
        loaded.schedules.length === 0
          ? '(none)'
          : loaded.schedules
              .map((schedule) => `${scheduleSpec(schedule)}${schedule.enabled ? '' : ' (paused)'}`)
              .join(', ')
      }`,
    )
    if (loaded.identity) {
      const fields = Object.entries(loaded.identity)
        .filter(([, v]) => typeof v === 'string' && v.length > 0)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')
      if (fields) console.log(`identity:  ${fields}`)
    }
  },
})

const fileNameArg = {
  type: 'positional',
  required: false,
  default: 'SOUL.md',
  description: `${PROFILE_FILES.join(', ')} (default SOUL.md)`,
} as const

function templateFile(name: string): ProfileFileName {
  if (!(PROFILE_FILES as readonly string[]).includes(name)) {
    throw new UsageError(
      `no such file of a template: ${name}. Its files: ${PROFILE_FILES.join(', ')}`,
    )
  }
  return name as ProfileFileName
}

const fileShowCmd = defineCommand({
  meta: { name: 'show', description: "Print one of an Agent template's files" },
  args: { id: templateArg, name: fileNameArg },
  async run({ args }) {
    const file = templateFile(args.name)
    const { content } = await createClient().get<FileContentResponse>(
      apiPath('profiles', args.id, 'files', file),
    )
    process.stdout.write(content)
  },
})

const fileSetCmd = defineCommand({
  meta: {
    name: 'set',
    description:
      "Replace one of an Agent template's files (from --file, --from-stdin, or inline text)",
  },
  args: {
    id: templateArg,
    name: { ...fileNameArg, required: true, default: undefined },
    ...textFlags,
  },
  async run({ args }) {
    const file = templateFile(args.name)
    const body: PutFileRequest = { content: await givenText(args) }
    await createClient().put(apiPath('profiles', args.id, 'files', file), body)
    console.log(`saved ${file} of Agent template ${args.id}`)
  },
})

const fileEditCmd = defineCommand({
  meta: { name: 'edit', description: "Open one of an Agent template's files in $EDITOR" },
  args: { id: templateArg, name: fileNameArg },
  async run({ args }) {
    const file = templateFile(args.name)
    const client = createClient()
    const path = apiPath('profiles', args.id, 'files', file)
    const { content } = await client.get<FileContentResponse>(path)
    const updated = await editInEditor(content, file)
    if (updated === content) {
      console.log('(no changes)')
      return
    }
    const body: PutFileRequest = { content: updated }
    await client.put(path, body)
    console.log(`saved ${file}`)
  },
})

const fileCmd = defineCommand({
  meta: {
    name: 'file',
    description: "An Agent template's files: SOUL.md, ROLE.md, IDENTITY.md, BOOTSTRAP.md",
  },
  subCommands: { show: fileShowCmd, set: fileSetCmd, edit: fileEditCmd },
})

const editCmd = defineCommand({
  meta: {
    name: 'edit',
    description:
      "Change an Agent template's settings (name, model, fallback model, models of the other abilities, reasoning, skills-mode, skills)",
  },
  args: {
    id: templateArg,
    name: { type: 'string', description: 'New display name' },
    model: { type: 'string', description: 'New default model' },
    ...MODEL_CHOICE_ARGS,
    'skills-mode': {
      type: 'string',
      description: "Switch to 'all' or 'selected'",
    },
    skills: { type: 'string', description: 'Replacement default skills, comma-separated' },
  },
  async run({ args, rawArgs }) {
    const body: UpdateProfileRequest = { ...modelChoices(args, rawArgs) }
    if (args.name !== undefined) body.name = args.name
    if (args.model !== undefined) body.defaultModel = args.model
    const mode = parseSkillsMode(args['skills-mode'])
    if (mode !== undefined) body.skillsMode = mode
    if (args.skills !== undefined) body.defaultSkills = splitCsv(args.skills) ?? []
    if (Object.keys(body).length === 0) {
      throw new UsageError(
        'nothing to change: give at least one of --name, --model, --fallback-model, --ability, --ability-fallback, --reasoning, --skills-mode, --skills',
      )
    }
    const profile = await createClient().patch<Profile>(apiPath('profiles', args.id), body)
    console.log(`changed Agent template ${profile.id}`)
  },
})

const rmCmd = defineCommand({
  meta: { name: 'rm', description: 'Delete an Agent template and its files, for good' },
  args: { id: templateArg, yes: yesFlag },
  async run({ args }) {
    const question = `Delete Agent template ${args.id} and its files, for good?`
    if (!(await askFirst(args.yes, question))) return console.log('nothing was changed')
    await createClient().del(apiPath('profiles', args.id))
    console.log(`deleted Agent template ${args.id}`)
  },
})

/**
 * The template an Agent becomes with what the save page ticks at first: all its skills but those
 * it wrote, its repeating schedules but those it set for itself, no BOOTSTRAP.md. Also what it
 * left out, to say so.
 */
export function templateFromAgent(
  draft: AgentAsTemplate,
  choices: {
    id: string
    name?: string
    skills?: string[]
    schedules?: boolean
    bootstrap?: boolean
  },
): { body: CreateProfileRequest; leftSkills: string[]; itsOwnSchedules: number } {
  const skills =
    choices.skills ?? draft.skills.filter((skill) => !skill.writtenByIt).map((skill) => skill.name)
  // One it set for itself would reach each new Agent as yours: added by hand if wanted.
  const schedules =
    choices.schedules === false
      ? []
      : draft.schedules
          .filter((schedule) => !schedule.setByIt)
          .map(({ setByIt: _, ...schedule }) => schedule)
  return {
    body: {
      id: choices.id,
      name: choices.name ?? draft.name,
      defaultModel: draft.defaultModel,
      reasoningLevel: draft.reasoningLevel,
      fallbackModel: draft.fallbackModel,
      abilityModels: draft.abilityModels,
      skillsMode: 'selected',
      defaultSkills: skills,
      soul: draft.files.soul,
      role: draft.files.role,
      identity: draft.files.identity,
      // Omitted, the daemon writes the built-in one.
      ...(choices.bootstrap ? {} : { bootstrap: null }),
      schedules,
    },
    leftSkills: draft.skills.filter((skill) => !skills.includes(skill.name)).map((s) => s.name),
    itsOwnSchedules: choices.schedules === false ? 0 : draft.schedules.length - schedules.length,
  }
}

/** What a template made from an Agent left out, a line each. */
export function leftOut(
  draft: AgentAsTemplate,
  made: { leftSkills: string[]; itsOwnSchedules: number },
  templateId: string,
): string[] {
  return [
    ...(made.leftSkills.length > 0 ? [`left out the skills: ${made.leftSkills.join(', ')}`] : []),
    ...(made.itsOwnSchedules > 0
      ? [
          `left out ${made.itsOwnSchedules} schedule(s) ${draft.name} set for itself: add one with \`bazilion agent-template schedule add ${templateId}\``,
        ]
      : []),
    ...(draft.onceSchedules > 0
      ? [`left out ${draft.onceSchedules} one-time schedule(s): a template's schedules repeat`]
      : []),
  ]
}

const saveCmd = defineCommand({
  meta: {
    name: 'save',
    description:
      'Save an Agent as a new template: its files, models, fallbacks, reasoning, skills and repeating schedules',
  },
  args: {
    agent: agentArg,
    id: positional('New Agent template id, a slug'),
    name: { type: 'string', description: "Display name (defaults to the Agent's name)" },
    skills: {
      type: 'string',
      description:
        'The skills it attaches, comma-separated, "" for none (default: all but those the Agent wrote for itself)',
    },
    schedules: {
      type: 'boolean',
      default: true,
      description:
        'Take its interval and cron schedules but those it set for itself (default true); --no-schedules to leave them',
    },
    bootstrap: {
      type: 'boolean',
      description: 'Add the built-in BOOTSTRAP.md, so that its Agents ask who they are',
    },
  },
  async run({ args }) {
    const client = createClient()
    const draft = await client.get<AgentAsTemplate>(apiPath('agents', args.agent, 'as-template'))
    const made = templateFromAgent(draft, {
      id: args.id,
      ...(args.name !== undefined ? { name: args.name } : {}),
      ...(args.skills !== undefined ? { skills: splitCsv(args.skills) ?? [] } : {}),
      schedules: args.schedules !== false,
      bootstrap: Boolean(args.bootstrap),
    })
    const profile = await client.post<Profile>('/api/profiles', made.body)
    console.log(`saved ${draft.name} as Agent template ${profile.id} at ${profile.dir}`)
    for (const line of leftOut(draft, made, profile.id)) console.log(line)
  },
})

export const agentTemplateCommand = defineCommand({
  meta: { name: 'agent-template', description: 'The templates Agents are made from' },
  subCommands: {
    create: createCmd,
    list: listCmd,
    show: showCmd,
    edit: editCmd,
    save: saveCmd,
    file: fileCmd,
    schedule: agentTemplateScheduleCommand,
    rm: rmCmd,
  },
})
