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

/** One of the models search by meaning runs on: embedding, reranking, query expansion. */
export type MemoryModelRole = 'embed' | 'rerank' | 'generate'

/** A model file in the home, and how its download goes. */
export interface MemoryModel {
  role: MemoryModelRole
  label: string
  /** Whether the chosen search needs it on this computer. */
  needed: boolean
  /**
   * `absent`: not there and not needed; `waiting`: next to download; `ready` and not needed: kept
   * from a search chosen before, until the owner removes it.
   */
  state: 'ready' | 'waiting' | 'downloading' | 'failed' | 'absent'
  /** Its size once there; what has come so far while it downloads. */
  bytes: number
  /** Its whole size, once its download says it. */
  total?: number
  error?: string
}

/** `GET /api/config/memory-search`: how memory is searched, and what that waits for. */
export interface MemorySearchStatus {
  /** The search chosen in Setup. */
  chosen: MemorySearchMethod
  /** The search notes get now: by keywords until the chosen one's models are here. */
  inUse: MemorySearchMethod
  /**
   * The graphics processor the models can run on here (`metal`, `cuda`, `vulkan`), or false: with
   * one, reranking answers in a second or two; without, in tens of seconds. Not asked while the
   * search is by words.
   */
  graphicsProcessor?: string | false
  /** A provider's embedding model (`provider:model`) used instead of the one on this computer. */
  embeddings?: string
  models: MemoryModel[]
  /** Notes in every Team's memory, and how many of them wait to be embedded. */
  notes: number
  waiting: number
  /** Why notes could not be embedded the last time it was tried. */
  error?: string
}

/**
 * A model's size as the search's choices in Setup say theirs (about 330 MB): in thousands, as file
 * managers count. The Memory search card and `bazilion memory status` both say it this way.
 */
export function modelSize(bytes: number): string {
  if (bytes < 1000 ** 2) return `${Math.round(bytes / 1000)} KB`
  if (bytes < 1000 ** 3) return `${Math.round(bytes / 1000 ** 2)} MB`
  return `${(bytes / 1000 ** 3).toFixed(2)} GB`
}

/** A graphics processor as qmd names it (`metal`, `cuda`, `vulkan`), as people know it. */
export function graphicsProcessorName(id: string): string {
  const known: Record<string, string> = { metal: 'Metal', cuda: 'CUDA', vulkan: 'Vulkan' }
  return known[id] ?? id
}
