// The llama-swap server as the media calls reach it (BAZ-148): its address and key, what its listing
// says of a chosen model, and whether that model is loaded yet. llama-swap loads a model on its
// first request, from seconds to minutes, and holds the request meanwhile: calls to it wait as
// long as that takes, stopped only by the turn (or the page) that asked.

import { Agent } from 'undici'
import {
  answeredByReady,
  findListed,
  type MediaKind,
  offeredFor,
  type SortedModel,
  type SwapServer,
  sortListing,
  swapModelOf,
  swapServer,
} from '../core/llama-swap.ts'
import { CannotTake } from './media/fallback.ts'
import { type Fetch, look, madeBytes, okJson, type Pause, pause, requireOk } from './media/http.ts'

/** No limit on how long the server takes to answer: loading a model comes first. */
const UNHURRIED = new Agent({ headersTimeout: 0, bodyTimeout: 0 })

/** `fetch` that waits for the server as long as it takes, until the caller's signal stops it. */
export const swapFetch: Fetch = (input, init) =>
  fetch(input, { ...init, dispatcher: UNHURRIED } as RequestInit)

/** Every model the server lists, sorted by what it is for. */
export async function swapListing(
  server: SwapServer,
  options: { fetch?: Fetch; signal?: AbortSignal } = {},
): Promise<SortedModel[]> {
  const response = await (options.fetch ?? fetch)(`${server.url}/models`, {
    headers: { ...server.headers, accept: 'application/json' },
    ...(options.signal ? { signal: options.signal } : {}),
  })
  await requireOk(response, 'llama-swap')
  return sortListing(await response.json())
}

/** The chosen model as the server lists it now; throws, in words, when it does not list it so. */
export async function swapModel(
  server: SwapServer,
  modelId: string,
  kind: MediaKind,
  options: { fetch?: Fetch; signal?: AbortSignal } = {},
): Promise<SortedModel> {
  const model = findListed(await swapListing(server, options), modelId)
  if (!model) throw new CannotTake(`llama-swap does not list ${modelId} now`)
  // Speech is asked of any speech model, as it was before a described and a cloned voice had
  // settings of their own: Setup offers only one with a voice to name, and one set from a
  // terminal whose listing names none says its voices itself. The rest goes by the listing.
  const takes = kind === 'speech' ? model.kind === 'speech' : offeredFor(model, kind)
  if (!takes) throw new CannotTake(`llama-swap lists ${modelId}, but not as a ${KIND[kind]}`)
  return model
}

const KIND: Record<MediaKind, string> = {
  images: 'model that draws pictures',
  svg: 'model that writes a picture as SVG',
  video: 'video model',
  audio: 'music and sound model',
  transcription: 'transcription model',
  speech: 'speech model',
  'voice-design': 'speech model that takes a description of the voice',
  'voice-cloning': 'speech model that takes a recording of the voice',
  decisions: 'decision model that answers questions',
  moderation: 'decision model that gives safety verdicts',
}

/** A route of the model as an address: a path under the server's host. */
export function routeOf(server: SwapServer, path: string): string {
  return `${server.root}${path.startsWith('/') ? path : `/${path}`}`
}

/**
 * The models llama-swap has loaded and ready (`GET /running`), by their ids; undefined when it
 * does not say, so a caller says nothing rather than something wrong.
 */
async function swapReady(
  server: SwapServer,
  options: { fetch?: Fetch; signal?: AbortSignal } = {},
): Promise<Set<string> | undefined> {
  try {
    const response = await (options.fetch ?? fetch)(`${server.root}/running`, {
      headers: { ...server.headers, accept: 'application/json' },
      ...(options.signal ? { signal: options.signal } : {}),
    })
    if (!response.ok) return undefined
    const body = (await response.json()) as { running?: { model?: unknown; state?: unknown }[] }
    if (!Array.isArray(body?.running)) return undefined
    return new Set(
      body.running.flatMap((entry) =>
        typeof entry?.model === 'string' && entry.state === 'ready' ? [entry.model] : [],
      ),
    )
  } catch {
    return undefined
  }
}

/** Whether llama-swap has the model loaded and ready; undefined when it does not say. */
export async function swapLoaded(
  server: SwapServer,
  modelId: string,
  options: { fetch?: Fetch; signal?: AbortSignal } = {},
): Promise<boolean | undefined> {
  return (await swapReady(server, options))?.has(modelId)
}

/**
 * Whether llama-swap would answer a request for `name` with a model it has loaded and ready, so
 * that the request loads nothing and puts nothing away: the model the name is, by its id or an
 * alias, or the one a selector's strategy takes (`answeredByReady`). Its listing states a
 * model's window loaded or not, so nothing else says this. False when the server does not say:
 * nothing is loaded on a guess.
 */
export async function answersLoaded(
  name: string,
  env: Readonly<Record<string, string | undefined>>,
  options: { fetch?: Fetch; signal?: AbortSignal } = {},
): Promise<boolean> {
  const server = swapServer(env)
  const [listed, ready] = await Promise.all([
    swapListing(server, options).catch(() => undefined),
    swapReady(server, options),
  ])
  if (!listed || !ready) return false
  const model = findListed(listed, name)
  // A name the server does not list is asked for as it is.
  return model ? answeredByReady(model, ready) : ready.has(name)
}

/** How often a job is asked about: a look costs the server nothing. */
const LOOK_EVERY_MS = 5_000

/**
 * A job of Gufo's media servers (a video, a song, a sound): started at `jobs`, asked about until it
 * ends, and what it made. A look that gets no answer is asked again, since the job goes on.
 */
export async function gufoJob(
  server: SwapServer,
  jobs: string,
  body: Record<string, unknown>,
  who: string,
  options: { fetch?: Fetch; signal?: AbortSignal; wait?: Pause } = {},
): Promise<Buffer> {
  const ask = options.fetch ?? swapFetch
  const wait = options.wait ?? pause
  const { signal } = options
  const withSignal = signal ? { signal } : {}
  const started = await okJson<{ id?: string }>(
    await ask(jobs, {
      method: 'POST',
      headers: { ...server.headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...withSignal,
    }),
    who,
  )
  if (!started.id) throw new Error(`${who} started no job`)
  const job = `${jobs}/${encodeURIComponent(started.id)}`
  for (;;) {
    await wait(LOOK_EVERY_MS, signal)
    const looked = await look<{ status?: string; error?: { message?: string } | string }>(
      () => ask(job, { headers: server.headers, ...withSignal }),
      who,
      signal,
    )
    // No answer this time, or still making it: ask again.
    if (!looked || looked.status === 'queued' || looked.status === 'in_progress') continue
    if (looked.status !== 'completed') {
      const reason = typeof looked.error === 'string' ? looked.error : looked.error?.message
      throw new Error(reason || `${who} ended the job: ${looked.status ?? 'no status'}`)
    }
    return madeBytes(
      () => ask(`${job}/content`, { headers: server.headers, ...withSignal }),
      LOOK_EVERY_MS,
      {
        wait,
        model: who,
        ...withSignal,
      },
    )
  }
}

/**
 * What a tool says while the chosen model is loaded first: null when the setting names no model of
 * llama-swap's, the model is ready, or the server does not say. llama-swap says which models run
 * by their ids, and a setting may name one by an alias.
 */
export async function loadingNote(
  chosen: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  options: { fetch?: Fetch; signal?: AbortSignal } = {},
): Promise<string | null> {
  const model = swapModelOf(chosen)
  if (!model) return null
  const server = swapServer(env)
  const listed = await swapListing(server, options).catch(() => undefined)
  const id = listed && findListed(listed, model)?.id
  if (!id) return null
  const loaded = await swapLoaded(server, id, options)
  return loaded === false
    ? `llama-swap is loading ${model} first, which takes from seconds to a few minutes.`
    : null
}
