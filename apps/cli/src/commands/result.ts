import { closeSync, fsyncSync, openSync, unlinkSync, writeFileSync } from 'node:fs'
import type { AgentResult, ResultListResponse } from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import { columnize } from '../columnize.ts'
import { apiPath, askFirst, jsonFlag, positional, printJson, yesFlag } from '../command-helpers.ts'
import { UsageError } from '../errors.ts'

const idArg = positional('Result id')

const list = defineCommand({
  meta: { name: 'list', description: 'List saved results' },
  args: {
    team: { type: 'string', description: 'Only results of this Team' },
    agent: { type: 'string', description: 'Only results of this Agent (id, prefix or name)' },
    conversation: { type: 'string', description: 'Only results delivered in this conversation' },
    limit: { type: 'string', default: '50', description: 'Page size' },
    offset: { type: 'string', default: '0', description: 'Results to skip' },
    json: jsonFlag,
  },
  async run({ args }) {
    const query = new URLSearchParams({ limit: args.limit, offset: args.offset })
    if (args.team) query.set('teamId', args.team)
    if (args.agent) query.set('agentId', args.agent)
    if (args.conversation) query.set('conversationId', args.conversation)
    const body = await createClient().get<ResultListResponse>(`/api/results?${query}`)
    if (args.json) return printJson(body)
    if (!body.results.length) return console.log('(no saved results)')
    for (const line of columnize([
      ['id', 'filename', 'bytes', 'team', 'agent', 'created'],
      ...body.results.map((r) => [
        r.id,
        r.name,
        String(r.byteLength),
        r.teamId,
        r.agentId,
        new Date(r.createdAt).toISOString(),
      ]),
    ]))
      console.log(line)
    console.log(`${body.offset + 1}–${body.offset + body.results.length} of ${body.total}`)
  },
})

const show = defineCommand({
  meta: { name: 'show', description: 'Show a saved result: who saved it, where and when' },
  args: { id: idArg, json: jsonFlag },
  async run({ args }) {
    const { result } = await createClient().get<{ result: AgentResult }>(
      apiPath('results', args.id),
    )
    if (args.json) return printJson(result)
    console.log(`# ${result.name} (${result.id})`)
    console.log(`type:          ${result.mimeType}, ${result.byteLength} bytes`)
    console.log(`team:          ${result.teamId}`)
    console.log(`agent:         ${result.agentId}`)
    console.log(`conversation:  ${result.conversationId}`)
    if (result.model) console.log(`made by:       ${result.model}`)
    console.log(`saved:         ${new Date(result.createdAt).toISOString()}`)
  },
})

const download = defineCommand({
  meta: {
    name: 'download',
    description:
      'Download a saved result, or every one of a Team, an Agent or a conversation as one zip, to a new file',
  },
  args: {
    id: {
      type: 'positional',
      required: false,
      description: 'Result id (or --team, --agent, --conversation)',
    },
    team: { type: 'string', description: 'Every result of this Team, as a zip' },
    agent: { type: 'string', description: 'Every result of this Agent, as a zip' },
    conversation: {
      type: 'string',
      description: 'Every result delivered in this conversation, as a zip',
    },
    output: {
      type: 'string',
      required: true,
      description: 'Destination path (a .zip for several); existing files are never overwritten',
    },
  },
  async run({ args }) {
    const query = new URLSearchParams()
    if (args.team) query.set('teamId', args.team)
    if (args.agent) query.set('agentId', args.agent)
    if (args.conversation) query.set('conversationId', args.conversation)
    if (args.id && query.size > 0) {
      throw new UsageError('give a result id, or --team, --agent or --conversation, not both')
    }
    if (!args.id && query.size === 0) {
      throw new UsageError('give a result id, or --team, --agent or --conversation')
    }
    const bytes = await createClient().binary(
      args.id ? apiPath('results', args.id, 'download') : `/api/results/archive?${query}`,
    )
    saveNew(args.output, bytes)
    console.log(`Saved ${bytes.byteLength} bytes to ${args.output}`)
  },
})

/** Write bytes to a new file; an existing file is never overwritten. */
function saveNew(path: string, bytes: Uint8Array): void {
  const fd = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(fd, bytes)
    fsyncSync(fd)
  } catch (error) {
    closeSync(fd)
    unlinkSync(path)
    throw error
  }
  closeSync(fd)
}

const rm = defineCommand({
  meta: { name: 'rm', description: 'Delete a saved result' },
  args: { id: idArg, yes: yesFlag },
  async run({ args }) {
    if (!(await askFirst(args.yes, `Delete the saved file ${args.id}, for good?`)))
      return console.log('nothing was changed')
    await createClient().del(apiPath('results', args.id))
    console.log('Saved file deleted.')
  },
})

export const resultCommand = defineCommand({
  meta: { name: 'result', description: 'Find, download and delete saved Agent results' },
  subCommands: {
    list,
    show,
    download,
    rm,
  },
})
