// The model that does an ability and the one behind it, as two menus: for every Agent (Setup), for
// the Agents of a template, or for one Agent.

import type { AbilityEntry, MediaAbility } from '@bazilion/api-types'
import { useMemo } from 'react'
import { type Followed, MEDIA, mediaModelName, OFF, pairNote } from '../../lib/abilities'
import { SelectField, type SelectOption } from '../ui/form'

export interface MediaDraft {
  /** A model, `off`, or '' to follow. */
  model: string
  fallback: string
}

/** The two choices of an Agent or a template: '' where it follows. */
export function mediaDraft(
  choice: { model: string | null; fallback: string | null } | undefined,
): MediaDraft {
  return { model: choice?.model ?? '', fallback: choice?.fallback ?? '' }
}

/** What a form sends for them: null where it follows. */
export function mediaBody(draft: MediaDraft): { model: string | null; fallback: string | null } {
  return { model: draft.model || null, fallback: draft.fallback || null }
}

function menu(
  entry: AbilityEntry,
  value: string,
  follows: { from: string; value: string } | undefined,
  none: string,
): SelectOption<string>[] {
  const listed = entry.routes.filter((route) => route.ready || route.id === value)
  const known = value === '' || value === OFF || listed.some((route) => route.id === value)
  return [
    ...(follows
      ? [{ value: '', label: `${follows.from}: ${mediaModelName(entry, follows.value)}` }]
      : []),
    ...listed.map((route) => ({
      value: route.id,
      label: mediaModelName(entry, route.id),
      hint: route.ready ? route.providerName : `needs ${route.needs}`,
    })),
    // What is stored stays a choice, so that the menu always shows it.
    ...(known ? [] : [{ value, label: value, hint: 'not one of its models' }]),
    { value: OFF, label: 'None', hint: none },
  ]
}

export function MediaChoice({
  ability,
  entry,
  value,
  follows,
  whose,
  disabled,
  named = false,
  onChange,
}: {
  ability: MediaAbility
  entry: AbilityEntry
  value: MediaDraft
  /** What applies where nothing is chosen; absent for Setup's own choice. */
  follows?: Followed
  /** Who has none of it when the model is None: "every Agent", "this Agent". */
  whose: string
  disabled?: boolean
  /** Name the menus after the ability: several abilities are on the page. */
  named?: boolean
  onChange: (value: MediaDraft) => void
}) {
  const model = value.model || follows?.model.value || OFF
  const fallback = value.fallback || follows?.fallback.value || OFF
  const note = pairNote(model, fallback, whose)
  const models = useMemo(
    () => menu(entry, value.model, follows?.model, `off for ${whose}`),
    [entry, value.model, follows?.model, whose],
  )
  const fallbacks = useMemo(
    () => menu(entry, value.fallback, follows?.fallback, 'a refused request fails'),
    [entry, value.fallback, follows?.fallback],
  )
  const name = named ? `${MEDIA[ability].name}: ` : ''
  return (
    <div className="grid gap-1.5">
      <div className="grid items-start gap-x-3 gap-y-4 sm:grid-cols-2">
        <SelectField
          label={follows ? `${name}${named ? 'model' : 'Model'}` : 'Default model'}
          value={value.model}
          options={models}
          disabled={disabled}
          className="max-w-none"
          onChange={(next) => onChange({ ...value, model: next })}
        />
        <SelectField
          label={
            follows
              ? `${name}${named ? 'fallback' : 'Fallback'}`
              : 'Fallback, when the provider refuses'
          }
          value={value.fallback}
          options={fallbacks}
          disabled={disabled || model === OFF}
          className="max-w-none"
          onChange={(next) => onChange({ ...value, fallback: next })}
        />
      </div>
      {note && <p className="m-0 text-sm text-muted-foreground">{note}</p>}
    </div>
  )
}
