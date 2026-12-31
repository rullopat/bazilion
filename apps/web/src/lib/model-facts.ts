// How Setup words a model and a provider: sizes, prices, who uses what, and what a state means.

import {
  type CatalogModel,
  type ChatModelEntry,
  formatTokens,
  type ModelWindow,
  type ProviderConfigEntry,
  type ProviderFailureKind,
} from '@bazilion/api-types'

type Connect = ProviderConfigEntry['connect']

export function modelName(model: Pick<CatalogModel, 'id' | 'name'>): string {
  return model.name ?? model.id
}

/** A context window as every token count is written (`1M`, `272k`); null when it is not known. */
export function formatContext(tokens: number | undefined | null): string | null {
  if (!tokens || tokens <= 0) return null
  return formatTokens(tokens)
}

/** A dollar amount with cents, and the third decimal only when it carries something. */
export function formatUsd(value: number): string {
  if (Number.isInteger(value)) return `$${value}`
  const fixed = value.toFixed(3)
  return `$${fixed.endsWith('0') ? fixed.slice(0, -1) : fixed}`
}

/**
 * What another name a server gives a model means (llama-swap's `chat`): chosen, it moves with the
 * name, where the model's own id stays on that model.
 */
export function aliasLine(model: string): string {
  return `Now ${model}. Follows whichever model the server gives this name.`
}

/**
 * What a name that stands for several models means (llama-swap's selectors, BAZ-158): the server
 * picks one of them for each request, so that one already loaded answers where another would be
 * loaded first. In the server's order.
 */
export function selectorLine(models: readonly string[]): string {
  const [only] = models
  if (only && models.length === 1) return `Stands for ${only} alone.`
  return `One of ${models.join(', ')}: the server picks at each request.`
}

/** Whether a model reads pictures; null when nothing says it. */
function seesLine(model: Pick<CatalogModel, 'images'>): string | null {
  if (model.images === undefined) return null
  return model.images ? 'sees images' : 'text only'
}

/** What a model can do, in one line. A model the catalog does not know has nothing to say. */
export function factsLine(model: CatalogModel, connect: Connect): string {
  if (model.notListed) return 'No longer listed by the server'
  const context = formatContext(model.contextWindow)
  if (!model.name && !context) {
    return [
      connect === 'local' ? 'Loaded on the server' : 'Not in the bundled catalog',
      seesLine(model),
    ]
      .filter(Boolean)
      .join(' · ')
  }
  return [
    context ? `${context} context` : null,
    seesLine(model),
    model.reasoning ? 'reasoning' : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** What a model costs: the list price per million tokens, or who pays instead. */
export function priceLine(model: CatalogModel, connect: Connect): string {
  if (connect === 'signin') return 'Included in your plan'
  if (connect === 'local') return 'Runs on your hardware'
  if (!model.price) return 'No list price'
  return `${formatUsd(model.price.input)} in · ${formatUsd(model.price.output)} out`
}

export function usedByLine(usedBy: Pick<ChatModelEntry['usedBy'], 'agents' | 'templates'>): string {
  const parts = [
    ...usedBy.templates.map((name) => `${name} template`),
    usedBy.agents === 1 ? '1 Agent' : usedBy.agents > 1 ? `${usedBy.agents} Agents` : null,
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(', ') : 'Not used yet'
}

/**
 * Where a chat model's window comes from, for one the catalog does not know (the catalog's shows
 * in its facts). `missing` when nothing says it: turns on it are refused until it is set.
 */
export function windowLine(window: ModelWindow): { text: string; missing: boolean } | null {
  if (window.source === 'catalog') return null
  const context = formatContext(window.tokens ?? undefined)
  if (window.source === 'server' && context) {
    return { text: `${context} context, from the server`, missing: false }
  }
  if (window.source === 'when loaded')
    return { text: 'Context window from the server, once a turn loads the model', missing: false }
  if (window.source === 'set' && context)
    return { text: `${context} context, set by you`, missing: false }
  return { text: 'Context window not known', missing: true }
}

/** The two facts that matter when choosing a model: how much it reads, whether it sees images. */
export function menuFacts(
  model: Pick<ChatModelEntry, 'contextWindow' | 'images' | 'providerConnect' | 'oneOf'> & {
    window?: ModelWindow
  },
): string {
  const context = formatContext(model.window?.tokens ?? model.contextWindow)
  const place = model.providerConnect === 'local' ? 'on this computer' : null
  const [only] = model.oneOf ?? []
  const several = !model.oneOf
    ? null
    : only && model.oneOf.length === 1
      ? `${only} alone`
      : `one of ${model.oneOf.length} models`
  return [context ?? place, seesLine(model), several].filter(Boolean).join(' · ')
}

export interface MenuGroup {
  provider: string
  name: string
  /** Why its models may not answer, when its last test failed or its credentials are gone. */
  trouble: string | null
  models: ChatModelEntry[]
}

/** Chat models by provider, in the order Setup lists them. */
export function menuGroups(models: readonly ChatModelEntry[]): MenuGroup[] {
  const groups = new Map<string, MenuGroup>()
  for (const model of models) {
    const group = groups.get(model.provider) ?? {
      provider: model.provider,
      name: model.providerName,
      trouble:
        model.providerState === 'failing' || model.providerState === 'incomplete'
          ? 'not working'
          : null,
      models: [],
    }
    group.models.push(model)
    groups.set(model.provider, group)
  }
  return [...groups.values()]
}

/** Whether a model matches what was typed: every word, in its name or id. */
export function matchesModel(model: Pick<CatalogModel, 'id' | 'name'>, query: string): boolean {
  const haystack = `${model.name ?? ''} ${model.id}`.toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word))
}

/** "2 minutes ago", for something that happened at `at`. */
export function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 45) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`
  const days = Math.round(hours / 24)
  if (days < 30) return days === 1 ? 'yesterday' : `${days} days ago`
  return `on ${new Date(at).toISOString().slice(0, 10)}`
}

export type Tone = 'success' | 'warning' | 'neutral'

const FAILURE_LABEL: Record<ProviderFailureKind, string> = {
  credentials: 'Key rejected',
  unreachable: 'Not answering',
  model: 'Model unavailable',
  limit: 'Limit reached',
  other: 'Failing',
}

/** A provider's state as a chip: a few words and how loud they are. */
export function providerStatus(
  provider: Pick<ProviderConfigEntry, 'state' | 'check' | 'connect' | 'fields' | 'models'>,
  now: number,
): { label: string; tone: Tone } {
  switch (provider.state) {
    case 'working':
      return {
        label: provider.check ? `Working · tested ${ago(provider.check.at, now)}` : 'Working',
        tone: 'success',
      }
    case 'failing': {
      const kind = provider.check?.failure?.kind ?? 'other'
      const label =
        kind === 'credentials' && provider.connect === 'signin'
          ? 'Sign-in rejected'
          : FAILURE_LABEL[kind]
      return {
        label: provider.check ? `${label} · tried ${ago(provider.check.at, now)}` : label,
        tone: 'warning',
      }
    }
    case 'incomplete':
      return {
        label:
          provider.connect === 'signin'
            ? 'Not signed in'
            : provider.fields.some((field) => field.kind === 'secret')
              ? 'Needs a key'
              : 'Needs credentials',
        tone: 'warning',
      }
    case 'off':
      // A key that was saved and never put to use is not something that was turned off.
      return {
        label: provider.models.length === 0 ? 'Saved, not in use' : 'Turned off',
        tone: 'neutral',
      }
    default:
      return { label: 'Not tested yet', tone: 'neutral' }
  }
}

/** How a provider is connected, in a few words, for its row. */
export function credentialLine(provider: ProviderConfigEntry): string {
  if (provider.connect === 'signin') {
    return provider.configured ? 'Signed in with your ChatGPT account' : 'Not signed in'
  }
  if (provider.connect === 'local') return provider.address ?? 'A model server on this network'
  const key = provider.fields.find((field) => field.kind === 'secret' && field.set)
  if (key) return `${key.label} ${key.preview ?? 'saved'}`
  if (provider.configured) return 'Credentials from the daemon’s environment'
  return 'No credentials saved'
}

/** The models to ask first: suggested ones, then the ones already in use. */
export function initialPicks(models: readonly CatalogModel[]): string[] {
  const selected = models.filter((model) => model.selected).map((model) => model.id)
  if (selected.length > 0) return selected
  return models.filter((model) => model.suggested).map((model) => model.id)
}

/** The cheapest of the given models by list price; unpriced ones come last, in order. */
export function cheapest(models: readonly CatalogModel[]): CatalogModel | undefined {
  const cost = (model: CatalogModel) =>
    model.price ? model.price.input + model.price.output : Number.POSITIVE_INFINITY
  return models
    .map((model, index) => ({ model, index }))
    .sort((a, b) => cost(a.model) - cost(b.model) || a.index - b.index)[0]?.model
}
