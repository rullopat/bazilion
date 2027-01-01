// What llama-swap loads while a request to it waits (BAZ-164). llama-swap holds a request for a
// model that is not loaded, from seconds to minutes, and answers nothing meanwhile: its own
// status stream (`GET /api/events`, what its page shows) says which model is starting, and where
// its server says the load is. Asked only while a request has had nothing back, and never when
// the server does not say: nothing is said of a load then. Worker code: erasable TypeScript only.

import type { ModelStep } from '@bazilion/api-types'
import {
  findListed,
  type SortedModel,
  type SwapServer,
  sortListing,
} from '../../core/llama-swap.ts'

type Loading = Extract<ModelStep, { at: 'loading' }>
type Fetch = typeof fetch

/** A model as llama-swap's status stream lists it. */
interface StatusModel {
  id?: unknown
  state?: unknown
  aliases?: unknown
  loadingProgress?: unknown
  loadingMessage?: unknown
}

/**
 * The models that can answer a request for `name`, by their ids: the model itself, or the ones a
 * selector stands for. Null when the server's list does not say, or does not list the name.
 */
export function answerers(
  listed: readonly SortedModel[] | undefined,
  name: string,
): string[] | null {
  const model = listed && findListed(listed, name)
  if (!model) return null
  return model.selector ? (model.oneOf ?? []) : [model.id]
}

/**
 * What a waiting request for `name` waits for, from one status of the server's models: `ready`
 * when a model that answers it is loaded, the load when one of them is starting, and nothing
 * (null) otherwise, as while another model is put away first. `among` are the models that can
 * answer it; without them, the model of that name or alias.
 */
export function loadingOf(
  models: readonly StatusModel[],
  name: string,
  among: readonly string[] | null,
): Loading | 'ready' | null {
  const answers = (model: StatusModel) =>
    typeof model.id === 'string' &&
    (among
      ? among.includes(model.id)
      : model.id === name || (Array.isArray(model.aliases) && model.aliases.includes(name)))
  const able = models.filter(answers)
  if (able.some((model) => model.state === 'ready')) return 'ready'
  const starting = able.find((model) => model.state === 'starting')
  if (!starting) return null
  const stage = typeof starting.loadingMessage === 'string' ? starting.loadingMessage.trim() : ''
  const share = starting.loadingProgress
  return {
    at: 'loading',
    model: String(starting.id),
    ...(stage ? { stage } : {}),
    ...(typeof share === 'number' && Number.isFinite(share) ? { share } : {}),
  }
}

/** The statuses in a piece of the stream: `data:` lines that hold a `modelStatus`. */
function statusesIn(block: string): StatusModel[][] {
  const found: StatusModel[][] = []
  for (const line of block.split('\n')) {
    if (!line.startsWith('data:')) continue
    try {
      const message = JSON.parse(line.slice(5)) as { type?: unknown; data?: unknown }
      if (message?.type !== 'modelStatus' || typeof message.data !== 'string') continue
      const models: unknown = JSON.parse(message.data)
      if (Array.isArray(models)) found.push(models as StatusModel[])
    } catch {
      // Not a status: the stream carries other things too.
    }
  }
  return found
}

export interface LoadingWatch {
  server: SwapServer
  /** The model the request names: an id, an alias or a selector. */
  name: string
  /** The server's list, read once for a turn: what says which models a selector stands for. */
  listing: () => Promise<SortedModel[] | undefined>
  /** Each change of the load; null once nothing is loading any more. */
  say: (loading: Loading | null) => void
  fetch?: Fetch
}

/**
 * Follow the server's status until the request has its answer (the caller stops the watch) or a
 * model that answers it is ready. Returns what stops it.
 */
export function watchLoading(watch: LoadingWatch): () => void {
  const stop = new AbortController()
  const ask = watch.fetch ?? fetch
  void (async () => {
    try {
      const [listed, response] = await Promise.all([
        watch.listing(),
        ask(`${watch.server.root}/api/events`, {
          headers: { ...watch.server.headers, accept: 'text/event-stream' },
          signal: stop.signal,
        }),
      ])
      if (!response.ok || !response.body) return
      const among = answerers(listed, watch.name)
      let said = false
      let rest = ''
      for await (const piece of response.body.pipeThrough(new TextDecoderStream())) {
        rest += piece.replaceAll('\r\n', '\n')
        const end = rest.lastIndexOf('\n\n')
        if (end < 0) continue
        const whole = rest.slice(0, end)
        rest = rest.slice(end + 2)
        for (const models of statusesIn(whole)) {
          const loading = loadingOf(models, watch.name, among)
          if (loading === 'ready') {
            if (said) watch.say(null)
            return
          }
          if (loading) {
            said = true
            watch.say(loading)
          } else if (said) {
            said = false
            watch.say(null)
          }
        }
      }
    } catch {
      // Stopped, or the server does not say: nothing more is said of a load.
    } finally {
      stop.abort()
    }
  })()
  return () => stop.abort()
}

/** The server's list of its models, asked once and kept: undefined when it does not answer. */
export function listingOnce(server: SwapServer, ask: Fetch = fetch) {
  let listed: Promise<SortedModel[] | undefined> | undefined
  return () => {
    listed ??= ask(`${server.url}/models`, {
      headers: { ...server.headers, accept: 'application/json' },
    })
      .then(async (response) => (response.ok ? sortListing(await response.json()) : undefined))
      .catch(() => undefined)
    return listed
  }
}
