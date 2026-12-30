// multi-gufo (BAZ-148): many local models behind one llama-swap address. Its `GET /v1/models` says
// what each model reads and makes (`architecture`, `capabilities`) and, under
// `meta.llamaswap.multi_gufo`, its kind and routes, loaded or not. Each model goes to the setting
// for what it makes, never by its name: every stack names its own models, and serves any subset.

import {
  type CatalogModel,
  MODEL_REASONING_LEVELS,
  type ModelReasoningLevel,
} from '@bazilion/api-types'
import type { MediaRouteDef } from './media-routes.ts'
import { findProvider, providerApiKey, providerEndpoint } from './providers.ts'

export const MULTI_GUFO = 'multi-gufo'

type Env = Readonly<Record<string, string | undefined>>

/** Where the server is and how to call it, from the provider's settings. */
export interface GufoServer {
  /** The OpenAI-compatible base, ending in /v1 as the setting has it. */
  url: string
  /** The host's root, which the listing's routes are paths under. */
  root: string
  headers: Record<string, string>
}

export function gufoServer(env: Env): GufoServer {
  const url = (
    providerEndpoint(MULTI_GUFO, env) ??
    findProvider(MULTI_GUFO)?.endpoint?.fallback ??
    ''
  ).replace(/\/+$/, '')
  const key = providerApiKey(MULTI_GUFO, env)
  return {
    url,
    root: url.replace(/\/v1$/, ''),
    headers: key ? { authorization: `Bearer ${key}` } : {},
  }
}

/** What a listed model is for: chat, a media setting, memory search, or reranking. */
export type ModelKind =
  'chat' | 'images' | 'video' | 'audio' | 'speech' | 'transcription' | 'embeddings' | 'reranking'

/** The settings media models go under, as Setup names its abilities. */
export type MediaKind = Extract<
  ModelKind,
  'images' | 'video' | 'audio' | 'speech' | 'transcription'
>

export const MEDIA_KINDS: readonly MediaKind[] = [
  'images',
  'video',
  'audio',
  'speech',
  'transcription',
]

export interface SortedModel {
  id: string
  /** What the listing says it is for; absent when it is none of Bazilion's kinds. */
  kind?: ModelKind
  aliases: string[]
  /** Its main route, a path under the server's host, as the listing names it. */
  route?: string
  /** Its other routes. */
  also: string[]
  /** A speech model's voices that are voices: what `voice` names without anything more. */
  voices: string[]
  /** A chat model's context window, as the listing states it (loaded or not, from 0.4.1). */
  window?: number
  /** Whether a chat model reads pictures; absent when the listing does not say what it reads. */
  images?: boolean
  /** A chat model's reasoning; absent when the listing does not say. */
  reasoning?: ListedReasoning
}

/**
 * Gufo's speech "voices" that are a way to make a voice: one described in `instructions`, one
 * cloned from a recording. Speech offers named voices only; these come later (issue #256).
 */
const MADE_VOICES = new Set(['voice-design', 'voice-clone'])

/** Whether a speech voice is one by name, which `voice` chooses without anything more. */
export function isNamedVoice(voice: string): boolean {
  return !MADE_VOICES.has(voice)
}

interface ListedEntry {
  id?: unknown
  architecture?: { input_modalities?: unknown; output_modalities?: unknown }
  capabilities?: Record<string, unknown>
  context_window?: unknown
  reasoning?: unknown
  meta?: {
    n_ctx?: unknown
    llamaswap?: {
      aliases?: unknown
      multi_gufo?: { modality?: unknown; route?: unknown; also?: unknown; voices?: unknown }
    }
  }
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/** What a listed model is for, from what the listing says it reads and makes. */
export function modelKind(entry: ListedEntry): ModelKind | undefined {
  const reads = strings(entry.architecture?.input_modalities)
  const makes = strings(entry.architecture?.output_modalities)
  const flags = entry.capabilities ?? {}
  const modality = entry.meta?.llamaswap?.multi_gufo?.modality
  if (flags.embeddings === true) return 'embeddings'
  if (flags.reranker === true) return 'reranking'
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
  // A listing that says nothing of a model (one from before multi-gufo described them) lists
  // chat models, as any local server's does.
  return entry.architecture || entry.capabilities ? undefined : 'chat'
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
    reasoning: reasons(said),
    reasoningLevels: said.levels,
    ...(said.standard ? { reasoningDefault: said.standard } : {}),
  }
}

/** Whether a model reasons at all. */
export function reasons(said: ListedReasoning): boolean {
  return said.levels.some((level) => level !== 'off')
}

/** Every model of a listing's body (`{ data: [...] }`), with what it is for and its routes. */
export function sortListing(body: unknown): SortedModel[] {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return []
  return data.flatMap((raw: ListedEntry) => {
    if (typeof raw?.id !== 'string' || !raw.id) return []
    const gufo = raw.meta?.llamaswap?.multi_gufo
    const kind = modelKind(raw)
    const reasoning = kind === 'chat' ? listedReasoning(raw) : undefined
    const window = kind === 'chat' ? (tokens(raw.context_window) ?? tokens(raw.meta?.n_ctx)) : null
    return [
      {
        id: raw.id,
        ...(kind ? { kind } : {}),
        aliases: strings(raw.meta?.llamaswap?.aliases),
        ...(typeof gufo?.route === 'string' && gufo.route ? { route: gufo.route } : {}),
        also: strings(gufo?.also),
        voices: strings(gufo?.voices).filter(isNamedVoice),
        ...(window ? { window } : {}),
        ...(kind === 'chat' && Array.isArray(raw.architecture?.input_modalities)
          ? { images: strings(raw.architecture.input_modalities).includes('image') }
          : {}),
        ...(reasoning ? { reasoning } : {}),
      },
    ]
  })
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

/** Whether a listing is multi-gufo's: it says, for some model, multi-gufo's kind and route. */
export function isGufoListing(body: unknown): boolean {
  const data = (body as { data?: unknown } | null)?.data
  return (
    Array.isArray(data) &&
    data.some((raw: ListedEntry) => Boolean(raw?.meta?.llamaswap?.multi_gufo))
  )
}

/** Whether a model goes under a media setting: a speech model needs a voice to be named. */
/** The model a name means, by its id or one of its aliases (llama-swap takes either). */
export function findListed(models: readonly SortedModel[], name: string): SortedModel | undefined {
  return models.find((model) => model.id === name || model.aliases.includes(name))
}

export function offeredFor(model: SortedModel, kind: MediaKind): boolean {
  return model.kind === kind && (kind !== 'speech' || model.voices.length > 0)
}

/** The setting each kind of model is chosen under, as `multi-gufo:<id>`. */
const SETTING: Partial<Record<ModelKind, string>> = {
  images: 'BAZILION_IMAGE_MODEL',
  video: 'BAZILION_VIDEO_MODEL',
  audio: 'BAZILION_AUDIO_MODEL',
  speech: 'BAZILION_SPEECH_MODEL',
  transcription: 'BAZILION_TRANSCRIPTION_MODEL',
  embeddings: 'BAZILION_MEMORY_EMBEDDINGS',
  reranking: 'BAZILION_MEMORY_RERANKER',
}

/** The setting that takes a model: none for a speech model without a named voice. */
export function settingFor(model: SortedModel): string | undefined {
  if (!model.kind || (model.kind === 'speech' && !offeredFor(model, 'speech'))) return undefined
  return SETTING[model.kind]
}

/**
 * The chat model a new connection starts with: `chat`, the name the stack gives its default chat
 * model, which follows that model when the stack changes it; else the first chat model.
 */
export function firstChatModel(models: readonly SortedModel[]): string | undefined {
  const chat = models.filter((model) => model.kind === 'chat')
  return chat.some((model) => model.id === 'chat' || model.aliases.includes('chat'))
    ? 'chat'
    : chat[0]?.id
}

/** A multi-gufo model as a media route: what a setting's value `multi-gufo:<id>` chooses. */
export function gufoRoute(modelId: string): MediaRouteDef & { provider: typeof MULTI_GUFO } {
  return {
    id: `${MULTI_GUFO}:${modelId}`,
    model: modelId,
    provider: MULTI_GUFO,
    label: `${modelId} · multi-gufo`,
    billing: 'Runs on your multi-gufo server',
  }
}

/** The model a setting's value names, when it is one of multi-gufo's; undefined otherwise. */
export function gufoModelOf(value: string | undefined): string | undefined {
  const chosen = value?.trim() ?? ''
  if (!chosen.startsWith(`${MULTI_GUFO}:`)) return undefined
  return chosen.slice(MULTI_GUFO.length + 1) || undefined
}
