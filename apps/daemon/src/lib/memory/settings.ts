// What the home's memory index is opened for: the search the owner chose (Setup → What Agents
// can do → Memory search) and the provider's models the settings name for it. Without an
// embedding model notes are found by their words; without a reranker, in the order their words
// and their meaning give.

import type { MemoryModelNeed, MemorySearchMethod } from '@bazilion/api-types'
import type { BazilionDb } from '../../core/db/client.ts'
import { providerKey } from '../../core/media-routes.ts'
import { findProvider, PROVIDERS, type ProviderDef } from '../../core/providers.ts'
import { openConfig } from '../../core/repos/config.ts'
import { mergeSecretsIntoEnv } from '../../core/secrets.ts'
import { getCtx } from '../ctx.ts'

export const MEMORY_SEARCH = 'BAZILION_MEMORY_SEARCH'
export const MEMORY_EMBEDDINGS = 'BAZILION_MEMORY_EMBEDDINGS'
export const MEMORY_RERANKER = 'BAZILION_MEMORY_RERANKER'

/** What a model does for the search, and the setting that names the one to use. */
export const MODEL_KINDS = {
  embeddings: { setting: MEMORY_EMBEDDINGS, called: 'an embedding model' },
  reranking: { setting: MEMORY_RERANKER, called: 'a reranker' },
} as const
export type ModelKind = keyof typeof MODEL_KINDS

const METHODS: readonly MemorySearchMethod[] = ['keywords', 'meaning', 'reranked']

/** Every setting, a provider's key included, as the daemon reads them now. */
export function mergedEnv(db: BazilionDb): NodeJS.ProcessEnv {
  return mergeSecretsIntoEnv(db, getCtx().authToken)
}

/** A setting as the daemon reads it: its environment first, then what is stored. */
function setting(db: BazilionDb, name: string): string | undefined {
  const value = process.env[name]?.trim() || openConfig(db).get(name)?.trim()
  return value || undefined
}

/** The search chosen: by meaning unless the setting says otherwise (its default). */
export function chosenMethod(db: BazilionDb): MemorySearchMethod {
  const value = setting(db, MEMORY_SEARCH)
  return METHODS.find((method) => method === value) ?? 'meaning'
}

/** A provider's model a setting names, and where it is served. */
export interface NamedModel {
  /** As the setting names it: `provider:model`. */
  name: string
  provider: ProviderDef
  model: string
  url: string
}

/** The providers that have models of a kind, by their names. */
export function providersWith(kind: ModelKind): string[] {
  return PROVIDERS.filter((provider) => provider[kind]).map((provider) => provider.displayName)
}

/** Where a provider serves models of a kind: at its own address, or a local server's. */
function addressOf(
  provider: ProviderDef,
  kind: ModelKind,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const serves = provider[kind]
  if (!serves) return undefined
  if (serves.url) return serves.url
  const configured = provider.endpoint?.env ? env[provider.endpoint.env]?.trim() : undefined
  return (configured || provider.endpoint?.fallback)?.replace(/\/+$/, '')
}

/**
 * The model a `provider:model` value names for the search, or why it cannot be used: the name
 * is of no provider that has such models, or the provider's key is not there.
 */
export function modelNamed(
  kind: ModelKind,
  value: string,
  env: NodeJS.ProcessEnv,
): { model: NamedModel } | { missing: MemoryModelNeed } {
  const { called } = MODEL_KINDS[kind]
  const split = value.indexOf(':')
  const provider = split > 0 ? findProvider(value.slice(0, split)) : undefined
  const model = value.slice(split + 1).trim()
  const url = provider ? addressOf(provider, kind, env) : undefined
  if (!provider || !model || !url) {
    return {
      missing: {
        kind,
        named: value,
        why: `${value} is not ${called} of ${providersWith(kind).join(', ')}`,
      },
    }
  }
  // A provider reached with a key answers nothing without it.
  if (!provider.local && !providerKey(provider.id, env)) {
    return {
      missing: {
        kind,
        named: value,
        why: `${provider.displayName} is not connected: it has no key`,
      },
    }
  }
  return { model: { name: value, provider, model, url } }
}

/** The model a setting names for the search, or what is missing for one to be used. */
export function namedModel(
  db: BazilionDb,
  kind: ModelKind,
  env: NodeJS.ProcessEnv,
): { model: NamedModel } | { missing: MemoryModelNeed } {
  const { setting: name, called } = MODEL_KINDS[kind]
  const value = setting(db, name)
  if (!value) return { missing: { kind, why: `${called} is not chosen` } }
  return modelNamed(kind, value, env)
}

/** What a request to a provider's model carries: its key, when it has one. */
export function modelHeaders(db: BazilionDb, model: NamedModel): Record<string, string> {
  const key = providerKey(model.provider.id, mergedEnv(db))
  return key ? { authorization: `Bearer ${key}` } : {}
}

/** The search notes get, and the models it is made with. */
export interface SearchSettings {
  chosen: MemorySearchMethod
  /** The search in use: the chosen one once the models it needs are named. */
  method: MemorySearchMethod
  embeddings?: NamedModel
  reranker?: NamedModel
  /** What the chosen search waits for. */
  missing: MemoryModelNeed[]
}

/**
 * The search notes get now: the chosen one, or by meaning while the reranker is missing, or by
 * their words while the embedding model is.
 */
export function searchSettings(db: BazilionDb): SearchSettings {
  const chosen = chosenMethod(db)
  if (chosen === 'keywords') return { chosen, method: 'keywords', missing: [] }
  const env = mergedEnv(db)
  const embeddings = namedModel(db, 'embeddings', env)
  const reranker = chosen === 'reranked' ? namedModel(db, 'reranking', env) : undefined
  const missing = [embeddings, reranker].flatMap((each) =>
    each && 'missing' in each ? [each.missing] : [],
  )
  if ('missing' in embeddings) return { chosen, method: 'keywords', missing }
  if (!reranker || 'missing' in reranker) {
    return { chosen, method: 'meaning', embeddings: embeddings.model, missing }
  }
  return {
    chosen,
    method: 'reranked',
    embeddings: embeddings.model,
    reranker: reranker.model,
    missing,
  }
}

/** What an index is opened for: another value opens it again. A key is not part of it. */
export function settingsKey(settings: SearchSettings): string {
  const model = (named: NamedModel | undefined) => (named ? [named.name, named.url] : null)
  return JSON.stringify([settings.method, model(settings.embeddings), model(settings.reranker)])
}
