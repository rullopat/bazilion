import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import type {
  ImportSkillsRequest,
  ImportSkillsResponse,
  ResolvedSkillsResponse,
  SetSkillRequest,
  SkillDetail,
  SkillInfo,
  SkillScanFinding,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import { columnize } from '../columnize.ts'
import {
  apiPath,
  askFirst,
  findingLines,
  givenText,
  positional,
  printRows,
  printText,
  rawFlag,
  terminalSafe,
  textFlags,
  yesFlag,
} from '../command-helpers.ts'
import { explainScanBlock } from '../errors.ts'

/** A cell of a list: one line, with nothing that drives the terminal or looks like another row. */
const cell = (value: string) => terminalSafe(value).replace(/\s+/g, ' ').trim()

/** "written by Rosa (Content)", for a skill an Agent wrote for itself. */
function writtenBy(skill: SkillInfo): string | null {
  if (!skill.author) return null
  const { name, teamName } = skill.author
  return `written by ${cell(name)} (${teamName === null ? 'an Agent that is gone' : cell(teamName)})`
}

const day = (at: number) => new Date(at).toISOString().slice(0, 10)

function printFindings(title: string, findings: Record<string, SkillScanFinding[]>): void {
  const flagged = Object.entries(findings).filter(([, list]) => list.length > 0)
  if (flagged.length === 0) return
  console.log('')
  console.log(title)
  for (const [name, list] of flagged) {
    console.log(`${name}:`)
    for (const line of findingLines(list)) console.log(`  ${line}`)
  }
}

const listCmd = defineCommand({
  meta: {
    name: 'list',
    description:
      'List the skills in the library (or those attached to an agent), with the Agent that wrote each one an Agent wrote',
  },
  args: {
    agent: { type: 'string', description: 'Filter to skills attached to this agent' },
  },
  async run({ args }) {
    const client = createClient()

    if (args.agent) {
      const set = await client.get<ResolvedSkillsResponse>(apiPath('agents', args.agent, 'skills'))
      if (set.resolved.length === 0 && set.missing.length === 0) {
        console.log('(no skills attached to this agent)')
        return
      }
      for (const line of columnize(
        set.resolved.map((s) => [cell(s.name), cell(s.description), writtenBy(s) ?? '']),
      )) {
        console.log(line)
      }
      for (const m of set.missing) console.log(`(missing: ${m.name} — ${m.reason})`)
      return
    }

    const skills = await client.get<SkillInfo[]>('/api/skills')
    printRows(
      skills.map((s) => [
        cell(s.name),
        s.parseError ? `(parse error: ${cell(s.parseError)})` : cell(s.description),
        writtenBy(s) ?? '',
      ]),
      '(no skills installed; use "bazilion skill import" to add some)',
    )
    printFindings(
      'scan findings:',
      Object.fromEntries(skills.map((s) => [s.name, s.scanFindings ?? []])),
    )
  },
})

const importCmd = defineCommand({
  meta: {
    name: 'import',
    description: 'Import skills from openclaw, a directory, or a local .zip archive',
  },
  args: {
    from: {
      type: 'string',
      required: true,
      description:
        'Source: "openclaw", a filesystem path on the server, or a local .zip file to upload',
    },
    force: {
      type: 'boolean',
      description: 'Overwrite existing skills and import despite scan findings',
    },
  },
  async run({ args }) {
    const client = createClient()

    // Auto-detect local .zip uploads: if `--from` points at an existing local
    // file ending in .zip, stream it to the server as multipart. Otherwise
    // send the source as JSON (the server reads openclaw or a server-side path).
    const absFrom = resolve(args.from)
    const isLocalZip =
      args.from.toLowerCase().endsWith('.zip') && existsSync(absFrom) && statSync(absFrom).isFile()

    let request: Promise<ImportSkillsResponse>
    if (isLocalZip) {
      const form = new FormData()
      form.set(
        'file',
        new File([readFileSync(absFrom)], basename(absFrom), { type: 'application/zip' }),
      )
      if (args.force) form.set('force', 'true')
      request = client.postMultipart<ImportSkillsResponse>('/api/skills/import', form)
    } else {
      const body: ImportSkillsRequest = { source: args.from, force: args.force }
      request = client.post<ImportSkillsResponse>('/api/skills/import', body)
    }
    const result = await request.catch(explainScanBlock('--force'))

    if (result.imported.length === 0 && result.skipped.length === 0) {
      console.log('(nothing to import)')
      return
    }
    for (const name of result.imported) console.log(`imported ${name}`)
    for (const s of result.skipped) console.log(`skipped ${s.name}: ${s.reason}`)
    printFindings('confirmed scan findings:', result.findings ?? {})
  },
})

const showCmd = defineCommand({
  meta: {
    name: 'show',
    description: "Print a skill's SKILL.md, and who wrote it when an Agent did",
  },
  args: {
    name: positional('Skill name'),
    raw: rawFlag,
  },
  async run({ args }) {
    const skill = await createClient().get<SkillDetail>(apiPath('skills', args.name))
    if (!args.raw) {
      const facts = [
        ...(skill.author
          ? [`${writtenBy(skill)} on ${day(skill.author.writtenAt)}`]
          : skill.importedAt !== null
            ? [`imported on ${day(skill.importedAt)}${skill.source ? ` from ${skill.source}` : ''}`]
            : []),
        ...(skill.changedAt !== null && skill.changedAt !== skill.author?.writtenAt
          ? [`changed on ${day(skill.changedAt)}`]
          : []),
      ]
      console.error(`# ${skill.name}${facts.length > 0 ? `: ${facts.join(', ')}` : ''}`)
      for (const line of findingLines(skill.scanFindings ?? [])) console.error(`# ${line}`)
    }
    // A skill's text may be an Agent's or a stranger's: nothing in it drives the terminal.
    printText(skill.content, args.raw)
  },
})

const setCmd = defineCommand({
  meta: {
    name: 'set',
    description:
      "Replace a skill's SKILL.md, frontmatter included (from --file, --from-stdin, or inline text)",
  },
  args: {
    name: positional('Skill name'),
    ...textFlags,
    force: { type: 'boolean', description: 'Save despite scan findings' },
  },
  async run({ args }) {
    const body: SetSkillRequest = { content: await givenText(args), force: args.force }
    const skill = await createClient()
      .put<SkillInfo>(apiPath('skills', args.name), body)
      .catch(explainScanBlock('--force'))
    console.log(`updated skill ${skill.name}; Agents that have it read it from their next turn`)
    printFindings('confirmed scan findings:', { [skill.name]: skill.scanFindings ?? [] })
  },
})

const rmCmd = defineCommand({
  meta: {
    name: 'rm',
    description: 'Remove a skill from the library and from every Agent that has it',
  },
  args: { name: positional('Skill name'), yes: yesFlag },
  async run({ args }) {
    const question = `Delete skill ${args.name}, for every Agent that has it?`
    if (!(await askFirst(args.yes, question))) return console.log('nothing was changed')
    await createClient().del(apiPath('skills', args.name))
    console.log(`removed skill ${args.name}`)
  },
})

export const skillCommand = defineCommand({
  meta: { name: 'skill', description: 'Manage the skill library' },
  subCommands: {
    list: listCmd,
    show: showCmd,
    set: setCmd,
    import: importCmd,
    rm: rmCmd,
  },
})
