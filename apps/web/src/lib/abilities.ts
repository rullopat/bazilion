// What Agents can do, as Setup → Models words it (BAZ-127): one line per ability, how the Agents
// are spread over models where they can differ, and which account would turn on what is missing.

import type {
  Ability,
  AgentRef,
  ChatModelEntry,
  ImageRouteEntry,
  MediaRouteEntry,
  ModelsResponse,
  ProviderConfigEntry,
} from '@bazilion/api-types'
import { modelName, windowLine } from './model-facts'

/** A media ability: one model does it for every Agent. */
export type MediaAbility = Exclude<Ability, 'chat'>

/** What the Models page lets the owner choose, besides each Agent's own chat model. */
export type Choosable = MediaAbility | 'fallback' | 'review'

interface MediaInfo {
  name: string
  /** What it is for, in a few words. */
  purpose: string
  /** The setting that names its model. */
  field: string
  /** What happens while it is off. */
  offText: string
  /** What the setting should name, for a value that names none. */
  unknown: string
  /** What it does, at the top of its chooser. */
  description: string
}

export const MEDIA: Record<MediaAbility, MediaInfo> = {
  images: {
    name: 'Images',
    purpose: 'Make and edit pictures',
    field: 'BAZILION_IMAGE_MODEL',
    offText: 'Agents have no image tool.',
    unknown: 'an image route',
    description: 'What Agents draw with. One model for every Agent, up to four images a turn.',
  },
  video: {
    name: 'Video',
    purpose: 'Make short videos',
    field: 'BAZILION_VIDEO_MODEL',
    offText: 'Agents have no video tool.',
    unknown: 'a video route',
    description:
      'What Agents make short videos with, from a prompt or a picture. They run in the background.',
  },
  audio: {
    name: 'Music and sound',
    purpose: 'Songs and sound effects',
    field: 'BAZILION_AUDIO_MODEL',
    offText: 'Agents have no music or sound tool.',
    unknown: 'a music and sound route',
    description: 'What Agents make songs, jingles, background music and sound effects with.',
  },
  speech: {
    name: 'Speech',
    purpose: 'Read replies aloud',
    field: 'BAZILION_SPEECH_MODEL',
    offText: 'Agents do not speak; Read aloud is not offered.',
    unknown: 'a speech route',
    description:
      'What Agents speak with: the speak tool, Read aloud in the chat, and voice replies when you send a voice note on Telegram.',
  },
  transcription: {
    name: 'Transcription',
    purpose: 'Hear your voice notes',
    field: 'BAZILION_TRANSCRIPTION_MODEL',
    offText: 'Voice notes are not transcribed and there is no dictation: Agents get the file.',
    unknown: 'a transcription route',
    description:
      'What turns speech into words: voice notes and audio you send (before the turn), dictation in the chat, and recordings an Agent transcribes.',
  },
}

/** The media abilities in the order the page lists them. */
export const MEDIA_ORDER: readonly MediaAbility[] = [
  'images',
  'video',
  'audio',
  'speech',
  'transcription',
]

/** Every ability's name, for chips and filters. */
export const ABILITY_NAMES: Record<Ability, string> = {
  chat: 'Chat',
  ...Object.fromEntries(MEDIA_ORDER.map((id) => [id, MEDIA[id].name])),
} as Record<Ability, string>

export type RouteChoice = { selected: string; routes: (ImageRouteEntry | MediaRouteEntry)[] }

/** A media ability's choice, from the Models response. */
export function mediaChoice(models: ModelsResponse, ability: MediaAbility): RouteChoice {
  return models[ability]
}

/** Names joined as people say them: "A", "A or B", "A, B or C". */
export function orList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`
}

/** The accounts that could give a media ability: each provider of its routes, once. */
export function accountsFor(choice: RouteChoice): string[] {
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

/** The Fallback line: Setup's share first, then the ones Agents chose, as the daemon sorts them. */
export function fallbackShares(
  fallback: ModelsResponse['fallback'],
  chat: readonly ChatModelEntry[],
): Share[] {
  return fallback.spread.map((share) => {
    const model = share.model ? chat.find((entry) => entry.value === share.model) : undefined
    return {
      key: `${share.own ? 'own' : 'setup'}:${share.model ?? 'none'}`,
      label: share.model === null ? 'None' : model ? modelName(model) : share.model,
      ...(model ? { account: model.providerName } : {}),
      note: share.own ? 'their own' : 'Setup’s choice',
      agents: share.agents,
    }
  })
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
    ? 'Its context window is not known, so it cannot answer: set it on the Models page.'
    : undefined
}

/** What a model reads, as the page says it. */
export function readsLine(model: Pick<ChatModelEntry, 'images'>): string {
  if (model.images === true) return 'Text and pictures'
  if (model.images === false) return 'Text'
  return 'Text; pictures not known'
}

/** A missing media ability, and an account that would turn on several. */
export interface Suggestion {
  provider: ProviderConfigEntry
  /** The missing abilities it would turn on. */
  turnsOn: MediaAbility[]
}

/** The media abilities no ready route gives: nothing connected can do them. */
export function missingAbilities(models: ModelsResponse): MediaAbility[] {
  return MEDIA_ORDER.filter((ability) =>
    mediaChoice(models, ability).routes.every((route) => !route.ready),
  )
}

/**
 * The accounts not set up yet that turn on the most of what is missing, ties included: the
 * shortest way to the abilities Agents lack. Each says all that it would turn on.
 */
export function bestAccounts(
  providers: readonly ProviderConfigEntry[],
  missing: readonly MediaAbility[],
): Suggestion[] {
  const candidates = providers
    .filter((provider) => !provider.listed)
    .map((provider) => ({
      provider,
      turnsOn: missing.filter((ability) => provider.gives.includes(ability)),
    }))
    .filter((candidate) => candidate.turnsOn.length > 0)
  const most = Math.max(0, ...candidates.map((candidate) => candidate.turnsOn.length))
  return candidates.filter((candidate) => candidate.turnsOn.length === most)
}
