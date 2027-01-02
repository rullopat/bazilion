// What a model server of your own would fill (BAZ-168): the lines of Setup → What Agents can do
// that have no model yet and that the server has one for, each with a tick. Shown before a
// connection is saved, and for a connected server that lists more since. Nothing is stored
// until the form it is in is saved.

import type { SettingFill } from '@bazilion/api-types'
import { fillModels, fillName } from '../../lib/abilities'

/** One tick for each line the server would fill; `left` holds the ones not to fill. */
export function FillChecks({
  fills,
  left,
  disabled = false,
  onToggle,
}: {
  fills: readonly SettingFill[]
  left: ReadonlySet<string>
  disabled?: boolean
  /** Told the line's place. */
  onToggle: (place: string) => void
}) {
  return (
    <div className="rounded-md border border-border">
      {fills.map((fill) => (
        <label
          key={fill.place}
          className="m-0 grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-0.5 border-b border-border px-3 py-2.5 last:border-b-0 sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,2fr)]"
        >
          <input
            type="checkbox"
            checked={!left.has(fill.place)}
            disabled={disabled}
            onChange={() => onToggle(fill.place)}
            className="m-0 size-[18px]"
          />
          <span className="min-w-0 text-sm font-semibold text-foreground">{fillName(fill)}</span>
          <span className="col-start-2 min-w-0 break-words text-xs text-muted-foreground sm:col-start-auto">
            {fillModels(fill)}
          </span>
        </label>
      ))}
    </div>
  )
}
