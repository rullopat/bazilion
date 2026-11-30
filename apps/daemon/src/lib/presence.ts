// Whether the owner is looking at Bazilion right now. A page that has the focus says so, again
// and again while it has it, and says when it loses it; a page that goes silent (a closed lid, a
// phone in a pocket) stops counting after a while. Notifications to the owner's devices are held
// back while someone is looking (lib/push/notifier.ts): what a page shows needs no notification.
// Kept in memory: after a restart nobody is looking until a page says so.

import { PRESENCE_REPEAT_MS } from '@bazilion/api-types'

/** A page is believed for this long after it last said it has the focus: two missed repeats. */
const HOLD_MS = PRESENCE_REPEAT_MS * 2.5

interface Presence {
  /** Each browser session whose page is believed to have the focus, and until when. */
  looking: Map<string, number>
  /**
   * When a page was last known to have the focus: it said so, or said it lost it just then.
   * What happened before that was on a screen in front of the owner; what happened after it,
   * while a page is merely still believed, may not have been.
   */
  seenAt: number
  listeners: Set<(now: number) => void>
  timer: NodeJS.Timeout | undefined
}

const KEY = Symbol.for('bazilion.presence')

function presence(): Presence {
  const holder = globalThis as unknown as Record<symbol, Presence | undefined>
  holder[KEY] ??= { looking: new Map(), seenAt: 0, listeners: new Set(), timer: undefined }
  return holder[KEY]
}

function changed(now: number): void {
  for (const listener of presence().listeners) {
    // What a listener does with it must not keep a page's word from being taken.
    try {
      listener(now)
    } catch (error) {
      console.warn('presence:', error instanceof Error ? error.message : error)
    }
  }
}

/** Tell the listeners when the last page stops being believed, should none speak before. */
function arm(): void {
  const state = presence()
  clearTimeout(state.timer)
  state.timer = undefined
  if (state.looking.size === 0) return
  const until = Math.max(...state.looking.values())
  state.timer = setTimeout(
    () => {
      state.timer = undefined
      changed(Date.now())
    },
    // By the clock, whatever time the page's word was taken at.
    Math.max(0, until - Date.now()) + 1,
  )
  state.timer.unref()
}

/** What a browser session's page says: it has the focus, or no longer. */
export function notePresence(sessionId: string, focused: boolean, now = Date.now()): void {
  const state = presence()
  if (focused) {
    state.looking.set(sessionId, now + HOLD_MS)
    state.seenAt = now
  } else if (state.looking.delete(sessionId)) {
    // It had the focus until now, and says so by saying it lost it.
    state.seenAt = now
  }
  arm()
  changed(now)
}

export function someoneLooking(now = Date.now()): boolean {
  const state = presence()
  for (const [sessionId, until] of state.looking) {
    if (until > now) return true
    state.looking.delete(sessionId)
  }
  return false
}

/** When a page was last known to have the focus; 0 when none ever said so. */
export function lastSeenLooking(): number {
  return presence().seenAt
}

/** Hear when a page speaks, and when the last one stops being believed. */
export function onPresenceChange(listener: (now: number) => void): () => void {
  presence().listeners.add(listener)
  return () => presence().listeners.delete(listener)
}

/** For tests: nobody is looking, and nobody ever was. */
export function resetPresence(): void {
  const state = presence()
  clearTimeout(state.timer)
  state.timer = undefined
  state.looking.clear()
  state.seenAt = 0
}
