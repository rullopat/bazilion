// The provider gate a turn, `/compact` and the provider test pass before they start, and the
// credential lookup for sessions: `openai-codex` needs its OAuth access token, which lives in the
// daemon-owned `secrets` table rather than in the env.

import type { ResolvedAgent } from '@bazilion/api-types'
import { type BazilionDb, providerStateRepo } from '../core/index.ts'
import { findProvider, parseModelString } from '../core/providers.ts'
import { hasOpenAICodexCredentials, loadOpenAICodexAccessToken } from '../runtime/index.ts'
import { ExecutionUnavailableError } from './execution-unavailable.ts'

export interface AgentApiKey {
  /** Initial access token. Undefined for env-key providers: the merged env carries the key. */
  apiKey?: string
  /**
   * Refresher Pi calls during long tool loops to swap an expired token for a fresh one; set only
   * for OAuth providers. Worker turns reach it through their turn-scoped IPC channel, with the
   * turn's signal: a stopped turn stops waiting.
   */
  refreshApiKey?: (providerName: string, signal?: AbortSignal) => Promise<string>
}

/**
 * Refuse a `provider:model` its provider cannot serve: a malformed model, an unknown provider, a
 * provider that is switched off in Setup, or `openai-codex` without a ChatGPT sign-in.
 */
export function assertProviderReady(db: BazilionDb, authToken: string, model: string): void {
  let providerName: string
  try {
    providerName = parseModelString(model).providerName
  } catch (error) {
    throw new ExecutionUnavailableError((error as Error).message)
  }
  if (!findProvider(providerName)) {
    throw new ExecutionUnavailableError(`unknown provider: ${providerName}`)
  }
  if (!providerStateRepo.listEnabled(db).has(providerName)) {
    throw new ExecutionUnavailableError(
      `${providerName} is switched off: connect it under Setup → Accounts and apps, or run bazilion provider connect ${providerName}`,
    )
  }
  if (providerName === 'openai-codex' && !hasOpenAICodexCredentials(db, authToken)) {
    throw new ExecutionUnavailableError(
      'ChatGPT is not signed in: sign in under Setup → Accounts and apps, or run bazilion provider chatgpt login',
    )
  }
}

/**
 * The ChatGPT access token and its refresher for an `openai-codex` Agent, or one whose turn falls
 * back to ChatGPT (`fallback`); `{}` otherwise. Waiting for a refresh ends with `signal` (the
 * turn's, or the request's), unless a refresh is given its own. A token the fallback alone needs
 * and cannot have (a refresh refused, ChatGPT's sign-in down) costs the turn its fallback, not
 * the turn: `withoutFallback` says so.
 */
export async function resolveAgentApiKey(
  db: BazilionDb,
  authToken: string,
  agent: ResolvedAgent,
  signal?: AbortSignal,
  fallback?: string,
): Promise<AgentApiKey & { withoutFallback?: true }> {
  const chatgpt = (model: string) => parseModelString(model).providerName === 'openai-codex'
  const own = chatgpt(agent.model)
  if (!own && !(fallback && chatgpt(fallback))) return {}
  let apiKey: string
  try {
    apiKey = await loadOpenAICodexAccessToken(db, authToken, signal)
  } catch (error) {
    if (own || signal?.aborted) throw error
    return { withoutFallback: true }
  }
  return {
    apiKey,
    refreshApiKey: async (requestedProvider, refreshSignal) => {
      if (requestedProvider !== 'openai-codex') {
        throw new Error(`unexpected refresh request for ${requestedProvider}`)
      }
      return loadOpenAICodexAccessToken(db, authToken, refreshSignal ?? signal)
    },
  }
}
