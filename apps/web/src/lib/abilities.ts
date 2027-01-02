// What Agents can do, as Setup words it: one line per ability, the model that does it and the one
// behind it, who chose apart from the rest, and how the Agents are spread over chat models.

import type {
  Ability,
  AbilityChoice,
  AbilityEntry,
  AgentRef,
  ChatModelEntry,
  FilledModel,
  MediaAbility,
  MediaRouteEntry,
  ModelsResponse,
  SettingFill,
} from '@bazilion/api-types'
import { modelName, type Tone, windowLine } from './model-facts'

export type { MediaAbility }

/** A choice of no model. */
export const OFF = 'off'

interface MediaInfo {
  name: string
  /** The setting that names its model. */
  field: string
  /** The setting that names the model behind it. */
  fallbackField: string
  /** What happens while it is off. */
  offText: string
  /** What it does, at the top of its page. */
  description: string
}

export const MEDIA: Record<MediaAbility, MediaInfo> = {
  images: {
    name: 'Images',
    field: 'BAZILION_IMAGE_MODEL',
    fallbackField: 'BAZILION_IMAGE_FALLBACK_MODEL',
    offText: 'Agents have no image tool.',
    description: 'What Agents make and edit pictures with, up to four images a turn.',
  },
  video: {
    name: 'Video',
    field: 'BAZILION_VIDEO_MODEL',
    fallbackField: 'BAZILION_VIDEO_FALLBACK_MODEL',
    offText: 'Agents have no video tool.',
    description:
      'What Agents make short videos with, from a prompt or a picture. They run in the background.',
  },
  audio: {
    name: 'Music and sound',
    field: 'BAZILION_AUDIO_MODEL',
    fallbackField: 'BAZILION_AUDIO_FALLBACK_MODEL',
    offText: 'Agents have no music or sound tool.',
    description: 'What Agents make songs, jingles, background music and sound effects with.',
  },
  transcription: {
    name: 'Transcription',
    field: 'BAZILION_TRANSCRIPTION_MODEL',
    fallbackField: 'BAZILION_TRANSCRIPTION_FALLBACK_MODEL',
    offText: 'Voice notes are not transcribed and there is no dictation: Agents get the file.',
    description:
      'What turns speech into words: voice notes and audio you send (before the turn), dictation in the chat, and recordings an Agent transcribes.',
  },
  speech: {
    name: 'Speech',
    field: 'BAZILION_SPEECH_MODEL',
    fallbackField: 'BAZILION_SPEECH_FALLBACK_MODEL',
    offText: 'Agents do not speak; Read aloud is not offered.',
    description:
      'What Agents speak with: the speak tool, Read aloud in the chat, and voice replies when you send a voice note on Telegram.',
  },
  'voice-design': {
    name: 'Voice design',
    field: 'BAZILION_VOICE_DESIGN_MODEL',
    fallbackField: 'BAZILION_VOICE_DESIGN_FALLBACK_MODEL',
    offText: 'Agents speak only in voices that have a name.',
    description:
      'What Agents speak with in a voice they describe in words: who speaks, and how. The speak tool takes the description.',
  },
  'voice-cloning': {
    name: 'Voice cloning',
    field: 'BAZILION_VOICE_CLONING_MODEL',
    fallbackField: 'BAZILION_VOICE_CLONING_FALLBACK_MODEL',
    offText: 'Agents cannot speak in the voice of a recording.',
    description:
      'What Agents speak with in the voice of a recording you give them: a short WAV file of one person speaking. The speak tool takes the recording.',
  },
  svg: {
    name: 'Picture to SVG',
    field: 'BAZILION_SVG_MODEL',
    fallbackField: 'BAZILION_SVG_FALLBACK_MODEL',
    offText: 'Agents have no tool that draws a picture again as an SVG.',
    description:
      'What draws a picture again as an SVG: a logo, an icon or a diagram as shapes that scale and can be edited.',
  },
  decisions: {
    name: 'Decisions',
    field: 'BAZILION_DECISIONS_MODEL',
    fallbackField: 'BAZILION_DECISIONS_FALLBACK_MODEL',
    offText: 'Agents have no decision tool: they answer such questions themselves.',
    description:
      'A small, quick model Agents ask yes or no, a choice or a score, each answered with how sure it is: for sorting or checking many things alike.',
  },
  moderation: {
    name: 'Moderation',
    field: 'BAZILION_MODERATION_MODEL',
    fallbackField: 'BAZILION_MODERATION_FALLBACK_MODEL',
    offText: 'Agents have no safety model to ask.',
    description: 'A model Agents ask whether a text is safe, before they publish it or pass it on.',
  },
}

/** The media abilities in the order every page lists them. */
export const MEDIA_ORDER: readonly MediaAbility[] = [
  'images',
  'svg',
  'video',
  'audio',
  'transcription',
  'speech',
  'voice-design',
  'voice-cloning',
  'decisions',
  'moderation',
]

/**
 * The groups an Agent's or a template's own models are shown in, each under its title: what a
 * small model decides or checks is neither a picture, a sound nor speech.
 */
export const CHOICE_GROUPS: readonly { title: string; abilities: readonly MediaAbility[] }[] = [
  {
    title: 'Pictures, sound and speech',
    abilities: MEDIA_ORDER.filter((id) => id !== 'decisions' && id !== 'moderation'),
  },
  { title: 'Decisions and moderation', abilities: ['decisions', 'moderation'] },
]

/**
 * Whether an ability is listed: one that has a model to choose, or has one chosen. The abilities
 * only a model server of your own does (a voice described or cloned, a picture as SVG,
 * decisions, moderation) are listed once a connected server has a model for them.
 */
export function abilityListed(entry: AbilityEntry): boolean {
  return entry.routes.length > 0 || entry.selected !== OFF || entry.chosenBy.length > 0
}

/** An ability's name inside a sentence: "music and sound", "picture to SVG". */
export function abilityWords(ability: Ability): string {
  const name = ABILITY_NAMES[ability]
  return name.charAt(0).toLowerCase() + name.slice(1)
}

/** Every ability's name, for chips and filters. */
export const ABILITY_NAMES: Record<Ability, string> = {
  chat: 'Chat',
  ...Object.fromEntries(MEDIA_ORDER.map((id) => [id, MEDIA[id].name])),
} as Record<Ability, string>

export function isMediaAbility(value: unknown): value is MediaAbility {
  return typeof value === 'string' && (MEDIA_ORDER as readonly string[]).includes(value)
}

/**
 * A media model by its name, with its account where another of yours gives one of that name; a
 * value that names none as it is stored.
 */
export function mediaModelName(entry: AbilityEntry, value: string): string {
  if (value === OFF) return 'None'
  const route = entry.routes.find((each) => each.id === value)
  if (!route) return value
  const shared = entry.routes.some(
    (each) => each.ready && each.id !== route.id && each.model === route.model,
  )
  return shared ? `${route.model} (${route.providerName})` : route.model
}

/** What an ability is doing, for its row and the top of its page. */
export interface AbilityState {
  text: string
  status: { label: string; tone: Tone }
}

/** "GPT Image 2, then qwen-image; 2 chosen apart", or what keeps it off. */
export function mediaState(entry: AbilityEntry): AbilityState {
  const name = (value: string) => mediaModelName(entry, value)
  const selected = entry.routes.find((route) => route.id === entry.selected)
  const apart = entry.chosenBy.length
  const chosenApart = apart > 0 ? `; ${apart} chosen apart` : ''
  if (entry.selected === OFF) {
    const some = entry.chosenBy.filter((each) => each.model !== null && each.model !== OFF)
    if (some.length > 0) {
      return {
        text: `Only for ${andList(some.map((each) => each.name))}`,
        status: { label: 'On for some', tone: 'success' },
      }
    }
    return {
      text: entry.routes.some((route) => route.ready)
        ? `No model chosen${chosenApart}`
        : entry.routes.length > 0
          ? `Needs ${orList(accountsFor(entry))}`
          : `No connected account has a model for it${chosenApart}`,
      status: { label: 'Off', tone: 'neutral' },
    }
  }
  if (!selected?.ready) {
    return {
      text: selected
        ? `${selected.model} needs ${selected.needs}${chosenApart}`
        : `“${entry.selected}” is not one of its models${chosenApart}`,
      status: { label: 'Not working', tone: 'warning' },
    }
  }
  const then =
    entry.fallback !== OFF && entry.fallback !== entry.selected
      ? `, then ${name(entry.fallback)}`
      : ''
  return {
    text: `${selected.model}${then}${chosenApart}`,
    status: { label: 'On', tone: 'success' },
  }
}

/** The Chat row: the model most Agents run on, how many others, and the one behind them. */
export function chatState(models: ModelsResponse): AbilityState {
  const { chat, fallback } = models
  if (chat.length === 0) {
    return {
      text: 'Agents cannot answer until an account gives a model',
      status: { label: 'Needs an account', tone: 'warning' },
    }
  }
  const [first, ...others] = chatShares(chat)
  const behind = chat.find((model) => model.value === fallback.selected)
  const then = fallback.selected ? `, then ${behind ? modelName(behind) : fallback.selected}` : ''
  const text = first
    ? `${first.label}${others.length > 0 ? ` and ${others.length} more` : ''}${then}`
    : `${chat.length === 1 ? '1 model' : `${chat.length} models`} to choose from${then}`
  const runs = chat.filter((model) => model.usedBy.agents > 0)
  const down = (runs.length > 0 ? runs : chat).every(
    (model) => model.providerState === 'failing' || model.providerState === 'incomplete',
  )
  return {
    text,
    status: down ? { label: 'Not working', tone: 'warning' } : { label: 'On', tone: 'success' },
  }
}

/** What a model of an ability is used for: "Default", "Fallback", who chose it. */
export function routeUse(entry: AbilityEntry, id: string): string {
  const chosen = entry.chosenBy.filter((each) => each.model === id || each.fallback === id)
  const uses = [
    entry.selected === id ? 'Default' : null,
    entry.fallback === id && entry.selected !== id && entry.selected !== OFF ? 'Fallback' : null,
    chosen.length > 0 ? `Chosen for ${andList(chosen.map((each) => each.name))}` : null,
  ].filter(Boolean)
  return uses.length > 0 ? uses.join(' · ') : 'Not used yet'
}

/** What an Agent or a template follows where it chooses nothing. */
export interface Followed {
  /** Whose choice it is, as a menu says it: "Setup’s", "Template’s". */
  model: { from: string; value: string }
  fallback: { from: string; value: string }
}

/** What a template follows (Setup), or an Agent of it (the template, and Setup behind that). */
export function followed(
  setup: { model: string; fallback: string },
  template?: AbilityChoice,
): Followed {
  const part = (key: 'model' | 'fallback') =>
    template?.[key] != null
      ? { from: 'Template’s', value: template[key] }
      : { from: 'Setup’s', value: setup[key] }
  return { model: part('model'), fallback: part('fallback') }
}

/** What to know about the two models an Agent, a template or Setup ends up with; null for nothing. */
export function pairNote(model: string, fallback: string, whose: string): string | null {
  if (model === OFF) return `Off for ${whose}.`
  if (fallback === model) return 'The same model, so there is no fallback.'
  return null
}

/** Names joined as people say them: "A", "A and B", "A, B and C". */
export function andList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** Names joined as people say them: "A", "A or B", "A, B or C". */
export function orList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`
}

/** The accounts that could give a media ability: each provider of its routes, once. */
export function accountsFor(choice: { routes: readonly MediaRouteEntry[] }): string[] {
  return [...new Set(choice.routes.map((route) => route.providerName))]
}

/** One part of a line that spreads Agents over models. */
export interface Share {
  key: string
  /** The model's name, or None. */
  label: string
  /** Its account; absent for None. */
  account?: string
  /** What else to know: a template that takes it, Setup's choice, the Agents' own. */
  note?: string
  agents: AgentRef[]
}

/** The Chat line: the Agents by the model they run on, the most used first. */
export function chatShares(chat: readonly ChatModelEntry[]): Share[] {
  return chat
    .filter((model) => model.usedBy.agents > 0)
    .map((model) => ({
      key: model.value,
      label: modelName(model),
      account: model.providerName,
      ...(model.usedBy.templates.length > 0
        ? {
            note: model.usedBy.templates.map((template) => `${template} template`).join(', '),
          }
        : {}),
      agents: model.usedBy.agentList,
    }))
    .sort((a, b) => b.agents.length - a.agents.length)
}

/** "1 Agent", "4 Agents". */
export function agentCount(count: number): string {
  return count === 1 ? '1 Agent' : `${count} Agents`
}

/** The model each Agent runs on, by its id. */
export function modelOfAgents(chat: readonly ChatModelEntry[]): Map<string, ChatModelEntry> {
  const byAgent = new Map<string, ChatModelEntry>()
  for (const model of chat) for (const agent of model.usedBy.agentList) byAgent.set(agent.id, model)
  return byAgent
}

/** The Agents that take Setup's fallback. */
export function takingSetupFallback(fallback: ModelsResponse['fallback']): AgentRef[] {
  return fallback.spread.filter((share) => !share.own).flatMap((share) => share.agents)
}

/**
 * Why a model is a weak fallback for the Agents that take Setup's: it is on the same account as
 * their own model, so a usage limit or an outage stops both; or it reads text only while their
 * model reads pictures. Each with how many of those Agents it concerns.
 */
export function fallbackConcerns(
  candidate: ChatModelEntry,
  chat: readonly ChatModelEntry[],
  agents: readonly AgentRef[],
): { sameAccount: number; textOnly: number } {
  const models = modelOfAgents(chat)
  let sameAccount = 0
  let textOnly = 0
  for (const agent of agents) {
    const own = models.get(agent.id)
    if (!own || own.value === candidate.value) continue
    if (own.provider === candidate.provider) sameAccount += 1
    if (own.images === true && candidate.images !== true) textOnly += 1
  }
  return { sameAccount, textOnly }
}

/**
 * Why a model cannot answer as a fallback now: nothing says its context window (a local model not
 * loaded, without one set by hand), so the turn leaves it out. Undefined when it can.
 */
export function fallbackBlocked(
  model: Pick<ChatModelEntry, 'window'> | undefined,
): string | undefined {
  return model?.window && windowLine(model.window)?.missing
    ? 'Its context window is not known, so it cannot answer: set it on the page of its account.'
    : undefined
}

/** What a model reads, as the page says it. */
export function readsLine(model: Pick<ChatModelEntry, 'images'>): string {
  if (model.images === true) return 'Text and pictures'
  if (model.images === false) return 'Text'
  return 'Text; pictures not known'
}

/** Setup's models for the abilities but chat, of all it has. */
export function mediaOf(models: ModelsResponse): Pick<ModelsResponse, MediaAbility> {
  return Object.fromEntries(MEDIA_ORDER.map((ability) => [ability, models[ability]])) as Pick<
    ModelsResponse,
    MediaAbility
  >
}

// ─── What a model server of your own would fill (BAZ-168) ─────────────────

/** The line a fill is for, as Setup names it. */
export function fillName(fill: SettingFill): string {
  return fill.place === 'memory-search' ? 'Memory search' : MEDIA[fill.place].name
}

/** A model as its setting will name it, with the model that name stands for now. */
function filledAs(model: FilledModel): string {
  return model.now ? `${model.name}, now ${model.now}` : model.name
}

/** The models a line gets: one, or for memory search the one that embeds and the one that reranks. */
export function fillModels(fill: SettingFill): string {
  if (fill.place !== 'memory-search') return fill.models.map(filledAs).join(' · ')
  const embeds = fill.models.find((model) => model.setting === 'BAZILION_MEMORY_EMBEDDINGS')
  const reranks = fill.models.find((model) => model.setting === 'BAZILION_MEMORY_RERANKER')
  return [
    embeds ? `by meaning with ${filledAs(embeds)}` : '',
    reranks ? `reranked by ${filledAs(reranks)}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/** The settings the fills that are not left out store, together. */
export function fillSettings(
  fills: readonly SettingFill[],
  left: ReadonlySet<string>,
): Record<string, string> {
  return Object.assign(
    {},
    ...fills.filter((fill) => !left.has(fill.place)).map((fill) => fill.values),
  )
}
