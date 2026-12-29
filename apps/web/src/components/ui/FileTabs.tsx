// The tabs above a card's files, one open at a time: an Agent template's and an Agent's own.

import type { RefObject } from 'react'
import { cn } from '../../lib/utils'

/**
 * One tab per file, named as the file is. A dot marks a file changed and not saved; a file the
 * card has not got yet is dimmed. Arrow keys, Home and End move between the tabs, as in any tab
 * list; Tab leaves it. `refs` holds each tab, for the card to put the focus back on one.
 */
export function FileTabs<Key extends string>({
  label,
  idPrefix,
  panelId,
  files,
  open,
  onOpen,
  changed,
  absent,
  refs,
}: {
  label: string
  /** Each tab's id is this and its key: the panel names the open one. */
  idPrefix: string
  panelId: string
  files: readonly { key: Key; name: string }[]
  open: Key
  onOpen: (key: Key) => void
  changed: (key: Key) => boolean
  absent?: (key: Key) => boolean
  refs: RefObject<Partial<Record<Key, HTMLButtonElement | null>>>
}) {
  function onTabKey(event: React.KeyboardEvent, index: number) {
    const last = files.length - 1
    const next =
      event.key === 'ArrowRight'
        ? index === last
          ? 0
          : index + 1
        : event.key === 'ArrowLeft'
          ? index === 0
            ? last
            : index - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null
    const target = next === null ? undefined : files[next]
    if (!target) return
    event.preventDefault()
    onOpen(target.key)
    refs.current[target.key]?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex max-w-full gap-1 overflow-x-auto rounded-full border border-border bg-muted/50 p-1"
    >
      {files.map((entry, index) => {
        const selected = entry.key === open
        return (
          <button
            key={entry.key}
            type="button"
            role="tab"
            id={`${idPrefix}-${entry.key}`}
            ref={(node) => {
              refs.current[entry.key] = node
            }}
            aria-selected={selected}
            aria-controls={panelId}
            tabIndex={selected ? 0 : -1}
            onClick={() => onOpen(entry.key)}
            onKeyDown={(event) => onTabKey(event, index)}
            className={cn(
              'unstyled inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1.5 font-mono text-xs font-semibold transition-colors sm:px-3',
              selected
                ? 'border-border bg-card text-foreground shadow-baziu-sm'
                : 'border-transparent hover:bg-card/70 hover:text-foreground',
              !selected &&
                (absent?.(entry.key) ? 'text-muted-foreground/70' : 'text-muted-foreground'),
            )}
          >
            {entry.name}
            {changed(entry.key) && (
              <span
                className="size-1.5 rounded-full bg-warning"
                role="img"
                aria-label="not saved"
              />
            )}
          </button>
        )
      })}
    </div>
  )
}
