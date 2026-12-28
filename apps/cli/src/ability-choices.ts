// The models an Agent or an Agent template chose for its abilities other than chat, as flags and
// as lines: `--ability images=openai:gpt-image-2 --ability-fallback images=off`.

import {
  type AbilityChoice,
  type AbilityChoices,
  type AbilityChoicesPatch,
  MEDIA_ABILITIES,
} from '@bazilion/api-types'
import { UsageError } from './errors.ts'
import { collectFlagValues } from './repeatable-args.ts'

const abilities = MEDIA_ABILITIES.join(', ')

export const ABILITY_ARGS = {
  ability: {
    type: 'string',
    description: `The model of an ability, as ABILITY=provider:model, ABILITY=off for none, or ABILITY= to follow again (${abilities}; repeatable)`,
  },
  'ability-fallback': {
    type: 'string',
    description:
      'The model that steps in when the first cannot take the request, given the same way (repeatable)',
  },
} as const

/** The choices the flags give; undefined without any. */
export function abilityFlags(rawArgs: readonly string[]): AbilityChoicesPatch | undefined {
  const patch: AbilityChoicesPatch = {}
  for (const [flag, part] of [
    ['ability', 'model'],
    ['ability-fallback', 'fallback'],
  ] as const) {
    for (const given of collectFlagValues(rawArgs, flag)) {
      const at = given.indexOf('=')
      const ability = MEDIA_ABILITIES.find((name) => name === given.slice(0, Math.max(at, 0)))
      if (!ability)
        throw new UsageError(
          `--${flag} takes ABILITY=provider:model, with one of ${abilities}: got ${given}`,
        )
      patch[ability] = { ...patch[ability], [part]: given.slice(at + 1).trim() || null }
    }
  }
  return Object.keys(patch).length > 0 ? patch : undefined
}

/**
 * A line for each ability, saying who chose: `given` are its own choices, `above` those it follows
 * (an Agent its template's), and what neither chose is Setup's.
 */
export function abilityLines(
  given: AbilityChoices,
  above?: { choices: AbilityChoices; whose: string },
): string[] {
  return MEDIA_ABILITIES.map((ability) => {
    const said = (part: keyof AbilityChoice) => {
      const own = given[ability]?.[part]
      const followed = above?.choices[ability]?.[part]
      const value = own ?? followed
      if (!value) return "Setup's"
      return `${value === 'off' ? 'none' : value}${own ? '' : ` (${above?.whose})`}`
    }
    return `${ability}: ${said('model')}, fallback: ${said('fallback')}`
  })
}
