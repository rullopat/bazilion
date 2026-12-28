// The models of one Agent or template for each ability but chat: a line each with what is in
// effect, which opens its two menus.

import type {
  AbilityChoices,
  AbilityChoicesPatch,
  MediaAbility,
  ModelsResponse,
} from '@bazilion/api-types'
import { ChevronDown } from 'lucide-react'
import { useId, useState } from 'react'
import { followed, MEDIA, MEDIA_ORDER, mediaModelName, OFF } from '../../lib/abilities'
import { cn } from '../../lib/utils'
import { MediaChoice, type MediaDraft, mediaBody, mediaDraft } from './MediaChoice'

/** What the abilities offer: Setup's models, without the chat ones. */
export type Abilities = Pick<ModelsResponse, MediaAbility>

export type AbilityDrafts = Record<MediaAbility, MediaDraft>

export function abilityDrafts(choices: AbilityChoices): AbilityDrafts {
  return Object.fromEntries(
    MEDIA_ORDER.map((ability) => [ability, mediaDraft(choices[ability])]),
  ) as AbilityDrafts
}

const sameDraft = (a: MediaDraft, b: MediaDraft) => a.model === b.model && a.fallback === b.fallback

/** The abilities changed since `stored`, as a request names them; undefined when none was. */
export function abilityChanges(
  stored: AbilityDrafts,
  next: AbilityDrafts,
): AbilityChoicesPatch | undefined {
  const changed = MEDIA_ORDER.filter((ability) => !sameDraft(stored[ability], next[ability]))
  return changed.length > 0
    ? Object.fromEntries(changed.map((ability) => [ability, mediaBody(next[ability])]))
    : undefined
}

export function AbilityRows({
  abilities,
  value,
  template,
  whose,
  disabled = false,
  onChange,
}: {
  abilities: Abilities
  value: AbilityDrafts
  /** What an Agent's template chose, which the Agent follows; absent for a template itself. */
  template?: AbilityChoices
  /** Who is meant when the model is None: "this Agent", "its Agents". */
  whose: string
  disabled?: boolean
  onChange: (ability: MediaAbility, value: MediaDraft) => void
}) {
  const [open, setOpen] = useState<MediaAbility | null>(null)
  const id = useId()
  return (
    <ul className="m-0 list-none overflow-hidden rounded-xl border border-border bg-card p-0">
      {MEDIA_ORDER.map((ability) => {
        const entry = abilities[ability]
        const draft = value[ability]
        const follows = followed(
          { model: entry.selected, fallback: entry.fallback },
          template?.[ability],
        )
        const model = draft.model || follows.model.value
        const fallback = draft.fallback || follows.fallback.value
        const shown = open === ability
        const own = draft.model !== '' || draft.fallback !== ''
        return (
          <li key={ability} className="border-t border-border first:border-t-0">
            <button
              type="button"
              aria-expanded={shown}
              aria-controls={`${id}-${ability}`}
              onClick={() => setOpen(shown ? null : ability)}
              className="flex min-h-11 w-full items-center gap-2.5 px-3 py-2 text-left text-foreground hover:bg-accent/50"
            >
              <span className="shrink-0 text-sm font-semibold">{MEDIA[ability].name}</span>
              <span
                className={cn(
                  'min-w-0 flex-1 truncate text-right text-xs',
                  own ? 'font-semibold text-foreground' : 'text-muted-foreground',
                )}
              >
                {model === OFF ? 'None' : mediaModelName(entry, model)}
                {model !== OFF && fallback !== OFF && fallback !== model
                  ? `, then ${mediaModelName(entry, fallback)}`
                  : ''}
              </span>
              <ChevronDown
                className={cn(
                  'size-3.5 shrink-0 text-muted-foreground transition-transform',
                  shown && 'rotate-180',
                )}
                aria-hidden="true"
              />
            </button>
            {shown && (
              <div id={`${id}-${ability}`} className="border-t border-border px-3 py-3">
                <MediaChoice
                  ability={ability}
                  entry={entry}
                  value={draft}
                  follows={follows}
                  whose={whose}
                  disabled={disabled}
                  named
                  onChange={(next) => onChange(ability, next)}
                />
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
