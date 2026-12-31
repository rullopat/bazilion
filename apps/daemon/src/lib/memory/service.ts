// The daemon's memory: the home's index (runtime/memory/memory-index.ts), open while the daemon
// runs, with the search the settings choose and the provider's models they name. A change to
// either opens it again. What a turn's tools, the web UI and the CLI read and write of a Team's
// memory comes through here, and the notes written are embedded in the background.

import { existsSync, readdirSync, rmdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type {
  MemoryFolder,
  MemoryModelNeed,
  MemorySearchMethod,
  MemorySearchStatus,
  Team,
} from '@bazilion/api-types'
import type { BazilionDb } from '../../core/db/client.ts'
import { DomainError } from '../../core/errors.ts'
import type { Paths } from '../../core/paths.ts'
import { isProviderConfigured, PROVIDERS, type ProviderDef } from '../../core/providers.ts'
import { MEMORY_MODELS_GONE_KEY, openConfig } from '../../core/repos/config.ts'
import * as memoryFolderRepo from '../../core/repos/memoryFolders.ts'
import * as providerStateRepo from '../../core/repos/providerState.ts'
import * as teamRepo from '../../core/repos/teams.ts'
import {
  EARLIER_INDEX_FILES,
  EARLIER_TEAM_INDEX,
  folderPath,
  HOME_INDEX_FILENAME,
  type MemoryIndex,
  MemoryIndexClosedError,
  type MemoryTeam,
  openMemoryIndex,
} from '../../runtime/memory/memory-index.ts'
import { providerEmbedder, providerReranker } from '../../runtime/memory/models.ts'
import type { MemoryBackend } from '../../runtime/memory/types.ts'
import { LIST_TIMEOUT_MS, listLiveModels } from '../../runtime/providers/catalog.ts'
import {
  type ModelKind,
  mergedEnv,
  modelHeaders,
  type NamedModel,
  type SearchSettings,
  searchSettings,
  settingsKey,
} from './settings.ts'

/**
 * The model files 0.94.0 to 0.100.0 downloaded into `models/` in the home and ran in Bazilion's
 * own process, with what each gave the search; the third widened a question before a reranked
 * search. A file on its way had `.part` after its name.
 */
const EARLIER_MODELS: Readonly<Record<string, MemoryModelNeed['kind'] | undefined>> = {
  'embeddinggemma-300M-Q8_0.gguf': 'embeddings',
  'qwen3-reranker-0.6b-q8_0.gguf': 'reranking',
  'qmd-query-expansion-1.7B-q4_k_m.gguf': undefined,
}

const STOPPING = 'Bazilion is stopping'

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

/** A provider's model as the index asks it: with the key the provider has at that moment. */
const endpoint = (db: BazilionDb, model: NamedModel) => ({
  name: model.name,
  url: model.url,
  model: model.model,
  headers: () => modelHeaders(db, model),
})

/**
 * The models of the search that run on the owner's own servers (LM Studio, Ollama, llama.cpp,
 * llama-swap), by the names the settings give them. What was said in a conversation is sent to
 * these alone: a hosted provider is named to read the notes, and nobody chose it for the rest.
 */
export function ownModels(settings: SearchSettings): string[] {
  const { embeddings, embeddingsFallback, reranker, rerankerFallback } = settings
  return [embeddings, embeddingsFallback, reranker, rerankerFallback].flatMap((model) =>
    model?.provider.local ? [model.name] : [],
  )
}

/** The index as the settings want it now, opened again when they changed. */
function index(db: BazilionDb, paths: Paths): Promise<MemoryIndex> {
  const next = turn.then(async () => {
    if (closedHomes.has(db)) throw new DomainError(409, STOPPING)
    const settings: SearchSettings = searchSettings(db)
    const dbPath = join(paths.memoryDir, HOME_INDEX_FILENAME)
    const key = `${dbPath}\n${settingsKey(settings)}`
    if (open?.key === key) return open.index
    const previous = open
    open = undefined
    // What was asked of it ends first; an embedding run stops and goes on in the new one.
    await previous?.index.close().catch((error: Error) => {
      console.warn(`memory: closing the index failed: ${error.message}`)
    })
    const { embeddings, embeddingsFallback, reranker, rerankerFallback } = settings
    const embedder = (model: NamedModel) =>
      providerEmbedder({
        ...endpoint(db, model),
        promptNames: model.provider.embeddings?.promptNames ?? false,
      })
    // The owner has chosen what the search runs on: an update's notice has been answered.
    if (settings.missing.length === 0) openConfig(db).remove(MEMORY_MODELS_GONE_KEY)
    open = {
      key,
      index: openMemoryIndex({
        dbPath,
        teams: teamRepo.list(db, paths).map((team) => memoryTeam(db, team)),
        method: settings.method,
        ...(embeddings ? { embedder: embedder(embeddings) } : {}),
        ...(embeddingsFallback ? { fallbackEmbedder: embedder(embeddingsFallback) } : {}),
        ...(reranker ? { reranker: providerReranker(endpoint(db, reranker)) } : {}),
        ...(rerankerFallback
          ? { fallbackReranker: providerReranker(endpoint(db, rerankerFallback)) }
          : {}),
        // An embedding fallback that cannot be asked now is still named: its vectors wait.
        keep: settings.unusable.flatMap((need) =>
          need.kind === 'embeddings' && need.named ? [need.named] : [],
        ),
        // What conversations said is read by the models of the owner's own servers alone.
        own: ownModels(settings),
        // With a fallback that answered, the error says so; without one, what the notes got.
        onMeaningFailed: (error) =>
          console.warn(
            /answered instead$/.test(error.message)
              ? `memory: a model of the search by meaning failed: ${error.message}`
              : `memory: a search by meaning failed; notes were found by their words, or left in the order they had: ${error.message}`,
          ),
        onWaiting: () => embedLater(db, paths),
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
export async function withIndex<T>(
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

/**
 * Whether this home's index is open: from the daemon's start to its stop it is. What only
 * follows a change (a conversation that grew, an Agent that is gone) does nothing while it is
 * not, and whoever opens it next catches up.
 */
export function indexIsOpen(db: BazilionDb, paths: Paths): boolean {
  return (
    !closedHomes.has(db) &&
    open !== undefined &&
    open.key.startsWith(`${join(paths.memoryDir, HOME_INDEX_FILENAME)}\n`)
  )
}

/** Whether an error is the daemon's stop: nothing is asked of the index after it. */
export function stopped(error: unknown): boolean {
  return error instanceof DomainError && error.message === STOPPING
}

let embedding: Promise<void> | undefined
let embedAgain = false
/** Why the last embedding failed, until one works. */
let embedError: string | undefined

/**
 * Embeds what waits for it, in the background and one run at a time: asked during a run, one
 * more follows it. The index asks whenever it finds notes changed or vectors gone.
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

/** The search notes get now: the chosen one once the models it needs are named. */
export function memorySearchInUse(db: BazilionDb): MemorySearchMethod {
  return searchSettings(db).method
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
      return memorySearchInUse(db)
    },
    init: () => backend((memory) => memory.init()),
    read: (key) => backend((memory) => memory.read(key)),
    write: (key, content) => backend((memory) => memory.write(key, content)),
    async search(query, opts) {
      const hits = await backend((memory) => memory.search(query, opts))
      // An embedding run that failed is tried again when the notes are next searched: no clock
      // asks a provider that may still be away.
      if (embedError) embedLater(db, paths)
      return hits
    },
    list: () => backend((memory) => memory.list()),
    remove: (key) => backend((memory) => memory.remove(key)),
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
 * After the search settings changed: the index opens again for them, and the notes are embedded
 * with the model named now.
 */
export function memorySettingsChanged(db: BazilionDb, paths: Paths): void {
  embedLater(db, paths)
}

/**
 * The owner asks for the notes that wait to be embedded now (after a run failed and what made
 * it fail was put right): the run starts, and what the search is like at that moment is said.
 */
export async function embedWaitingNotes(
  db: BazilionDb,
  paths: Paths,
  signal?: AbortSignal,
): Promise<MemorySearchStatus> {
  // What the last run said is of that run: this one says its own when it ends.
  embedError = undefined
  embedLater(db, paths)
  return memorySearchStatus(db, paths, signal)
}

/**
 * What an update took from this home's search and the owner has not replaced yet: the models
 * the chosen search still misses, and when they went. Nothing for a home that never ran them.
 */
export function modelsGone(db: BazilionDb): { at: number; missing: MemoryModelNeed[] } | undefined {
  const at = Number(openConfig(db).get(MEMORY_MODELS_GONE_KEY))
  if (!Number.isFinite(at) || at <= 0) return undefined
  const { missing } = searchSettings(db)
  return missing.length > 0 ? { at, missing } : undefined
}

/** A model a connected provider has for the search, as a menu offers it. */
export interface OfferedModel {
  /** As the settings name it: `provider:model`. */
  value: string
  model: string
  providerName: string
  /** What else is worth knowing: the model another name stands for now. */
  note?: string
}

/** What one connected provider has: the models its table names, or the ones its server lists. */
async function offeredBy(
  provider: ProviderDef,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<Record<ModelKind, OfferedModel[]>> {
  const offered: Record<ModelKind, OfferedModel[]> = { embeddings: [], reranking: [] }
  const offer = (kind: ModelKind, model: string, note?: string) => {
    if (!provider[kind] || offered[kind].some((each) => each.model === model)) return
    offered[kind].push({
      value: `${provider.id}:${model}`,
      model,
      providerName: provider.displayName,
      ...(note ? { note } : {}),
    })
  }
  for (const model of provider.embeddings?.models ?? []) offer('embeddings', model)
  if (!provider.local) return offered
  // A server that does not answer now offers nothing.
  const live = await listLiveModels(provider.id, env, signal).catch(() => undefined)
  if (!live || live.error) return offered
  if (live.sorted) {
    // Its listing says what each entry is (llama-swap's): each model, then the other names the
    // server gives it, which follow whichever model it gives that name. Where it says what the
    // models are for, the ones that embed and the ones that rerank; where it does not, every
    // model, and one that cannot do it says so when it is asked. Never a name that stands for
    // several models: they would answer it by turns, and two models' vectors are not compared.
    for (const model of live.sorted) {
      if (model.selector) continue
      for (const kind of ['embeddings', 'reranking'] as const) {
        if (live.described && model.kind !== kind) continue
        offer(kind, model.id)
        for (const alias of model.aliases) offer(kind, alias, `now ${model.id}`)
      }
    }
    return offered
  }
  // It does not say which of its models embed or rerank: every model it lists is offered, and
  // one that cannot do it says so when it is asked.
  for (const model of live.models) {
    offer('embeddings', model)
    offer('reranking', model)
  }
  return offered
}

/**
 * The models the connected providers have for the search, as the settings name them: those the
 * provider table gives a provider with a key, and those a local server lists. A server whose
 * listing says what each model is for offers the ones that embed and the ones that rerank; one
 * that does not offers every model it lists.
 */
export async function offeredModels(
  db: BazilionDb,
  signal?: AbortSignal,
): Promise<Record<ModelKind, OfferedModel[]>> {
  const env = mergedEnv(db)
  const connected = providerStateRepo.listEnabled(db)
  const waited = AbortSignal.timeout(LIST_TIMEOUT_MS)
  const stop = signal ? AbortSignal.any([signal, waited]) : waited
  const each = await Promise.all(
    PROVIDERS.filter(
      (provider) =>
        (provider.embeddings || provider.reranking) &&
        connected.has(provider.id) &&
        isProviderConfigured(provider.id, env),
    ).map((provider) => offeredBy(provider, env, stop)),
  )
  return {
    embeddings: each.flatMap((offered) => offered.embeddings),
    reranking: each.flatMap((offered) => offered.reranking),
  }
}

/** Setup's view of memory search: what is chosen, what is in use, and what that waits for. */
export async function memorySearchStatus(
  db: BazilionDb,
  paths: Paths,
  signal?: AbortSignal,
): Promise<MemorySearchStatus> {
  const { method, notes, waiting, fallbackWaiting, said } = await withIndex(
    db,
    paths,
    async (current) => ({ method: current.method, ...(await current.status()) }),
  )
  const settings = searchSettings(db)
  const own = new Set(ownModels(settings))
  // Asked of the providers only while a model is still to choose.
  const offered = settings.missing.length > 0 ? await offeredModels(db, signal) : undefined
  const names = (models: readonly OfferedModel[] | undefined) =>
    (models ?? []).map((model) => model.value)
  return {
    chosen: settings.chosen,
    inUse: method,
    ...(settings.embeddings ? { embeddings: settings.embeddings.name } : {}),
    ...(settings.reranker ? { reranker: settings.reranker.name } : {}),
    fallbacks: {
      ...(settings.embeddingsFallback ? { embeddings: settings.embeddingsFallback.name } : {}),
      ...(settings.rerankerFallback ? { reranker: settings.rerankerFallback.name } : {}),
    },
    missing: settings.missing,
    unusable: settings.unusable,
    offered: { embeddings: names(offered?.embeddings), rerankers: names(offered?.reranking) },
    providers: {
      embeddings: PROVIDERS.filter((provider) => provider.embeddings).map(
        (provider) => provider.displayName,
      ),
      rerankers: PROVIDERS.filter((provider) => provider.reranking).map(
        (provider) => provider.displayName,
      ),
    },
    notes,
    waiting,
    ...(fallbackWaiting === undefined ? {} : { fallbackWaiting }),
    conversations: {
      count: said.conversations,
      messages: said.messages,
      inUse: said.method,
      notSent: [
        settings.embeddings,
        settings.embeddingsFallback,
        settings.reranker,
        settings.rerankerFallback,
      ].flatMap((model) => (model && !own.has(model.name) ? [model.name] : [])),
      waiting: said.waiting,
    },
    ...(embedError ? { error: embedError } : {}),
  }
}

/**
 * What earlier releases kept for the search and this one has no use for goes: each Team's own
 * index from before 0.94.0, the index of the home with its lock (0.94.0 to 0.100.0), and the
 * model files that ran in Bazilion's own process. A home whose search loses something by that
 * (a model it had whole, which the chosen search needs and no setting names) is told so in
 * Attention until its owner has chosen a provider's model, or a search without one.
 */
function leaveEarlierSearch(db: BazilionDb, paths: Paths): void {
  for (const team of teamRepo.list(db, paths)) {
    for (const suffix of ['', '-shm', '-wal', '-journal']) {
      rmSync(join(team.memoryPath, `${EARLIER_TEAM_INDEX}${suffix}`), { force: true })
    }
  }
  if (existsSync(paths.memoryDir)) {
    for (const name of readdirSync(paths.memoryDir)) {
      if (EARLIER_INDEX_FILES.test(name)) {
        rmSync(join(paths.memoryDir, name), { recursive: true, force: true })
      }
    }
  }
  if (!existsSync(paths.modelsDir)) return
  const had = new Set<MemoryModelNeed['kind']>()
  for (const name of readdirSync(paths.modelsDir)) {
    const whole = Object.hasOwn(EARLIER_MODELS, name)
    const onItsWay =
      name.endsWith('.part') && Object.hasOwn(EARLIER_MODELS, name.slice(0, -'.part'.length))
    if (!whole && !onItsWay) continue
    const gave = whole ? EARLIER_MODELS[name] : undefined
    if (gave) had.add(gave)
    rmSync(join(paths.modelsDir, name), { force: true })
  }
  // The folder goes with them, unless something else was put in it.
  if (readdirSync(paths.modelsDir).length === 0) rmdirSync(paths.modelsDir)
  if (searchSettings(db).missing.some((need) => had.has(need.kind))) {
    openConfig(db).set(MEMORY_MODELS_GONE_KEY, String(Date.now()))
  }
}

/**
 * At the daemon's start: what earlier releases kept for the search goes, every Team is indexed,
 * and what waits to be embedded is.
 */
export async function startMemory(db: BazilionDb, paths: Paths): Promise<void> {
  leaveEarlierSearch(db, paths)
  for (const team of teamRepo.list(db, paths)) {
    try {
      await teamMemory(db, paths, team).init()
    } catch (error) {
      console.log(`memory: Team ${team.id} could not be indexed: ${(error as Error).message}`)
    }
  }
  embedLater(db, paths)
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
