// What Agents can do with a provider's account (BAZ-127): think and write, unless the account is
// for media only, and each media ability whose route table names the provider. Worked out from
// those tables alone, so a route added to one is an ability its provider gives.

import type { Ability } from '@bazilion/api-types'
import { IMAGE_ROUTES } from './image-generation-config.ts'
import { LLAMA_SWAP } from './llama-swap.ts'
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
import type { ProviderDef } from './providers.ts'
import { TRANSCRIPTION_ROUTES } from './transcription-config.ts'

const MEDIA: ReadonlyArray<[Ability, ReadonlyArray<{ provider: string }>]> = [
  ['images', IMAGE_ROUTES],
  ['svg', SVG_ROUTES],
  ['video', VIDEO_ROUTES],
  ['audio', AUDIO_ROUTES],
  ['speech', SPEECH_ROUTES],
  ['voice-design', VOICE_DESIGN_ROUTES],
  ['voice-cloning', VOICE_CLONING_ROUTES],
  ['transcription', TRANSCRIPTION_ROUTES],
  ['decisions', DECISION_ROUTES],
  ['moderation', MODERATION_ROUTES],
]

/**
 * The abilities a provider's account gives, in the order Setup lists them. llama-swap
 * gives each ability its server has a model for: all of them, as far as can be told before asking.
 */
export function providerAbilities(provider: Pick<ProviderDef, 'id' | 'media'>): Ability[] {
  return [
    ...(provider.media ? [] : (['chat'] as const)),
    ...MEDIA.filter(
      ([, routes]) =>
        provider.id === LLAMA_SWAP || routes.some((route) => route.provider === provider.id),
    ).map(([ability]) => ability),
  ]
}
