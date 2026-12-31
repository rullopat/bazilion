// The search index over every Team's memory notes, and over what was said in each Agent's
// conversations: one file for the home (`store.ts`), which only the daemon opens; a turn's
// worker asks the daemon (`memoryHost`). What was said is found as notes are, each message a
// text of its own, by its Agent alone, and is read only by models on the owner's own servers:
// with none of those it is found by its words. Notes are found by
// their words (SQLite's full-text search) and, with an embedding model, by what they mean: each
// note is cut into pieces (`pieces.ts`), each piece has a vector, and a question's vector is
// compared with them here, in the daemon. The two lists are made one by the places a note has
// in them. A reranker then reads the pieces found and puts them in its own order. Each of the two
// models can have a fallback, asked when the first cannot answer: a fallback embedding model has
// vectors of its own of every piece, since two models' vectors are not compared.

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
import {
  type ConversationRow,
  type Filter,
  filterOf,
  hashOf,
  IndexStore,
  notesOf,
  type PieceRow,
  type Scope,
  saidBy,
} from './store.ts'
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
  /**
   * The embedding model asked when the first cannot answer a question. It embeds every note
   * too, so that its vectors are there when it is needed.
   */
  fallbackEmbedder?: Embedder
  /** The reranker: needed to put what is found in its order. */
  reranker?: Reranker
  /** The reranker asked when the first cannot answer. */
  fallbackReranker?: Reranker
  /**
   * Embedding models that are named and cannot be asked now (a fallback whose account is not
   * connected), by the names the settings give them: their vectors stay for when they can.
   */
  keep?: readonly string[]
  /**
   * The models that read what conversations said, by the names the settings give them: the ones
   * on the owner's own servers. What was said goes to no other model, so with none of them it
   * is found by its words.
   */
  own?: readonly string[]
  /**
   * A model of the search by meaning failed (the provider, its model, vectors of another size).
   * Its fallback answered instead, as the error says then; without one that could, the notes
   * were found by their words alone, or left in the order they had before reranking.
   */
  onMeaningFailed?: (error: Error) => void
  /** Notes were found changed, or their vectors gone: there is something to embed. */
  onWaiting?: () => void
}

/** A message of a conversation, as the index is given it. */
export interface SaidMessage {
  /** Its number in the conversation, from 1. */
  number: number
  role: 'user' | 'assistant'
  /** When it was written. */
  at?: number
  text: string
}

/** A message found in what an Agent's conversations said. */
export interface SaidHit {
  conversation: string
  number: number
  role: string
  at: number | null
  /** The part of the message that says why it was found. */
  snippet: string
  score: number
}

/** What was said in one Agent's conversations: every message its owner and the Agent wrote. */
export interface SaidMemory {
  /** How its messages are found: by their words when no model of the owner's own reads them. */
  readonly method: SearchMethod
  /** A conversation of the Agent as its file was when the index read it; none when it never did. */
  conversation(conversationId: string): Promise<ConversationRow | undefined>
  /**
   * A conversation as it is now: its messages, in place of what the index held of it. A
   * message that is the same keeps its vector.
   */
  put(conversation: ConversationRow, messages: readonly SaidMessage[]): Promise<void>
  /**
   * A conversation that only grew since: the messages added to it, and how far its file was
   * read. What the index holds of it stays as it is.
   */
  add(conversation: ConversationRow, messages: readonly SaidMessage[]): Promise<void>
  /** A conversation leaves the index. */
  remove(conversationId: string): Promise<void>
  /**
   * The messages that answer a query, best first. `here` names the conversation the asker is
   * in: the messages of it that no summary stands for are before the asker, and are not found.
   */
  search(query: string, options?: { limit?: number; here?: string }): Promise<SaidHit[]>
}

export interface MemoryIndex {
  readonly method: SearchMethod
  /** One Team's memory. */
  team(team: MemoryTeam): MemoryBackend
  /** What was said in one Agent's conversations. */
  said(agentId: string): SaidMemory
  /** Removes a deleted Team's notes from the index. */
  forget(teamId: string): Promise<void>
  /** Removes a deleted Agent's conversations from the index. */
  forgetAgent(agentId: string): Promise<void>
  /** Every conversation the index has read, of every Agent. */
  conversations(): Promise<ConversationRow[]>
  /**
   * Embeds every piece that is not yet, with the embedding model and then with its fallback;
   * nothing without one. Vectors of another model, or of another size, all go and every note is
   * embedded again. A model that fails leaves the other its run, and the failure is thrown at
   * the end. `onProgress` counts the vectors made and to make, of both models together.
   */
  embed(options?: {
    signal?: AbortSignal
    onProgress?: (done: number, total: number) => void
  }): Promise<void>
  /**
   * How many notes the index holds, how many of them wait to be embedded and, with a fallback
   * embedding model, how many wait for that one; and what it holds of conversations.
   */
  status(): Promise<{
    notes: number
    waiting: number
    fallbackWaiting?: number
    said: {
      conversations: number
      messages: number
      /** How they are found: by their words when no model of the owner's own reads them. */
      method: SearchMethod
      /** How many messages wait to be embedded by the model that reads them. */
      waiting: number
    }
  }>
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

/** The vectors of a scope's pieces, one after another in one array. */
interface TeamVectors {
  pieces: number[]
  notes: number[]
  size: number
  values: Float32Array
}

/** An embedding model that is asked, and what is held of it while the index is open. */
interface Space {
  embedder: Embedder
  /** Whether it reads what conversations said: a model on the owner's own servers. */
  said: boolean
  /**
   * The question last asked and its vector: a search of the notes and one of what the
   * conversations said ask the same question one after the other, and the model once.
   */
  asked?: { question: string; vector: Promise<Float32Array | undefined> }
  /** Its vectors of each scope's pieces, read once and kept until they change. */
  vectors: Map<string, TeamVectors>
  /** The check that the vectors kept are of the model that answers now. */
  same?: Promise<void>
}

/** A scope as a key: a Team's notes and an Agent's conversations never share one. */
const keyOf = (scope: Scope): string => `${scope.said ? 'said' : 'notes'}:${scope.id}`

/**
 * What a hit shows of a message, in characters: a line or two around what was found. `recall`
 * reads the message whole. Shapes output only.
 */
const SAID_SHOWN = 300

/** A model's failure, with the one that answered in its place. */
function answeredInstead(failure: unknown, name: string): Error {
  const message = failure instanceof Error ? failure.message : String(failure)
  return new Error(`${message}; its fallback ${name} answered instead`)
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
  // A fallback stands behind a model there is, and is another model than that one.
  const behind = <Model extends { name: string }>(first: Model | undefined, second?: Model) =>
    first ? [first, ...(second && second.name !== first.name ? [second] : [])] : []
  const own = new Set(options.own ?? [])
  /** The embedding models asked, the chosen one first: each has vectors of its own. */
  const spaces: Space[] = behind(embedder, options.fallbackEmbedder).map((each) => ({
    embedder: each,
    said: own.has(each.name),
    vectors: new Map(),
  }))
  /** The rerankers asked, the chosen one first. */
  const rerankers = behind(reranker, options.fallbackReranker)
  /** How what conversations said is found: by its words when no model asked reads it. */
  const saidMethod: SearchMethod = !spaces.some((space) => space.said)
    ? 'keywords'
    : rerankers.some((each) => own.has(each.name))
      ? 'reranked'
      : 'meaning'
  /** What a model still has to embed: notes, and what conversations said when it reads that. */
  const waitingFor = (index: IndexStore, space: Space): number => {
    const { waiting, saidWaiting } = index.embedded(space.embedder.name)
    return waiting + (space.said ? saidWaiting : 0)
  }

  let opened: IndexStore | undefined
  const store = (): IndexStore => {
    if (!opened) {
      const index = new IndexStore(options.dbPath)
      opened = index
      // Vectors are kept under the name of the model that made them: those of a model that is
      // no longer named go, and a model named now starts with none. A search by words keeps
      // them all, for when notes are searched by meaning again.
      const names = spaces.map((space) => space.embedder.name)
      if (names.length > 0) {
        index.write(() => index.keepModels([...names, ...(options.keep ?? [])]))
      }
      if (spaces.some((space) => waitingFor(index, space) > 0)) options.onWaiting?.()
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

  /**
   * The vectors kept of a model are of the one that answers now, told what a text is the way it
   * is now: those of another are in another space, and go. Found out when the model is about to
   * be asked anyway (a search with vectors to compare, notes to embed), since it takes asking it.
   */
  function modelChecked(space: Space): Promise<void> {
    if (!space.same) {
      const { name } = space.embedder
      const checked = space.embedder.identity(closing.signal).then((identity) => {
        const index = store()
        if (index.modelMeta(name, 'identity') === identity) return
        const had = index.embedded(name).embedded > 0
        index.write(() => {
          index.dropVectors(name)
          index.setModelMeta(name, 'identity', identity)
        })
        space.vectors.clear()
        // A question's vector of the model before is of another space too.
        space.asked = undefined
        if (had) options.onWaiting?.()
      })
      space.same = checked
      // What could not be found out now is asked again at the next use.
      checked.catch(() => {
        if (space.same === checked) space.same = undefined
      })
    }
    return space.same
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
    store().put(notesOf(teamId), { key, ...file, text, title, fields: noteFields(text), pieces })
  }

  /** Brings a Team's notes into the index as its folder has them now. */
  function sync(teamId: string, root: string): void {
    const index = store()
    const files = noteFiles(root)
    const known = new Map(index.notes(notesOf(teamId)).map((note) => [note.key, note]))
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
    if (different) changed(notesOf(teamId))
  }

  function changed(scope: Scope): void {
    for (const space of spaces) space.vectors.delete(keyOf(scope))
    // What a conversation said waits for a model that reads it, and for no other.
    if (spaces.some((space) => !scope.said || space.said)) options.onWaiting?.()
  }

  function scopeVectors(space: Space, scope: Scope): TeamVectors | undefined {
    const cached = space.vectors.get(keyOf(scope))
    if (cached) return cached
    const rows = store().vectors(space.embedder.name, scope)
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
    space.vectors.set(keyOf(scope), vectors)
    return vectors
  }

  /** Every vector of a model goes: it gives another size now than when they were made. */
  function startOver(space: Space): void {
    store().dropVectors(space.embedder.name)
    space.vectors.clear()
    space.asked = undefined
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

  /** A question's vector by one model: asked once while the same question is asked again. */
  function questionVector(space: Space, question: string): Promise<Float32Array | undefined> {
    if (space.asked?.question === question) return space.asked.vector
    const vector = space.embedder
      .embed([question], 'question', closing.signal)
      .then(([first]) => first)
    space.asked = { question, vector }
    // A failure is the asker's to hear, and is not kept for the next one.
    vector.catch(() => {
      if (space.asked?.vector === vector) space.asked = undefined
    })
    return vector
  }

  /**
   * How the texts of one scope are found: a Team's notes, or what an Agent's conversations
   * said. What was said is read by the models of the owner's own servers alone, so its search
   * is by words where none of the models asked is one of those.
   */
  function finder(scope: Scope) {
    const reading = scope.said ? spaces.filter((space) => space.said) : spaces
    const ordering = scope.said ? rerankers.filter((each) => own.has(each.name)) : rerankers
    const how: SearchMethod =
      reading.length === 0 ? 'keywords' : ordering.length > 0 ? 'reranked' : 'meaning'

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
      const every = found(index.byWords(scope, asked.every, filter, count))
      if (every.length >= count || !asked.some) return every
      // A note's BM25 for several words is the sum of its BM25 for each it holds: the rarer a
      // word, the more it counts.
      const first = new Set(every.map((each) => each.note))
      const some = found(index.byWords(scope, asked.some, filter, count + every.length))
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
      const total = index.count(scope)
      const words = wordSearch(query).each.map((word) => {
        const notes = index.matching(scope, word)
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
     * What one model's vectors say: every note that has one, the nearest to the question first,
     * without those the query leaves out. Nothing when it has no vector to compare with.
     */
    async function nearBy(
      space: Space,
      query: string,
      filter: Filter | undefined,
    ): Promise<Near[] | undefined> {
      const index = store()
      // Without a vector to compare with, the model is not asked.
      if (!scopeVectors(space, scope)) return undefined
      await modelChecked(space)
      const vectors = scopeVectors(space, scope)
      if (!vectors) return undefined
      const asked = wordSearch(query)
      const question = asked.asked ?? query
      const vector = await questionVector(space, question)
      if (!vector) return undefined
      if (vector.length !== vectors.size) {
        startOver(space)
        throw new Error(
          `the embedding model ${space.embedder.name} gives vectors of ${vector.length} numbers now, and the notes have vectors of ${vectors.size}: the notes are embedded again`,
        )
      }
      const having = filter ? index.having(scope, filter) : undefined
      const without = asked.without ? index.matching(scope, asked.without) : undefined
      const keep = (note: number) => (having?.has(note) ?? true) && !(without?.has(note) ?? false)
      return nearest(vectors, vector, keep)
    }

    /**
     * By meaning: the chosen embedding model's answer, or its fallback's when the chosen one
     * cannot answer or has embedded nothing yet. A fallback compares the question with its own
     * vectors of the same notes.
     */
    async function byMeaning(query: string, filter: Filter | undefined): Promise<Near[]> {
      let failed: unknown
      for (const space of reading) {
        try {
          const near = await nearBy(space, query, filter)
          if (!near) continue
          if (failed !== undefined) meaningFailed(answeredInstead(failed, space.embedder.name))
          return near
        } catch (error) {
          if (state !== 'open') throw new MemoryIndexClosedError()
          if (error instanceof ModelChanged) {
            // Another model answers under the name: what it is is asked again, and the vectors
            // of the one before go, for the notes to be embedded with this one.
            space.same = undefined
            await modelChecked(space).catch(() => {})
            if (state !== 'open') throw new MemoryIndexClosedError()
          }
          failed ??= error
        }
      }
      if (failed !== undefined) throw failed
      return []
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
      if (ordering.length === 0 || found.length === 0) return [...found]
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
      const texts = read.map(({ piece }) => readText(piece))
      // The chosen reranker, or its fallback when that one cannot answer.
      let scores: number[] | undefined
      let failed: unknown
      for (const each of ordering) {
        try {
          scores = await each.rerank(asked, texts, closing.signal)
          if (failed !== undefined) meaningFailed(answeredInstead(failed, each.name))
          break
        } catch (error) {
          if (state !== 'open') throw new MemoryIndexClosedError()
          failed ??= error
        }
      }
      if (!scores) throw failed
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

    /**
     * The texts that answer a query, best first: as many as `limit`, or more where a reranker
     * or the two lists made one had more to place.
     */
    async function find(query: string, filter: Filter | undefined, limit: number) {
      // More than are shown, so that a note well placed in one list alone is not lost.
      const wide = how === 'keywords' ? limit : Math.max(limit, LISTED)
      const words = byWords(query, filter, wide)
      let found = words
      if (how !== 'keywords') {
        try {
          const near = await byMeaning(query, filter)
          // Without a note found by meaning (none is embedded yet) the words' order stands.
          if (near.length > 0) found = fused(query, near, words, wide)
          if (how === 'reranked') found = await reranked(query, found)
        } catch (error) {
          if (state !== 'open' || error instanceof MemoryIndexClosedError) {
            throw new MemoryIndexClosedError()
          }
          // The notes are still found by their words, or stay in the order they had.
          meaningFailed(error)
        }
      }
      return found
    }

    return { how, find, wordsPiece }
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
    const { find } = finder(notesOf(team.id))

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
      const found = await find(query, filterOf(opts.where), limit)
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
          changed(notesOf(team.id))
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

  /** What a hit shows of a message: from the line that holds the most of the query on. */
  function shownOfSaid(text: string, query: string): string {
    const lines = text.split('\n')
    const found = bestLine(lines, shownWords(query))
    const from =
      found ??
      Math.max(
        0,
        lines.findIndex((line) => line.trim() !== ''),
      )
    const flat = lines.slice(from).join(' ').replace(/\s+/g, ' ').trim()
    return flat.length > SAID_SHOWN ? `${flat.slice(0, SAID_SHOWN - 1)}…` : flat
  }

  function saidMemory(agentId: string): SaidMemory {
    const scope = saidBy(agentId)
    const { how, find, wordsPiece } = finder(scope)
    /** A message of a conversation, written into the index under its number. */
    const keep = (index: IndexStore, conversationId: string, message: SaidMessage): void => {
      const note = index.put(scope, {
        key: `${conversationId}/${message.number}`,
        size: message.text.length,
        mtime: message.at ?? 0,
        ctime: 0,
        text: message.text,
        title: '',
        fields: {},
        pieces: piecesOf(message.text).map((piece) => ({
          ...piece,
          hash: hashOf(`${piece.heading}\n\n${piece.text}`),
        })),
      })
      index.setSaid(note, {
        conversation: conversationId,
        number: message.number,
        role: message.role,
        at: message.at ?? null,
      })
    }
    return {
      method: how,

      conversation: (conversationId) =>
        using(() => {
          const known = store().conversation(conversationId)
          return known?.agent === agentId ? known : undefined
        }),

      put: (conversation, messages) =>
        using(() => {
          const index = store()
          const before = new Map(index.saidIn(conversation.id).map((each) => [each.number, each]))
          let different = false
          index.write(() => {
            for (const message of messages) {
              const known = before.get(message.number)
              before.delete(message.number)
              // The same message as before keeps its row, and its pieces their vectors.
              if (known && known.hash === hashOf(message.text) && known.role === message.role) {
                continue
              }
              different = true
              keep(index, conversation.id, message)
            }
            // What the conversation no longer holds there: it was cut back.
            for (const gone of before.values()) {
              different = true
              index.remove(gone.note)
            }
            index.setConversation({ ...conversation, agent: agentId })
            if (different) index.dropUnusedVectors()
          })
          if (different) changed(scope)
        }),

      add: (conversation, messages) =>
        using(() => {
          const index = store()
          index.write(() => {
            for (const message of messages) keep(index, conversation.id, message)
            index.setConversation({ ...conversation, agent: agentId })
          })
          if (messages.length > 0) changed(scope)
        }),

      remove: (conversationId) =>
        using(() => {
          const index = store()
          // Only a conversation of this Agent: an id is not taken on trust.
          if (index.conversation(conversationId)?.agent !== agentId) return
          index.write(() => {
            index.removeConversation(conversationId)
            index.dropUnusedVectors()
          })
          for (const space of spaces) space.vectors.delete(keyOf(scope))
        }),

      search: (query, { limit = 10, here } = {}) =>
        using(async () => {
          const index = store()
          // What the asker still reads: the messages of its conversation after the summary.
          const mine = here === undefined ? undefined : index.conversation(here)
          const before: Filter | undefined =
            mine?.agent === agentId
              ? {
                  sql: 'n.id NOT IN (SELECT note FROM said WHERE conversation = ? AND number > ?)',
                  values: [mine.id, mine.upto],
                }
              : undefined
          const found = await find(query, before, limit)
          const hits: SaidHit[] = []
          for (const each of found) {
            if (hits.length >= limit) break
            const said = index.said(each.note)
            // The piece a model placed it by, else the one that holds the most of the words.
            const piece = each.piece ?? wordsPiece(each.note, query)
            if (!said || !piece) continue
            hits.push({
              conversation: said.conversation,
              number: said.number,
              role: said.role,
              at: said.at,
              snippet: shownOfSaid(piece.text, query),
              score: each.score,
            })
          }
          return hits
        }),
    }
  }

  return {
    method,
    team: teamMemory,
    said: saidMemory,
    forget: (teamId) =>
      using(() => {
        const scope = notesOf(teamId)
        store().removeAll(scope)
        for (const space of spaces) space.vectors.delete(keyOf(scope))
        foldersOf.delete(teamId)
      }),
    forgetAgent: (agentId) =>
      using(() => {
        const scope = saidBy(agentId)
        store().removeAll(scope)
        for (const space of spaces) space.vectors.delete(keyOf(scope))
      }),
    conversations: () => using(() => store().conversations()),
    embed: ({ signal, onProgress } = {}) =>
      using(async () => {
        if (spaces.length === 0) return
        // Stopped by the caller, or at once by `close`.
        const stop = signal ? AbortSignal.any([closing.signal, signal]) : closing.signal
        const index = store()
        /**
         * The vectors there are, by model: what `onProgress` adds up, counted for it alone. A
         * run nobody watches follows every turn, and counts nothing.
         */
        const made = new Map<string, number>()
        const counted = (name: string): void => {
          if (onProgress) made.set(name, index.embedded(name).embedded)
        }
        for (const { embedder: each } of spaces) counted(each.name)
        const progress = (): void => {
          if (!onProgress) return
          let done = 0
          for (const count of made.values()) done += count
          const { pieces, piecesWithSaid } = index.counts()
          const total = spaces.reduce((sum, { said }) => sum + (said ? piecesWithSaid : pieces), 0)
          onProgress(done, total)
        }
        /** One model's run: every piece that has no vector of it gets one. */
        const run = async (space: Space): Promise<void> => {
          const { name } = space.embedder
          // With nothing to embed, the model is not asked.
          if (waitingFor(index, space) === 0) return
          await modelChecked(space)
          // Vectors of another model under the name went with that check.
          counted(name)
          /** Pieces the model refused by themselves: they stay waiting, and the run says so. */
          const refused = new Map<string, Error>()
          const some = async (pieces: readonly Waiting[]): Promise<void> => {
            stop.throwIfAborted()
            let vectors: Float32Array[]
            try {
              vectors = await space.embedder.embed(pieces.map(readText), 'note', stop)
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
            let all = false
            index.write(() => {
              // Another size than the vectors that are there: those are of a model that was
              // here before under the same name, and go.
              if (index.modelMeta(name, 'size') !== String(size)) {
                index.dropVectors(name)
                index.setModelMeta(name, 'size', String(size))
                made.set(name, 0)
                all = true
              }
              pieces.forEach((piece, at) => {
                index.setVector(name, piece.hash, vectors[at] as Float32Array)
              })
            })
            // Read again where these pieces are, and nowhere else: a turn that ends adds its
            // messages, and the rest of the home keeps the vectors it has in memory.
            if (all) space.vectors.clear()
            else {
              for (const scope of index.holders(pieces.map((piece) => piece.hash))) {
                space.vectors.delete(keyOf(scope))
              }
            }
            made.set(name, (made.get(name) ?? 0) + pieces.length)
          }
          for (;;) {
            // What conversations said is its to embed only when it reads that.
            const waiting = index
              .waitingPieces(name, EMBEDDED_AT_ONCE + refused.size, space.said)
              .filter((piece) => !refused.has(piece.hash))
              .slice(0, EMBEDDED_AT_ONCE)
            if (waiting.length === 0) break
            const before = refused.size
            await some(waiting)
            progress()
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
        // A model that fails leaves the other its run: the notes are then found by the one that
        // has them, and what failed is said once both are through.
        let failed: unknown
        for (const space of spaces) {
          try {
            try {
              await run(space)
            } catch (error) {
              if (!(error instanceof ModelChanged)) throw error
              // Another model answers now: what it is is asked again, and the notes are its to
              // embed.
              space.same = undefined
              await run(space)
            }
          } catch (error) {
            if (state !== 'open') throw new MemoryIndexClosedError()
            stop.throwIfAborted()
            failed ??= error
          }
        }
        if (failed !== undefined) throw failed
      }),
    status: () =>
      using(() => {
        const index = store()
        const [first, second] = spaces
        const { notes, messages, conversations } = index.counts()
        // What conversations said waits for the first of the models that read it.
        const reads = spaces.find((space) => space.said)
        return {
          notes,
          waiting: first ? index.embedded(first.embedder.name).waiting : 0,
          ...(second ? { fallbackWaiting: index.embedded(second.embedder.name).waiting } : {}),
          said: {
            conversations,
            messages,
            method: saidMethod,
            waiting: reads ? index.embedded(reads.embedder.name).saidWaiting : 0,
          },
        }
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
