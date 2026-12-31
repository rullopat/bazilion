// The ways of searching that the evaluation compares, each Bazilion's memory index as the daemon
// opens it (`openMemoryIndex`), so that what is measured is what an Agent's `memory_search` gets:
// its Team's notes, and what its own conversations said, asked from another conversation. The
// models are a provider's, named as the settings name them and reached as the environment says
// of the provider: its address and its key, under their settings' names. Whatever the provider,
// the models named here are given the made-up conversations too, as the models of a server of
// the owner's own are: that search is what is measured.

import { providerKey } from '../../apps/daemon/src/core/media-routes.ts'
import { type ModelKind, modelNamed } from '../../apps/daemon/src/lib/memory/settings.ts'
import {
  type MemoryTeam,
  openMemoryIndex,
  type SearchMethod,
} from '../../apps/daemon/src/runtime/memory/memory-index.ts'
import {
  type ModelEndpoint,
  providerEmbedder,
  providerReranker,
} from '../../apps/daemon/src/runtime/memory/models.ts'
import { type EvalAgent, type SaidQuestion, saidKey } from './conversations.ts'
import type { Question } from './questions.ts'
import { type Found, SHOWN } from './score.ts'

/** The models a way of searching asks, each as `provider:model`. */
export type Models = Partial<Record<ModelKind, string>>

export type Way = 'words' | 'meaning' | 'reranked'

/** Bazilion's three ways, as Setup offers them. */
export const WAYS: Readonly<
  Record<Way, { label: string; method: SearchMethod; needs: readonly ModelKind[] }>
> = {
  words: { label: 'by words', method: 'keywords', needs: [] },
  meaning: { label: 'by meaning', method: 'meaning', needs: ['embeddings'] },
  reranked: {
    label: 'by meaning, reranked',
    method: 'reranked',
    needs: ['embeddings', 'reranking'],
  },
}

/** A provider's model as it is asked, or the reason it cannot be. */
function endpoint(kind: ModelKind, name: string): ModelEndpoint & { promptNames: boolean } {
  const named = modelNamed(kind, name, process.env)
  if ('missing' in named) throw new Error(named.missing.why)
  const { provider, model, url } = named.model
  const key = providerKey(provider.id, process.env)
  return {
    name,
    url,
    model,
    promptNames: provider.embeddings?.promptNames ?? false,
    ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}),
  }
}

/** An index opened for one method, with every Team's notes and every Agent's conversations in it. */
export interface Opened {
  search(question: Question): Promise<Found>
  /** What the question's Agent is shown of its own conversations: each `saidKey`, best first. */
  searchSaid(question: SaidQuestion): Promise<Found>
  close(): Promise<void>
}

/**
 * Opens the index at `dbPath` for a method and brings every Team's notes into it; with an
 * embedding model, embeds the ones that are not yet (`onEmbedded` says how far that is).
 */
export async function open(options: {
  dbPath: string
  method: SearchMethod
  teams: readonly MemoryTeam[]
  /** The Agents whose conversations are searched too. */
  agents?: readonly EvalAgent[]
  models: Models
  onEmbedded?: (done: number, total: number) => void
}): Promise<Opened> {
  const { method, teams, models } = options
  const failures: string[] = []
  const index = openMemoryIndex({
    dbPath: options.dbPath,
    teams,
    method,
    ...(method !== 'keywords' && models.embeddings
      ? { embedder: providerEmbedder(endpoint('embeddings', models.embeddings)) }
      : {}),
    ...(method === 'reranked' && models.reranking
      ? { reranker: providerReranker(endpoint('reranking', models.reranking)) }
      : {}),
    own: [models.embeddings, models.reranking].flatMap((name) => (name ? [name] : [])),
    // A search that fell back to words would be measured as something it is not.
    onMeaningFailed: (error) => failures.push(error.message),
  })
  if (index.method !== method) {
    await index.close()
    throw new Error(`no model was named to search ${WAYS_BY_METHOD[method]}`)
  }
  const teamOf = new Map(teams.map((team) => [team.id, team]))
  try {
    for (const team of teams) await index.team(team).init()
    for (const agent of options.agents ?? []) {
      for (const conversation of agent.conversations) {
        await index.said(agent.id).put(
          {
            id: conversation.id,
            agent: agent.id,
            file: 'made up',
            size: 0,
            leaf: null,
            count: conversation.messages.length,
            // Asked from another conversation, as an Agent asks about what it no longer reads.
            upto: 0,
          },
          conversation.messages,
        )
      }
    }
    if (method !== 'keywords') {
      await index.embed(options.onEmbedded ? { onProgress: options.onEmbedded } : {})
      const { waiting, said } = await index.status()
      if (waiting > 0) throw new Error(`${waiting} notes could not be embedded`)
      if (said.waiting > 0) throw new Error(`${said.waiting} messages could not be embedded`)
    }
  } catch (error) {
    await index.close()
    throw error
  }
  return {
    async search(question) {
      const memory = teamOf.get(question.team)
      if (!memory) throw new Error(`the evaluation has no Team ${question.team}`)
      const started = performance.now()
      const hits = await index.team(memory).search(question.ask, { limit: SHOWN })
      const ms = Math.round(performance.now() - started)
      if (failures.length > 0) throw new Error(`search by meaning failed: ${failures[0]}`)
      // Of the note that answers, whether the hit shows the line that does.
      const right = hits.find((hit) => question.notes.includes(hit.key))
      return {
        keys: hits.map((hit) => hit.key),
        // A reranker's score says how sure it is that a note answers.
        ...(method === 'reranked' ? { scores: hits.map((hit) => hit.score) } : {}),
        ...(question.line && right ? { line: right.snippet.includes(question.line) } : {}),
        ms,
      }
    },
    async searchSaid(question) {
      const started = performance.now()
      const hits = await index.said(question.agent).search(question.ask, { limit: SHOWN })
      const ms = Math.round(performance.now() - started)
      if (failures.length > 0) throw new Error(`search by meaning failed: ${failures[0]}`)
      return { keys: hits.map((hit) => saidKey(hit.conversation, hit.number)), ms }
    },
    close: () => index.close(),
  }
}

const WAYS_BY_METHOD: Record<SearchMethod, string> = {
  keywords: WAYS.words.label,
  meaning: WAYS.meaning.label,
  reranked: WAYS.reranked.label,
}
