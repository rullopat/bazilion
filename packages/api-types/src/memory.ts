// Wire shapes for the per-team memory store. The `MemoryBackend` interface
// itself stays in apps/daemon/src/runtime/memory (it has methods and is
// server-internal); these are the values that cross the HTTP wire.

export interface MemoryEntry {
  key: string
  content: string
  updatedAt: number
}

/** `GET /api/teams/:id/memory/newest`: the notes changed last, and how many there are in all. */
export interface MemoryNewestResponse {
  notes: MemoryEntry[]
  total: number
}

export interface MemoryHit {
  key: string
  snippet: string
  score: number
  /** The line of the note the snippet is from, counted from 1. */
  line: number
  /** What the folders the note is in hold, as described (the widest folder first). */
  folder?: string
}

/**
 * A message found in what an Agent's conversations said: `memory_search` shows them to that
 * Agent beside its Team's notes. Of the conversation the search was asked in, only messages a
 * summary stands for are among them: the others are still before the Agent.
 */
export interface MemoryEarlierHit {
  conversationId: string
  conversationTitle: string
  /** Whether it is the conversation the search was asked in. */
  here: boolean
  /** The message's number in its conversation, from 1: `recall` reads on from it. */
  number: number
  role: 'user' | 'assistant'
  /** When it was written. */
  at: number | null
  snippet: string
  score: number
}

/** A folder of a Team's notes, with what it holds: given with every search hit in it. */
export interface MemoryFolder {
  /** The folder's path in the Team's memory, ending in `/`; `/` alone is the whole memory. */
  path: string
  description: string
}

/** `PUT /api/teams/:id/memory-folders`: a folder's description; `null` forgets it. */
export interface DescribeMemoryFolderRequest {
  path: string
  description: string | null
}

/**
 * Front-matter fields every note a search finds has: `{ "status": "open" }`, or a list of values
 * one of which it has (`{ "tags": ["travel", "food"] }`).
 */
export type MemoryWhere = Record<string, string | number | boolean | (string | number | boolean)[]>

/** How a Team's notes are searched (Setup → What Agents can do → Memory search). */
export type MemorySearchMethod = 'keywords' | 'meaning' | 'reranked'

/** A model the chosen search needs and does not have, or a fallback that cannot be used, and why. */
export interface MemoryModelNeed {
  kind: 'embeddings' | 'reranking'
  /** What the setting names (`provider:model`), when it names something that cannot be used. */
  named?: string
  /** Why, as a few words that end a sentence: `an embedding model is not chosen`. */
  why: string
  /** It is the fallback's setting that names it: the search goes on without a fallback. */
  fallback?: true
}

/** `GET /api/config/memory-search`: how memory is searched, and what that waits for. */
export interface MemorySearchStatus {
  /** The search chosen in Setup. */
  chosen: MemorySearchMethod
  /**
   * The search notes get now: by their words until an embedding model is chosen, and not
   * reranked until a reranker is.
   */
  inUse: MemorySearchMethod
  /** The provider's embedding model in use (`provider:model`). */
  embeddings?: string
  /** The provider's reranker in use (`provider:model`). */
  reranker?: string
  /** The models asked when those two cannot answer, where one is chosen and can be used. */
  fallbacks: { embeddings?: string; reranker?: string }
  /** What the chosen search still needs to be the one in use. */
  missing: MemoryModelNeed[]
  /** The fallbacks the settings name that cannot be used. */
  unusable: MemoryModelNeed[]
  /**
   * The models the connected providers have for what is missing, as the settings name them;
   * empty while nothing is.
   */
  offered: { embeddings: string[]; rerankers: string[] }
  /** The providers that have such models, by name, connected or not. */
  providers: { embeddings: string[]; rerankers: string[] }
  /** Notes in every Team's memory, and how many of them wait to be embedded. */
  notes: number
  waiting: number
  /** How many wait to be embedded by the fallback embedding model, when there is one. */
  fallbackWaiting?: number
  /**
   * What the search holds of the Agents' conversations: every message the owner and an Agent
   * wrote, which `memory_search` shows to the Agent whose conversations they are of.
   */
  conversations: {
    /** How many conversations have messages in it, and how many messages those are. */
    count: number
    messages: number
    /** How they are found: by their words unless a model on the owner's own servers reads them. */
    inUse: MemorySearchMethod
    /**
     * The models of the search that are not given them (`provider:model`): those of a provider
     * that is not a server of the owner's own.
     */
    notSent: string[]
    /** How many of the messages wait to be embedded. */
    waiting: number
  }
  /** Why notes could not be embedded the last time it was tried. */
  error?: string
}
