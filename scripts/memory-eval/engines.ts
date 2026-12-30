// The ways of searching that the evaluation compares, each behind the same two calls. The first
// three are Bazilion's memory index as the daemon opens it (`openMemoryIndex`), so what is
// measured is what an Agent's `memory_search` gets. The others try, with the same index and
// models, what an index of Bazilion's own could do differently; that index is one more entry here.

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  type MemoryIndex,
  type MemoryTeam,
  openMemoryIndex,
  type SearchMethod,
} from '../../apps/daemon/src/runtime/memory/qmd.ts'
import type { Question } from './questions.ts'
import { type Found, fuse, SHOWN } from './score.ts'

/** The model files a way of searching runs on, as a home keeps them in `models/`. */
export interface Models {
  embed?: string
  rerank?: string
  generate?: string
}

export type Way = 'words' | 'meaning' | 'wordings' | 'reranker' | 'both' | 'reranked'

export const WAYS: Readonly<
  Record<Way, { label: string; method: SearchMethod; needs: readonly (keyof Models)[] }>
> = {
  // Bazilion's three ways, as Setup offers them.
  words: { label: 'by words', method: 'keywords', needs: [] },
  meaning: { label: 'by meaning', method: 'meaning', needs: ['embed'] },
  reranked: {
    label: 'by meaning, reranked',
    method: 'reranked',
    needs: ['embed', 'rerank', 'generate'],
  },
  // What an index of Bazilion's own could do with the same models, tried on top of `meaning`.
  wordings: {
    label: 'with other wordings',
    method: 'meaning',
    needs: ['embed'],
  },
  reranker: {
    label: "in the reranker's order",
    method: 'meaning',
    needs: ['embed', 'rerank'],
  },
  both: {
    label: "other wordings, reranker's order",
    method: 'meaning',
    needs: ['embed', 'rerank'],
  },
}

/** How many notes the reranker is given to put in order, as many as qmd gives it. */
const CANDIDATES = 40

/** How long a piece is that qmd cuts a long note into, in characters (900 tokens of four). */
const PIECE = 3600

/**
 * The part of a note around a line, a piece long: what a reranker reads of a long note that was
 * found by its words. A note no longer than a piece is read whole.
 */
export function partAround(text: string, line: number): string {
  if (text.length <= PIECE) return text
  const lines = text.split('\n')
  let at = 0
  for (let index = 0; index < Math.min(line - 1, lines.length); index += 1) {
    at += (lines[index]?.length ?? 0) + 1
  }
  const from = Math.max(0, Math.min(at - PIECE / 2, text.length - PIECE))
  return text.slice(from, from + PIECE)
}

/** A note found, and the line of it that the search pointed at. */
interface Hit {
  key: string
  line: number
}

/** The part of qmd that scores notes against a question with the reranker model. */
interface Reranker {
  rerank(
    query: string,
    documents: { file: string; text: string }[],
  ): Promise<{ results: { file: string; score: number }[] }>
}

/** The parts of a qmd store that the evaluation calls itself, past Bazilion's own search. */
interface Store {
  internal?: { llm?: Reranker }
  /** The notes nearest to a text by meaning, each with where its nearest piece starts. */
  searchVector(
    query: string,
    options: { collection: string; limit: number },
  ): Promise<{ displayPath: string; body: string; chunkPos?: number }[]>
}

/** An index opened for one method, with every Team's notes in it. */
export interface Opened {
  search(way: Way, question: Question): Promise<Found>
  close(): Promise<void>
}

/**
 * Opens the index at `dbPath` for a method and brings every Team's notes into it; with an
 * embedding model, embeds the ones that are not yet (`onEmbedded` says how far that is). Opened
 * on notes that are all embedded, it loads its models at the first search, as a daemon does
 * whose models were idle.
 */
export async function open(options: {
  dbPath: string
  method: SearchMethod
  teams: readonly (MemoryTeam & { notes?: ReadonlyMap<string, string> })[]
  models: Models
  onEmbedded?: (done: number, total: number) => void
}): Promise<Opened> {
  const { method, teams, models } = options
  const failures: string[] = []
  // qmd is the daemon's dependency, not this folder's: it is loaded from the daemon's folder, to
  // reach its reranker, which Bazilion's own search calls only inside qmd's whole pipeline.
  const qmd = await import(
    pathToFileURL(
      join(import.meta.dirname, '../../apps/daemon/node_modules/@tobilu/qmd/dist/index.js'),
    ).href
  )
  let store: Store | undefined
  const index: MemoryIndex = openMemoryIndex({
    dbPath: options.dbPath,
    teams,
    method,
    ...(method === 'keywords'
      ? {}
      : {
          models:
            method === 'reranked'
              ? models
              : { embed: models.embed, ...(models.rerank ? { rerank: models.rerank } : {}) },
        }),
    createStore: async (config) => {
      const created = await qmd.createStore(config)
      store = created
      return created
    },
    // A search that fell back to words would be measured as something it is not.
    onMeaningFailed: (error) => failures.push(error.message),
  })
  const teamOf = new Map(teams.map((team) => [team.id, team]))
  async function ask(team: string, query: string, limit = SHOWN): Promise<Hit[]> {
    const memory = teamOf.get(team)
    if (!memory) throw new Error(`the evaluation has no Team ${team}`)
    const hits = await index.team(memory).search(query, { limit })
    if (failures.length > 0) throw new Error(`search by meaning failed: ${failures[0]}`)
    return hits.map((hit) => ({ key: hit.key, line: hit.line }))
  }
  /** The question and each wording searched by themselves, then made one list. */
  async function wordings(question: Question, limit: number): Promise<Hit[]> {
    const others = [question.words, question.answer].filter(
      (text): text is string => typeof text === 'string',
    )
    const lists = [await ask(question.team, question.ask, limit)]
    for (const other of others) lists.push(await ask(question.team, other, limit))
    // A note keeps the line of the first search that found it, the question's own before others.
    const line = new Map<string, number>()
    for (const hit of lists.flat()) if (!line.has(hit.key)) line.set(hit.key, hit.line)
    // By the places a note has in the lists, the question's own list counting double.
    return fuse(
      lists.map((list) => list.map((hit) => hit.key)),
      [2, ...others.map(() => 1)],
      limit,
    ).map((key) => ({ key, line: line.get(key) ?? 1 }))
  }
  /**
   * The piece of each note that is nearest to the question by meaning. Bazilion's search does not
   * say which piece that is: qmd shows the piece that holds the most of the question's words, and
   * a note's first piece when none does. An index that keeps the pieces itself knows it.
   */
  async function nearestPieces(team: string, query: string): Promise<Map<string, string>> {
    const pieces = new Map<string, string>()
    const found = (await store?.searchVector(query, { collection: team, limit: CANDIDATES })) ?? []
    for (const each of found) {
      // A note's path in the index is `<team>/<its key>/note.md`.
      const key = each.displayPath.slice(team.length + 1, -'/note.md'.length)
      const from = each.chunkPos ?? 0
      pieces.set(key, each.body.slice(from, from + PIECE))
    }
    return pieces
  }
  /**
   * The notes found, in the order of the reranker's own score against the question. The reranker
   * reads pieces, as an index that keeps pieces would give it: of each note the piece nearest to
   * the question by meaning and the part around the line found by its words, which are one and
   * the same for a note no longer than a piece. A note stands where its best piece does.
   */
  async function reranked(
    question: Question,
    hits: readonly Hit[],
  ): Promise<{ keys: string[]; scores: number[] }> {
    const notes = teamOf.get(question.team)?.notes
    const reranker = store?.internal?.llm
    if (!reranker || !notes) throw new Error('the reranker or the notes are not there')
    const nearest = await nearestPieces(question.team, question.ask)
    const documents = hits.flatMap((hit, at) => {
      const text = notes.get(hit.key) ?? ''
      const pieces = new Set([partAround(text, hit.line)])
      const piece = nearest.get(hit.key)
      if (piece && text.length > PIECE) pieces.add(piece)
      return [...pieces].map((each, which) => ({ file: `${at}/${which}`, text: each }))
    })
    const { results } = await reranker.rerank(question.ask, documents)
    const score = new Map<string, number>()
    for (const result of results) {
      const key = hits[Number(result.file.split('/')[0])]?.key
      if (key) score.set(key, Math.max(score.get(key) ?? 0, result.score))
    }
    const ordered = hits
      .map((hit) => hit.key)
      .sort((a, b) => (score.get(b) ?? 0) - (score.get(a) ?? 0))
      .slice(0, SHOWN)
    return { keys: ordered, scores: ordered.map((key) => score.get(key) ?? 0) }
  }
  try {
    for (const team of teams) await index.team(team).init()
    if (method !== 'keywords') {
      // Nothing is loaded for notes that are embedded already: the first search loads the models.
      if ((await index.status()).waiting > 0) await index.embed({ onProgress: options.onEmbedded })
      const { waiting } = await index.status()
      if (waiting > 0) throw new Error(`${waiting} notes could not be embedded`)
    }
  } catch (error) {
    await index.close()
    throw error
  }
  return {
    async search(way, question) {
      const started = performance.now()
      const keys = (hits: readonly Hit[]) => ({ keys: hits.map((hit) => hit.key) })
      let found: { keys: string[]; scores?: number[] }
      if (way === 'wordings') found = keys(await wordings(question, SHOWN))
      else if (way === 'reranker') {
        found = await reranked(question, await ask(question.team, question.ask, CANDIDATES))
      } else if (way === 'both') {
        found = await reranked(question, await wordings(question, CANDIDATES))
      } else found = keys(await ask(question.team, question.ask))
      return { ...found, ms: Math.round(performance.now() - started) }
    },
    close: () => index.close(),
  }
}
