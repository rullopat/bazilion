// A media ability's fallback: the second model steps in when the first cannot take a request (a
// usage limit, no credit, a sign-in that ran out, an outage, a server that is not there). Never
// when the provider refuses what was asked for, which another would be asked to get around, and
// never once something was started, since it would be paid for twice.

import type { MediaAbility } from '@bazilion/api-types'
import type { AbilityModels } from '../../core/ability-models.ts'
import { imageRoute } from '../../core/image-generation-config.ts'
import {
  audioRoute,
  decisionRoute,
  moderationRoute,
  speechRoute,
  svgRoute,
  videoRoute,
  voiceCloningRoute,
  voiceDesignRoute,
} from '../../core/media-routes.ts'
import { classifyProviderFailure } from '../../core/provider-failure-kind.ts'
import { transcriptionRoute } from '../../core/transcription-config.ts'

/** The provider could not take the request, and nothing was started. */
export class CannotTake extends Error {}

/** A provider's words about what was asked for, whatever status they come with. */
const REFUSES_CONTENT =
  /moderation|safety|content.?(policy|filter)|usage polic|policy violation|sensitive|prohibited|harmful|terms of (service|use)|guidelines|violat/i

/**
 * The error for a request a provider answered with `status` before starting anything: `CannotTake`
 * when it is the account or the provider that is in the way, a plain one otherwise.
 */
export function refusal(message: string, status: number | undefined, reason: string): Error {
  if (REFUSES_CONTENT.test(reason)) return new Error(message)
  return failure(message, status, reason)
}

/**
 * The same for a model whose answer is its verdict on what it was sent (a safety model, a
 * decision model): it refuses nothing by failing, and its server's words about safety or
 * moderation are about its task, so the status and the kind of failure alone decide.
 */
export function failure(message: string, status: number | undefined, reason: string): Error {
  const kind = classifyProviderFailure(status === undefined ? reason : `${status} ${reason}`)
  const down = status !== undefined && status >= 500 && !PASSED_ON.has(status)
  return down || kind === 'credentials' || kind === 'limit' || kind === 'model'
    ? new CannotTake(message)
    : new Error(message)
}

/**
 * A gateway that passed the request on and then lost or gave up on the answer (504, and Cloudflare's
 * 520 and 524): it may be made, and paid for.
 */
const PASSED_ON = new Set([504, 520, 524])

/** The codes of a connection that was never made; a connection lost later may have started it. */
const NOT_CONNECTED = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
])

/** Whether `error` says the provider could not take the request, with nothing started. */
export function cannotTake(error: unknown): boolean {
  for (let at = error, depth = 0; at instanceof Error && depth < 5; at = at.cause, depth++) {
    if (at instanceof CannotTake) return true
    if (NOT_CONNECTED.has((at as NodeJS.ErrnoException).code ?? '')) return true
    if (at instanceof AggregateError && at.errors.length > 0 && at.errors.every(cannotTake))
      return true
  }
  return false
}

type Route = { ready: true } | { ready: false; reason: string }
type ReadyOf<R> = Extract<R, { ready: true }>

export interface Pair<R extends Route> {
  first: ReadyOf<R>
  /** The fallback, when there is one and it is ready. */
  second?: ReadyOf<R>
  /** Why `first` is the fallback already: the chosen model is not ready. */
  instead?: string
}

/** The chosen model's route with its fallback's; the fallback's alone when the first is not ready. */
export function routePair<R extends Route>(
  models: AbilityModels,
  route: (model: string) => R,
): Pair<R> | { reason: string } {
  const first = route(models.model)
  const second = route(models.fallback)
  if (first.ready)
    return {
      first: first as ReadyOf<R>,
      ...(second.ready ? { second: second as ReadyOf<R> } : {}),
    }
  if (second.ready) return { first: second as ReadyOf<R>, instead: first.reason }
  return { reason: first.reason }
}

const words = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Make it with the first route, or with the second when the first cannot take it. `instead` says,
 * for the Agent and its user, why another model than the chosen one made it.
 */
export async function inTurn<R extends Route, T>(
  pair: Pair<R>,
  make: (route: ReadyOf<R>, isFallback: boolean) => Promise<T>,
): Promise<{ made: T; route: ReadyOf<R>; instead?: string }> {
  try {
    return {
      made: await make(pair.first, pair.instead !== undefined),
      route: pair.first,
      ...(pair.instead ? { instead: pair.instead } : {}),
    }
  } catch (error) {
    if (!pair.second || !cannotTake(error)) throw error
    try {
      return { made: await make(pair.second, true), route: pair.second, instead: words(error) }
    } catch (second) {
      throw new Error(`${words(error)}. The fallback could not do it either: ${words(second)}`, {
        cause: second,
      })
    }
  }
}

/** The sentence a tool adds when the fallback made it. */
export function insteadNote(instead: string | undefined): string | undefined {
  return instead
    ? `The model chosen for this could not take it (${instead.replace(/\.$/, '')}), so its fallback did.`
    : undefined
}

/** Whether an ability works now: its model is ready, or its fallback is. */
export function abilityReady(
  ability: MediaAbility,
  models: AbilityModels,
  env: NodeJS.ProcessEnv,
  codexConnected: boolean,
): boolean {
  const route = (model: string): Route => {
    switch (ability) {
      case 'images':
        return imageRoute(env, codexConnected, model)
      case 'video':
        return videoRoute(env, model)
      case 'audio':
        return audioRoute(env, model)
      case 'transcription':
        return transcriptionRoute(env, model)
      case 'speech':
        return speechRoute(env, model)
      case 'voice-design':
        return voiceDesignRoute(env, model)
      case 'voice-cloning':
        return voiceCloningRoute(env, model)
      case 'svg':
        return svgRoute(env, model)
      case 'decisions':
        return decisionRoute(env, model)
      case 'moderation':
        return moderationRoute(env, model)
    }
  }
  return route(models.model).ready || route(models.fallback).ready
}
