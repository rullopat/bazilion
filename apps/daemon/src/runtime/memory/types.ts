import type {
  MemoryEarlierHit,
  MemoryEntry,
  MemoryFolder,
  MemoryHit,
  MemorySearchMethod,
  MemoryWhere,
} from '@bazilion/api-types'

export interface MemorySearchOptions {
  limit?: number
  /** Front-matter fields every note found has: a value, or a list of values one of which it has. */
  where?: MemoryWhere
}

/** One Team's memory: its notes, searched in the home's index. */
export interface MemoryBackend {
  /** How `search` finds notes now: by keywords when not said. */
  readonly method?: MemorySearchMethod
  /** Initialize storage. Idempotent. */
  init(): Promise<void>
  /** Read a memory entry by key. Throws if missing. */
  read(key: string): Promise<MemoryEntry>
  /** Write or overwrite a memory entry. */
  write(key: string, content: string): Promise<MemoryEntry>
  /** Search memory for the notes that answer a query, best first. */
  search(query: string, opts?: MemorySearchOptions): Promise<MemoryHit[]>
  /** List all entries (sorted by key). */
  list(): Promise<MemoryEntry[]>
  /** Delete an entry. No-op if missing. */
  remove(key: string): Promise<void>
  /** What each described folder of notes holds, by path. */
  folders(): Promise<MemoryFolder[]>
  /** Describe a folder (`decisions/`), or forget its description with `null`; answers them all. */
  describeFolder(folder: string, description: string | null): Promise<MemoryFolder[]>
  /**
   * In a turn of an Agent: the messages of its own conversations that answer a query, best
   * first, without those of the turn's conversation that it still reads. Its Team's other
   * Agents are not shown them.
   */
  earlier?(query: string, opts?: { limit?: number }): Promise<MemoryEarlierHit[]>
}
