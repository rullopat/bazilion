// Which model does each of an Agent's abilities other than chat (images, video, music and sound,
// transcription, speech, and those of BAZ-167: a voice described or cloned, a picture as SVG,
// decisions, moderation), and which one steps in when the first cannot take a request. Each is
// chosen like Chat's: by the Agent, else by its template, else in Setup.

import {
  type AbilityChoice,
  type AbilityChoices,
  type AbilityChoicesPatch,
  MEDIA_ABILITIES,
  type MediaAbility,
} from '@bazilion/api-types'
import type { BazilionDb } from './db/client.ts'
import { DomainError } from './errors.ts'
import { IMAGE_ROUTES } from './image-generation-config.ts'
import { swapModelOf } from './llama-swap.ts'
import {
  AUDIO_ROUTES,
  DECISION_ROUTES,
  MODERATION_ROUTES,
  SPEECH_ROUTES,
  SVG_ROUTES,
  VIDEO_ROUTES,
  VOICE_CLONING_ROUTES,
  VOICE_DESIGN_ROUTES,
} from './media-routes.ts'
import * as abilityModelRepo from './repos/abilityModels.ts'
import * as agentRepo from './repos/agents.ts'
import { TRANSCRIPTION_ROUTES } from './transcription-config.ts'

type Env = Readonly<Record<string, string | undefined>>

/** A choice of no model, at any level. */
export const NO_MODEL = 'off'

/** The settings that hold Setup's choices. */
export const ABILITY_SETTINGS: Record<MediaAbility, { model: string; fallback: string }> = {
  images: { model: 'BAZILION_IMAGE_MODEL', fallback: 'BAZILION_IMAGE_FALLBACK_MODEL' },
  video: { model: 'BAZILION_VIDEO_MODEL', fallback: 'BAZILION_VIDEO_FALLBACK_MODEL' },
  audio: { model: 'BAZILION_AUDIO_MODEL', fallback: 'BAZILION_AUDIO_FALLBACK_MODEL' },
  transcription: {
    model: 'BAZILION_TRANSCRIPTION_MODEL',
    fallback: 'BAZILION_TRANSCRIPTION_FALLBACK_MODEL',
  },
  speech: { model: 'BAZILION_SPEECH_MODEL', fallback: 'BAZILION_SPEECH_FALLBACK_MODEL' },
  'voice-design': {
    model: 'BAZILION_VOICE_DESIGN_MODEL',
    fallback: 'BAZILION_VOICE_DESIGN_FALLBACK_MODEL',
  },
  'voice-cloning': {
    model: 'BAZILION_VOICE_CLONING_MODEL',
    fallback: 'BAZILION_VOICE_CLONING_FALLBACK_MODEL',
  },
  svg: { model: 'BAZILION_SVG_MODEL', fallback: 'BAZILION_SVG_FALLBACK_MODEL' },
  decisions: { model: 'BAZILION_DECISIONS_MODEL', fallback: 'BAZILION_DECISIONS_FALLBACK_MODEL' },
  moderation: {
    model: 'BAZILION_MODERATION_MODEL',
    fallback: 'BAZILION_MODERATION_FALLBACK_MODEL',
  },
}

const ROUTES: Record<MediaAbility, readonly { id: string }[]> = {
  images: IMAGE_ROUTES,
  video: VIDEO_ROUTES,
  audio: AUDIO_ROUTES,
  transcription: TRANSCRIPTION_ROUTES,
  speech: SPEECH_ROUTES,
  'voice-design': VOICE_DESIGN_ROUTES,
  'voice-cloning': VOICE_CLONING_ROUTES,
  svg: SVG_ROUTES,
  decisions: DECISION_ROUTES,
  moderation: MODERATION_ROUTES,
}

/** The two models an ability has now; `fallback` is `off` when it is the model itself. */
export interface AbilityModels {
  model: string
  fallback: string
}

/** Setup's two models for an ability. */
export function setupAbility(ability: MediaAbility, env: Env): AbilityModels {
  const names = ABILITY_SETTINGS[ability]
  return {
    model: env[names.model]?.trim() || NO_MODEL,
    fallback: env[names.fallback]?.trim() || NO_MODEL,
  }
}

/** The models in effect after `choices`, the nearest first (the Agent's, then its template's). */
export function abilityModels(
  ability: MediaAbility,
  env: Env,
  ...choices: readonly (AbilityChoices | undefined)[]
): AbilityModels {
  const setup = setupAbility(ability, env)
  const first = (part: keyof AbilityChoice) =>
    choices.map((each) => each?.[ability]?.[part]).find((value) => value != null)
  const model = first('model') ?? setup.model
  const fallback = first('fallback') ?? setup.fallback
  // The same model would only refuse again, and a fallback stands in for a model there is.
  return { model, fallback: model === NO_MODEL || fallback === model ? NO_MODEL : fallback }
}

/** An Agent's models for an ability; Setup's for no Agent, or one that is gone. */
export function agentAbility(
  db: BazilionDb,
  agentId: string | undefined,
  ability: MediaAbility,
  env: Env,
): AbilityModels {
  const agent = agentId === undefined ? null : agentRepo.get(db, agentId)
  if (!agent) return abilityModels(ability, env)
  return abilityModels(
    ability,
    env,
    abilityModelRepo.get(db, 'agent', agent.id),
    abilityModelRepo.get(db, 'template', agent.profileId),
  )
}

/** The voice a speech model speaks in unless told otherwise: Setup's belongs to Setup's model. */
export function voiceFor(model: string, env: Env): string | undefined {
  return model === setupAbility('speech', env).model
    ? env.BAZILION_SPEECH_VOICE?.trim() || undefined
    : undefined
}

/** Whether `value` names a model that does `ability`. */
export function isAbilityModel(ability: MediaAbility, value: string): boolean {
  return ROUTES[ability].some((route) => route.id === value) || swapModelOf(value) !== undefined
}

/** Choices from a request body, every one checked; a 400 says what is wrong. */
export function abilityChoices(raw: unknown): AbilityChoicesPatch {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new DomainError(400, 'abilityModels must be an object of abilities')
  const patch: AbilityChoicesPatch = {}
  for (const [name, given] of Object.entries(raw)) {
    const ability = MEDIA_ABILITIES.find((known) => known === name)
    if (!ability)
      throw new DomainError(400, `unknown ability: ${name} (${MEDIA_ABILITIES.join(', ')})`)
    if (!given || typeof given !== 'object' || Array.isArray(given))
      throw new DomainError(400, `abilityModels.${name} must be {"model", "fallback"}`)
    const choice: Partial<AbilityChoice> = {}
    for (const [part, value] of Object.entries(given)) {
      if (part !== 'model' && part !== 'fallback')
        throw new DomainError(400, `abilityModels.${name}.${part} is not known`)
      const text = typeof value === 'string' ? value.trim() : value
      if (text === null || text === '') choice[part] = null
      else if (typeof text === 'string' && (text === NO_MODEL || isAbilityModel(ability, text)))
        choice[part] = text
      else
        throw new DomainError(
          400,
          `${String(value)} is not a model for ${name}: one of ${[...ROUTES[ability].map(({ id }) => id), 'llama-swap:<model>'].join(', ')}, or "${NO_MODEL}" for none`,
        )
    }
    patch[ability] = choice
  }
  return patch
}
