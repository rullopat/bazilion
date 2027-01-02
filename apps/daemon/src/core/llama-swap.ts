// llama-swap (BAZ-148, BAZ-158, BAZ-167): many local models behind one address. Its
// `GET /v1/models` says what each model reads and makes (`architecture`, `capabilities`), loaded or
// not, and where multi-gufo wrote its configuration, under `meta.llamaswap.multi_gufo`, each
// model's kind and routes and what the kind does not say (`task`, `questions`,
// `reference_audio`). Each model goes to the settings for what it does, never by its name: every
// stack names its own models, and serves any subset.

import {
  type CatalogModel,
  MEDIA_ABILITIES,
  type MediaAbility,
  MODEL_REASONING_LEVELS,
  type ModelReasoningLevel,
} from '@bazilion/api-types'
import type { MediaRouteDef } from './media-routes.ts'
import { findProvider, providerApiKey, providerEndpoint } from './providers.ts'

export const LLAMA_SWAP = 'llama-swap'

type Env = Readonly<Record<string, string | undefined>>

/** Where the server is and how to call it, from the provider's settings. */
export interface SwapServer {
  /** The OpenAI-compatible base, ending in /v1 as the setting has it. */
  url: string
  /** The host's root, which the listing's routes are paths under. */
  root: string
  headers: Record<string, string>
}

export function swapServer(env: Env): SwapServer {
  const url = (
    providerEndpoint(LLAMA_SWAP, env) ??
    findProvider(LLAMA_SWAP)?.endpoint?.fallback ??
    ''
  ).replace(/\/+$/, '')
  const key = providerApiKey(LLAMA_SWAP, env)
  return {
    url,
    root: url.replace(/\/v1$/, ''),
    headers: key ? { authorization: `Bearer ${key}` } : {},
  }
}

/**
 * What a listed model is: one that chats, makes something, hears or speaks, searches memory,
 * draws a picture again as SVG, answers questions with a probability, or says whether a text is
 * safe.
 */
export type ModelKind =
  | 'chat'
  | 'images'
  | 'video'
  | 'audio'
  | 'speech'
  | 'transcription'
  | 'embeddings'
  | 'reranking'
  | 'svg'
  | 'decisions'
  | 'moderation'

/**
 * The settings models go under, as Setup names its abilities. A speech model goes under up to
 * three of them, by how it is told its voice (`offeredFor`).
 */
export type MediaKind = MediaAbility

export const MEDIA_KINDS: readonly MediaKind[] = MEDIA_ABILITIES

export interface SortedModel {
  id: string
  /** What the listing says it is for; absent when it is none of Bazilion's kinds. */
  kind?: ModelKind
  /**
   * A chat model only because the listing says nothing of it, as any local server's models are
   * taken: it may be an embedding model or one that transcribes. It is offered for chat and
   * never taken unasked (BAZ-168). A selector of such models is one too.
   */
  assumed?: true
  aliases: string[]
  /** Its main route, a path under the server's host, as the listing names it. */
  route?: string
  /** Its other routes. */
  also: string[]
  /** A speech model's voices that are voices: what `voice` names without anything more. */
  voices: string[]
  /** A speech model that speaks in a voice a request describes in words. */
  designs?: true
  /**
   * A speech model that speaks in the voice of a recording a request sends: `required` when it
   * speaks no other way, `optional` when it also speaks without one.
   */
  clones?: 'required' | 'optional'
  /** The types of question a decision model answers, as its listing names them. */
  questions?: string[]
  /** A chat model's context window, as the listing states it (loaded or not, from 0.4.1). */
  window?: number
  /** Whether a chat model reads pictures; absent when the listing does not say what it reads. */
  images?: boolean
  /** A chat model's reasoning; absent when the listing does not say. */
  reasoning?: ListedReasoning
  /** A selector (BAZ-158): a name that stands for several models, whatever they are. */
  selector?: true
  /**
   * A selector of chat models: the models it stands for, by their ids, in its order. llama-swap
   * chooses one of them at each request, by the selector's strategy. What it reads and how much
   * is what every one of them does.
   */
  oneOf?: string[]
  /** How such a selector chooses, as llama-swap names it: `fit`, `warm`, `pin` or `spillover`. */
  strategy?: string
  /** What a selector is called and says of itself, as its configuration has them. */
  name?: string
  description?: string
}

/** Gufo's speech "voice" that is a voice described in the request's `instructions`. */
export const DESIGNED_VOICE = 'voice-design'

/**
 * Gufo's speech "voices" that are a way to make a voice: one described in words, one cloned from
 * a recording. Neither is a voice to choose by name: Voice design and Voice cloning take them.
 */
const MADE_VOICES = new Set([DESIGNED_VOICE, 'voice-clone'])

/** Whether a speech voice is one by name, which `voice` chooses without anything more. */
export function isNamedVoice(voice: string): boolean {
  return !MADE_VOICES.has(voice)
}

interface ListedEntry {
  id?: unknown
  name?: unknown
  description?: unknown
  architecture?: { input_modalities?: unknown; output_modalities?: unknown }
  capabilities?: Record<string, unknown>
  context_window?: unknown
  reasoning?: unknown
  meta?: {
    n_ctx?: unknown
    llamaswap?: {
      /** What the entry is: a `model`, another name of one (`alias`), a `selector`, … */
      type?: unknown
      aliases?: unknown
      /** A selector's models, by id or alias, in the order it prefers them. */
      targets?: unknown
      /** How a selector chooses one of them at a request. */
      strategy?: unknown
      multi_gufo?: {
        modality?: unknown
        route?: unknown
        also?: unknown
        voices?: unknown
        /** What a model is for when its modality does not say (multi-gufo 0.9.0). */
        task?: unknown
        /** The types of question a decision model answers. */
        questions?: unknown
        /** A speech model that clones from a request's recording: `required` or `optional`. */
        reference_audio?: unknown
      }
    }
  }
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/**
 * Whether a name can be kept as the server gives it. Whatever takes a model's name (a setting,
 * the list of chat models) takes it without the blanks around it, so a name that has them would
 * be asked for as another one: it is none of what the server offers.
 */
const keeps = (name: string): boolean => name !== '' && name === name.trim()

/** Whether a listing says a model reasons, which only a chat model does. */
const listsReasoning = (entry: ListedEntry): boolean =>
  typeof entry.reasoning === 'object' && entry.reasoning !== null

/** What a decision model is, by the task its listing names; nothing says it otherwise. */
const DECISION_TASKS = new Map<string, ModelKind>([
  ['questions', 'decisions'],
  ['moderation', 'moderation'],
])

/** What a model that writes text is instead of a chat model, by the task its listing names. */
const TEXT_TASKS = new Map<string, ModelKind>([['picture-to-svg', 'svg']])

/**
 * What a listed model is for, from what the listing says it reads and makes, and from its `task`
 * where that alone does not say. A task Bazilion has no use for is none of its kinds: a model
 * made for one thing is not offered for another.
 */
export function modelKind(entry: ListedEntry): ModelKind | undefined {
  const reads = strings(entry.architecture?.input_modalities)
  const makes = strings(entry.architecture?.output_modalities)
  const flags = entry.capabilities ?? {}
  const gufo = entry.meta?.llamaswap?.multi_gufo
  const modality = gufo?.modality
  const task = typeof gufo?.task === 'string' ? gufo.task : undefined
  if (flags.embeddings === true) return 'embeddings'
  if (flags.reranker === true) return 'reranking'
  // Every decision model answers at the same route, whatever it answers: only its task tells a
  // model that takes questions from one that gives a verdict.
  if (makes.includes('decisions') || flags.decisions === true)
    return task ? DECISION_TASKS.get(task) : undefined
  if (task) return makes.includes('text') ? TEXT_TASKS.get(task) : undefined
  if (makes.includes('text')) {
    // A model that reads text and audio and writes text chats: only Gufo's speech recognition,
    // or a model that reads no text, transcribes.
    if (modality === 'asr') return 'transcription'
    if (reads.includes('text')) return 'chat'
    return flags.audio_transcriptions === true || reads.includes('audio')
      ? 'transcription'
      : undefined
  }
  if (makes.includes('image')) return reads.includes('text') ? 'images' : undefined
  if (makes.includes('video')) return reads.includes('text') ? 'video' : undefined
  if (makes.includes('audio')) {
    // llama-swap calls every model with text in and audio out speech, music too: Gufo's own
    // modality tells them apart, and music reads no text.
    return modality === 'audio-generation' || !reads.includes('text') ? 'audio' : 'speech'
  }
  // Only a chat model calls tools or reasons: a listing that says so of a model, and nothing of
  // what it makes, lists a chat model (llama-swap, of one whose configuration states that much
  // and that it has not loaded yet).
  if (makes.length === 0 && (flags.function_calling === true || listsReasoning(entry)))
    return 'chat'
  // A listing that says nothing of a model (its configuration states nothing of it) lists
  // chat models, as any local server's does.
  return saysNothing(entry) ? 'chat' : undefined
}

/** Whether a listing says neither what a model reads and makes nor what it can do. */
function saysNothing(entry: ListedEntry): boolean {
  return !entry.architecture && !entry.capabilities && !listsReasoning(entry)
}

/** A whole number of tokens above 0, or null. */
function tokens(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

/** What a listing says of a model's reasoning. */
export interface ListedReasoning {
  /** The levels it has. */
  levels: ModelReasoningLevel[]
  /** The one it answers at when it is sent none; absent when the listing does not say. */
  standard?: ModelReasoningLevel
  /**
   * A selector whose models reason, each at levels of its own: `levels` are the ones all of them
   * have, which may be none, and then no level is sent and each answers at its own default.
   */
  each?: boolean
}

/**
 * What a listed model's entry says of its reasoning: its levels, in `reasoning.supported_efforts`,
 * and its default, which multi-gufo gives from 0.5.0 on; undefined when it does not say. `none` is
 * Bazilion's `off`; an effort Bazilion has no level for is left out.
 */
export function listedReasoning(
  entry: { reasoning?: unknown; meta?: { llamaswap?: object } } | undefined,
): ListedReasoning | undefined {
  const efforts = (entry?.reasoning as { supported_efforts?: unknown } | null | undefined)
    ?.supported_efforts
  if (!Array.isArray(efforts)) return undefined
  const levels = MODEL_REASONING_LEVELS.filter((level) => efforts.includes(effortOf(level)))
  const gufo = (
    entry?.meta?.llamaswap as { multi_gufo?: { reasoning_default?: unknown } } | undefined
  )?.multi_gufo
  const standard = levels.find((level) => effortOf(level) === gufo?.reasoning_default)
  return { levels, ...(standard ? { standard } : {}) }
}

/** A reasoning level as `reasoning_effort` names it. */
export function effortOf(level: ModelReasoningLevel): string {
  return level === 'off' ? 'none' : level
}

/** What Setup and the menus are told of a model's reasoning, where its server says it. */
export function reasoningFacts(
  said: ListedReasoning | undefined,
): Pick<CatalogModel, 'reasoning' | 'reasoningLevels' | 'reasoningDefault'> {
  if (!said) return {}
  return {
    reasoning: reasons(said) || said.each === true,
    reasoningLevels: said.levels,
    ...(said.standard ? { reasoningDefault: said.standard } : {}),
  }
}

/** Whether a model has a reasoning level to be sent: one that is not `off`. */
export function reasons(said: ListedReasoning): boolean {
  return said.levels.some((level) => level !== 'off')
}

/** Whether a listed entry is a selector: a name that stands for several models. */
function isSelector(entry: ListedEntry | undefined): boolean {
  return entry?.meta?.llamaswap?.type === 'selector'
}

/** A piece of text the listing gives, or nothing. */
function words(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/**
 * What the models a selector stands for share, since any of them may answer: the levels all of
 * them have, and a default only where it is the same for all. Sharing `off` alone is sharing
 * none: a level an Agent is set to would come to `off` on every one of them. One that does not
 * say its levels shares none with the others, which is known of. Undefined when none of them
 * says: then nothing is known, as of a model that does not say.
 */
function sharedReasoning(models: readonly SortedModel[]): ListedReasoning | undefined {
  const said = models.flatMap((model) => (model.reasoning ? [model.reasoning] : []))
  const [first] = said
  if (!first) return undefined
  const all = said.length === models.length
  const common = all
    ? first.levels.filter((level) => said.every((own) => own.levels.includes(level)))
    : []
  const levels = common.some((level) => level !== 'off') ? common : []
  const standard =
    all && said.every((own) => own.standard === first.standard) ? first.standard : undefined
  return {
    levels,
    ...(standard && levels.includes(standard) ? { standard } : {}),
    ...(said.some(reasons) ? { each: true } : {}),
  }
}

/**
 * A selector as a model: a chat model when everything it stands for is a chat model of the same
 * listing. Its window is the smallest of theirs, since the next request may go to that one; it
 * reads pictures only when all of them do. One that names a model the listing does not have, or
 * one that is not for chat, is none of Bazilion's kinds.
 */
function selectorModel(raw: ListedEntry, id: string, models: readonly SortedModel[]): SortedModel {
  const named = strings(raw.meta?.llamaswap?.targets).map((target) => findListed(models, target))
  const targets = [...new Set(named.flatMap((model) => (model ? [model] : [])))]
  const name = words(raw.name)
  const description = words(raw.description)
  const strategy = words(raw.meta?.llamaswap?.strategy)
  const base: SortedModel = {
    id,
    selector: true,
    aliases: [],
    also: [],
    voices: [],
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
  }
  const chat =
    targets.length > 0 &&
    named.every((model) => model !== undefined) &&
    targets.every((model) => model.kind === 'chat' && !model.oneOf)
  if (!chat) return base
  // Each of the two only when every model says it.
  const windows = targets.flatMap((model) => (model.window ? [model.window] : []))
  const reads = targets.flatMap((model) => (model.images === undefined ? [] : [model.images]))
  const reasoning = sharedReasoning(targets)
  return {
    ...base,
    kind: 'chat',
    ...(targets.some((model) => model.assumed) ? { assumed: true as const } : {}),
    oneOf: targets.map((model) => model.id),
    ...(strategy ? { strategy } : {}),
    ...(windows.length === targets.length ? { window: Math.min(...windows) } : {}),
    ...(reads.length === targets.length ? { images: reads.every(Boolean) } : {}),
    ...(reasoning ? { reasoning } : {}),
  }
}

/**
 * Every model of a listing's body (`{ data: [...] }`), with what it is for and its routes: the
 * models first, then the selectors, which are told from the models they stand for.
 */
export function sortListing(body: unknown): SortedModel[] {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return []
  const listed = data.filter(
    (raw: ListedEntry): raw is ListedEntry & { id: string } =>
      typeof raw?.id === 'string' && keeps(raw.id),
  )
  const aliasesOf = (raw: ListedEntry) => strings(raw.meta?.llamaswap?.aliases).filter(keeps)
  // llama-swap can list a model's other names as entries of their own: one a listed model already
  // gives as its alias is that model, not one more.
  const aliases = new Set(listed.flatMap((raw) => (isSelector(raw) ? [] : aliasesOf(raw))))
  const models = listed.flatMap((raw): SortedModel[] => {
    if (isSelector(raw)) return []
    if (raw.meta?.llamaswap?.type === 'alias' && aliases.has(raw.id)) return []
    const gufo = raw.meta?.llamaswap?.multi_gufo
    const kind = modelKind(raw)
    const reasoning = kind === 'chat' ? listedReasoning(raw) : undefined
    const window = kind === 'chat' ? (tokens(raw.context_window) ?? tokens(raw.meta?.n_ctx)) : null
    const voices = strings(gufo?.voices)
    const clones = gufo?.reference_audio
    const questions = strings(gufo?.questions)
    return [
      {
        id: raw.id,
        ...(kind ? { kind } : {}),
        ...(kind === 'chat' && saysNothing(raw) ? { assumed: true as const } : {}),
        aliases: aliasesOf(raw),
        ...(typeof gufo?.route === 'string' && gufo.route ? { route: gufo.route } : {}),
        also: strings(gufo?.also),
        voices: voices.filter(isNamedVoice),
        ...(kind === 'speech' && voices.includes(DESIGNED_VOICE) ? { designs: true as const } : {}),
        ...(kind === 'speech' && (clones === 'required' || clones === 'optional')
          ? { clones }
          : {}),
        ...(kind === 'decisions' && questions.length > 0 ? { questions } : {}),
        ...(window ? { window } : {}),
        ...(kind === 'chat' && Array.isArray(raw.architecture?.input_modalities)
          ? { images: strings(raw.architecture.input_modalities).includes('image') }
          : {}),
        ...(reasoning ? { reasoning } : {}),
      },
    ]
  })
  const selectors = listed.flatMap((raw) =>
    isSelector(raw) ? [selectorModel(raw, raw.id, models)] : [],
  )
  return [...models, ...selectors]
}

/**
 * The selector a name is in a listing, with what the models behind it share; undefined when the
 * listing has no selector of that name. One that is not for chat comes without `oneOf`.
 */
export function listedSelector(body: unknown, name: string): SortedModel | undefined {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return undefined
  if (!data.some((raw: ListedEntry) => raw?.id === name && isSelector(raw))) return undefined
  return sortListing(body).find((model) => model.id === name)
}

/** Whether a listing says, of some model, what it reads or makes: then it is sorted by kind. */
export function describesModels(body: unknown): boolean {
  const data = (body as { data?: unknown } | null)?.data
  return (
    Array.isArray(data) &&
    data.some((raw: ListedEntry) =>
      Boolean(raw?.architecture || raw?.capabilities || raw?.meta?.llamaswap?.multi_gufo),
    )
  )
}

/**
 * Whether a listing is llama-swap's: llama-swap gives the entries of its list details of its own
 * (`meta.llamaswap`), and a llama.cpp server at the same address gives none.
 */
export function isSwapListing(body: unknown): boolean {
  const data = (body as { data?: unknown } | null)?.data
  return (
    Array.isArray(data) &&
    data.some((raw: ListedEntry) => {
      const own = raw?.meta?.llamaswap
      return typeof own === 'object' && own !== null
    })
  )
}

/** The model a name means, by its id or one of its aliases (llama-swap takes either). */
export function findListed(models: readonly SortedModel[], name: string): SortedModel | undefined {
  return models.find((model) => model.id === name || model.aliases.includes(name))
}

/**
 * Whether a request for the model is answered by one that is ready, so that it loads nothing and
 * puts nothing away: the model itself, or, for a selector of chat models, the one its strategy
 * takes. `fit` and `warm` take a ready model before any other, `pin` always the first. Of any
 * other it is not known (`spillover` goes by how busy each one is), which is a no: nothing is
 * loaded on a guess.
 */
export function answeredByReady(model: SortedModel, ready: ReadonlySet<string>): boolean {
  if (!model.selector) return ready.has(model.id)
  const models = model.oneOf ?? []
  const [first] = models
  switch (model.strategy) {
    case 'fit':
    case 'warm':
      return models.some((id) => ready.has(id))
    case 'pin':
      return first !== undefined && ready.has(first)
    default:
      return false
  }
}

/**
 * Whether a model goes under a setting. A speech model goes under each way it is told its voice:
 * Speech when it has one to name, Voice design when it takes a description, Voice cloning when
 * it takes a recording.
 */
export function offeredFor(model: SortedModel, kind: MediaKind): boolean {
  switch (kind) {
    case 'speech':
      return model.kind === 'speech' && model.voices.length > 0
    case 'voice-design':
      return model.kind === 'speech' && model.designs === true
    case 'voice-cloning':
      return model.kind === 'speech' && model.clones !== undefined
    default:
      return model.kind === kind
  }
}

/** The setting each ability's model is chosen under, as `llama-swap:<id>`. */
const SETTING: Record<MediaKind, string> = {
  images: 'BAZILION_IMAGE_MODEL',
  svg: 'BAZILION_SVG_MODEL',
  video: 'BAZILION_VIDEO_MODEL',
  audio: 'BAZILION_AUDIO_MODEL',
  transcription: 'BAZILION_TRANSCRIPTION_MODEL',
  speech: 'BAZILION_SPEECH_MODEL',
  'voice-design': 'BAZILION_VOICE_DESIGN_MODEL',
  'voice-cloning': 'BAZILION_VOICE_CLONING_MODEL',
  decisions: 'BAZILION_DECISIONS_MODEL',
  moderation: 'BAZILION_MODERATION_MODEL',
}

/** The settings of memory search, which take a model by its kind alone. */
const MEMORY_SETTING: Partial<Record<ModelKind, string>> = {
  embeddings: 'BAZILION_MEMORY_EMBEDDINGS',
  reranking: 'BAZILION_MEMORY_RERANKER',
}

/**
 * The settings that take a model, in the order Setup lists them: none for a speech model that
 * speaks in no way Bazilion asks for, several for one that speaks in several.
 */
export function settingsFor(model: SortedModel): string[] {
  const memory = model.kind ? MEMORY_SETTING[model.kind] : undefined
  return [
    ...MEDIA_KINDS.filter((kind) => offeredFor(model, kind)).map((kind) => SETTING[kind]),
    ...(memory ? [memory] : []),
  ]
}

/**
 * The chat model a new connection starts with: `chat`, the name the stack gives its default chat
 * model, which follows that model when the stack changes it; else the first chat model, one the
 * listing says is for chat before one it says nothing of.
 */
export function firstChatModel(models: readonly SortedModel[]): string | undefined {
  // A model, not a selector: what a selector stands for is the owner's to choose.
  const chat = models.filter((model) => model.kind === 'chat' && !model.oneOf)
  if (chat.some((model) => model.id === 'chat' || model.aliases.includes('chat'))) return 'chat'
  return (chat.find((model) => !model.assumed) ?? chat[0])?.id
}

/** What a server's models go under beside chat: Setup's abilities, and memory search's two. */
export type ModelUse = MediaKind | 'embeddings' | 'reranking'

/**
 * The names a stack gives the model it means for each use, as multi-gufo writes them: a setting
 * that holds one goes on working when the stack gives the name to another model. Such a name
 * never says what a model is: it counts only where the listing gives it to a model that is for
 * that use, and chooses among several that are.
 */
const STACK_NAMES: Record<ModelUse, readonly string[]> = {
  images: ['image'],
  svg: ['svg'],
  video: ['video'],
  audio: ['music'],
  transcription: ['transcribe'],
  speech: ['speech'],
  'voice-design': ['speech-design'],
  'voice-cloning': ['speech-clone'],
  decisions: ['decide'],
  moderation: ['moderation', 'guard'],
  embeddings: ['embed'],
  reranking: ['rerank'],
}

/** Whether the listing says a model is for a use. Memory search takes a model by its kind alone. */
function isFor(model: SortedModel, use: ModelUse): boolean {
  return use === 'embeddings' || use === 'reranking' ? model.kind === use : offeredFor(model, use)
}

/**
 * The model a use starts with when its server is connected (BAZ-168), as a setting names it
 * (`name`) and as the server does (`model`): the name the stack gives its model for that use,
 * where the listing gives it to one; else the first model the listing has for it. Undefined
 * when the listing has none. `takes` says whether the use's setting takes a name: one it
 * refuses (a name with a blank in it) is no model to start with, since it could not be stored.
 */
export function firstModelFor(
  models: readonly SortedModel[],
  use: ModelUse,
  takes: (name: string) => boolean = () => true,
): { name: string; model: string } | undefined {
  const offered = models.filter((model) => isFor(model, use))
  for (const name of STACK_NAMES[use]) {
    const named = offered.find((model) => model.id === name || model.aliases.includes(name))
    if (named && takes(name)) return { name, model: named.id }
  }
  const first = offered.find((model) => takes(model.id))
  return first ? { name: first.id, model: first.id } : undefined
}

/**
 * The names a listing says are for chat, in its order: each chat model, then the other names
 * the server gives it, then the names that stand for several of them. A model that is a chat
 * model only because the listing says nothing of it (`assumed`) is none of them.
 */
export function chatNames(models: readonly SortedModel[]): string[] {
  const said = models.filter((model) => model.kind === 'chat' && !model.assumed)
  return [...new Set(said.flatMap((model) => [model.id, ...model.aliases]))]
}

/** The setting each use's model is chosen under. */
export function settingOf(use: ModelUse): string {
  return use === 'embeddings' || use === 'reranking'
    ? (MEMORY_SETTING[use] as string)
    : SETTING[use]
}

/** A llama-swap model as a media route: what a setting's value `llama-swap:<id>` chooses. */
export function swapRoute(modelId: string): MediaRouteDef & { provider: typeof LLAMA_SWAP } {
  return {
    id: `${LLAMA_SWAP}:${modelId}`,
    model: modelId,
    provider: LLAMA_SWAP,
    label: `${modelId} · llama-swap`,
    billing: 'Runs on your llama-swap server',
  }
}

/** The model a setting's value names, when it is one of llama-swap's; undefined otherwise. */
export function swapModelOf(value: string | undefined): string | undefined {
  const chosen = value?.trim() ?? ''
  if (!chosen.startsWith(`${LLAMA_SWAP}:`)) return undefined
  return chosen.slice(LLAMA_SWAP.length + 1) || undefined
}
