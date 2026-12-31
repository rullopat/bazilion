import type {
  DescribeMemoryFolderRequest,
  MemoryEntry,
  MemoryFolder,
  MemoryHit,
  MemoryModelNeed,
  MemorySearchMethod,
  MemorySearchStatus,
} from '@bazilion/api-types'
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

/** The settings that name each kind of model and its fallback, and the models offered for it. */
const NEEDS: Record<
  MemoryModelNeed['kind'],
  {
    setting: string
    fallback: string
    offered: (status: MemorySearchStatus) => string[]
    providers: (status: MemorySearchStatus) => string[]
  }
> = {
  embeddings: {
    setting: 'BAZILION_MEMORY_EMBEDDINGS',
    fallback: 'BAZILION_MEMORY_EMBEDDINGS_FALLBACK',
    offered: (status) => status.offered.embeddings,
    providers: (status) => status.providers.embeddings,
  },
  reranking: {
    setting: 'BAZILION_MEMORY_RERANKER',
    fallback: 'BAZILION_MEMORY_RERANKER_FALLBACK',
    offered: (status) => status.offered.rerankers,
    providers: (status) => status.providers.rerankers,
  },
}

/** A model with the one asked when it cannot answer. */
const withFallback = (model: string, fallback: string | undefined) =>
  fallback ? `${model}, then ${fallback} when it cannot answer` : model

function printStatus(status: MemorySearchStatus): void {
  console.log(`Notes are found ${SEARCH_NAMES[status.inUse]}.`)
  if (status.chosen !== status.inUse) console.log(`Chosen: ${SEARCH_NAMES[status.chosen]}.`)
  if (status.embeddings) {
    console.log(`Embedding model: ${withFallback(status.embeddings, status.fallbacks.embeddings)}`)
  }
  if (status.reranker) {
    console.log(`Reranker: ${withFallback(status.reranker, status.fallbacks.reranker)}`)
  }
  for (const need of status.unusable) {
    console.log(`A fallback cannot be used: ${need.why}.`)
    console.log(
      `  Choose another with \`bazilion config set ${NEEDS[need.kind].fallback} <provider:model>\`.`,
    )
  }
  for (const need of status.missing) {
    const { setting, offered, providers } = NEEDS[need.kind]
    console.log(`Missing: ${need.why}.`)
    const models = offered(status)
    console.log(
      models.length > 0
        ? `  Your providers have: ${models.join(', ')}`
        : `  Providers that have one: ${providers(status).join(', ')}`,
    )
    console.log(`  Choose one with \`bazilion config set ${setting} <provider:model>\`.`)
  }
  const embedded = status.inUse !== 'keywords'
  const waiting = embedded && status.waiting > 0 ? `, ${status.waiting} waiting to be embedded` : ''
  const behind =
    embedded && (status.fallbackWaiting ?? 0) > 0
      ? `, ${status.fallbackWaiting} waiting for the fallback`
      : ''
  console.log(`${status.notes} note${status.notes === 1 ? '' : 's'}${waiting}${behind}`)
  const said = status.conversations
  const saidWaiting =
    said.inUse !== 'keywords' && said.waiting > 0 ? `, ${said.waiting} waiting to be embedded` : ''
  console.log(
    said.messages === 0
      ? `No messages of conversations yet: an Agent finds its own ${SEARCH_NAMES[said.inUse]}.`
      : `${said.messages} message${said.messages === 1 ? '' : 's'} of ${said.count} conversation${said.count === 1 ? '' : 's'}: an Agent finds its own ${SEARCH_NAMES[said.inUse]}${saidWaiting}`,
  )
  if (said.notSent.length > 0) {
    console.log(
      `  Not sent to ${said.notSent.join(' or ')}: what a conversation said goes only to models on your own servers.`,
    )
  }
  if (status.error) {
    console.log(`Embedding failed: ${status.error}`)
    console.log('  Try again with `bazilion memory embed` once that is put right.')
  }
}

const statusCmd = defineCommand({
  meta: {
    name: 'status',
    description:
      'How memory is searched and what the search waits for (change it with `bazilion config set BAZILION_MEMORY_SEARCH`)',
  },
  async run() {
    printStatus(await createClient().get<MemorySearchStatus>('/api/config/memory-search'))
  },
})

const embedCmd = defineCommand({
  meta: {
    name: 'embed',
    description:
      'Embed the notes that wait, now (Bazilion does it by itself after a change: this is for after a failure)',
  },
  async run() {
    const status = await createClient().post<MemorySearchStatus>('/api/config/memory-search/embed')
    if (status.inUse === 'keywords') {
      printStatus(status)
      return
    }
    console.log(
      status.waiting > 0
        ? `Embedding ${status.waiting} note${status.waiting === 1 ? '' : 's'} with ${status.embeddings}: \`bazilion memory status\` says how far it is.`
        : 'Every note is embedded.',
    )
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
    embed: embedCmd,
  },
})
