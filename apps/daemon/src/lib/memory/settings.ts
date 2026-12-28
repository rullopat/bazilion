// What the home's memory index is opened for: the search the owner chose (Setup → What Agents can do → Memory
// search), the embedding model (the one on this computer, or a provider's), and the model files
// that are here. Until the chosen search's models are, notes are searched by keywords.

import type { CollectionConfig } from '@tobilu/qmd'
import type { BazilionDb } from '../../core/db/client.ts'
import type { Paths } from '../../core/paths.ts'
import { findProvider, type ProviderDef } from '../../core/providers.ts'
import { openConfig } from '../../core/repos/config.ts'
import { mergeSecretsIntoEnv } from '../../core/secrets.ts'
import type { SearchMethod } from '../../runtime/memory/qmd.ts'
import { getCtx } from '../ctx.ts'
import { modelFile, modelReady, neededModels } from './models.ts'

export const MEMORY_SEARCH = 'BAZILION_MEMORY_SEARCH'
export const MEMORY_EMBEDDINGS = 'BAZILION_MEMORY_EMBEDDINGS'
/**
 * Where the daemon keeps the key of a provider's embedding model for qmd, which reads a key from
 * its environment by name. Never in a tool's environment (`toolEnvironment`).
 */
export const MEMORY_EMBEDDINGS_KEY = 'BAZILION_MEMORY_EMBEDDINGS_KEY'

const METHODS: readonly SearchMethod[] = ['keywords', 'meaning', 'reranked']

/** A setting as the daemon reads it: its environment first, then what is stored. */
function setting(db: BazilionDb, name: string): string | undefined {
  const value = process.env[name]?.trim() || openConfig(db).get(name)?.trim()
  return value || undefined
}

/** The search chosen: by meaning unless the setting says otherwise (its default). */
export function chosenMethod(db: BazilionDb): SearchMethod {
  const value = setting(db, MEMORY_SEARCH)
  return METHODS.find((method) => method === value) ?? 'meaning'
}

/** A provider's embedding model named in the settings, and where it is served. */
export interface ProviderEmbeddings {
  /** As the settings name it: `provider:model`. */
  name: string
  provider: ProviderDef
  model: string
  url: string
}

/** The provider's address for `/embeddings`: its own, or a local server's configured one. */
function embeddingsUrl(provider: ProviderDef, env: NodeJS.ProcessEnv): string | undefined {
  if (!provider.embeddings) return undefined
  if (provider.embeddings.url) return provider.embeddings.url
  const configured = provider.endpoint?.env ? env[provider.endpoint.env]?.trim() : undefined
  return (configured || provider.endpoint?.fallback)?.replace(/\/+$/, '')
}

/** The provider's embedding model the settings name, if they name one that can be used. */
export function providerEmbeddings(
  db: BazilionDb,
  env: NodeJS.ProcessEnv,
): ProviderEmbeddings | undefined {
  const name = setting(db, MEMORY_EMBEDDINGS)
  if (!name) return undefined
  const split = name.indexOf(':')
  const provider = split > 0 ? findProvider(name.slice(0, split)) : undefined
  const model = name.slice(split + 1).trim()
  const url = provider ? embeddingsUrl(provider, env) : undefined
  if (!provider || !model || !url) return undefined
  return { name, provider, model, url }
}

/**
 * The provider's embedding model, when the settings name one: the settings and keys are read
 * (and decrypted) only then.
 */
export function namedEmbeddings(
  db: BazilionDb,
): { remote: ProviderEmbeddings; env: NodeJS.ProcessEnv } | undefined {
  if (!setting(db, MEMORY_EMBEDDINGS)) return undefined
  const env = mergedEnv(db)
  const remote = providerEmbeddings(db, env)
  return remote ? { remote, env } : undefined
}

/** Every setting, a provider's key included, as the daemon reads them now. */
export function mergedEnv(db: BazilionDb): NodeJS.ProcessEnv {
  return mergeSecretsIntoEnv(db, getCtx().authToken)
}

/** What the index is opened with. */
export interface IndexSettings {
  method: SearchMethod
  models?: CollectionConfig['models']
}

export function settingsKey(settings: IndexSettings): string {
  return JSON.stringify(settings)
}

/**
 * The search notes get now, with the models it needs: the chosen one once its models are here,
 * else by meaning when the embedding model is (the reranker and query expansion still on their
 * way), else by keywords. A provider's key is put where qmd reads it.
 */
export function indexSettings(db: BazilionDb, paths: Paths): IndexSettings {
  const chosen = chosenMethod(db)
  const named = chosen === 'keywords' ? undefined : namedEmbeddings(db)
  const remote = named?.remote
  const key = remote?.provider.keyEnv?.map((name) => named?.env[name]?.trim()).find(Boolean)
  if (key) process.env[MEMORY_EMBEDDINGS_KEY] = key
  else delete process.env[MEMORY_EMBEDDINGS_KEY]
  if (chosen === 'keywords') return { method: 'keywords' }
  const embed: Pick<NonNullable<CollectionConfig['models']>, 'embed' | 'embedOptions'> | undefined =
    remote
      ? {
          embed: `${remote.url}#${remote.model}`,
          ...(key ? { embedOptions: { apiKeyEnv: MEMORY_EMBEDDINGS_KEY } } : {}),
        }
      : modelReady(paths, 'embed')
        ? { embed: modelFile(paths, 'embed') }
        : undefined
  if (!embed) return { method: 'keywords' }
  const reranked =
    chosen === 'reranked' &&
    neededModels('reranked', Boolean(remote)).every((role) => modelReady(paths, role))
  if (!reranked) return { method: 'meaning', models: embed }
  return {
    method: 'reranked',
    models: {
      ...embed,
      rerank: modelFile(paths, 'rerank'),
      generate: modelFile(paths, 'generate'),
    },
  }
}
