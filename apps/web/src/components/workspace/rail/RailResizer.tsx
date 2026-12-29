// The handle on the right edge of the list on the left (BAZ-098): drag it, or move it with the
// arrow keys, to make the list wider or narrower; a double-click puts the usual width back. The
// width is kept per browser in a cookie, so the next page renders at it.

import { useRef, useState } from 'react'
import { clampRailWidth, RAIL_WIDTH, writeRailWidthCookie } from '../../../lib/workspace'

/** One arrow key's step, in rem. */
const STEP = 1

/** The element whose `--rail-width` lays out the list; the page marks it. */
export const RAIL_GRID = 'data-rail-grid'

/** The width the list on the left is laid out at, as the page's grid takes it. */
export const railWidthStyle = (rem: number) => `min(${rem}rem, 33vw)`

/**
 * While the handle moves, only the list's width on the grid changes and the page keeps its
 * state: the page is drawn again once, when the drag or the key ends, and not at every move.
 */
export function RailResizer({ width, onWidth }: { width: number; onWidth: (rem: number) => void }) {
  const start = useRef<{ x: number; width: number; rem: number } | null>(null)
  const [moving, setMoving] = useState<number | null>(null)
  const shown = moving ?? width

  function show(element: HTMLElement, rem: number): number {
    const next = clampRailWidth(rem)
    element
      .closest<HTMLElement>(`[${RAIL_GRID}]`)
      ?.style.setProperty('--rail-width', railWidthStyle(next))
    setMoving(next)
    return next
  }

  function set(rem: number) {
    const next = clampRailWidth(rem)
    setMoving(null)
    onWidth(next)
    writeRailWidthCookie(next)
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot take the focus or be dragged.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of the list of Teams"
      aria-valuemin={RAIL_WIDTH.least}
      aria-valuemax={RAIL_WIDTH.most}
      aria-valuenow={shown}
      aria-valuetext={`${shown} rem`}
      tabIndex={0}
      title="Drag to resize; double-click for the usual width"
      className="group/resize absolute inset-y-0 -right-1.5 z-10 hidden w-3 cursor-col-resize touch-none justify-center outline-none lg:flex"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
        start.current = { x: event.clientX, width, rem }
      }}
      onPointerMove={(event) => {
        const from = start.current
        if (!from) return
        show(event.currentTarget, from.width + (event.clientX - from.x) / from.rem)
      }}
      onPointerUp={(event) => {
        if (!start.current) return
        start.current = null
        event.currentTarget.releasePointerCapture(event.pointerId)
        set(shown)
      }}
      onPointerCancel={() => {
        start.current = null
        if (moving !== null) set(moving)
      }}
      onDoubleClick={() => set(RAIL_WIDTH.usual)}
      onKeyDown={(event) => {
        const by = event.key === 'ArrowLeft' ? -STEP : event.key === 'ArrowRight' ? STEP : undefined
        if (by !== undefined) {
          event.preventDefault()
          show(event.currentTarget, shown + by)
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault()
          show(event.currentTarget, event.key === 'Home' ? RAIL_WIDTH.least : RAIL_WIDTH.most)
        }
      }}
      // A held key moves the list as it repeats; the page takes the width once it is let go.
      onKeyUp={() => {
        if (moving !== null) set(moving)
      }}
      onBlur={() => {
        if (moving !== null && !start.current) set(moving)
      }}
    >
      {/* On the line between the two panels: its own line and the grip at its middle show under the
          pointer and at the keyboard's focus. */}
      <span
        aria-hidden="true"
        className="my-3 w-0.5 rounded-full bg-transparent transition-colors group-hover/resize:bg-ring group-focus-visible/resize:bg-ring"
      />
      <span
        aria-hidden="true"
        className="absolute top-1/2 h-8 w-1.5 -translate-y-1/2 rounded-full border border-ring bg-card opacity-0 transition-opacity group-hover/resize:opacity-100 group-focus-visible/resize:opacity-100"
      />
    </div>
  )
}
