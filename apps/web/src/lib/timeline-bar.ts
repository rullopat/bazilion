// The timeline of a conversation is its scroll bar too: the band for what is in view is a handle
// that is dragged along the rail. Where things stand on the rail, as numbers alone.

/**
 * How short the handle may get, however long the conversation: 24 CSS pixels, the smallest
 * thing WCAG 2.2 asks a pointer to hit (2.5.8). It shapes the handle and decides nothing else.
 */
export const HANDLE_MIN = '1.5rem'

/** How far of its way down the conversation the view has gone, from 0 to 1. */
export function gone(scrollTop: number, total: number, view: number): number {
  const way = total - view
  if (way <= 0) return 0
  return Math.min(1, Math.max(0, scrollTop / way))
}

/**
 * How far down a conversation is scrolled when its handle stands `top` pixels down the rail. The
 * handle's way along the rail is the view's way along the conversation, so a handle that is
 * kept longer than the view's share still reaches both ends. A rail its handle fills has no way
 * to go, and says nothing (`null`): the conversation stays where it is.
 */
export function scrolledTo(at: {
  /** Where the handle's top is on the rail. */
  top: number
  /** How long the rail is, and the handle on it. */
  rail: number
  handle: number
  /** How long the conversation is, and how much of it the view shows. */
  total: number
  view: number
}): number | null {
  const way = at.rail - at.handle
  if (way <= 0) return null
  return Math.min(1, Math.max(0, at.top / way)) * Math.max(0, at.total - at.view)
}

/**
 * The mark a pointer at `at` on the rail is on: the nearest one, when the pointer is within its
 * `reach` (half of what a mark takes of the rail). Beside every mark it is on none.
 */
export function markAt(tops: readonly number[], at: number, reach: number): number | null {
  let best: number | null = null
  let nearest = Number.POSITIVE_INFINITY
  tops.forEach((top, index) => {
    const far = Math.abs(top - at)
    if (far < nearest) {
      best = index
      nearest = far
    }
  })
  return nearest <= reach ? best : null
}
