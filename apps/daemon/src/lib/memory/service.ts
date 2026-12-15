// The daemon's memory: the home's index (runtime/memory/qmd.ts), open while the daemon runs, with
// the search method and models the settings and the downloaded files give. A change to either
// opens it again. What a turn's tools, the web UI and the CLI read and write of a Team's memory
// comes through here, and the notes written are embedded in the background.

import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type {
  MemoryFolder,
  MemorySearchMethod,
  MemorySearchStatus,
  Team,
} from '@bazilion/api-types'
import type { BazilionDb } from '../../core/db/client.ts'
import { DomainError } from '../../core/errors.ts'
import type { Paths } from '../../core/paths.ts'
import * as memoryFolderRepo from '../../core/repos/memoryFolders.ts'
import * as teamRepo from '../../core/repos/teams.ts'
import {
  folderPath,
  HOME_INDEX_FILENAME,
  INDEX_FILENAME,
  type MemoryIndex,
  MemoryIndexClosedError,
  type MemoryTeam,
  openMemoryIndex,
} from '../../runtime/memory/qmd.ts'
import type { MemoryBackend } from '../../runtime/memory/types.ts'
import { modelStates, neededModels, removeUnusedModels, syncModels } from './models.ts'
import {
  chosenMethod,
  type IndexSettings,
  indexSettings,
  namedEmbeddings,
  settingsKey,
} from './settings.ts'

interface Open {
  index: MemoryIndex
  /** The settings it was opened with: another value opens it again. */
  key: string
}

let open: Open | undefined
/**
 * The homes whose memory was closed (the daemon's stop), by their database: nothing opens their
 * index again, and what began before is not carried on.
 */
const closedHomes = new WeakSet<BazilionDb>()
/** Index calls one after another: an index is closed before the next opens, never two open. */
let turn: Promise<unknown> = Promise.resolve()

function memoryTeam(db: BazilionDb, team: Pick<Team, 'id' | 'memoryPath'>): MemoryTeam {
  return {
    id: team.id,
    root: team.memoryPath,
    folders: Object.fromEntries(
      memoryFolderRepo.list(db, team.id).map((folder) => [folder.path, folder.description]),
    ),
  }
}

/** The index as the settings want it now, opened again when they changed. */
function index(db: BazilionDb, paths: Paths): Promise<MemoryIndex> {
  const next = turn.then(async () => {
    if (closedHomes.has(db)) throw new DomainError(409, 'Bazilion is stopping')
    const settings: IndexSettings = indexSettings(db, paths)
    const dbPath = join(paths.memoryDir, HOME_INDEX_FILENAME)
    const key = `${dbPath}\n${settingsKey(settings)}`
    if (open?.key === key) return open.index
    const previous = open
    open = undefined
    // What was asked of it ends first; an embedding run stops and goes on in the new one.
    await previous?.index.close().catch((error: Error) => {
      console.warn(`memory: closing the index failed: ${error.message}`)
    })
    open = {
      key,
      index: openMemoryIndex({
        dbPath,
        teams: teamRepo.list(db, paths).map((team) => memoryTeam(db, team)),
        method: settings.method,
        ...(settings.models ? { models: settings.models } : {}),
        onMeaningFailed: (error) =>
          console.warn(
            `memory: a search by meaning failed; notes were found by their words: ${error.message}`,
          ),
      }),
    }
    return open.index
  })
  turn = next.catch(() => {})
  return next
}

/**
 * `work` on the index the settings want: asked again of the next one when the one it began on
 * closed meanwhile (at the daemon's stop there is none, and `index` says so).
 */
async function withIndex<T>(
  db: BazilionDb,
  paths: Paths,
  work: (index: MemoryIndex) => Promise<T>,
): Promise<T> {
  for (;;) {
    try {
      return await work(await index(db, paths))
    } catch (error) {
      if (!(error instanceof MemoryIndexClosedError)) throw error
    }
  }
}

let embedding: Promise<void> | undefined
let embedAgain = false
/** Why the last embedding failed, until one works. */
let embedError: string | undefined

/**
 * Embeds what was written, in the background and one run at a time: a write during a run asks for
 * one more after it.
 */
export function embedLater(db: BazilionDb, paths: Paths): void {
  if (embedding) {
    embedAgain = true
    return
  }
  embedding = (async () => {
    do {
      embedAgain = false
      try {
        await withIndex(db, paths, (current) => current.embed())
        embedError = undefined
      } catch (error) {
        if (closedHomes.has(db)) return
        embedError = (error as Error).message
        console.warn(`memory: embedding the notes failed: ${embedError}`)
        return
      }
    } while (embedAgain)
  })().finally(() => {
    embedding = undefined
  })
}

/** The search notes get now: by keywords until the chosen one's models are here. */
export function memorySearchInUse(db: BazilionDb, paths: Paths): MemorySearchMethod {
  return indexSettings(db, paths).method
}

/** One Team's memory, for its Agents' tools, the web UI and the CLI. */
export function teamMemory(
  db: BazilionDb,
  paths: Paths,
  team: Pick<Team, 'id' | 'memoryPath'>,
): MemoryBackend {
  const backend = <T>(work: (memory: MemoryBackend) => Promise<T>) =>
    withIndex(db, paths, (current) => work(current.team(memoryTeam(db, team))))
  return {
    get method() {
      return memorySearchInUse(db, paths)
    },
    init: () => backend((memory) => memory.init()),
    read: (key) => backend((memory) => memory.read(key)),
    async write(key, content) {
      const entry = await backend((memory) => memory.write(key, content))
      embedLater(db, paths)
      return entry
    },
    search: (query, opts) => backend((memory) => memory.search(query, opts)),
    list: () => backend((memory) => memory.list()),
    async remove(key) {
      await backend((memory) => memory.remove(key))
      embedLater(db, paths)
    },
    folders: async (): Promise<MemoryFolder[]> => memoryFolderRepo.list(db, team.id),
    async describeFolder(folder, description) {
      const path = folderPath(folder)
      const text = description?.trim() ? description.trim() : null
      memoryFolderRepo.set(db, team.id, path, text)
      await backend((memory) => memory.describeFolder(path, text))
      return memoryFolderRepo.list(db, team.id)
    },
  }
}

/** A deleted Team's notes leave the index. */
export async function forgetTeamMemory(
  db: BazilionDb,
  paths: Paths,
  teamId: string,
): Promise<void> {
  await withIndex(db, paths, (current) => current.forget(teamId))
}

/**
 * After the search settings changed, or a model came: the models the chosen search needs are
 * downloaded, and the notes embedded with what is there now (the index opens again on its next
 * use). The others stay until the owner removes them, or chooses By their words.
 */
export function memorySettingsChanged(db: BazilionDb, paths: Paths): void {
  const chosen = chosenMethod(db)
  const remote = namedEmbeddings(db)?.remote
  syncModels(paths, neededModels(chosen, Boolean(remote)), () => embedLater(db, paths), {
    removeOthers: chosen === 'keywords',
  })
  embedLater(db, paths)
}

/** The model files the search does not use now go (Setup's Remove them). */
export async function removeUnusedMemoryModels(
  db: BazilionDb,
  paths: Paths,
): Promise<MemorySearchStatus> {
  removeUnusedModels(paths)
  return memorySearchStatus(db, paths)
}

/** Setup's view of memory search: what is chosen, what is in use, and what that waits for. */
export async function memorySearchStatus(
  db: BazilionDb,
  paths: Paths,
): Promise<MemorySearchStatus> {
  const { method, notes, waiting } = await withIndex(db, paths, async (current) => ({
    method: current.method,
    ...(await current.status()),
  }))
  const remote = namedEmbeddings(db)?.remote
  const chosen = chosenMethod(db)
  return {
    chosen,
    inUse: method,
    // What decides whether reranking fits: asked only of a search by meaning.
    ...(chosen === 'keywords' ? {} : { graphicsProcessor: await graphicsProcessor(db, paths) }),
    ...(remote ? { embeddings: remote.name } : {}),
    models: modelStates(paths),
    notes,
    waiting,
    ...(embedError ? { error: embedError } : {}),
  }
}

/** What qmd found on this computer, asked once: a graphics processor makes reranking quick. */
let found: Promise<string | false> | undefined

/**
 * The graphics processor qmd can run the models on (`metal`, `cuda`, `vulkan`), or none. Asked
 * when Setup or the CLI first wants it, not at the daemon's start: the asking loads qmd's native
 * runtime.
 */
function graphicsProcessor(db: BazilionDb, paths: Paths): Promise<string | false> {
  found ??= withIndex(db, paths, (current) => current.gpu()).catch((error: Error) => {
    console.log(`memory: no graphics processor found for the models: ${error.message}`)
    return false as const
  })
  return found
}

/**
 * At the daemon's start: each Team's own index from before 0.94.0 is removed (the home's one
 * replaces it), every Team is indexed, the models the chosen search needs start downloading, and
 * what waits to be embedded is.
 */
export async function startMemory(db: BazilionDb, paths: Paths): Promise<void> {
  for (const team of teamRepo.list(db, paths)) {
    for (const suffix of ['', '-shm', '-wal', '-journal']) {
      const file = join(team.memoryPath, `${INDEX_FILENAME}${suffix}`)
      if (existsSync(file)) rmSync(file, { force: true })
    }
  }
  for (const team of teamRepo.list(db, paths)) {
    try {
      await teamMemory(db, paths, team).init()
    } catch (error) {
      console.log(`memory: Team ${team.id} could not be indexed: ${(error as Error).message}`)
    }
  }
  memorySettingsChanged(db, paths)
}

/** At the daemon's stop: the home's index closes, and nothing opens it again. */
export async function closeMemory(db: BazilionDb): Promise<void> {
  closedHomes.add(db)
  const next = turn.then(async () => {
    const previous = open
    open = undefined
    await previous?.index.close()
  })
  turn = next.catch(() => {})
  await next
}
