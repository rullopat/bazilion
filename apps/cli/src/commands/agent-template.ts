import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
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
import { createClient } from '../client.ts'
import {
  apiPath,
  askFirst,
  givenText,
  positional,
  printRows,
  textFlags,
  yesFlag,
} from '../command-helpers.ts'
import { UsageError } from '../errors.ts'

const templateArg = positional('Agent template id')

function splitCsv(v: string | undefined): string[] | undefined {
  if (!v) return undefined
  const out = v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return out.length > 0 ? out : undefined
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
  },
  async run({ args }) {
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
      identity: readTemplate(args['identity-file']),
      bootstrap: args['skip-bootstrap'] ? null : readTemplate(args['bootstrap-file']),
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
    console.log(`skills mode:    ${loaded.profile.skillsMode}`)
    console.log(
      `default skills: ${
        loaded.defaultSkills.length === 0 ? '(none)' : loaded.defaultSkills.join(', ')
      }`,
    )
    console.log(`bootstrap: ${loaded.files.bootstrap !== null ? 'yes' : 'no'}`)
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
    const tmpPath = join(tmpdir(), `bazilion-${args.id}-${file}-${randomBytes(4).toString('hex')}`)
    writeFileSync(tmpPath, content)
    try {
      const editor = process.env.EDITOR ?? process.env.VISUAL ?? 'vi'
      const code: number = await new Promise((resolve, reject) => {
        const child = spawn(editor, [tmpPath], { stdio: 'inherit' })
        child.on('error', reject)
        child.on('close', (c) => resolve(c ?? 0))
      })
      if (code !== 0) throw new Error(`editor exited with code ${code}`)
      const updated = readFileSync(tmpPath, 'utf8')
      if (updated === content) {
        console.log('(no changes)')
        return
      }
      const body: PutFileRequest = { content: updated }
      await client.put(path, body)
      console.log(`saved ${file}`)
    } finally {
      rmSync(tmpPath, { force: true })
    }
  },
})

const fileCmd = defineCommand({
  meta: {
    name: 'file',
    description: "An Agent template's files: SOUL.md, IDENTITY.md, BOOTSTRAP.md",
  },
  subCommands: { show: fileShowCmd, set: fileSetCmd, edit: fileEditCmd },
})

const editCmd = defineCommand({
  meta: {
    name: 'edit',
    description: "Change an Agent template's settings (name, model, skills-mode, skills)",
  },
  args: {
    id: templateArg,
    name: { type: 'string', description: 'New display name' },
    model: { type: 'string', description: 'New default model' },
    'skills-mode': {
      type: 'string',
      description: "Switch to 'all' or 'selected'",
    },
    skills: { type: 'string', description: 'Replacement default skills, comma-separated' },
  },
  async run({ args }) {
    const body: UpdateProfileRequest = {}
    if (args.name !== undefined) body.name = args.name
    if (args.model !== undefined) body.defaultModel = args.model
    const mode = parseSkillsMode(args['skills-mode'])
    if (mode !== undefined) body.skillsMode = mode
    if (args.skills !== undefined) body.defaultSkills = splitCsv(args.skills) ?? []
    if (Object.keys(body).length === 0) {
      throw new UsageError(
        'nothing to change: give at least one of --name, --model, --skills-mode, --skills',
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

export const agentTemplateCommand = defineCommand({
  meta: { name: 'agent-template', description: 'The templates Agents are made from' },
  subCommands: {
    create: createCmd,
    list: listCmd,
    show: showCmd,
    edit: editCmd,
    file: fileCmd,
    rm: rmCmd,
  },
})
