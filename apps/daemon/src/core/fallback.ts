// The fallback model (BAZ-128): the chat model that takes a turn over when a provider refuses an
// Agent's reply for good. Setup holds one for every Agent (BAZILION_FALLBACK_MODEL, none until it
// is set); an Agent can choose its own, or none (`off`).

import type { Agent } from '@bazilion/api-types'

/** An Agent's choice of no fallback, over Setup's. */
export const NO_FALLBACK = 'off'

/** A chat model as Agents and settings name it: `provider:model`. */
const MODEL = /^[a-z0-9-]+:\S+$/

/** Setup's fallback: the setting's model, or null for none. */
export function setupFallback(env: Readonly<Record<string, string | undefined>>): string | null {
  return env.BAZILION_FALLBACK_MODEL?.trim() || null
}

/** The fallback an Agent gets: its own choice, else Setup's; null for none. */
export function agentFallback(
  agent: Pick<Agent, 'fallbackModel'>,
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  if (agent.fallbackModel === NO_FALLBACK) return null
  return agent.fallbackModel ?? setupFallback(env)
}

/**
 * An Agent's fallback as it is stored, from what a client sent: null (Setup's) for nothing,
 * `off`, or a `provider:model`; a string that is none of them is a problem to say.
 */
export function storedFallback(value: unknown): { value: string | null } | { problem: string } {
  if (value === null || value === '') return { value: null }
  if (typeof value !== 'string') return { problem: 'fallbackModel must be a string or null' }
  const trimmed = value.trim()
  if (trimmed === '') return { value: null }
  if (trimmed === NO_FALLBACK || MODEL.test(trimmed)) return { value: trimmed }
  return {
    problem: `fallbackModel must be a model as provider:model, "${NO_FALLBACK}" for none, or empty for Setup's`,
  }
}
