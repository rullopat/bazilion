// The model files memory search by meaning runs on: qmd's own three, downloaded once from Hugging
// Face into `models/` in the home and given to qmd by their path. Which are needed follows the
// search the owner chose (Setup → What Agents can do → Memory search); a download starts by itself. A file no
// longer needed stays until the owner removes it (Setup offers to), or chooses By their words.

import {
  closeSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { MemoryModel, MemoryModelRole } from '@bazilion/api-types'
import type { Paths } from '../../core/paths.ts'
import type { SearchMethod } from '../../runtime/memory/qmd.ts'

/**
 * qmd's default models, as qmd 2.9.0 names them (`DEFAULT_*_MODEL_URI` in its llm.js): the ones it
 * is tuned and tested with. Kept here so that the files a home downloaded stay the ones Bazilion
 * was checked with, whatever a later qmd prefers.
 */
const MODELS: Record<MemoryModelRole, { uri: string; label: string }> = {
  embed: {
    uri: 'hf:ggml-org/embeddinggemma-300M-GGUF/embeddinggemma-300M-Q8_0.gguf',
    label: 'Embedding model (EmbeddingGemma 300M)',
  },
  rerank: {
    uri: 'hf:ggml-org/Qwen3-Reranker-0.6B-Q8_0-GGUF/qwen3-reranker-0.6b-q8_0.gguf',
    label: 'Reranker (Qwen3 Reranker 0.6B)',
  },
  generate: {
    uri: 'hf:tobil/qmd-query-expansion-1.7B-gguf/qmd-query-expansion-1.7B-q4_k_m.gguf',
    label: 'Query expansion (qmd 1.7B)',
  },
}
export const MODEL_ROLES: readonly MemoryModelRole[] = ['embed', 'rerank', 'generate']

/** Where Hugging Face serves a file named `hf:<owner>/<repository>/<file>`. */
export function downloadUrl(role: MemoryModelRole): string {
  const [owner, repository, ...file] = MODELS[role].uri.slice('hf:'.length).split('/')
  return `https://huggingface.co/${owner}/${repository}/resolve/main/${file.join('/')}`
}

/** The model's file in the home. */
export function modelFile(paths: Paths, role: MemoryModelRole): string {
  return join(paths.modelsDir, MODELS[role].uri.split('/').at(-1) as string)
}

/** A file is there once its download is over: until then it is `<file>.part`. */
export function modelReady(paths: Paths, role: MemoryModelRole): boolean {
  return existsSync(modelFile(paths, role))
}

/** The models a search needs on this computer; a provider's embedding model replaces the first. */
export function neededModels(method: SearchMethod, providerEmbeds: boolean): MemoryModelRole[] {
  if (method === 'keywords') return []
  const embed: MemoryModelRole[] = providerEmbeds ? [] : ['embed']
  return method === 'reranked' ? [...embed, 'rerank', 'generate'] : embed
}

interface Download {
  state: 'waiting' | 'downloading' | 'failed'
  bytes: number
  total?: number
  error?: string
  abort?: AbortController
}

const downloads = new Map<MemoryModelRole, Download>()
let running: Promise<void> | undefined
let wanted: MemoryModelRole[] = []

/** Each model's file as it is now: there, on its way (and how far), failed, or not asked for. */
export function modelStates(paths: Paths): MemoryModel[] {
  return MODEL_ROLES.map((role) => {
    const download = downloads.get(role)
    const needed = wanted.includes(role)
    const base = { role, label: MODELS[role].label, needed }
    if (modelReady(paths, role)) {
      return { ...base, state: 'ready', bytes: statSync(modelFile(paths, role)).size }
    }
    if (!download) return { ...base, state: needed ? 'waiting' : 'absent', bytes: 0 }
    return {
      ...base,
      state: download.state,
      bytes: download.bytes,
      ...(download.total !== undefined ? { total: download.total } : {}),
      ...(download.error ? { error: download.error } : {}),
    }
  })
}

/** Whether the file starts as every GGUF model does: not an error page saved under its name. */
function isGguf(file: string): boolean {
  const fd = openSync(file, 'r')
  try {
    const head = Buffer.alloc(4)
    return readSync(fd, head, 0, 4, 0) === 4 && head.toString('latin1') === 'GGUF'
  } finally {
    closeSync(fd)
  }
}

/** Downloads one model, going on from what an earlier try left in `<file>.part`. */
async function download(
  paths: Paths,
  role: MemoryModelRole,
  state: Download,
  url: string,
): Promise<void> {
  mkdirSync(paths.modelsDir, { recursive: true })
  const file = modelFile(paths, role)
  const part = `${file}.part`
  const have = existsSync(part) ? statSync(part).size : 0
  const abort = new AbortController()
  state.abort = abort
  state.state = 'downloading'
  const response = await fetch(url, {
    headers: have > 0 ? { Range: `bytes=${have}-` } : {},
    signal: abort.signal,
  })
  if (response.status === 416) {
    // What an earlier try left is no start of this file: the next try starts it again.
    rmSync(part, { force: true })
    throw new Error('the download could not go on from where it stopped; it starts again')
  }
  if (!response.ok || !response.body) {
    throw new Error(`Hugging Face answered ${response.status} ${response.statusText}`.trim())
  }
  // 206 goes on from what is there; a full answer starts the file again.
  const resumed = response.status === 206
  const length = Number(response.headers.get('content-length'))
  state.bytes = resumed ? have : 0
  if (Number.isFinite(length) && length > 0) state.total = state.bytes + length
  // A failure on either side (the connection, a full disk) ends both and is this download's.
  await pipeline(
    response.body as unknown as AsyncIterable<Uint8Array>,
    async function* (chunks: AsyncIterable<Uint8Array>) {
      for await (const chunk of chunks) {
        state.bytes += chunk.byteLength
        yield chunk
      }
    },
    createWriteStream(part, { flags: resumed ? 'a' : 'w' }),
    { signal: abort.signal },
  )
  if (state.total !== undefined && statSync(part).size !== state.total) {
    throw new Error('the download ended before the whole file came')
  }
  if (!isGguf(part)) {
    rmSync(part, { force: true })
    throw new Error('what came is not a model file')
  }
  renameSync(part, file)
}

/**
 * Gets the files `needed` names into `models/`: the missing ones are downloaded one after another,
 * in the background, and `onReady` runs when one has come. A download no one needs now stops, and
 * what it left goes; a file no longer needed stays, unless `removeOthers` (By their words).
 */
export function syncModels(
  paths: Paths,
  needed: MemoryModelRole[],
  onReady: () => void,
  options: {
    removeOthers?: boolean
    /** Where each file is downloaded from: Hugging Face, or a test's stand-in. */
    source?: (role: MemoryModelRole) => string
  } = {},
): void {
  wanted = needed
  for (const role of MODEL_ROLES) {
    if (needed.includes(role)) continue
    downloads.get(role)?.abort?.abort()
    downloads.delete(role)
    rmSync(`${modelFile(paths, role)}.part`, { force: true })
    if (options.removeOthers) rmSync(modelFile(paths, role), { force: true })
  }
  for (const role of needed) {
    if (modelReady(paths, role)) continue
    const known = downloads.get(role)
    // A failed one is tried again when asked for again (a start, a change, Try again).
    if (!known || known.state === 'failed') downloads.set(role, { state: 'waiting', bytes: 0 })
  }
  asked = { paths, onReady, source: options.source ?? downloadUrl }
  pump()
}

/** Removes the model files the search does not use now; says which went. */
export function removeUnusedModels(paths: Paths): MemoryModelRole[] {
  const unused = MODEL_ROLES.filter((role) => !wanted.includes(role) && modelReady(paths, role))
  for (const role of unused) rmSync(modelFile(paths, role), { force: true })
  return unused
}

/** What the last `syncModels` asked for: the download loop goes by it. */
let asked:
  | { paths: Paths; onReady: () => void; source: (role: MemoryModelRole) => string }
  | undefined

/** The next model waiting to download. */
function nextWaiting(paths: Paths): MemoryModelRole | undefined {
  return wanted.find((role) => !modelReady(paths, role) && downloads.get(role)?.state === 'waiting')
}

/** Downloads the waiting models one after another, unless that is under way already. */
function pump(): void {
  if (running || !asked) return
  running = (async () => {
    for (;;) {
      const current = asked
      const next = current && nextWaiting(current.paths)
      if (!current || !next) break
      const state = downloads.get(next) as Download
      try {
        await download(current.paths, next, state, current.source(next))
        downloads.delete(next)
        current.onReady()
      } catch (error) {
        if (downloads.get(next) !== state) continue // removed meanwhile: not a failure
        state.state = 'failed'
        state.error = (error as Error).message
        delete state.abort
        console.warn(`memory: downloading ${MODELS[next].label} failed: ${state.error}`)
      }
    }
  })().finally(() => {
    running = undefined
    // Asked for while the loop was ending.
    if (asked && nextWaiting(asked.paths)) pump()
  })
}
