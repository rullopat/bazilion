// The search index over every Team's memory notes: one qmd store for the home, a collection per
// Team, so that its models load once however many Teams there are. Only the daemon opens it; a
// turn's worker asks the daemon (`memoryHost`).
import { rmSync } from 'node:fs'
import type {
  MemoryEntry,
  MemoryFolder,
  MemoryHit,
  MemorySearchMethod,
  MemoryWhere,
} from '@bazilion/api-types'
import {
  type CollectionConfig,
  createStore,
  extractSnippet,
  type HybridQueryResult,
  type MetadataCondition,
  type MetadataFilter,
  type QMDStore,
  type SearchResult,
} from '@tobilu/qmd'
import { DomainError } from '../../core/errors.ts'
import { withNativeModuleErrorBoundary } from '../../lib/native-module-error.ts'
import { excerptText, frontMatterProcessor, INDEXED_NOTE } from './front-matter.ts'
import {
  assertRootUnchanged,
  assertSafeTree,
  initializeSafeRoot,
  inspectSafePath,
  readSafeFile,
  safeKey,
  unsafeMemoryPath,
  walkMd,
  writeSafeFile,
} from './notes.ts'
import type { MemoryBackend, MemorySearchOptions } from './types.ts'

/** Each Team's own index before 0.94.0, in its memory folder: removed at start, never read. */
export const INDEX_FILENAME = '.qmd-index.sqlite'
/** The home's index, in `memory/` beside the Teams' folders. */
export const HOME_INDEX_FILENAME = '.index.sqlite'
const PATTERN = '**/*.md'
const QMD_NATIVE_ERROR_OPTIONS = { subject: 'Bazilion memory' } as const

/**
 * How notes are searched: by keywords alone, by keywords and meaning fused (the embedding model),
 * or by qmd's whole pipeline (the query also expanded, and what is found reranked).
 */
export type SearchMethod = MemorySearchMethod

/** A Team's memory as the index knows it. */
export interface MemoryTeam {
  id: string
  /** The Team's memory folder. */
  root: string
  /** Folder descriptions by path (`decisions/`), as kept by the daemon. */
  folders?: Readonly<Record<string, string>>
}

/**
 * The index was closed (its settings changed, or the daemon stops): what was asked of it is asked
 * of the index that replaces it.
 */
export class MemoryIndexClosedError extends Error {
  constructor() {
    super('the memory index was closed')
    this.name = 'MemoryIndexClosedError'
  }
}

export interface MemoryIndexOptions {
  dbPath: string
  /** Every Team there is: a collection that names no Team is the index of a Team deleted. */
  teams: readonly MemoryTeam[]
  method: SearchMethod
  /** The models qmd loads: files in the home, or a provider's embedding model. */
  models?: CollectionConfig['models']
  /** Test seam for exercising qmd initialization failures without replacing a native binary. */
  createStore?: typeof createStore
  /**
   * A search by meaning failed (the models, the provider, vectors of the model used before): its
   * notes were found by their words alone.
   */
  onMeaningFailed?: (error: Error) => void
}

export interface MemoryIndex {
  readonly method: SearchMethod
  /** One Team's memory. */
  team(team: MemoryTeam): MemoryBackend
  /** Removes a deleted Team's notes from the index. */
  forget(teamId: string): Promise<void>
  /**
   * Embeds every note that is not yet, with the embedding model; nothing without one. Vectors of
   * another size, from a model used before, all go and every note is embedded again.
   */
  embed(options?: {
    signal?: AbortSignal
    onProgress?: (done: number, total: number) => void
  }): Promise<void>
  /** How many notes the index holds, and how many of them wait to be embedded. */
  status(): Promise<{ notes: number; waiting: number }>
  /** The GPU qmd runs models on (`metal`, `cuda`, `vulkan`), or false for the CPU alone. */
  gpu(): Promise<string | false>
  /**
   * Waits for what was asked of it before (an embedding run stops at once), then closes it; what is
   * asked after fails with `MemoryIndexClosedError`.
   */
  close(): Promise<void>
}

/**
 * A query's parts as qmd reads them: words and "quoted phrases" to find, and those after a `-`
 * to leave out, each as it is written (a phrase with its quotes, a left-out one with its `-`).
 */
export function queryParts(query: string): { positive: string[]; negative: string[] } {
  const positive: string[] = []
  const negative: string[] = []
  for (const match of query.matchAll(/(-?)("[^"]*"?|[^\s"]+)/g)) {
    const [, minus, body] = match
    if (!body || body === '"' || body === '""') continue
    // An unclosed quote runs to the end, as qmd reads it.
    const part = body.startsWith('"') && !body.endsWith('"') ? `${body}"` : body
    if (part === '""' || part === '-') continue
    if (minus) negative.push(`-${part}`)
    else positive.push(part)
  }
  return { positive, negative }
}

/** qmd's score of a keyword hit, `|bm25| / (1 + |bm25|)`, as the BM25 it was made from. */
function rawBm25(score: number): number {
  return score / (1 - score)
}

/** A search's front-matter fields as qmd's filter: every one must hold. */
export function whereFilter(where: MemoryWhere | undefined): MetadataFilter | undefined {
  const conditions: MetadataFilter[] = Object.entries(where ?? {}).map(([field, value]) =>
    Array.isArray(value) ? oneOf(field, value) : { field, operator: 'eq', value },
  )
  if (conditions.length === 0) return undefined
  if (conditions.length === 1) return conditions[0]
  return { operator: 'and', operands: conditions }
}

/**
 * A field that holds one of `values`. qmd's `in` takes values of one type: a list of texts and
 * numbers (`2` written as either, say) is one `in` for each type, any of which may match.
 */
function oneOf(field: string, values: (string | number | boolean)[]): MetadataFilter {
  const byType = new Map<string, (string | number | boolean)[]>()
  for (const value of values) byType.set(typeof value, [...(byType.get(typeof value) ?? []), value])
  const parts = [...byType.values()].map(
    (same): MetadataCondition =>
      same.length === 1
        ? ({ field, operator: 'eq', value: same[0] } as MetadataCondition)
        : ({ field, operator: 'in', value: same } as MetadataCondition),
  )
  return parts.length === 1 ? (parts[0] as MetadataCondition) : { operator: 'or', operands: parts }
}

/**
 * Whether the index holds vectors of another embedding model than its own (the one named before:
 * another provider's, or the local one). Every note is then embedded again from nothing: qmd
 * refuses to search a Team's notes by meaning while any of another model are there, and
 * embedding over them leaves a note's vectors of the other model beside the new ones wherever
 * the two models cut it into different pieces. qmd keeps each vector's model, under the name its
 * embedding run gives it (`embedModelName`).
 */
function holdsOtherVectors(qmd: QMDStore): boolean {
  const internal = qmd.internal as unknown as {
    db: { prepare(sql: string): { get(...values: unknown[]): unknown } }
    llm?: { embedModelName?: string }
  }
  const model = internal.llm?.embedModelName
  if (!model) return false
  const other = internal.db
    .prepare('SELECT 1 FROM content_vectors WHERE model != ? LIMIT 1')
    .get(model)
  return other !== undefined
}

/** A folder as qmd matches it: a prefix of the note's path in its collection. */
function contextPath(folder: string): string {
  return folder === '/' ? '/' : `/${folder}`
}

/** A folder's path as people write it: `decisions/`, or `/` for the whole memory. */
export function folderPath(folder: string): string {
  const trimmed = folder.trim().replace(/^\/+/, '').replace(/\/+$/, '')
  if (trimmed === '') return '/'
  if (trimmed.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new DomainError(400, `not a folder of the memory: ${folder}`)
  }
  return `${trimmed}/`
}

/** The key of a note qmd found, from its path in the index: `<team>/<note>/note.md`. */
function keyOf(teamId: string, displayPath: string): string | undefined {
  const prefix = `${teamId}/`
  if (!displayPath.startsWith(prefix)) return undefined
  const path = displayPath.slice(prefix.length)
  const suffix = `/${INDEXED_NOTE}`
  return path.endsWith(suffix) ? path.slice(0, -suffix.length) : undefined
}

/** The line a position of the indexed text is on, counted from 1: the note's line too. */
function lineAt(text: string, position: number): number {
  return text.slice(0, Math.max(0, position)).split('\n').length
}

/** Where a line of the note starts. */
function lineStart(text: string, line: number): number {
  let at = 0
  for (let current = 1; current < line; current += 1) {
    const next = text.indexOf('\n', at)
    if (next < 0) return at
    at = next + 1
  }
  return at
}

export function openMemoryIndex(options: MemoryIndexOptions): MemoryIndex {
  const factory = options.createStore ?? createStore
  const collection = (team: MemoryTeam, root: string) => ({
    path: root,
    pattern: PATTERN,
    context: Object.fromEntries(
      Object.entries(team.folders ?? {}).map(([folder, text]) => [contextPath(folder), text]),
    ),
  })
  // The Teams whose folder can be opened now; any other is added at its first use.
  const roots = new Map<string, string>()
  for (const team of options.teams) {
    try {
      roots.set(team.id, initializeSafeRoot(team.root))
    } catch {}
  }
  let opened: Promise<QMDStore> | undefined
  const store = (): Promise<QMDStore> => {
    opened ??= withNativeModuleErrorBoundary(
      () =>
        factory({
          dbPath: options.dbPath,
          config: {
            collections: Object.fromEntries(
              options.teams
                .filter((team) => roots.has(team.id))
                .map((team) => [team.id, collection(team, roots.get(team.id) as string)]),
            ),
            ...(options.models ? { models: options.models } : {}),
          },
        }),
      QMD_NATIVE_ERROR_OPTIONS,
    ).catch((error) => {
      // A failed opening is tried again at the next call, after native dependencies are rebuilt.
      opened = undefined
      throw error
    })
    return opened
  }
  const native = <T>(fn: () => Promise<T>) =>
    withNativeModuleErrorBoundary(fn, QMD_NATIVE_ERROR_OPTIONS)

  // What is asked of the index runs to its end before the index closes: a search is several of
  // qmd's calls, and qmd's own close waits for the one under way alone.
  let state: 'open' | 'closing' | 'closed' = 'open'
  let active = 0
  let drained: (() => void) | undefined
  let closed: Promise<void> | undefined
  const embedding = new Set<AbortController>()
  async function using<T>(fn: () => Promise<T>): Promise<T> {
    if (state !== 'open') throw new MemoryIndexClosedError()
    active += 1
    try {
      return await fn()
    } finally {
      active -= 1
      if (active === 0) drained?.()
    }
  }
  /** Each failure of a search by meaning is told once, not at every search. */
  const told = new Set<string>()
  function meaningFailed(error: unknown): void {
    const failure = error instanceof Error ? error : new Error(String(error))
    if (told.has(failure.message)) return
    told.add(failure.message)
    options.onMeaningFailed?.(failure)
  }

  /** Adds a Team the index did not have when it opened (a Team made since). */
  const ensured = new Set(roots.keys())
  async function ensure(team: MemoryTeam, root: string): Promise<QMDStore> {
    const qmd = await store()
    if (!ensured.has(team.id)) {
      await native(() => qmd.addCollection(team.id, { path: root, pattern: PATTERN }))
      for (const [folder, text] of Object.entries(team.folders ?? {})) {
        await native(() => qmd.addContext(team.id, contextPath(folder), text))
      }
      ensured.add(team.id)
    }
    return qmd
  }
  const update = (qmd: QMDStore, teamId: string) =>
    native(() =>
      qmd.update({ collections: [teamId], processors: { [teamId]: frontMatterProcessor } }),
    )

  function teamMemory(team: MemoryTeam): MemoryBackend {
    let canonicalRoot: string | undefined
    const safeRoot = (): string => {
      if (!canonicalRoot) canonicalRoot = initializeSafeRoot(team.root)
      else assertRootUnchanged(team.root, canonicalRoot)
      return canonicalRoot
    }
    const indexed = async (safe: string) => {
      const qmd = await ensure(team, safe)
      await update(qmd, team.id)
      return qmd
    }

    /** A hit as the caller sees it: the note's key, the line found, and the text around it. */
    function hit(
      safe: string,
      query: string,
      found: { displayPath: string; score: number; context: string | null },
      position?: { body: string; at: number },
    ): MemoryHit | undefined {
      const key = keyOf(team.id, found.displayPath)
      if (!key) return undefined
      const path = safeKey(safe, key)
      const info = inspectSafePath(safe, path)
      if (!info) return undefined
      if (!info.isFile()) throw unsafeMemoryPath(path, 'search result is not a regular file')
      const excerpt = excerptText(readSafeFile(safe, path).content)
      // The indexed text has the note's lines in their places: a position in it is on the line
      // with the same number in the note, `from` lines further up in the excerpt's text (on its
      // first line when the position is above it, in the front matter).
      const at = position
        ? lineStart(excerpt.text, Math.max(1, lineAt(position.body, position.at) - excerpt.from))
        : undefined
      const { snippet, line } = extractSnippet(excerpt.text, query, undefined, at)
      return {
        key,
        // qmd heads it with where it is in the note (`@@ -4,2 @@ (3 before, 0 after)`): the hit
        // says its line. Blank lines around it say nothing either.
        snippet: snippet
          .replace(/^@@ [^\n]*\n/, '')
          .replace(/^(?:[ \t]*\r?\n)+/, '')
          .trimEnd(),
        score: found.score,
        line: line + excerpt.from,
        ...(found.context ? { folder: found.context } : {}),
      }
    }

    /** Notes that hold every word of the query, then those that hold some of them (0.93.0). */
    async function byKeywords(
      qmd: QMDStore,
      query: string,
      limit: number,
      filter: MetadataFilter | undefined,
    ): Promise<SearchResult[]> {
      const lex = (text: string, count: number) =>
        native(() => qmd.searchLex(text, { limit: count, collection: team.id, filter }))
      const every = await lex(query, limit)
      const { positive, negative } = queryParts(query)
      if (every.length >= limit || positive.length < 2) return every
      const { totalDocuments } = await native(() => qmd.getStatus())
      // A note's BM25 for several words is the sum of its BM25 for each (the rarer a word, the
      // more it counts): one search per word, each for all the notes that have it.
      const some = new Map<string, { result: SearchResult; bm25: number }>()
      for (const part of positive) {
        for (const result of await lex([part, ...negative].join(' '), totalDocuments)) {
          const bm25 = rawBm25(result.score)
          const seen = some.get(result.displayPath)
          if (seen) seen.bm25 += bm25
          else some.set(result.displayPath, { result, bm25 })
        }
      }
      const inEvery = new Set(every.map((result) => result.displayPath))
      const rest = [...some.values()]
        .filter(({ result }) => !inEvery.has(result.displayPath))
        .sort((a, b) => b.bm25 - a.bm25 || a.result.displayPath.localeCompare(b.result.displayPath))
        .map(({ result, bm25 }) => ({ ...result, score: bm25 / (1 + bm25) }))
      return [...every, ...rest].slice(0, limit)
    }

    /** The notes that answer a query: found by meaning first, when it is on, then by words. */
    async function search(query: string, opts: MemorySearchOptions): Promise<MemoryHit[]> {
      const limit = opts.limit ?? 10
      const filter = whereFilter(opts.where)
      const safe = safeRoot()
      assertSafeTree(safe)
      const qmd = await indexed(safe)
      const hits: MemoryHit[] = []
      const seen = new Set<string>()
      const add = (found: MemoryHit | undefined) => {
        if (!found || seen.has(found.key) || hits.length >= limit) return
        seen.add(found.key)
        hits.push(found)
      }
      if (options.method !== 'keywords') {
        let found: HybridQueryResult[] = []
        try {
          found = await native(() =>
            options.method === 'reranked'
              ? qmd.search({ query, collection: team.id, limit, filter })
              : qmd.search({
                  queries: [
                    { type: 'lex', query },
                    { type: 'vec', query },
                  ],
                  collection: team.id,
                  limit,
                  filter,
                  rerank: false,
                }),
          )
        } catch (error) {
          // The notes are still found by their words, below.
          meaningFailed(error)
        }
        for (const result of found) {
          add(hit(safe, query, result, { body: result.body, at: result.bestChunkPos }))
        }
      }
      // Then the notes that hold the query's words, those with all of them first: a note
      // written a moment ago is found by them before its meaning is embedded.
      // qmd's snippet finds the line of such a note that holds the most of them.
      for (const result of await byKeywords(qmd, query, limit, filter)) {
        add(hit(safe, query, result))
      }
      return hits
    }

    async function listFolders(): Promise<MemoryFolder[]> {
      const qmd = await ensure(team, safeRoot())
      const contexts = await native(() => qmd.listContexts())
      return contexts
        .filter((context) => context.collection === team.id)
        .map((context) => ({
          path: context.path === '/' ? '/' : `${context.path.replace(/^\/+/, '')}`,
          description: context.context,
        }))
        .sort((a, b) => a.path.localeCompare(b.path))
    }

    return {
      method: options.method,

      init: () =>
        using(async () => {
          const safe = safeRoot()
          assertSafeTree(safe)
          await indexed(safe)
        }),

      read: (key) =>
        using(async () => {
          const safe = safeRoot()
          const { content, stats } = readSafeFile(safe, safeKey(safe, key))
          return { key, content, updatedAt: stats.mtimeMs }
        }),

      write: (key, content) =>
        using(async () => {
          const safe = safeRoot()
          assertSafeTree(safe)
          const stats = writeSafeFile(safe, safeKey(safe, key), content)
          // Indexed at once, so that the next search finds it by its words; its meaning is
          // embedded by the daemon shortly after (`embed`).
          assertSafeTree(safe)
          await indexed(safe)
          return { key, content, updatedAt: stats.mtimeMs }
        }),

      search: (query, opts: MemorySearchOptions = {}) => using(() => search(query, opts)),

      list: () =>
        using(async () => {
          const safe = safeRoot()
          assertSafeTree(safe)
          const out: MemoryEntry[] = []
          walkMd(safe, safe, '', out)
          return out.sort((a, b) => a.key.localeCompare(b.key))
        }),

      remove: (key) =>
        using(async () => {
          const safe = safeRoot()
          assertSafeTree(safe)
          const path = safeKey(safe, key)
          const info = inspectSafePath(safe, path)
          if (info) {
            if (!info.isFile()) throw unsafeMemoryPath(path, 'memory entry is not a regular file')
            rmSync(path)
          }
          assertSafeTree(safe)
          await indexed(safe)
        }),

      folders: () => using(listFolders),

      describeFolder: (folder, description) =>
        using(async () => {
          const path = folderPath(folder)
          const qmd = await ensure(team, safeRoot())
          if (description?.trim()) {
            await native(() => qmd.addContext(team.id, contextPath(path), description.trim()))
          } else {
            await native(() => qmd.removeContext(team.id, contextPath(path)))
          }
          return listFolders()
        }),
    }
  }

  return {
    method: options.method,
    team: teamMemory,
    forget: (teamId) =>
      using(async () => {
        const qmd = await store()
        await native(() => qmd.removeCollection(teamId))
        ensured.delete(teamId)
      }),
    embed: ({ signal, onProgress } = {}) =>
      using(async () => {
        if (options.method === 'keywords') return
        // Stopped by the caller, or at once by `close`.
        const controller = new AbortController()
        const stop = () => controller.abort(signal?.reason)
        signal?.addEventListener('abort', stop, { once: true })
        embedding.add(controller)
        try {
          const qmd = await store()
          const run = (force: boolean) =>
            native(() =>
              qmd.embed({
                signal: controller.signal,
                force,
                ...(onProgress
                  ? { onProgress: (info) => onProgress(info.chunksEmbedded, info.totalChunks) }
                  : {}),
              }),
            )
          try {
            await run(holdsOtherVectors(qmd))
          } catch (error) {
            // Vectors of another size under the same model's name: they go too.
            if (!/Embedding dimension mismatch/.test((error as Error)?.message ?? '')) throw error
            await run(true)
          }
          // qmd ends a run its signal stopped without a word: one `close` stopped is asked again
          // of the index that replaces this one.
          if (state !== 'open') throw new MemoryIndexClosedError()
        } catch (error) {
          if (state !== 'open' && controller.signal.aborted) throw new MemoryIndexClosedError()
          throw error
        } finally {
          embedding.delete(controller)
          signal?.removeEventListener('abort', stop)
        }
      }),
    status: () =>
      using(async () => {
        const qmd = await store()
        const { totalDocuments, needsEmbedding } = await native(() => qmd.getStatus())
        return {
          notes: totalDocuments,
          waiting: options.method === 'keywords' ? 0 : needsEmbedding,
        }
      }),
    gpu: () =>
      using(async () => {
        const qmd = await store()
        const llm = qmd.internal.llm as unknown as {
          getDeviceInfo(options: { allowBuild: boolean }): Promise<{ gpu: string | false }>
        }
        return (await native(() => llm.getDeviceInfo({ allowBuild: false }))).gpu
      }),
    close() {
      closed ??= (async () => {
        state = 'closing'
        for (const controller of embedding) controller.abort()
        if (active > 0) await new Promise<void>((done) => (drained = done))
        state = 'closed'
        const pending = opened
        opened = undefined
        const qmd = await pending?.catch(() => undefined)
        await qmd?.close()
      })()
      return closed
    },
  }
}
