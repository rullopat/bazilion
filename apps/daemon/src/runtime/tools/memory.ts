import type { MemoryEarlierHit, MemorySearchMethod, MemoryWhere } from '@bazilion/api-types'
import type { MemoryBackend } from '../memory/types.ts'
import { messageHeading } from './recall.ts'
import type { ToolHandler } from './types.ts'

/** How memory_search reads a query, by the search in use. */
const SEARCH: Record<MemorySearchMethod, string> = {
  keywords:
    'Search the team-shared memory by keywords: the words a note would contain, not a question. Notes that hold every word come first, then those that hold some of them (the rarer the word, the more it counts). A word also finds longer words that start with it; "quotes" match a phrase exactly; a word after - leaves out the notes that have it.',
  meaning:
    'Search the team-shared memory by meaning: ask in plain words, as a question or a description of what you need, and it also finds notes that say it in other words. Notes that hold the exact words are found too; "quotes" match a phrase exactly, and a word after - leaves out the notes that have it.',
  reranked:
    'Search the team-shared memory by meaning: ask in plain words, as a question or a description of what you need. What is found is read again and put in order of how well it answers, so it also finds notes that say it in other words, and the first is the likeliest. "quotes" match a phrase exactly, and a word after - leaves out the notes that have it.',
}

/**
 * What memory_search says of the other things it finds: what was said in the Agent's own
 * conversations (BAZ-156).
 */
const EARLIER =
  'It also searches what was said in your own conversations (your other conversations, and the part of this one that a summary has replaced), and lists those messages apart from the notes, each with its conversation and message number: read on from one with `recall`.'

/** The messages found in the Agent's conversations, as memory_search lists them. */
function earlierLines(hits: readonly MemoryEarlierHit[]): string[] {
  if (hits.length === 0) return []
  const elsewhere = hits.some((hit) => !hit.here)
  return [
    'Earlier in your conversations (your other ones, and what a summary replaced in this one):',
    ...hits.map((hit) => {
      const where = hit.here
        ? 'this conversation'
        : `conversation "${hit.conversationTitle.replaceAll('\n', ' ')}" (id ${hit.conversationId})`
      const heading = messageHeading(hit.number, hit.role, hit.at ?? undefined)
      return `${where} ${heading}: ${hit.snippet.replaceAll('\n', ' ')}`
    }),
    `Read one in full with \`recall\`: \`from\` and its number${elsewhere ? ', and `conversation` with its id when it is another conversation' : ''}.`,
  ]
}

const WHERE_DESCRIPTION =
  'Only notes whose front matter (the --- block at the top of a note) has these fields, e.g. {"status": "open"} or {"tags": ["billing", "invoices"]} for either. A list field matches when it holds the value.'

/** A front-matter filter as the model wrote it: field names to a value or a list of values. */
function whereArg(value: unknown): MemoryWhere | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('memory_search: "where" must be an object of front-matter fields')
  }
  const scalar = (item: unknown): item is string | number | boolean =>
    typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean'
  const where: MemoryWhere = {}
  for (const [field, wanted] of Object.entries(value)) {
    if (scalar(wanted)) where[field] = wanted
    else if (Array.isArray(wanted) && wanted.length > 0 && wanted.every(scalar))
      where[field] = wanted
    else {
      throw new Error(
        `memory_search: "where.${field}" must be a text, number or true/false, or a list of them`,
      )
    }
  }
  return Object.keys(where).length > 0 ? where : undefined
}

/** A positive whole number, when given. */
function lineArg(name: string, value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`memory_read: "${name}" must be a whole number from 1`)
  }
  return value
}

export function memoryTools(memory: MemoryBackend): ToolHandler[] {
  return [
    {
      def: {
        name: 'memory_write',
        description:
          'Write or update a memory note in the GROUP-SHARED memory. All agents in this team can read what you write. Use it for project knowledge, codebase notes, decisions, and findings — anything other agents in the team should benefit from. For personal notes about yourself (preferences, persona) use `home_write` on IDENTITY.md. For STABLE facts about the human you\'re working with (their preferences, role, working hours, how they like to be addressed) use `user_md_get` then `user_md_write` — those land in every agent\'s system prompt directly. Key is a path-like string with a markdown extension, e.g. "auth-flow.md" or "decisions/2026-05-migration.md". Front matter at the top of a note (a --- block of fields such as status: open) lets memory_search find notes by those fields.',
        parameters: {
          type: 'object',
          properties: {
            key: {
              type: 'string',
              description: 'memory key: a relative path ending in .md, e.g. notes/topic.md',
            },
            content: { type: 'string', description: 'note content (plain text or markdown)' },
          },
          required: ['key', 'content'],
        },
      },
      async invoke(args) {
        const key = String(args.key ?? '')
        const content = String(args.content ?? '')
        if (!key) throw new Error('memory_write: "key" is required')
        const entry = await memory.write(key, content)
        return `wrote ${entry.key} (${entry.content.length} bytes)`
      },
    },
    {
      def: {
        name: 'memory_search',
        description: `${SEARCH[memory.method ?? 'keywords']} Returns each note's key, the line where the match is (read on from there with memory_read's from_line) and the text around it, and what its folder holds when the folder is described. ${EARLIER}`,
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            limit: {
              type: 'number',
              description:
                'max results, of notes and of messages of your conversations each (default 10)',
            },
            where: { type: 'object', description: WHERE_DESCRIPTION },
          },
          required: ['query'],
        },
      },
      async invoke(args) {
        const query = String(args.query ?? '')
        if (!query) throw new Error('memory_search: "query" is required')
        const limit = typeof args.limit === 'number' ? args.limit : 10
        const where = whereArg(args.where)
        const hits = await memory.search(query, { limit, ...(where ? { where } : {}) })
        // Front-matter fields are a note's: asked for them, only notes are meant. As many
        // messages as notes: `pnpm eval:memory` says how often the one that answers is among
        // the first five and among ten, and by words the second five are worth showing.
        const earlier = where ? [] : earlierLines((await memory.earlier?.(query, { limit })) ?? [])
        const notes = hits.map((hit) => {
          const found = `${hit.key}:${hit.line}: ${hit.snippet.replaceAll('\n', ' ')}`
          return hit.folder ? `${found}\n  (folder: ${hit.folder.replaceAll('\n', ' ')})` : found
        })
        if (earlier.length === 0) return notes.length === 0 ? 'no matches' : notes.join('\n')
        return [
          ...(notes.length === 0 ? ["No note of the Team's memory matches."] : notes),
          '',
          ...earlier,
        ].join('\n')
      },
    },
    {
      def: {
        name: 'memory_read',
        description:
          'Read a note from the team-shared memory by key: the whole note, or from_line on (the line memory_search gave) for as many lines as you ask.',
        parameters: {
          type: 'object',
          properties: {
            key: { type: 'string' },
            from_line: { type: 'number', description: 'first line to read, from 1' },
            lines: { type: 'number', description: 'how many lines to read from there' },
          },
          required: ['key'],
        },
      },
      async invoke(args) {
        const key = String(args.key ?? '')
        if (!key) throw new Error('memory_read: "key" is required')
        const from = lineArg('from_line', args.from_line)
        const count = lineArg('lines', args.lines)
        const entry = await memory.read(key)
        if (from === undefined && count === undefined) return entry.content
        const all = entry.content.split('\n')
        const start = from ?? 1
        if (start > all.length) {
          return `(${entry.key} has ${all.length} line${all.length === 1 ? '' : 's'})`
        }
        const part = all.slice(start - 1, count === undefined ? undefined : start - 1 + count)
        const end = start + part.length - 1
        return `${entry.key}, lines ${start}–${end} of ${all.length}:\n${part.join('\n')}`
      },
    },
    {
      def: {
        name: 'memory_list',
        description:
          'List every entry in the team-shared memory with its byte size, and what each described folder holds.',
        parameters: { type: 'object', properties: {} },
      },
      async invoke() {
        const [all, folders] = await Promise.all([memory.list(), memory.folders()])
        if (all.length === 0 && folders.length === 0) return '(empty)'
        const notes = all.map((e) => `${e.key} (${e.content.length}b)`)
        if (folders.length === 0) return notes.join('\n')
        const described = folders.map((folder) => `${folder.path}: ${folder.description}`)
        return [...notes, '', 'Folders:', ...described].join('\n')
      },
    },
    {
      def: {
        name: 'memory_folder',
        description:
          'Say what a folder of the team-shared memory holds (e.g. "decisions/": "Why we chose what we chose, one note per decision"), or with an empty description stop saying it. Every search hit in the folder carries the description, so that whoever finds a note knows what kind it is; "/" describes the whole memory.',
        parameters: {
          type: 'object',
          properties: {
            folder: { type: 'string', description: 'the folder, e.g. decisions/ (or / for all)' },
            description: { type: 'string', description: 'what it holds; empty to remove' },
          },
          required: ['folder', 'description'],
        },
      },
      async invoke(args) {
        const folder = String(args.folder ?? '')
        if (!folder) throw new Error('memory_folder: "folder" is required')
        const description = String(args.description ?? '').trim()
        const folders = await memory.describeFolder(folder, description || null)
        if (folders.length === 0) return 'no folder is described'
        return folders.map((described) => `${described.path}: ${described.description}`).join('\n')
      },
    },
  ]
}
