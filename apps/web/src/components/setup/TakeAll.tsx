// What a connected model server lists that is not in use yet (BAZ-168): its chat models that are
// not in Chat, and the lines of What Agents can do it would fill. Everything is ticked; saving
// stores the ticked ones together, and nothing before that. What is ticked is added to what is
// there: the daemon reads the server's list and the settings again when it saves, and refuses
// what is no longer so, and then this reads the list again.

import type {
  CatalogModel,
  ProviderConfigEntry,
  SetProviderModelsRequest,
  SetProviderModelsResponse,
  SettingFill,
} from '@bazilion/api-types'
import { useCallback, useState } from 'react'
import { fillSettings } from '../../lib/abilities'
import { ApiError, api, errorMessage } from '../../lib/api'
import { Button } from '../Button'
import { Dialog } from '../Dialog'
import { ModelRow } from './provider-parts'
import { FillChecks } from './ServerFills'

const NONE: ReadonlySet<string> = new Set()

/** A set with `item` in it or out of it, whichever it was not. */
function toggled(current: ReadonlySet<string>, item: string): ReadonlySet<string> {
  const next = new Set(current)
  if (next.has(item)) next.delete(item)
  else next.add(item)
  return next
}

export function TakeAll({
  provider,
  chat,
  fills,
  reading,
  onClose,
  onStale,
  onSaved,
}: {
  provider: ProviderConfigEntry
  /** The names the server lists for chat that are not in Chat. */
  chat: readonly CatalogModel[]
  /** The lines it would fill. */
  fills: readonly SettingFill[]
  /** The list is being read again: what is shown may change, so nothing is added meanwhile. */
  reading: boolean
  onClose: () => void
  /** The daemon refused what was shown here as no longer so: read the list again. */
  onStale: () => void
  onSaved: () => Promise<void>
}) {
  const [skipped, setSkipped] = useState(NONE)
  const [left, setLeft] = useState(NONE)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ message: string; stale: boolean } | null>(null)
  const skip = useCallback((id: string) => setSkipped((current) => toggled(current, id)), [])
  const leave = useCallback((place: string) => setLeft((current) => toggled(current, place)), [])
  const names = chat.filter((model) => !skipped.has(model.id)).map((model) => model.id)
  const settings = fillSettings(fills, left)
  const count = names.length + fills.filter((fill) => !left.has(fill.place)).length

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const body: SetProviderModelsRequest = {
        // After the ones in Chat, whichever they are by now: the daemon replaces none of them.
        add: names,
        ...(Object.keys(settings).length > 0 ? { settings } : {}),
      }
      await api<SetProviderModelsResponse>(
        `/api/config/providers/${encodeURIComponent(provider.id)}/models`,
        { method: 'PUT', body },
      )
      await onSaved()
    } catch (cause) {
      // Refused as no longer so (a line got a model meanwhile, the server lists other names):
      // nothing was saved, and what is shown here is read again.
      const stale = cause instanceof ApiError && cause.status === 409
      setError({ message: errorMessage(cause), stale })
      setSaving(false)
      if (stale) onStale()
    }
  }

  return (
    <Dialog
      title={`Add what ${provider.displayName} lists`}
      description="What it lists and Bazilion does not use yet. Untick what you want to leave out."
      onClose={onClose}
      busy={saving}
      className="top-[4dvh] max-h-[92dvh] max-w-2xl translate-y-0 content-start"
    >
      {chat.length > 0 && (
        <fieldset className="m-0 min-w-0 border-0 p-0">
          <legend className="mb-2 p-0 text-sm font-semibold text-foreground">
            Models your Agents can use
          </legend>
          <div className="max-h-72 overflow-y-auto rounded-md border border-border">
            {chat.map((model) => (
              <ModelRow
                key={model.id}
                model={model}
                plain
                connect={provider.connect}
                checked={!skipped.has(model.id)}
                disabled={saving}
                onToggle={skip}
                className="px-3 last:border-b-0"
              />
            ))}
          </div>
        </fieldset>
      )}
      {fills.length > 0 && (
        <fieldset className="m-0 min-w-0 border-0 p-0">
          <legend className="mb-2 flex w-full flex-wrap items-baseline gap-x-2 p-0">
            <span className="text-sm font-semibold text-foreground">
              What else your Agents can do with it
            </span>
            <span className="text-xs text-muted-foreground">
              Each has no model yet, and gets the server’s.
            </span>
          </legend>
          <FillChecks fills={fills} left={left} disabled={saving} onToggle={leave} />
        </fieldset>
      )}
      {chat.length === 0 && fills.length === 0 && (
        <p role="status" className="m-0 text-sm text-muted-foreground">
          Everything {provider.displayName} lists is in use: nothing is left to add.
        </p>
      )}
      {error && (
        <p role="alert" className="m-0 rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">
          {error.message}
          {error.stale &&
            (reading ? ' Reading its list again…' : ' This is what its list says now.')}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-frost pt-4">
        <Button variant="ghost" disabled={saving} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={saving || reading || count === 0}
          onClick={() => void save()}
        >
          {saving ? 'Saving…' : count === 0 ? 'Add' : `Add ${count}`}
        </Button>
      </div>
    </Dialog>
  )
}
