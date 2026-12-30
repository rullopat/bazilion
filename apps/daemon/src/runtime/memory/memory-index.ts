// The search index over every Team's memory notes: one file for the home (`store.ts`), which
// only the daemon opens; a turn's worker asks the daemon (`memoryHost`). Notes are found by
// their words (SQLite's full-text search) and, with an embedding model, by what they mean: each
// note is cut into pieces (`pieces.ts`), each piece has a vector, and a question's vector is
// compared with them here, in the daemon. The two lists are made one by the places a note has
// in them. A reranker then reads the pieces found and puts them in its own order.

import { lstatSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { MemoryEntry, MemoryFolder, MemoryHit, MemorySearchMethod } from '@bazilion/api-types'
import { DomainError } from '../../core/errors.ts'
import { excerptText, noteFields } from './front-matter.ts'
import { type Embedder, ModelChanged, ModelRefusal, type Reranker } from './models.ts'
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
import { headingOf, type Piece, piecesOf, titleOf } from './pieces.ts'
import { type Filter, filterOf, hashOf, IndexStore, type PieceRow } from './store.ts'
import type { MemoryBackend, MemorySearchOptions } from './types.ts'
import { shownWords, wordSearch } from './words.ts'

/** The home's index, in `memory/` beside the Teams' folders. */
export const HOME_INDEX_FILENAME = '.search.sqlite'
/**
 * What 0.94.0 to 0.100.0 kept there and this release makes no use of: their index of the home
 * with what SQLite keeps beside it, and the lock of their embedding runs. Removed at the
 * daemon's start.
 */
export const EARLIER_INDEX_FILES = /^\.(?:index\.sqlite|qmd-embed\.lock)/
/** Each Team's own index before 0.94.0, in its memory folder: removed at start, never read. */
export const EARLIER_TEAM_INDEX = '.qmd-index.sqlite'

/**
 * How notes are searched: by their words alone, by words and meaning (an embedding model), or
 * with what is found put in a reranker's order too.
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

/**
 * How many notes each list holds (by words, by meaning) before the two are made one, and how
 * many of that one a reranker then reads. A search shows fewer, ten unless it is asked for more,
 * but a note that stands twelfth by meaning and holds the question's words belongs among them.
 * On the evaluation's questions (`pnpm eval:memory`) the right note was among the first three
 * for 90% with lists of 10 or 20 and for 93% with lists of 40 or 100. A reranker that read 20
 * put the right note first as often as one that read 40 (90%), in 97 ms a search against 164;
 * 40 is kept for memories larger than the evaluation's, where what answers may stand further
 * down.
 */
const LISTED = 40
/**
 * How many pieces are sent to the embedding model in one request. A provider that takes fewer
 * at once refuses, and is sent half as many.
 */
const EMBEDDED_AT_ONCE = 32

export interface MemoryIndexOptions {
  dbPath: string
  /** Every Team there is. */
  teams: readonly MemoryTeam[]
  method: SearchMethod
  /** The embedding model: needed to search by meaning. */
  embedder?: Embedder
  /** The reranker: needed to put what is found in its order. */
  reranker?: Reranker
  /**
   * A search by meaning failed (the provider, its model, vectors of another size): its notes were
   * found by their words alone, or left in the order they had before reranking.
   */
  onMeaningFailed?: (error: Error) => void
  /** Notes were found changed, or their vectors gone: there is something to embed. */
  onWaiting?: () => void
}

export interface MemoryIndex {
  readonly method: SearchMethod
  /** One Team's memory. */
  team(team: MemoryTeam): MemoryBackend
  /** Removes a deleted Team's notes from the index. */
  forget(teamId: string): Promise<void>
  /**
   * Embeds every piece that is not yet, with the embedding model; nothing without one. Vectors
   * of another model, or of another size, all go and every note is embedded again.
   */
  embed(options?: {
    signal?: AbortSignal
    onProgress?: (done: number, total: number) => void
  }): Promise<void>
  /** How many notes the index holds, and how many of them wait to be embedded. */
  status(): Promise<{ notes: number; waiting: number }>
  /**
   * Waits for what was asked of it before (an embedding run stops at once), then closes it; what is
   * asked after fails with `MemoryIndexClosedError`.
   */
  close(): Promise<void>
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

/** A note's file as its folder lists it. */
interface NoteFile {
  path: string
  size: number
  mtime: number
  ctime: number
}

/** Every note of a Team's folder by its key, without reading any. */
function noteFiles(root: string, dir = root, prefix = '', out = new Map<string, NoteFile>()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    const info = lstatSync(full)
    const key = prefix ? `${prefix}/${entry.name}` : entry.name
    if (info.isDirectory()) noteFiles(root, full, key, out)
    else if (info.isFile() && entry.name.endsWith('.md')) {
      out.set(key, { path: full, size: info.size, mtime: info.mtimeMs, ctime: info.ctimeMs })
    }
  }
  return out
}

/** The vectors of a Team's pieces, one after another in one array. */
interface TeamVectors {
  pieces: number[]
  notes: number[]
  size: number
  values: Float32Array
}

/** A note found, with the piece of it that says why. */
interface Found {
  note: number
  key: string
  score: number
  piece?: PieceRow
}

/** A note with the piece of it that is nearest to a question, and how near that is (a cosine). */
interface Near {
  note: number
  piece: number
  score: number
}

/**
 * The line of some lines that says most of what the words ask for, when one holds any of them: a
 * word counts by how few of the lines hold it, so that a name on one line places a hit and a
 * word on every line does not.
 */
function bestLine(lines: readonly string[], words: readonly string[]): number | undefined {
  const lower = lines.map((line) => line.toLowerCase())
  const sums = new Array<number>(lines.length).fill(0)
  for (const word of words) {
    const holding = lower.flatMap((line, index) => (line.includes(word) ? [index] : []))
    for (const index of holding) sums[index] = (sums[index] ?? 0) + 1 / holding.length
  }
  let best: number | undefined
  let most = 0
  sums.forEach((sum, index) => {
    if (sum > most) {
      most = sum
      best = index
    }
  })
  return best
}

/**
 * What a hit shows of a note: the line that holds the most of the query's words, with the line
 * before it and the two after. `within` keeps it to a piece (lines of the note, from 1). A piece
 * none of whose lines holds a word was found by what it means, anywhere in it: it is shown from
 * its top, as far as a hit goes.
 */
export function shown(
  note: string,
  query: string,
  within?: { firstLine: number; lastLine: number },
): { line: number; snippet: string } {
  const excerpt = excerptText(note)
  const lines = excerpt.text.split('\n')
  const words = shownWords(query)
  // A line of the excerpt is `from` lines further down in the note.
  let first = 0
  let last = lines.length - 1
  if (within) {
    first = Math.min(Math.max(0, within.firstLine - 1 - excerpt.from), last)
    last = Math.max(first, Math.min(last, within.lastLine - 1 - excerpt.from))
  }
  const part = lines.slice(first, last + 1)
  const found = bestLine(part, words)
  const blank = part.findIndex((line) => line.trim() !== '')
  const best = first + (found ?? Math.max(0, blank))
  const whole = within !== undefined && found === undefined
  let snippet = (
    whole
      ? lines.slice(best, last + 1)
      : lines.slice(Math.max(0, best - 1), Math.min(lines.length, best + 3))
  )
    .join('\n')
    .replace(/^(?:[ \t]*\r?\n)+/, '')
    .trimEnd()
  if (snippet.length > 500) snippet = `${snippet.slice(0, 497)}...`
  return { line: best + 1 + excerpt.from, snippet }
}

/** A piece as a model reads it: under the headings it stands under in its note. */
type Waiting = Pick<PieceRow, 'hash' | 'heading' | 'text'>
const readText = (piece: Pick<PieceRow, 'heading' | 'text'>): string =>
  piece.heading ? `${piece.heading}\n\n${piece.text}` : piece.text

/** What the folders a note is in hold, the widest first. */
function folderText(folders: ReadonlyMap<string, string>, key: string): string | undefined {
  const texts = [...folders.entries()]
    .filter(([path]) => path === '/' || key.startsWith(path))
    .sort((a, b) => a[0].length - b[0].length)
    .map(([, text]) => text)
  return texts.length > 0 ? texts.join('\n\n') : undefined
}

export function openMemoryIndex(options: MemoryIndexOptions): MemoryIndex {
  const embedder = options.method === 'keywords' ? undefined : options.embedder
  const reranker = options.method === 'reranked' && embedder ? options.reranker : undefined
  const method: SearchMethod = !embedder ? 'keywords' : reranker ? 'reranked' : 'meaning'

  let opened: IndexStore | undefined
  const store = (): IndexStore => {
    if (!opened) {
      const index = new IndexStore(options.dbPath)
      opened = index
      // Vectors made under another model's name are not this one's: they go without asking it.
      if (embedder && index.meta('named') !== embedder.name) {
        index.write(() => {
          index.dropVectors()
          index.setMeta('named', embedder.name)
          index.setMeta('embedder', '')
        })
      }
      if (embedder && index.counts().waiting > 0) options.onWaiting?.()
    }
    return opened
  }

  // What is asked of the index runs to its end before the index closes; what it asks of a
  // provider meanwhile is broken off, so that closing waits for no model.
  let state: 'open' | 'closing' | 'closed' = 'open'
  let active = 0
  let drained: (() => void) | undefined
  let closed: Promise<void> | undefined
  const closing = new AbortController()
  async function using<T>(fn: () => Promise<T> | T): Promise<T> {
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

  const vectorsOf = new Map<string, TeamVectors>()

  /**
   * The vectors kept are of the model that answers now, told what a text is the way it is now:
   * those of another are in another space, and go. Found out when the model is about to be
   * asked anyway (a search with vectors to compare, notes to embed), since it takes asking it.
   */
  let sameModel: Promise<void> | undefined
  function modelChecked(): Promise<void> {
    if (!embedder) return Promise.resolve()
    if (!sameModel) {
      const checked = embedder.identity(closing.signal).then((identity) => {
        const index = store()
        if (index.meta('embedder') === identity) return
        const had = index.counts().embedded > 0
        index.write(() => {
          index.dropVectors()
          index.setMeta('embedder', identity)
        })
        vectorsOf.clear()
        if (had) options.onWaiting?.()
      })
      sameModel = checked
      // What could not be found out now is asked again at the next use.
      checked.catch(() => {
        if (sameModel === checked) sameModel = undefined
      })
    }
    return sameModel
  }
  /** Every folder description, by Team: the daemon's, and what was said since. */
  const foldersOf = new Map<string, Map<string, string>>()
  for (const team of options.teams) {
    foldersOf.set(team.id, new Map(Object.entries(team.folders ?? {})))
  }

  /**
   * What stands before a piece's text for a model: the note's title and the headings the piece
   * is under, which say what its lines are about. A piece that begins with the title's own
   * heading says it already: with the title before it too, the right note came first less
   * often by meaning (73% against 75% of the evaluation's questions).
   */
  function contextOf(title: string, piece: Piece): string {
    const { heading } = piece
    if (!title || heading === title || heading.startsWith(`${title} > `)) return heading
    if (heading === '' && headingOf(piece.text.split('\n', 1)[0] ?? '') === title) return ''
    return [title, heading].filter(Boolean).join(' > ')
  }

  function put(teamId: string, key: string, text: string, file: Omit<NoteFile, 'path'>): void {
    const title = titleOf(text, key)
    const pieces = piecesOf(text).map((piece) => {
      const heading = contextOf(title, piece)
      return { ...piece, heading, hash: hashOf(`${heading}\n\n${piece.text}`) }
    })
    store().put(teamId, { key, ...file, text, title, fields: noteFields(text), pieces })
  }

  /** Brings a Team's notes into the index as its folder has them now. */
  function sync(teamId: string, root: string): void {
    const index = store()
    const files = noteFiles(root)
    const known = new Map(index.notes(teamId).map((note) => [note.key, note]))
    const changes: (() => void)[] = []
    let different = false
    for (const [key, file] of files) {
      const before = known.get(key)
      if (
        before &&
        before.size === file.size &&
        before.mtime === file.mtime &&
        before.ctime === file.ctime
      ) {
        continue
      }
      const { content, stats } = readSafeFile(root, file.path)
      const now = { size: stats.size, mtime: stats.mtimeMs, ctime: stats.ctimeMs }
      if (before && before.hash === hashOf(content)) changes.push(() => index.seen(before.id, now))
      else {
        different = true
        changes.push(() => put(teamId, key, content, now))
      }
    }
    for (const [key, note] of known) {
      if (files.has(key)) continue
      different = true
      changes.push(() => index.remove(note.id))
    }
    if (changes.length === 0) return
    index.write(() => {
      for (const change of changes) change()
      if (different) index.dropUnusedVectors()
    })
    if (different) changed(teamId)
  }

  function changed(teamId: string): void {
    vectorsOf.delete(teamId)
    if (embedder) options.onWaiting?.()
  }

  function teamVectors(teamId: string): TeamVectors | undefined {
    const cached = vectorsOf.get(teamId)
    if (cached) return cached
    const rows = store().vectors(teamId)
    const first = rows[0]
    if (!first) return undefined
    const size = first.vector.byteLength / 4
    const values = new Float32Array(rows.length * size)
    const bytes = new Uint8Array(values.buffer)
    rows.forEach((row, at) => {
      if (row.vector.byteLength !== size * 4) throw new Error('vectors of different sizes')
      bytes.set(row.vector, at * size * 4)
    })
    const vectors: TeamVectors = {
      pieces: rows.map((row) => row.id),
      notes: rows.map((row) => row.note),
      size,
      values,
    }
    vectorsOf.set(teamId, vectors)
    return vectors
  }

  /** Every vector goes: the model gives another size now than when they were made. */
  function startOver(): void {
    store().dropVectors()
    vectorsOf.clear()
    options.onWaiting?.()
  }

  /** Every note that has a vector, each with its piece nearest to the question, nearest first. */
  function nearest(
    vectors: TeamVectors,
    question: Float32Array,
    keep: (note: number) => boolean,
  ): Near[] {
    const { size, values } = vectors
    let sum = 0
    for (const value of question) sum += value * value
    const length = Math.sqrt(sum) || 1
    const best = new Map<number, { piece: number; score: number }>()
    for (let row = 0; row < vectors.pieces.length; row += 1) {
      const note = vectors.notes[row] as number
      if (!keep(note)) continue
      let product = 0
      const from = row * size
      for (let at = 0; at < size; at += 1) {
        product += (values[from + at] as number) * (question[at] as number)
      }
      const score = product / length
      const before = best.get(note)
      if (!before || score > before.score) {
        best.set(note, { piece: vectors.pieces[row] as number, score })
      }
    }
    return [...best.entries()]
      .map(([note, found]) => ({ note, ...found }))
      .sort((a, b) => b.score - a.score || a.note - b.note)
  }

  function teamMemory(team: MemoryTeam): MemoryBackend {
    let canonicalRoot: string | undefined
    const safeRoot = (): string => {
      if (!canonicalRoot) canonicalRoot = initializeSafeRoot(team.root)
      else assertRootUnchanged(team.root, canonicalRoot)
      return canonicalRoot
    }
    if (team.folders) foldersOf.set(team.id, new Map(Object.entries(team.folders)))
    const folders = (): Map<string, string> => {
      let known = foldersOf.get(team.id)
      if (!known) {
        known = new Map()
        foldersOf.set(team.id, known)
      }
      return known
    }
    const indexed = (): string => {
      const safe = safeRoot()
      assertSafeTree(safe)
      sync(team.id, safe)
      return safe
    }

    /** Notes that hold every word of the query, then those that hold some of them. */
    function byWords(query: string, filter: Filter | undefined, count: number): Found[] {
      const asked = wordSearch(query)
      if (!asked.every) return []
      const index = store()
      const found = (rows: { id: number; key: string; bm25: number }[]): Found[] =>
        rows.map((row) => ({
          note: row.id,
          key: row.key,
          // SQLite's BM25 is below 0, the further the better: as a score from 0 up to 1.
          score: Math.abs(row.bm25) / (1 + Math.abs(row.bm25)),
        }))
      const every = found(index.byWords(team.id, asked.every, filter, count))
      if (every.length >= count || !asked.some) return every
      // A note's BM25 for several words is the sum of its BM25 for each it holds: the rarer a
      // word, the more it counts.
      const first = new Set(every.map((each) => each.note))
      const some = found(index.byWords(team.id, asked.some, filter, count + every.length))
      return [...every, ...some.filter((each) => !first.has(each.note))].slice(0, count)
    }

    /**
     * How much of a question each note holds, from 0 to 1: of the words the question names, the
     * ones the note has, each counting by how few of the Team's notes have it (as BM25 counts a
     * word). A word that no note holds counts too: a question most of whose words are nowhere
     * is not answered by the notes that happen to share one.
     */
    function shareOf(query: string): (note: number) => number {
      const index = store()
      const total = index.count(team.id)
      const words = wordSearch(query).each.map((word) => {
        const notes = index.matching(team.id, word)
        return { notes, weight: Math.log(1 + (total - notes.size + 0.5) / (notes.size + 0.5)) }
      })
      const whole = words.reduce((sum, word) => sum + word.weight, 0)
      return (note) =>
        whole > 0
          ? words.reduce((sum, word) => sum + (word.notes.has(note) ? word.weight : 0), 0) / whole
          : 0
    }

    /** The piece of a note that says most of what the query's words ask for: its first when none. */
    function wordsPiece(note: number, query: string): PieceRow | undefined {
      const pieces = store().pieces(note)
      const best = bestLine(
        pieces.map((piece) => piece.text),
        shownWords(query),
      )
      return pieces[best ?? 0]
    }

    /**
     * By meaning: every note that has a vector, the nearest to the question first, without
     * those the query leaves out.
     */
    async function byMeaning(query: string, filter: Filter | undefined): Promise<Near[]> {
      if (!embedder) return []
      const index = store()
      // Without a vector to compare with, the model is not asked.
      if (!teamVectors(team.id)) return []
      await modelChecked()
      const vectors = teamVectors(team.id)
      if (!vectors) return []
      const asked = wordSearch(query)
      const question = asked.asked ?? query
      const [vector] = await embedder.embed([question], 'question', closing.signal)
      if (!vector) return []
      if (vector.length !== vectors.size) {
        startOver()
        throw new Error(
          `the embedding model gives vectors of ${vector.length} numbers now, and the notes have vectors of ${vectors.size}: the notes are embedded again`,
        )
      }
      const having = filter ? index.having(team.id, filter) : undefined
      const without = asked.without ? index.matching(team.id, asked.without) : undefined
      const keep = (note: number) => (having?.has(note) ?? true) && !(without?.has(note) ?? false)
      return nearest(vectors, vector, keep)
    }

    /**
     * The two lists as one. A note counts by two things, each from 0 to 1: how near it is to
     * the question by meaning, between the last of the notes listed by meaning (0) and the
     * nearest (1), and how much of the question's words it holds. So a note that stands well
     * ahead of the others by meaning stays first unless another holds far more of the
     * question, and among notes about equally near (one walk report among many) the one that
     * holds the question's words comes first.
     *
     * Measured on the evaluation's questions (`pnpm eval:memory`), the right note first, among
     * the first three and among the ten shown: 78%, 93% and 99% this way; 72%, 85% and 97% by
     * meaning alone; 63%, 87% and 94% by the places in the two lists (reciprocal rank fusion),
     * which lets a note that shares a few common words stand before the one that answers.
     */
    function fused(
      query: string,
      near: readonly Near[],
      words: readonly Found[],
      count: number,
    ): Found[] {
      const index = store()
      const listed = near.slice(0, count)
      const first = listed[0]?.score ?? 0
      const last = listed.at(-1)?.score ?? 0
      const span = first - last
      const nearOf = new Map(near.map((each) => [each.note, each]))
      const keyOf = new Map(words.map((each) => [each.note, each.key]))
      const share = shareOf(query)
      const notes = new Set([...listed, ...words].map((each) => each.note))
      const found: { found: Found; sum: number; held: number }[] = []
      for (const note of notes) {
        const one = nearOf.get(note)
        const piece = one ? index.piece(one.piece) : undefined
        const key = keyOf.get(note) ?? piece?.key
        if (key === undefined) continue
        const held = share(note)
        // Where all listed are equally near, each of them is the nearest. A note without a
        // vector yet (written a moment ago) counts by its words alone: as near as it holds
        // the question.
        const nearness = one ? (span > 0 ? (one.score - last) / span : 1) : held
        found.push({
          found: {
            note,
            key,
            // What a hit says of itself: where it stands among what was found, from 0 to 1.
            score: Math.min(1, Math.max(0, (nearness + held) / 2)),
            ...(piece ? { piece } : {}),
          },
          sum: nearness + held,
          held,
        })
      }
      // Of two that count the same, the one that holds more of the question's words is first.
      return found
        .sort((a, b) => b.sum - a.sum || b.held - a.held || a.found.key.localeCompare(b.found.key))
        .map((each) => each.found)
    }

    /**
     * The notes in the order of the reranker's score. It reads pieces: of each note the one
     * nearest to the question by meaning and the one that holds the most of its words. A note
     * stands where its best piece does, and shows that piece.
     */
    async function reranked(query: string, found: readonly Found[]): Promise<Found[]> {
      if (!reranker || found.length === 0) return [...found]
      const asked = wordSearch(query).asked ?? query
      const read: { at: number; piece: PieceRow }[] = []
      found.slice(0, LISTED).forEach((each, at) => {
        const pieces = new Map<number, PieceRow>()
        if (each.piece) pieces.set(each.piece.id, each.piece)
        const holding = wordsPiece(each.note, query)
        if (holding) pieces.set(holding.id, holding)
        for (const piece of pieces.values()) read.push({ at, piece })
      })
      if (read.length === 0) return [...found]
      const scores = await reranker.rerank(
        asked,
        read.map(({ piece }) => readText(piece)),
        closing.signal,
      )
      const best = new Map<number, Found>()
      read.forEach(({ at, piece }, which) => {
        const each = found[at] as Found
        const score = scores[which] as number
        const before = best.get(at)
        if (!before || score > before.score) best.set(at, { ...each, score, piece })
      })
      const ordered = [...best.entries()]
        .sort((a, b) => b[1].score - a[1].score || a[0] - b[0])
        .map(([, each]) => each)
      const seen = new Set(ordered.map((each) => each.note))
      return [...ordered, ...found.filter((each) => !seen.has(each.note))]
    }

    /** A hit as the caller sees it: the note's key, the line found, and the text around it. */
    function hit(safe: string, query: string, found: Found): MemoryHit | undefined {
      const path = safeKey(safe, found.key)
      const info = inspectSafePath(safe, path)
      if (!info) return undefined
      if (!info.isFile()) throw unsafeMemoryPath(path, 'search result is not a regular file')
      const { line, snippet } = shown(readSafeFile(safe, path).content, query, found.piece)
      const folder = folderText(folders(), found.key)
      return { key: found.key, snippet, score: found.score, line, ...(folder ? { folder } : {}) }
    }

    async function search(query: string, opts: MemorySearchOptions): Promise<MemoryHit[]> {
      const limit = opts.limit ?? 10
      const safe = indexed()
      const filter = filterOf(opts.where)
      // More than are shown, so that a note well placed in one list alone is not lost.
      const wide = method === 'keywords' ? limit : Math.max(limit, LISTED)
      const words = byWords(query, filter, wide)
      let found = words
      if (method !== 'keywords') {
        try {
          const near = await byMeaning(query, filter)
          // Without a note found by meaning (none is embedded yet) the words' order stands.
          if (near.length > 0) found = fused(query, near, words, wide)
          if (method === 'reranked') found = await reranked(query, found)
        } catch (error) {
          if (state !== 'open') throw new MemoryIndexClosedError()
          // The notes are still found by their words, or stay in the order they had.
          meaningFailed(error)
          if (error instanceof ModelChanged) {
            // Another model answers under the name: what it is is asked again, and the vectors
            // of the one before go, for the notes to be embedded with this one.
            sameModel = undefined
            await modelChecked().catch(() => {})
            if (state !== 'open') throw new MemoryIndexClosedError()
          }
        }
      }
      const hits: MemoryHit[] = []
      for (const each of found) {
        if (hits.length >= limit) break
        const one = hit(safe, query, each)
        if (one) hits.push(one)
      }
      return hits
    }

    const listFolders = (): MemoryFolder[] =>
      [...folders().entries()]
        .map(([path, description]) => ({ path, description }))
        .sort((a, b) => a.path.localeCompare(b.path))

    return {
      method,

      init: () =>
        using(() => {
          indexed()
        }),

      read: (key) =>
        using(() => {
          const safe = safeRoot()
          const { content, stats } = readSafeFile(safe, safeKey(safe, key))
          return { key, content, updatedAt: stats.mtimeMs }
        }),

      write: (key, content) =>
        using(() => {
          const safe = safeRoot()
          assertSafeTree(safe)
          const stats = writeSafeFile(safe, safeKey(safe, key), content)
          // Indexed at once, so that the next search finds it by its words; its meaning is
          // embedded by the daemon shortly after (`embed`).
          assertSafeTree(safe)
          const index = store()
          index.write(() => {
            put(team.id, key, content, {
              size: stats.size,
              mtime: stats.mtimeMs,
              ctime: stats.ctimeMs,
            })
            index.dropUnusedVectors()
          })
          changed(team.id)
          sync(team.id, safe)
          return { key, content, updatedAt: stats.mtimeMs }
        }),

      search: (query, opts: MemorySearchOptions = {}) => using(() => search(query, opts)),

      list: () =>
        using(() => {
          const safe = safeRoot()
          assertSafeTree(safe)
          const out: MemoryEntry[] = []
          walkMd(safe, safe, '', out)
          return out.sort((a, b) => a.key.localeCompare(b.key))
        }),

      remove: (key) =>
        using(() => {
          const safe = safeRoot()
          assertSafeTree(safe)
          const path = safeKey(safe, key)
          const info = inspectSafePath(safe, path)
          if (info) {
            if (!info.isFile()) throw unsafeMemoryPath(path, 'memory entry is not a regular file')
            rmSync(path)
          }
          indexed()
        }),

      folders: () => using(listFolders),

      describeFolder: (folder, description) =>
        using(() => {
          const path = folderPath(folder)
          if (description?.trim()) folders().set(path, description.trim())
          else folders().delete(path)
          return listFolders()
        }),
    }
  }

  return {
    method,
    team: teamMemory,
    forget: (teamId) =>
      using(() => {
        store().removeTeam(teamId)
        vectorsOf.delete(teamId)
        foldersOf.delete(teamId)
      }),
    embed: ({ signal, onProgress } = {}) =>
      using(async () => {
        if (!embedder) return
        // Stopped by the caller, or at once by `close`.
        const stop = signal ? AbortSignal.any([closing.signal, signal]) : closing.signal
        const index = store()
        const run = async (): Promise<void> => {
          // With nothing to embed, the model is not asked.
          if (index.counts().waiting === 0) return
          await modelChecked()
          let done = index.counts().embedded
          /** Pieces the model refused by themselves: they stay waiting, and the run says so. */
          const refused = new Map<string, Error>()
          const some = async (pieces: readonly Waiting[]): Promise<void> => {
            stop.throwIfAborted()
            let vectors: Float32Array[]
            try {
              vectors = await embedder.embed(pieces.map(readText), 'note', stop)
            } catch (error) {
              if (!(error instanceof ModelRefusal)) throw error
              const [only] = pieces
              if (only && pieces.length === 1) {
                refused.set(only.hash, error)
                return
              }
              // Fewer at once may be taken, and one piece refused leaves the others theirs.
              const half = Math.ceil(pieces.length / 2)
              await some(pieces.slice(0, half))
              await some(pieces.slice(half))
              return
            }
            const size = vectors[0]?.length ?? 0
            index.write(() => {
              // Another size than the vectors that are there: those are of a model that was
              // here before under the same name, and go.
              if (index.meta('size') !== String(size)) {
                index.dropVectors()
                index.setMeta('size', String(size))
                done = 0
              }
              pieces.forEach((piece, at) => {
                index.setVector(piece.hash, vectors[at] as Float32Array)
              })
            })
            vectorsOf.clear()
            done += pieces.length
          }
          for (;;) {
            const waiting = index
              .waitingPieces(EMBEDDED_AT_ONCE + refused.size)
              .filter((piece) => !refused.has(piece.hash))
              .slice(0, EMBEDDED_AT_ONCE)
            if (waiting.length === 0) break
            const before = refused.size
            await some(waiting)
            onProgress?.(done, index.counts().pieces)
            // Every one of them refused: the model takes nothing as it is asked, and is not
            // asked for the rest.
            if (refused.size - before === waiting.length) break
          }
          const [first] = refused.values()
          if (first) {
            const pieces = refused.size === 1 ? 'a piece' : `${refused.size} pieces`
            throw new Error(`${pieces} of the notes could not be embedded: ${first.message}`)
          }
        }
        try {
          try {
            await run()
          } catch (error) {
            if (!(error instanceof ModelChanged)) throw error
            // Another model answers now: what it is asked again, and the notes are its to embed.
            sameModel = undefined
            await run()
          }
        } catch (error) {
          if (state !== 'open') throw new MemoryIndexClosedError()
          throw error
        }
      }),
    status: () =>
      using(() => {
        const { notes, waiting } = store().counts()
        return { notes, waiting: embedder ? waiting : 0 }
      }),
    close() {
      closed ??= (async () => {
        state = 'closing'
        closing.abort()
        if (active > 0) await new Promise<void>((done) => (drained = done))
        state = 'closed'
        opened?.close()
        opened = undefined
      })()
      return closed
    },
  }
}
