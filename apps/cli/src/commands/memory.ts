import type {
  DescribeMemoryFolderRequest,
  MemoryEntry,
  MemoryFolder,
  MemoryHit,
  MemoryModel,
  MemorySearchMethod,
  MemorySearchStatus,
} from '@bazilion/api-types'
import { graphicsProcessorName } from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import { apiPath, askFirst, positional, teamArg, yesFlag } from '../command-helpers.ts'
import { collectFlagValues } from '../repeatable-args.ts'

const keyArg = positional("Memory key (a note's path among the Team's notes, ending in .md)")

/** A key's slashes stay path separators. */
const entryPath = (team: string, key: string) => apiPath('teams', team, 'memory', ...key.split('/'))

const writeCmd = defineCommand({
  meta: { name: 'write', description: "Write an entry into a team's shared memory" },
  args: { team: teamArg, key: keyArg, content: positional('Content to write') },
  async run({ args }) {
    const entry = await createClient().put<MemoryEntry>(entryPath(args.team, args.key), {
      content: args.content,
    })
    console.log(`wrote ${entry.key} (${entry.content.length} bytes)`)
  },
})

const readCmd = defineCommand({
  meta: { name: 'show', description: "Print an entry of a team's shared memory" },
  args: { team: teamArg, key: keyArg },
  async run({ args }) {
    const entry = await createClient().get<MemoryEntry>(entryPath(args.team, args.key))
    console.log(entry.content)
  },
})

const searchCmd = defineCommand({
  meta: { name: 'search', description: "Search a team's shared memory" },
  args: {
    team: teamArg,
    query: positional('Search terms'),
    limit: { type: 'string', description: 'Max results (default 10)' },
    where: {
      type: 'string',
      description:
        'Only notes whose front matter has this field=value (repeat it: every field must match; a field named twice matches either value)',
    },
  },
  async run({ args, rawArgs }) {
    const limit = args.limit ? Number.parseInt(args.limit, 10) : 10
    const params = new URLSearchParams({ q: args.query, limit: String(limit) })
    for (const where of collectFlagValues(rawArgs, 'where')) params.append('where', where)
    const hits = await createClient().get<MemoryHit[]>(
      `${apiPath('teams', args.team, 'memory', 'search')}?${params}`,
    )
    if (hits.length === 0) {
      console.log('(no matches)')
      return
    }
    for (const h of hits) {
      console.log(`${h.key}:${h.line}\t${h.snippet.replaceAll('\n', ' ')}`)
      if (h.folder) console.log(`\t(folder: ${h.folder.replaceAll('\n', ' ')})`)
    }
  },
})

const folderPath = (team: string) => apiPath('teams', team, 'memory-folders')

function printFolders(folders: MemoryFolder[]): void {
  if (folders.length === 0) console.log('(no folder is described)')
  for (const folder of folders) console.log(`${folder.path}\t${folder.description}`)
}

const folderListCmd = defineCommand({
  meta: { name: 'list', description: "What each described folder of a team's memory holds" },
  args: { team: teamArg },
  async run({ args }) {
    printFolders(await createClient().get<MemoryFolder[]>(folderPath(args.team)))
  },
})

const folderSetCmd = defineCommand({
  meta: {
    name: 'set',
    description: 'Say what a folder holds: every search hit in it carries the description',
  },
  args: {
    team: teamArg,
    folder: positional('The folder, such as recipes/ (or / for the whole memory)'),
    description: positional('What it holds'),
  },
  async run({ args }) {
    const body: DescribeMemoryFolderRequest = { path: args.folder, description: args.description }
    printFolders(await createClient().put<MemoryFolder[]>(folderPath(args.team), body))
  },
})

const folderRemoveCmd = defineCommand({
  meta: { name: 'remove', description: "Remove a folder's description" },
  args: { team: teamArg, folder: positional('The folder, such as recipes/') },
  async run({ args }) {
    const body: DescribeMemoryFolderRequest = { path: args.folder, description: null }
    printFolders(await createClient().put<MemoryFolder[]>(folderPath(args.team), body))
  },
})

const folderCmd = defineCommand({
  meta: { name: 'folder', description: "Describe the folders of a team's memory" },
  subCommands: { list: folderListCmd, set: folderSetCmd, remove: folderRemoveCmd },
})

const SEARCH_NAMES: Record<MemorySearchMethod, string> = {
  keywords: 'by their words',
  meaning: 'by meaning',
  reranked: 'by meaning, reranked',
}

function size(bytes: number): string {
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`
}

function modelLine(model: MemoryModel): string {
  switch (model.state) {
    case 'ready':
      return model.needed
        ? `${model.label}: here (${size(model.bytes)})`
        : `${model.label}: here (${size(model.bytes)}) but not in use; \`bazilion memory remove-models\` removes it`
    case 'downloading':
      return model.total
        ? `${model.label}: downloading, ${size(model.bytes)} of ${size(model.total)} (${Math.floor((model.bytes / model.total) * 100)}%)`
        : `${model.label}: downloading, ${size(model.bytes)}`
    case 'waiting':
      return `${model.label}: waiting to download`
    case 'failed':
      return `${model.label}: the download failed: ${model.error ?? 'no reason given'}`
    case 'absent':
      return `${model.label}: not needed`
  }
}

function printStatus(status: MemorySearchStatus): void {
  console.log(`Notes are found ${SEARCH_NAMES[status.inUse]}.`)
  if (status.chosen !== status.inUse) {
    console.log(`Chosen: ${SEARCH_NAMES[status.chosen]}, once its models are here.`)
  }
  if (status.embeddings) console.log(`Embedding model: ${status.embeddings}`)
  for (const model of status.models) console.log(modelLine(model))
  for (const line of computerLines(status)) console.log(line)
  const waiting = status.waiting > 0 ? `, ${status.waiting} waiting to be embedded` : ''
  console.log(`${status.notes} note${status.notes === 1 ? '' : 's'}${waiting}`)
  if (status.error) console.log(`Embedding failed: ${status.error}`)
}

/** Whether the reranker's two models are here already, kept from when reranking was on. */
function rerankerHere(status: MemorySearchStatus): boolean {
  return status.models
    .filter((model) => model.role === 'rerank' || model.role === 'generate')
    .every((model) => model.state === 'ready')
}

/** What this computer has for the models, and what that means for reranking. */
function computerLines(status: MemorySearchStatus): string[] {
  const { graphicsProcessor, chosen } = status
  if (graphicsProcessor === undefined) return []
  if (graphicsProcessor) {
    const has = `This computer has a graphics processor the models can use (${graphicsProcessorName(graphicsProcessor)}).`
    const cost = rerankerHere(status)
      ? '; its models are already here.'
      : ', with about 1.9 GB more to download.'
    return chosen === 'meaning'
      ? [
          has,
          `Reranking fits it: the note that best answers comes first, in a second or two a search${cost}`,
          'Turn it on with `bazilion config set BAZILION_MEMORY_SEARCH reranked`.',
        ]
      : [has]
  }
  const none = 'This computer has no graphics processor the models can use.'
  return chosen === 'reranked'
    ? [
        none,
        'Reranking takes tens of seconds a search here; `bazilion config set BAZILION_MEMORY_SEARCH meaning` turns it off.',
      ]
    : [none, 'Reranking would take tens of seconds a search here, so it is best left off.']
}

const statusCmd = defineCommand({
  meta: {
    name: 'status',
    description:
      'How memory is searched and the models it waits for (change it with `bazilion config set BAZILION_MEMORY_SEARCH`)',
  },
  async run() {
    printStatus(await createClient().get<MemorySearchStatus>('/api/config/memory-search'))
  },
})

const downloadCmd = defineCommand({
  meta: {
    name: 'download',
    description: 'Start the downloads the chosen search waits for again, after one failed',
  },
  async run() {
    printStatus(
      await createClient().post<MemorySearchStatus>('/api/config/memory-search/models', {}),
    )
  },
})

const removeModelsCmd = defineCommand({
  meta: {
    name: 'remove-models',
    description:
      "Remove the model files memory search does not use now (the reranker's, once reranking is off)",
  },
  args: { yes: yesFlag },
  async run({ args }) {
    const client = createClient()
    const status = await client.get<MemorySearchStatus>('/api/config/memory-search')
    const unused = status.models.filter((model) => model.state === 'ready' && !model.needed)
    if (unused.length === 0) return console.log('every model here is in use')
    const bytes = unused.reduce((sum, model) => sum + model.bytes, 0)
    const names = unused.map((model) => model.label).join(', ')
    if (!(await askFirst(args.yes, `Remove ${names} (${size(bytes)})?`))) {
      return console.log('nothing was changed')
    }
    printStatus(await client.del<MemorySearchStatus>('/api/config/memory-search/models'))
  },
})

const listCmd = defineCommand({
  meta: { name: 'list', description: "List all entries in a team's shared memory" },
  args: { team: teamArg },
  async run({ args }) {
    const all = await createClient().get<MemoryEntry[]>(apiPath('teams', args.team, 'memory'))
    if (all.length === 0) {
      console.log('(no memory entries)')
      return
    }
    for (const e of all) {
      console.log(`${e.key}\t${e.content.length}b`)
    }
  },
})

const rmCmd = defineCommand({
  meta: { name: 'rm', description: "Remove an entry from a team's shared memory" },
  args: { team: teamArg, key: keyArg, yes: yesFlag },
  async run({ args }) {
    const question = `Delete the note ${args.key} of Team ${args.team}?`
    if (!(await askFirst(args.yes, question))) return console.log('nothing was changed')
    await createClient().del(entryPath(args.team, args.key))
    console.log(`removed ${args.key}`)
  },
})

export const memoryCommand = defineCommand({
  meta: {
    name: 'memory',
    description: "Manage a team's shared memory (markdown notes, searched by words or meaning)",
  },
  subCommands: {
    write: writeCmd,
    show: readCmd,
    search: searchCmd,
    list: listCmd,
    rm: rmCmd,
    folder: folderCmd,
    status: statusCmd,
    'remove-models': removeModelsCmd,
    download: downloadCmd,
  },
})
