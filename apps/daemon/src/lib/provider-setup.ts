// Model providers as Setup sees them: what each one's state is, the models it offers, and the
// three things that change it. Connecting tests before it saves, so a key that does not work is
// never stored and never switches a provider on.

import type {
  AbilityChooser,
  AbilityEntry,
  CatalogModel,
  ChatModelEntry,
  ConnectProviderRequest,
  ConnectProviderResponse,
  LocalProvidersResponse,
  MediaRouteEntry,
  ModelsResponse,
  ModelWindow,
  OpenAICodexStatus,
  ProviderCatalogResponse,
  ProviderCheck,
  ProviderConfigEntry,
  ProviderFailure,
  ProviderState,
  SetModelWindowRequest,
  SetModelWindowResponse,
  SetProviderModelsResponse,
  SettingFill,
  TestProviderResponse,
} from '@bazilion/api-types'
import { providerAbilities } from '../core/abilities.ts'
import { setupAbility } from '../core/ability-models.ts'
import { DomainError } from '../core/errors.ts'
import { setupFallback } from '../core/fallback.ts'
import {
  IMAGE_ROUTES,
  type ImageRouteDef,
  imageRouteNeeds,
  isImageModel,
} from '../core/image-generation-config.ts'
import {
  abilityModelRepo,
  agentRepo,
  type BazilionDb,
  ensureSetupSeeded,
  mergeSecretsIntoEnv,
  type Paths,
  profileRepo,
  providerModelRepo,
  providerStateRepo,
  readModelWindows,
  replaceCuratedModels,
  writeModelWindow,
} from '../core/index.ts'
import {
  chatNames,
  findListed,
  firstChatModel,
  firstModelFor,
  LLAMA_SWAP,
  MEDIA_KINDS,
  type MediaKind,
  type ModelUse,
  offeredFor,
  reasoningFacts,
  type SortedModel,
  settingOf,
  settingsFor,
  swapModelOf,
  swapRoute,
} from '../core/llama-swap.ts'
import {
  AUDIO_ROUTES,
  isMediaModel,
  type MediaRouteDef,
  mediaRouteNeeds,
  SPEECH_ROUTES,
  VIDEO_ROUTES,
} from '../core/media-routes.ts'
import { fallbackUsage, modelUsage, UNUSED } from '../core/model-usage.ts'
import { readProviderChecks, writeProviderCheck } from '../core/provider-checks.ts'
import {
  findProvider,
  isProviderConfigured,
  PROVIDERS,
  type ProviderDef,
  parseModelString,
  providerEndpoint,
  providersUsingField,
  suggestedModels,
} from '../core/providers.ts'
import {
  findFieldByEnvVar,
  listedModelFields,
  memoryModelFields,
  type ServiceField,
} from '../core/services.ts'
import { TRANSCRIPTION_ROUTES } from '../core/transcription-config.ts'
import {
  type CatalogEntry,
  catalogContextWindow,
  clearOpenAICodexCredentials,
  datedCopies,
  getOpenAICodexStatus,
  LIST_TIMEOUT_MS,
  listCatalogEntries,
  listLiveModels,
  loadOpenAICodexAccessToken,
  localServerModel,
  type ServerModel,
  testProviderModel,
} from '../runtime/index.ts'
import { MEMORY_EMBEDDINGS, MEMORY_RERANKER, MEMORY_SEARCH } from './memory/settings.ts'
import { describeProviderFailure } from './provider-failure.ts'
import {
  fieldStates,
  normalizeSetting,
  readStoredSettings,
  type StoredSettings,
  writeSetting,
} from './setting-fields.ts'

export interface SetupCtx {
  db: BazilionDb
  authToken: string
  paths: Paths
}

const TEST_MESSAGE = 'Reply with one word: ready.'
/** A local model may still be loading; hosted APIs answer well inside this. */
const TEST_TIMEOUT_MS = 60_000
/** How many models a connect tries when the provider refuses the first for this account. */
const MAX_TEST_ATTEMPTS = 3
const DISCOVERY_TIMEOUT_MS = 1_500
export const IMAGE_MODEL_AS_CHAT =
  'This is an image model: choose it under Images, not as a chat model.'

export function requireProvider(id: string): ProviderDef {
  const provider = findProvider(id)
  if (!provider) throw new DomainError(404, `unknown provider: ${id}`)
  return provider
}

function connectKind(provider: ProviderDef): ProviderConfigEntry['connect'] {
  if (provider.id === 'openai-codex') return 'signin'
  return provider.local ? 'local' : 'fields'
}

/** Chat models of Pi's catalog; image models have their own place. */
function chatCatalog(providerId: string): CatalogEntry[] {
  return listCatalogEntries(providerId).filter(
    (model) => !isImageModel(providerId, model.id) && !isMediaModel(providerId, model.id),
  )
}

/**
 * The settings as saved if `overrides` were stored, without the daemon's own environment. An
 * empty override clears the saved value.
 */
function savedWith(
  { db, authToken }: SetupCtx,
  overrides: Record<string, string> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...mergeSecretsIntoEnv(db, authToken, {}), ...overrides }
  for (const [name, value] of Object.entries(overrides)) if (value === '') delete env[name]
  return env
}

/**
 * The settings in effect if `overrides` were stored: saved values, then the overrides, then the
 * daemon's own environment, which always wins. An empty override clears the saved value.
 */
function effectiveEnv(ctx: SetupCtx, overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...savedWith(ctx, overrides), ...process.env }
}

interface Snapshot {
  env: NodeJS.ProcessEnv
  stored: StoredSettings
  enabled: Set<string>
  checks: Record<string, ProviderCheck>
  codex: OpenAICodexStatus
}

function snapshot(ctx: SetupCtx): Snapshot {
  return {
    env: effectiveEnv(ctx),
    stored: readStoredSettings(ctx.db, ctx.authToken),
    enabled: providerStateRepo.listEnabled(ctx.db),
    checks: readProviderChecks(ctx.db),
    codex: getOpenAICodexStatus(ctx.db, ctx.authToken),
  }
}

function hasCredentials(provider: ProviderDef, env: NodeJS.ProcessEnv, codexConnected: boolean) {
  return provider.id === 'openai-codex' ? codexConnected : isProviderConfigured(provider.id, env)
}

function localAddress(provider: ProviderDef, env: NodeJS.ProcessEnv): string | undefined {
  if (!provider.local) return undefined
  return providerEndpoint(provider.id, env) ?? provider.endpoint?.fallback
}

function entryOf(provider: ProviderDef, snap: Snapshot, db: BazilionDb): ProviderConfigEntry {
  const connect = connectKind(provider)
  const configured = hasCredentials(provider, snap.env, snap.codex.connected)
  const enabled = snap.enabled.has(provider.id)
  const models = providerModelRepo.list(db, provider.id)
  const fields = fieldStates(provider.fields, snap.stored)
  const check = snap.checks[provider.id]
  let state: ProviderState = 'untested'
  if (!enabled) state = 'off'
  else if (!configured) state = 'incomplete'
  else if (check) state = check.ok ? 'working' : 'failing'
  const address = localAddress(provider, snap.env)
  return {
    id: provider.id,
    displayName: provider.displayName,
    ...(provider.hint ? { hint: provider.hint } : {}),
    connect,
    group: provider.popular ? 'popular' : provider.local ? 'local' : 'more',
    fields,
    configured,
    enabled,
    listed:
      enabled ||
      models.length > 0 ||
      fields.some((field) => field.set) ||
      (connect === 'signin' && configured),
    state,
    ...(check ? { check } : {}),
    models,
    suggested: [...suggestedModels(provider)],
    catalogSize: chatCatalog(provider.id).length,
    ...(provider.media ? { media: true } : {}),
    gives: providerAbilities(provider),
    listsModels: Boolean(provider.local || provider.modelsUrl),
    ...(address ? { address } : {}),
    ...(connect === 'signin' && snap.codex.accountId ? { account: snap.codex.accountId } : {}),
  }
}

export function providerEntries(ctx: SetupCtx): ProviderConfigEntry[] {
  const snap = snapshot(ctx)
  return PROVIDERS.map((provider) => entryOf(provider, snap, ctx.db))
}

export function providerEntry(ctx: SetupCtx, id: string): ProviderConfigEntry {
  return entryOf(requireProvider(id), snapshot(ctx), ctx.db)
}

// ─── What Agents think and draw with ─────────────────────────────────────

/**
 * A chat model's window, and what says it (with whether it reads
 * pictures and its reasoning levels, from its server): Pi's catalog, else the model's local server (its
 * answer is reused a few minutes; one that has not loaded the model says it once a turn has it
 * load it), else the value set by hand.
 */
async function modelWindow(
  value: string,
  env: NodeJS.ProcessEnv,
  set: number | null,
): Promise<
  { window: ModelWindow } & ReturnType<typeof reasoningFacts> & Pick<CatalogModel, 'images'>
> {
  const catalogued = catalogContextWindow(value)
  if (catalogued) return { window: { tokens: catalogued, source: 'catalog', set, settable: false } }
  const { providerName, modelId } = parseModelString(value)
  const server: ServerModel = findProvider(providerName)?.local
    ? await localServerModel(providerName, modelId, env)
    : { window: null }
  const facts = {
    ...(server.images === undefined ? {} : { images: server.images }),
    ...reasoningFacts(server.reasoning),
  }
  const said = (tokens: number | null, source: ModelWindow['source']) => ({
    window: { tokens, source, set, settable: true },
    ...facts,
  })
  if (typeof server.window === 'number') return said(server.window, 'server')
  // Its server has not loaded it: a turn has it load the model and reads the window then. Looking
  // at the page loads nothing.
  if (server.window === 'not loaded') return said(null, 'when loaded')
  return said(set, set ? 'set' : null)
}

export async function modelsOverview(ctx: SetupCtx): Promise<ModelsResponse> {
  const snap = snapshot(ctx)
  const usage = modelUsage(ctx.db)
  const fallbacks = fallbackUsage(ctx.db, snap.env)
  const windows = readModelWindows(ctx.db)
  const chat: Array<Promise<ChatModelEntry>> = []
  for (const provider of PROVIDERS) {
    if (!snap.enabled.has(provider.id)) continue
    const entry = entryOf(provider, snap, ctx.db)
    const facts = new Map(chatCatalog(provider.id).map((model) => [model.id, model]))
    for (const id of entry.models) {
      const value = `${provider.id}:${id}`
      chat.push(
        modelWindow(value, snap.env, windows[value] ?? null).then((said) => ({
          ...catalogModel(id, facts.get(id)),
          selected: true,
          suggested: entry.suggested.includes(id),
          value,
          provider: provider.id,
          providerName: provider.displayName,
          providerConnect: entry.connect,
          providerState: entry.state,
          usedBy: usage.get(value) ?? UNUSED,
          fallbackFor: fallbacks.byModel.get(value) ?? [],
          ...said,
        })),
      )
    }
  }
  const approval = snap.env.BAZILION_BASH_APPROVAL?.trim()
  const swap = snap.enabled.has(LLAMA_SWAP) ? await swapMedia(snap.env) : undefined
  const choosers = abilityChoosers(ctx.db)
  const ability = (kind: MediaKind, routes: readonly MediaRouteEntry[]): AbilityEntry => {
    const setup = setupAbility(kind, snap.env)
    const chosenBy = choosers(kind)
    const chosen = [setup, ...chosenBy].flatMap(({ model, fallback }) => [model, fallback])
    return {
      selected: setup.model,
      fallback: setup.fallback,
      routes: [...routes, ...(swap ? swapEntries(swap, kind, chosen) : [])],
      chosenBy,
    }
  }
  // A chat model chosen by another name llama-swap gives a model says which model that is now,
  // and one chosen by a name that stands for several (a selector) says which.
  const swapModels = swap && 'models' in swap ? swap.models : []
  const named = (entry: ChatModelEntry): ChatModelEntry => {
    if (entry.provider !== LLAMA_SWAP) return entry
    const listed = findListed(swapModels, entry.id)
    if (!listed) return entry
    if (listed.oneOf) return { ...entry, ...selectorFacts(listed) }
    return listed.id !== entry.id ? { ...entry, aliasOf: listed.id } : entry
  }
  return {
    chat: (await Promise.all(chat)).map(named),
    fallback: { selected: setupFallback(snap.env), spread: fallbacks.spread },
    commandReview: {
      selected: snap.env.BAZILION_COMMAND_REVIEW_MODEL?.trim() || null,
      fallback: snap.env.BAZILION_COMMAND_REVIEW_FALLBACK_MODEL?.trim() || null,
      approvalMode: approval === 'ask' || approval === 'review' ? approval : 'off',
    },
    images: ability(
      'images',
      IMAGE_ROUTES.map((route) => imageEntry(route, snap)),
    ),
    video: ability(
      'video',
      VIDEO_ROUTES.map((route) => mediaEntry(route, snap.env)),
    ),
    audio: ability(
      'audio',
      AUDIO_ROUTES.map((route) => mediaEntry(route, snap.env)),
    ),
    transcription: ability(
      'transcription',
      TRANSCRIPTION_ROUTES.map((route) => mediaEntry(route, snap.env)),
    ),
    speech: {
      ...ability(
        'speech',
        SPEECH_ROUTES.map((route) => mediaEntry(route, snap.env)),
      ),
      voice: snap.env.BAZILION_SPEECH_VOICE?.trim() || null,
    },
    // What only a model of the owner's own server does (BAZ-167): no hosted route to list.
    'voice-design': ability('voice-design', []),
    'voice-cloning': ability('voice-cloning', []),
    svg: ability('svg', []),
    decisions: ability('decisions', []),
    moderation: ability('moderation', []),
  }
}

/** Who chose a model or a fallback of their own, by ability: templates, then Agents. */
function abilityChoosers(db: BazilionDb): (ability: MediaKind) => AbilityChooser[] {
  const templates = profileRepo.list(db)
  const byAgent = abilityModelRepo.all(db, 'agent')
  const agents = agentRepo.list(db)
  return (ability) => [
    ...templates.flatMap(({ id, name, abilityModels }): AbilityChooser[] => {
      const choice = abilityModels[ability]
      return choice ? [{ kind: 'template', id, name, ...choice }] : []
    }),
    ...agents.flatMap(({ id, name }): AbilityChooser[] => {
      const choice = byAgent.get(id)?.[ability]
      return choice ? [{ kind: 'agent', id, name, ...choice }] : []
    }),
  ]
}

/** What a selector is called and stands for, as the lists and menus say it (BAZ-158). */
function selectorFacts(model: SortedModel): Pick<CatalogModel, 'name' | 'description' | 'oneOf'> {
  return {
    ...(model.name ? { name: model.name } : {}),
    ...(model.description ? { description: model.description } : {}),
    ...(model.oneOf ? { oneOf: model.oneOf } : {}),
  }
}

/** What the connected llama-swap server lists, asked as the chat list is; or why it could not say. */
async function swapMedia(
  env: NodeJS.ProcessEnv,
): Promise<{ models: SortedModel[] } | { error: string }> {
  const live = await listLiveModels(LLAMA_SWAP, env, AbortSignal.timeout(LIST_TIMEOUT_MS))
  if (!live || live.error) return { error: live?.error ?? 'no answer' }
  return { models: live.sorted ?? [] }
}

/**
 * The models llama-swap lists for one setting, as its card lists them. The ones chosen
 * anywhere stay, with what is wrong, when the server does not list them now.
 */
function swapEntries(
  listed: { models: SortedModel[] } | { error: string },
  kind: MediaKind,
  selected: readonly (string | null)[],
): MediaRouteEntry[] {
  const entry = (model: string, billing: string): MediaRouteEntry => {
    const route = swapRoute(model)
    return {
      id: route.id,
      model: route.model,
      provider: LLAMA_SWAP,
      providerName: findProvider(LLAMA_SWAP)?.displayName ?? LLAMA_SWAP,
      billing,
      ready: true,
    }
  }
  // Each model, then the other names the server gives it (an alias such as `image`), which follow
  // whichever model the server gives that name.
  const offered =
    'models' in listed
      ? listed.models
          .filter((model) => offeredFor(model, kind))
          .flatMap((model) => [
            entry(model.id, swapRoute(model.id).billing),
            ...model.aliases.map((alias) => entry(alias, swapAliasBilling(model.id))),
          ])
      : []
  for (const value of new Set(selected)) {
    const chosen = swapModelOf(value ?? undefined)
    if (!chosen || offered.some((route) => route.model === chosen)) continue
    const named = 'models' in listed ? findListed(listed.models, chosen) : undefined
    offered.push(
      entry(
        chosen,
        'error' in listed
          ? `llama-swap does not answer: ${listed.error}`
          : named
            ? 'llama-swap lists it, but not for this'
            : 'llama-swap does not list it now',
      ),
    )
  }
  return offered
}

/** What another name llama-swap gives a model means, where a media card says who runs it. */
function swapAliasBilling(model: string): string {
  return `Now ${model} · follows whichever model your llama-swap server gives this name`
}

function imageEntry(route: ImageRouteDef, snap: Snapshot): MediaRouteEntry {
  const needs = imageRouteNeeds(route, snap.env, snap.codex.connected)
  return {
    id: route.id,
    model: route.model,
    provider: route.provider,
    providerName: findProvider(route.provider)?.displayName ?? route.provider,
    billing: route.billing,
    ready: needs === null,
    ...(needs ? { needs } : {}),
  }
}

/** A media route as an ability's page lists it: ready, or what it still needs. */
function mediaEntry(route: MediaRouteDef, env: NodeJS.ProcessEnv): MediaRouteEntry {
  const needs = mediaRouteNeeds(route, env)
  return {
    id: route.id,
    model: route.model,
    provider: route.provider,
    providerName: findProvider(route.provider)?.displayName ?? route.provider,
    billing: route.billing,
    ready: needs === null,
    ...(needs ? { needs } : {}),
  }
}

/** Set a chat model's window by hand, or forget it; only a model the catalog does not know. */
export async function setModelWindow(
  ctx: SetupCtx,
  body: SetModelWindowRequest,
): Promise<SetModelWindowResponse> {
  let parsed: ReturnType<typeof parseModelString>
  try {
    parsed = parseModelString(body.model)
  } catch {
    throw new DomainError(400, 'model must be a provider:model string')
  }
  const { providerName, modelId } = parsed
  const value = `${providerName}:${modelId}`
  if (!providerModelRepo.list(ctx.db, providerName).includes(modelId)) {
    throw new DomainError(
      404,
      `${value} is not a chat model: add it under Setup → Accounts and apps first`,
    )
  }
  if (catalogContextWindow(value)) {
    throw new DomainError(400, `${value}'s context window comes from Pi's catalog`)
  }
  const tokens = body.tokens
  if (tokens !== null && !(Number.isSafeInteger(tokens) && tokens > 0)) {
    throw new DomainError(400, 'tokens must be a whole number of tokens above 0, or null')
  }
  writeModelWindow(ctx.db, value, tokens)
  const { window } = await modelWindow(value, effectiveEnv(ctx), tokens)
  return { window }
}

function catalogModel(
  id: string,
  facts: CatalogEntry | undefined,
): Omit<CatalogModel, 'selected' | 'suggested'> {
  if (!facts) return { id }
  return {
    id,
    name: facts.name,
    ...(facts.contextWindow > 0 ? { contextWindow: facts.contextWindow } : {}),
    images: facts.images,
    reasoning: facts.reasoning,
    ...(facts.price ? { price: facts.price } : {}),
  }
}

// ─── A provider's models ─────────────────────────────────────────────────

/** `fields` of a request, checked against the provider's own settings. */
function providerOverrides(provider: ProviderDef, fields: unknown): Record<string, string> {
  if (fields === undefined) return {}
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new DomainError(400, 'fields must be an object of setting names and values')
  }
  const overrides: Record<string, string> = {}
  for (const [name, value] of Object.entries(fields)) {
    if (!provider.fields.some((field) => field.envVar === name)) {
      throw new DomainError(400, `${name} is not a setting of ${provider.id}`)
    }
    if (typeof value !== 'string') throw new DomainError(400, `${name} must be a string`)
    overrides[name] = value.trim()
  }
  return overrides
}

/**
 * Every chat model the provider offers: Pi's catalog with its facts, then what the provider lists
 * itself. A local server has only its own list. `fields` are values that are not saved yet.
 */
export async function providerCatalog(
  ctx: SetupCtx,
  id: string,
  fields?: unknown,
  signal?: AbortSignal,
): Promise<ProviderCatalogResponse> {
  const provider = requireProvider(id)
  const overrides = providerOverrides(provider, fields)
  const env = effectiveEnv(ctx, overrides)
  const limit = AbortSignal.timeout(LIST_TIMEOUT_MS)
  // A hosted provider is asked for its list only once it is in use: looking at a provider that is
  // not connected sends nothing anywhere. A local server is always asked.
  const ask = Boolean(provider.local) || providerStateRepo.listEnabled(ctx.db).has(id)
  const live = ask
    ? await listLiveModels(id, env, signal ? AbortSignal.any([signal, limit]) : limit)
    : undefined
  // llama-swap lists every kind of model: its chat models are the ones it says chat (BAZ-148),
  // each followed by the other names it gives that model (its aliases), which are chosen too;
  // then its selectors, each a name for several of them (BAZ-158).
  const sorted = id === LLAMA_SWAP ? live?.sorted : undefined
  const swapChat = new Map<string, Omit<CatalogModel, 'id' | 'selected' | 'suggested'>>()
  for (const model of sorted ?? []) {
    if (model.kind !== 'chat') continue
    const facts = {
      ...(model.window ? { contextWindow: model.window } : {}),
      ...(model.images === undefined ? {} : { images: model.images }),
      ...reasoningFacts(model.reasoning),
      ...selectorFacts(model),
      ...(model.assumed ? { assumed: true } : {}),
    }
    swapChat.set(model.id, facts)
    for (const alias of model.aliases)
      if (!swapChat.has(alias)) swapChat.set(alias, { ...facts, aliasOf: model.id })
  }
  // A local server suggests nothing by name: offer what it lists first, or llama-swap's `chat`.
  const first = sorted ? firstChatModel(sorted) : live?.models[0]
  // That one leads the list: a connection asks its first model for a reply and saves it first,
  // and a first run gives the first saved model to the Default template.
  const listed = (
    sorted ? [...new Set([...(first ? [first] : []), ...swapChat.keys()])] : (live?.models ?? [])
  ).filter((model) => !isImageModel(id, model) && !isMediaModel(id, model))
  const selected = providerModelRepo.list(ctx.db, id)
  const catalog = provider.local ? [] : chatCatalog(id)
  const facts = new Map(catalog.map((model) => [model.id, model]))
  // The catalog first, then models only the provider reports, then saved ids neither knows.
  const ids = [...new Set([...facts.keys(), ...listed, ...selected])]
  const dated = datedCopies(ids)
  const suggested = new Set<string>(suggestedModels(provider))
  if (provider.local && selected.length === 0 && first && listed.includes(first))
    suggested.add(first)
  // A llama-swap server is taken whole (BAZ-168): every name its list says is for chat is
  // ticked to begin with, its models, their other names and the names for several of them. A
  // model the list says nothing of is offered for chat, as any local server's is, and is not
  // ticked: it may be one that embeds or transcribes.
  if (sorted && selected.length === 0) {
    for (const model of chatNames(sorted)) if (listed.includes(model)) suggested.add(model)
  }
  // What a local server has is its own list: a chosen model it no longer lists is said, once the
  // list could be read (a server that does not answer says nothing about its models).
  const serverHas =
    provider.local && live && !live.error
      ? new Set([...live.models, ...swapChat.keys()])
      : undefined
  return {
    models: ids.map((model) => ({
      ...catalogModel(model, facts.get(model)),
      ...swapChat.get(model),
      ...(dated.has(model) ? { dated: true } : {}),
      selected: selected.includes(model),
      suggested: suggested.has(model),
      ...(serverHas && selected.includes(model) && !serverHas.has(model)
        ? { notListed: true }
        : {}),
    })),
    ...(live?.error ? { listError: live.error } : {}),
    ...(live?.refused ? { listRefused: true as const } : {}),
    ...(sorted && !live?.error
      ? {
          others: sorted.flatMap((model) => {
            if (!model.kind || model.kind === 'chat') return []
            return [{ id: model.id, kind: model.kind, settings: settingsFor(model) }]
          }),
          fills: fillsNow(ctx, sorted, overrides),
        }
      : {}),
  }
}

/** The ways notes are searched that the owner can have chosen. */
const SEARCH_CHOSEN = new Set(['keywords', 'meaning', 'reranked'])

/**
 * What a llama-swap server has a model for and nothing is chosen for (BAZ-168): each ability
 * whose setting has no value, then memory search. A setting that has a value keeps it: another
 * account's model, `off` (the owner's own choice of none), or what the daemon's environment
 * names. Nothing is stored here: a connection stores what its request names.
 */
function swapFills(
  models: readonly SortedModel[],
  env: NodeJS.ProcessEnv,
  saved: NodeJS.ProcessEnv,
): SettingFill[] {
  // A value counts wherever it is. The daemon's environment wins over what is saved, but an
  // empty variable there (`NAME=` in a unit file) is no choice, and what the owner saved under
  // it is still theirs: it is read by whatever asks the stores, and is never replaced here.
  const valueNow = (setting: string) => env[setting]?.trim() || saved[setting]?.trim() || undefined
  const unset = (setting: string) => valueNow(setting) === undefined
  const first = (use: ModelUse) => {
    const setting = settingOf(use)
    const field = findFieldByEnvVar(setting)
    // Only a name the setting takes: what is offered here is stored as it is, and one line that
    // could not be would refuse the whole connection.
    const takes = (name: string) =>
      field !== undefined && !('error' in normalizeSetting(field, `${LLAMA_SWAP}:${name}`))
    const found = unset(setting) ? firstModelFor(models, use, takes) : undefined
    return found
      ? {
          setting,
          value: `${LLAMA_SWAP}:${found.name}`,
          name: found.name,
          ...(found.name === found.model ? {} : { now: found.model }),
        }
      : undefined
  }
  const fills: SettingFill[] = []
  for (const kind of MEDIA_KINDS) {
    const found = first(kind)
    if (!found) continue
    const { value, ...model } = found
    fills.push({ place: kind, values: { [model.setting]: value }, models: [model] })
  }
  // Notes are found by meaning unless the owner chose otherwise: found by their words because
  // they said so, no model is asked; and a reranker sorts only what an embedding model found,
  // where the owner did not choose the search without one.
  const search = valueNow(MEMORY_SEARCH)
  const chosen = search && SEARCH_CHOSEN.has(search) ? search : undefined
  if (chosen !== 'keywords') {
    const embeds = first('embeddings')
    const reranks =
      (embeds || !unset(MEMORY_EMBEDDINGS)) && chosen !== 'meaning' ? first('reranking') : undefined
    const found = [embeds, reranks].flatMap((each) => (each ? [each] : []))
    if (found.length > 0) {
      fills.push({
        place: 'memory-search',
        values: {
          ...Object.fromEntries(found.map(({ setting, value }) => [setting, value])),
          ...(reranks && !chosen ? { [MEMORY_SEARCH]: 'reranked' } : {}),
        },
        models: found.map(({ value: _, ...model }) => model),
      })
    }
  }
  return fills
}

/** What `models` would fill in this home as it is now, or as it would be with `overrides` stored. */
function fillsNow(
  ctx: SetupCtx,
  models: readonly SortedModel[],
  overrides: Record<string, string> = {},
): SettingFill[] {
  return swapFills(models, effectiveEnv(ctx, overrides), savedWith(ctx, overrides))
}

/** The settings a server taken whole can fill: each use's own, never its fallback. */
const FILLED_SETTINGS: ReadonlySet<string> = new Set(
  ([...MEDIA_KINDS, 'embeddings', 'reranking'] as const).map(settingOf),
)

/**
 * The settings a request asks to store beside the provider's own (BAZ-168), each checked as
 * `PUT /api/config/fields` checks it: this provider's model for an ability or for memory
 * search, and how notes are searched then. Anything else is refused, and so is an empty value:
 * a connection gives what had nothing, and is no other way to write or clear a setting. Whether
 * each is still what the server would fill is asked where it is stored (`refuseUnoffered`).
 */
function connectionSettings(
  provider: ProviderDef,
  raw: unknown,
): { field: ServiceField; value: string }[] {
  if (raw === undefined) return []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DomainError(400, 'settings must be an object of setting names and values')
  }
  return Object.entries(raw).map(([name, given]) => {
    const field =
      provider.id === LLAMA_SWAP && (FILLED_SETTINGS.has(name) || name === MEMORY_SEARCH)
        ? findFieldByEnvVar(name)
        : undefined
    if (!field) {
      throw new DomainError(
        400,
        `${name} is not a setting that connecting ${provider.displayName} stores`,
      )
    }
    if (typeof given !== 'string' || given.trim() === '') {
      throw new DomainError(400, `${name} must have a value`)
    }
    const checked = normalizeSetting(field, given)
    if ('error' in checked) throw new DomainError(400, checked.error)
    if (name !== MEMORY_SEARCH && !checked.value.startsWith(`${provider.id}:`)) {
      throw new DomainError(
        400,
        `${name} must name a model of ${provider.displayName}, as ${provider.id}:<model>`,
      )
    }
    return { field, value: checked.value }
  })
}

/**
 * The server's list as it is now, for a request that stores something of it: what it names is
 * held against this, never against what a page read earlier. A server that does not answer
 * gives nothing to take.
 */
async function listingNow(
  provider: ProviderDef,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<readonly SortedModel[]> {
  const limit = AbortSignal.timeout(LIST_TIMEOUT_MS)
  const live = await listLiveModels(
    provider.id,
    env,
    signal ? AbortSignal.any([signal, limit]) : limit,
  )
  if (!live || live.error) {
    throw new DomainError(
      409,
      `${provider.displayName} does not answer${live?.error ? ` (${live.error})` : ''}, so nothing of what it lists can be taken. Nothing was saved.`,
    )
  }
  return live.sorted ?? []
}

/**
 * Refuse settings that are not, each line whole, what the server's list and this home would
 * give at this moment (`fills`, just worked out). This is what keeps a choice: a line that got
 * a value since a page read the list (another model, none, a value in the daemon's environment)
 * is in no fill any more, and a request that still names it stores nothing at all. The same
 * goes for a model the list no longer gives that use, and for a line named in part.
 */
function refuseUnoffered(
  provider: ProviderDef,
  fills: readonly SettingFill[],
  settings: readonly { field: ServiceField; value: string }[],
): void {
  const asked = new Map(settings.map(({ field, value }) => [field.envVar, value]))
  const given = new Set<string>()
  for (const fill of fills) {
    const values = Object.entries(fill.values)
    if (values.every(([name, value]) => asked.get(name) === value)) {
      for (const [name] of values) given.add(name)
    }
  }
  const stale = [...asked.keys()].filter((name) => !given.has(name))
  if (stale.length === 0) return
  throw new DomainError(
    409,
    `${stale.join(', ')} ${stale.length === 1 ? 'is' : 'are'} not what ${provider.displayName} would fill now: a setting that has a value keeps it, and one without gets the model the server’s list names for it today. Nothing was saved.`,
  )
}

/** Store what `connectionSettings` accepted; inside the transaction of what it is stored with. */
function storeSettings(
  { db, authToken }: SetupCtx,
  settings: readonly { field: ServiceField; value: string }[],
): void {
  for (const { field, value } of settings) writeSetting(db, authToken, field, value)
}

/** Replace the chat models Agents may use from one provider; a changed list is untested. */
export function setProviderModels(
  ctx: SetupCtx,
  id: string,
  models: readonly string[],
): SetProviderModelsResponse {
  requireProvider(id)
  if (models.some((model) => isImageModel(id, model.trim()))) {
    throw new DomainError(400, IMAGE_MODEL_AS_CHAT)
  }
  const saved = replaceCuratedModels(ctx.db, id, [...models])
  const check = readProviderChecks(ctx.db)[id]
  // The test named one model; once that model is gone it proves nothing about the rest.
  if (check && !saved.models.includes(check.model)) writeProviderCheck(ctx.db, id, null)
  ensureSetupSeeded(ctx.db, ctx.paths)
  return saved
}

/**
 * Take what a connected server lists and is not in use yet (BAZ-168): `add` after the chat
 * models there are, which all stay, and `settings` for the lines that still have nothing, all
 * of it or nothing. The server is asked for its list here, and only what that list says is
 * taken: a name it lists for chat, and for a setting the model it would be given now.
 */
export async function addProviderModels(
  ctx: SetupCtx,
  id: string,
  add: unknown,
  settings: unknown,
  signal?: AbortSignal,
): Promise<SetProviderModelsResponse> {
  const provider = requireProvider(id)
  if (id !== LLAMA_SWAP) {
    throw new DomainError(
      400,
      `add is for a server whose list says what its models are for (llama-swap): give ${provider.displayName} its whole list as models`,
    )
  }
  const names = cleanModels(add, 'add')
  const accepted = connectionSettings(provider, settings)
  const inUse = () => {
    if (providerStateRepo.listEnabled(ctx.db).has(id)) return
    throw new DomainError(
      409,
      `${provider.displayName} is not in use: connect it, or switch it on, first. Nothing was saved.`,
    )
  }
  inUse()
  const listing = await listingNow(provider, effectiveEnv(ctx), signal)
  const chat = new Set(chatNames(listing))
  const unlisted = names.filter((name) => !chat.has(name))
  if (unlisted.length > 0) {
    throw new DomainError(
      409,
      `${unlisted.join(', ')} ${unlisted.length === 1 ? 'is not a name' : 'are not names'} ${provider.displayName} lists for chat now. Nothing was saved.`,
    )
  }
  let saved: SetProviderModelsResponse = { models: [], movedTemplates: [] }
  ctx.db.raw.transaction(() => {
    // Held against the home as it is at this moment: nothing else writes while this does. The
    // server may have been disconnected, or switched off, while its list was waited for.
    inUse()
    refuseUnoffered(provider, fillsNow(ctx, listing), accepted)
    storeSettings(ctx, accepted)
    const current = providerModelRepo.list(ctx.db, id)
    saved = replaceCuratedModels(ctx.db, id, [
      ...current,
      ...names.filter((name) => !current.includes(name)),
    ])
  })()
  ensureSetupSeeded(ctx.db, ctx.paths)
  return saved
}

/** The model servers that answer at their usual (or saved) addresses on this machine. */
export async function discoverLocalProviders(ctx: SetupCtx): Promise<LocalProvidersResponse> {
  const env = effectiveEnv(ctx)
  const servers = await Promise.all(
    PROVIDERS.filter((provider) => provider.local).map(async (provider) => {
      const live = await listLiveModels(provider.id, env, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS))
      // llama-swap and llama.cpp may answer at the same address: its listing says which it is.
      const swap = provider.id === LLAMA_SWAP
      return {
        id: provider.id,
        displayName: provider.displayName,
        address: localAddress(provider, env) ?? '',
        found: Boolean(live) && !live?.error && Boolean(live?.swap) === swap,
        models: swap
          ? (live?.sorted ?? []).filter((model) => model.kind === 'chat').map((model) => model.id)
          : (live?.models ?? []),
      }
    }),
  )
  return { servers }
}

// ─── Testing ─────────────────────────────────────────────────────────────

/** The given models with the cheapest list price first; unpriced ones keep their order, last. */
export function cheapestFirst(providerId: string, models: readonly string[]): string[] {
  const price = new Map(
    listCatalogEntries(providerId).map((model) => [
      model.id,
      model.price ? model.price.input + model.price.output : Number.POSITIVE_INFINITY,
    ]),
  )
  const cost = (model: string) => price.get(model) ?? Number.POSITIVE_INFINITY
  return models
    .map((model, index) => ({ model, index }))
    .sort((a, b) => cost(a.model) - cost(b.model) || a.index - b.index)
    .map(({ model }) => model)
}

/** The name the bundled catalog gives a model, for the record of a test. */
function nameOf(providerId: string, model: string): { modelName?: string } {
  const name = chatCatalog(providerId).find((entry) => entry.id === model)?.name
  return name ? { modelName: name } : {}
}

function hostOf(address: string | undefined): string | undefined {
  if (!address) return undefined
  try {
    return new URL(address).host
  } catch {
    return address
  }
}

type Asked = { ok: true; ms: number } | { ok: false; failure: ProviderFailure }

/** One short real request to `model`, through the runtime a turn uses. */
async function askModel(
  ctx: SetupCtx,
  provider: ProviderDef,
  model: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<Asked> {
  const limit = AbortSignal.timeout(TEST_TIMEOUT_MS)
  const started = Date.now()
  const secrets = provider.fields
    .filter((field) => field.kind === 'secret')
    .flatMap((field) => env[field.envVar] ?? [])
  const asking = signal ? AbortSignal.any([signal, limit]) : limit
  try {
    const apiKey =
      provider.id === 'openai-codex'
        ? await loadOpenAICodexAccessToken(ctx.db, ctx.authToken, asking)
        : undefined
    if (apiKey) secrets.push(apiKey)
    await testProviderModel({
      providerName: provider.id,
      modelId: model,
      env,
      ...(apiKey ? { apiKey } : {}),
      message: TEST_MESSAGE,
      signal: asking,
    })
    return { ok: true, ms: Date.now() - started }
  } catch (error) {
    const name = chatCatalog(provider.id).find((entry) => entry.id === model)?.name ?? model
    return {
      ok: false,
      failure: describeProviderFailure((error as Error).message, {
        provider,
        modelName: name,
        address: hostOf(localAddress(provider, env)),
        timedOut: limit.aborted,
        secrets,
      }),
    }
  }
}

/**
 * Why a connect has no model to ask. A local server is asked for its list, so that one that is
 * switched off is said to be off rather than saved as connected.
 */
async function nothingToAsk(
  provider: ProviderDef,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<ProviderFailure> {
  const name = provider.displayName
  if (!provider.local) {
    return {
      kind: 'model',
      title: `No chat model was chosen for ${name}`,
      hint: 'Choose at least one: connecting asks it for a short reply.',
      detail: '',
    }
  }
  const limit = AbortSignal.timeout(LIST_TIMEOUT_MS)
  const live = await listLiveModels(
    provider.id,
    env,
    signal ? AbortSignal.any([signal, limit]) : limit,
  )
  if (live?.error) {
    // An HTTP status is the server's own answer; anything else means it could not be reached.
    const message = /^\d{3}\b/.test(live.error) ? live.error : `Connection error.: ${live.error}`
    return describeProviderFailure(message, {
      provider,
      modelName: '',
      address: hostOf(localAddress(provider, env)),
      secrets: provider.fields
        .filter((field) => field.kind === 'secret')
        .flatMap((field) => env[field.envVar] ?? []),
    })
  }
  return {
    kind: 'model',
    title: `${name} lists no models`,
    hint: `Load or download a model in ${name}, then connect again.`,
    detail: '',
  }
}

function missingCredentials(provider: ProviderDef): ProviderFailure {
  const name = provider.displayName
  if (provider.id === 'openai-codex') {
    return {
      kind: 'credentials',
      title: 'ChatGPT is not signed in',
      hint: 'Sign in with ChatGPT first, here or with bazilion provider chatgpt login.',
      detail: '',
    }
  }
  const field = provider.fields.find((candidate) => !candidate.advanced)
  return field
    ? {
        kind: 'credentials',
        title: `${name} needs its ${field.label}`,
        hint: 'Fill it in, then connect again.',
        detail: '',
      }
    : {
        kind: 'credentials',
        title: `${name} has no credentials`,
        hint: provider.hint ?? 'Its credentials come from the daemon’s environment.',
        detail: '',
      }
}

function cleanModels(models: unknown, what = 'models'): string[] {
  if (!Array.isArray(models) || models.some((model) => typeof model !== 'string')) {
    throw new DomainError(400, `${what} must be an array of strings`)
  }
  return [...new Set((models as string[]).map((model) => model.trim()).filter(Boolean))]
}

/**
 * Connect a provider in one step: check the credentials are there, ask the cheapest chosen model
 * for a short reply, and only then save the fields and models and switch the provider on. A model
 * the provider refuses for this account is left out and the next one is asked. What the request
 * names of other settings (`settings`: the server's models for what nothing is chosen for) is
 * saved in the same step.
 */
export async function connectProvider(
  ctx: SetupCtx,
  id: string,
  request: Partial<ConnectProviderRequest>,
  signal?: AbortSignal,
): Promise<ConnectProviderResponse> {
  const { db, authToken, paths } = ctx
  const provider = requireProvider(id)
  const overrides = providerOverrides(provider, request.fields)
  // Checked before anything is asked: a setting that cannot be stored saves nothing.
  const settings = connectionSettings(provider, request.settings)
  const env = effectiveEnv(ctx, overrides)
  const codex = getOpenAICodexStatus(db, authToken)
  if (!hasCredentials(provider, env, codex.connected)) {
    return { connected: false, failure: missingCredentials(provider) }
  }
  // What it names of other settings is what the server, at the address being connected, and
  // this home would give now: asked before a model is, and again where it is stored.
  let listing = settings.length > 0 ? await listingNow(provider, env, signal) : undefined
  if (listing) refuseUnoffered(provider, fillsNow(ctx, listing, overrides), settings)

  const saved = providerModelRepo.list(db, id)
  const models =
    request.models === undefined
      ? saved.length > 0
        ? saved
        : [...suggestedModels(provider)]
      : cleanModels(request.models)
  if (models.some((model) => isImageModel(id, model))) {
    throw new DomainError(400, IMAGE_MODEL_AS_CHAT)
  }

  let check: ProviderCheck | null = null
  const dropped: { model: string; detail: string }[] = []
  if (request.test !== false && models.length === 0) {
    return { connected: false, failure: await nothingToAsk(provider, env, signal) }
  }
  if (request.test !== false) {
    let refused: ProviderFailure | undefined
    for (const model of cheapestFirst(id, models).slice(0, MAX_TEST_ATTEMPTS)) {
      const asked = await askModel(ctx, provider, model, env, signal)
      if (asked.ok) {
        check = { ok: true, at: Date.now(), model, ...nameOf(id, model), ms: asked.ms }
        break
      }
      if (asked.failure.kind !== 'model') return { connected: false, failure: asked.failure }
      dropped.push({ model, detail: asked.failure.detail })
      refused = asked.failure
    }
    if (!check) return { connected: false, failure: refused as ProviderFailure }
    // A model that had to be loaded takes a while to answer, and the server's list may be
    // another one by then: what is stored is held against the list as it is after the test.
    if (listing) listing = await listingNow(provider, env, signal)
  }

  const kept = models.filter((model) => !dropped.some((entry) => entry.model === model))
  let movedTemplates: SetProviderModelsResponse['movedTemplates'] = []
  const listed = listing
  db.raw.transaction(() => {
    // A choice made while the model was asked is kept: nothing else writes while this does.
    if (listed) refuseUnoffered(provider, fillsNow(ctx, listed, overrides), settings)
    for (const [name, value] of Object.entries(overrides)) {
      const field = provider.fields.find((candidate) => candidate.envVar === name)
      if (field) writeSetting(db, authToken, field, value)
    }
    storeSettings(ctx, settings)
    movedTemplates = replaceCuratedModels(db, id, kept).movedTemplates
    providerStateRepo.setEnabled(db, id, true)
    writeProviderCheck(db, id, check)
  })()
  ensureSetupSeeded(db, paths)
  return { connected: true, provider: providerEntry(ctx, id), check, dropped, movedTemplates }
}

/** Ask a connected provider's cheapest chosen model again and remember the outcome. */
export async function testProvider(
  ctx: SetupCtx,
  id: string,
  signal?: AbortSignal,
): Promise<TestProviderResponse> {
  const provider = requireProvider(id)
  const env = effectiveEnv(ctx)
  const model = cheapestFirst(id, providerModelRepo.list(ctx.db, id))[0]
  if (!model) throw new DomainError(409, `${provider.displayName} has no chat model to ask`)
  let check: ProviderCheck
  if (!hasCredentials(provider, env, getOpenAICodexStatus(ctx.db, ctx.authToken).connected)) {
    check = { ok: false, at: Date.now(), model, failure: missingCredentials(provider) }
  } else {
    const asked = await askModel(ctx, provider, model, env, signal)
    check = asked.ok
      ? { ok: true, at: Date.now(), model, ...nameOf(id, model), ms: asked.ms }
      : { ok: false, at: Date.now(), model, ...nameOf(id, model), failure: asked.failure }
  }
  writeProviderCheck(ctx.db, id, check)
  return { check, provider: providerEntry(ctx, id) }
}

/** Record the outcome of a free-form `provider:model` test against that provider. */
export function recordProviderTest(
  ctx: SetupCtx,
  providerId: string,
  model: string,
  outcome: { ms: number } | { error: string },
): void {
  const provider = findProvider(providerId)
  if (!provider) return
  if ('ms' in outcome) {
    writeProviderCheck(ctx.db, providerId, {
      ok: true,
      at: Date.now(),
      model,
      ...nameOf(providerId, model),
      ms: outcome.ms,
    })
    return
  }
  const env = effectiveEnv(ctx)
  writeProviderCheck(ctx.db, providerId, {
    ok: false,
    at: Date.now(),
    model,
    ...nameOf(providerId, model),
    failure: describeProviderFailure(outcome.error, {
      provider,
      modelName: chatCatalog(providerId).find((entry) => entry.id === model)?.name ?? model,
      address: hostOf(localAddress(provider, env)),
      secrets: provider.fields
        .filter((field) => field.kind === 'secret')
        .flatMap((field) => env[field.envVar] ?? []),
    }),
  })
}

// ─── Switching off and disconnecting ─────────────────────────────────────

/** Pause or resume a provider. It cannot be switched on without credentials. */
export function setProviderEnabled(ctx: SetupCtx, id: string, enabled: boolean): void {
  const provider = requireProvider(id)
  if (enabled) {
    const snap = snapshot(ctx)
    if (!hasCredentials(provider, snap.env, snap.codex.connected)) {
      throw new DomainError(
        409,
        `${provider.displayName} has no credentials yet: connect it first (bazilion provider connect ${id})`,
      )
    }
  }
  providerStateRepo.setEnabled(ctx.db, id, enabled)
  ensureSetupSeeded(ctx.db, ctx.paths)
}

/**
 * Forget a provider: its stored fields (unless another provider that is switched on reads the
 * same one), its ChatGPT sign-in, its chat models, its models chosen for an ability or for
 * memory search, and its test. Agent templates on one of its models move to another available
 * model.
 */
export function disconnectProvider(ctx: SetupCtx, id: string): SetProviderModelsResponse {
  const { db, authToken } = ctx
  const provider = requireProvider(id)
  const enabled = providerStateRepo.listEnabled(db)
  let result: SetProviderModelsResponse = { models: [], movedTemplates: [] }
  db.raw.transaction(() => {
    providerStateRepo.setEnabled(db, id, false)
    for (const field of provider.fields) {
      const shared = providersUsingField(field.envVar).some(
        (other) => other !== id && enabled.has(other),
      )
      if (!shared) writeSetting(db, authToken, field, '')
    }
    if (provider.id === 'openai-codex') clearOpenAICodexCredentials(db, authToken)
    // Its models chosen for an ability (Images, Speech, a voice to clone, Decisions, …) go too,
    // and those memory search was given: a local server would be asked at its usual address
    // still. Setup then says what the search misses.
    const stored = readStoredSettings(db, authToken)
    // Notes reranked with a model of a server that is taken whole: that way of searching goes
    // with the reranker, since a connection sets the two together where nothing was chosen
    // (BAZ-168), whoever the embedding model is of, and it cannot be kept without one anyway.
    // The next connection offers both again. Any other provider's leaves the search as it was
    // chosen, and Setup says what it misses.
    const search = findFieldByEnvVar(MEMORY_SEARCH)
    if (
      search &&
      id === LLAMA_SWAP &&
      stored.config[MEMORY_SEARCH] === 'reranked' &&
      stored.config[MEMORY_RERANKER]?.startsWith(`${id}:`)
    ) {
      writeSetting(db, authToken, search, '')
    }
    for (const field of [...listedModelFields(id), ...memoryModelFields()])
      if (stored.config[field.envVar]?.startsWith(`${id}:`)) writeSetting(db, authToken, field, '')
    result = replaceCuratedModels(db, id, [])
    writeProviderCheck(db, id, null)
  })()
  return result
}

/** A stored field changed outside a connect: what its providers proved before no longer holds. */
export function forgetChecksFor(db: BazilionDb, envVar: string): void {
  for (const id of providersUsingField(envVar)) writeProviderCheck(db, id, null)
}
