// Where the reader was in a conversation, so going to another Agent and back opens it there. The
// place is the first message in view and how far its top was from the top of the view: unlike a
// pixel offset, it holds when messages above it render to another height. Kept for this page
// only: a reload opens every conversation at its end, as before.
//
// A compacted conversation opens with its latest part (`[data-tail]`, which says where it starts
// in the conversation), and each earlier part is a line (`[data-earlier]`, likewise) that shows
// its messages when asked. A place is one of those lines or a message of the latest part: an
// earlier part's messages are not there when the reader is back. A place in a latest part that
// started elsewhere (older messages were summarized since) is not kept: its message is no longer
// where it was counted.

import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'

/** A reader at the end follows new output; otherwise they are at a line or a message. */
export type TranscriptPlace =
  | { atEnd: true }
  /** At the line of the earlier part that starts at message `earlier` of the conversation. */
  | { atEnd: false; earlier: number; offset: number }
  /** At message `index` of the latest part, which starts at message `start` of the conversation. */
  | { atEnd: false; start: number; index: number; offset: number }

/** A message of the part a conversation opens with: those that come in below are among them. */
export const TAIL_MESSAGE = '[data-tail] [data-message]'
const TAIL = '[data-tail]'
const EARLIER = '[data-earlier]'
const PLACE = `${EARLIER}, ${TAIL_MESSAGE}`

/** Where in the conversation a part says it starts. */
const startOf = (part: HTMLElement | null | undefined, name: 'tail' | 'earlier') =>
  Number(part?.dataset[name]) || 0

/** Closer than this to the end counts as at the end. */
export const AT_END_PX = 40
/** Enough for every conversation one sitting opens; the oldest place is dropped past it. */
const KEEP = 200

const places = new Map<string, TranscriptPlace>()

export function placeKey(agentId: string, conversationId: string | null): string {
  return `${agentId}:${conversationId ?? ''}`
}

/**
 * A browser places a view to a part of a pixel and tells sizes in whole ones: less than this is
 * neither a move nor a distance.
 */
const ROUNDING_PX = 1

/** How far the end of `log` is below its view. */
const below = (log: HTMLElement) => log.scrollHeight - log.scrollTop - log.clientHeight

export function isAtEnd(log: HTMLElement): boolean {
  return below(log) < AT_END_PX
}

/** Whether the transcript is above where it was, `lastTop`. */
export function wentUp(log: HTMLElement, lastTop: number): boolean {
  return log.scrollTop < lastTop - ROUNDING_PX
}

/**
 * Whether the reader follows the end, now that the transcript has moved from `lastTop`.
 * - In reach of the end (`isAtEnd`) they do, however they came there.
 * - Out of its reach after going up, they have left it.
 * - Out of its reach otherwise, they keep what they had: on their way after pressing the way
 *   down, or put at an end below which more has already been laid out.
 */
export function followsAfterMove(log: HTMLElement, lastTop: number, following: boolean): boolean {
  if (isAtEnd(log)) return true
  return wentUp(log, lastTop) ? false : following
}

/**
 * Where the transcript is taken to be after a move from `lastTop`, for the next move to be
 * compared with. Never past the end: a view pulled past it and let go comes back without the
 * reader going up. A step up too small to count is kept, for the next one to add to.
 */
export function topAfterMove(log: HTMLElement, lastTop: number): number {
  const top = Math.min(log.scrollTop, log.scrollHeight - log.clientHeight)
  return top < lastTop && top >= lastTop - ROUNDING_PX ? lastTop : top
}

/**
 * What a reader opens and closes inside a conversation: an Agent's steps, one step, a summary.
 * All of them change its size at once; one that did not (a menu) would have the next thing that
 * comes in taken for the reader's own.
 */
const OPENS = '[aria-expanded], summary'

/**
 * What keeps `log` at its end while `following` says the reader is there, and `following` right
 * as the transcript moves.
 * - The end is gone to whenever asked (`follow`: when the pane is drawn, and when the
 *   conversation or its view changes its size). Much of what makes a conversation taller comes
 *   after the pane was drawn (a reply's words, which are parsed when the page has time; a
 *   picture that loads) and would stay below the end.
 * - Nothing takes a reader back down while they go up. In reach of the end they are still at
 *   it, and while a reply is written they would never get out of its reach.
 * - What the reader opens or closes themselves is not followed: they read there, and have left
 *   the end when it is no longer in reach.
 * - What the reader says goes before all of it (`join`): what they send is at the end, and they
 *   with it, also when they opened something a moment before.
 */
function follower(log: RefObject<HTMLElement | null>, following: RefObject<boolean>) {
  let lastTop = 0
  /** The reader has just opened or closed something: the change of size that comes is theirs. */
  let theirs = false
  let theirsFrame = 0
  /** The reader is going up: from a move up until a frame has passed without one. */
  let goingUp = false
  let upFrame = 0

  /**
   * While the end is followed there is no place for the browser to keep, and its keeping of one
   * (scroll anchoring) moves the view up when something above it shrinks: a reader going up, as
   * far as anybody can tell. A reader who is not following has their place kept.
   */
  const anchor = (element: HTMLElement) => {
    const value = following.current ? 'none' : ''
    if (element.style.overflowAnchor !== value) element.style.overflowAnchor = value
  }

  /** The transcript moved, or may have. */
  function moved() {
    const element = log.current
    if (!element) return
    // Up, and not with the end itself (what was below the view is gone).
    if (wentUp(element, lastTop) && below(element) >= ROUNDING_PX) {
      goingUp = true
      window.cancelAnimationFrame(upFrame)
      upFrame = window.requestAnimationFrame(() => {
        upFrame = window.requestAnimationFrame(() => {
          goingUp = false
          // What came in while they went up, if they are still at the end.
          follow()
        })
      })
    }
    following.current = followsAfterMove(element, lastTop, following.current)
    lastTop = topAfterMove(element, lastTop)
    anchor(element)
  }

  function follow() {
    const element = log.current
    if (!element) return
    anchor(element)
    if (theirs || !following.current) return
    // A move up of theirs that has not been heard of yet is theirs to keep.
    moved()
    if (!following.current || goingUp) return
    element.scrollTop = element.scrollHeight
    lastTop = topAfterMove(element, element.scrollTop)
  }

  /**
   * The reader follows the end from now, because they say so: they sent something, or pressed
   * the way down. Whatever they opened a moment before, the change of size that comes is no
   * longer taken for that one's: it holds what they just asked for, and a page that has drawn
   * nothing between the two (a busy one) would leave what they sent below them.
   */
  function join() {
    theirs = false
    window.cancelAnimationFrame(theirsFrame)
    following.current = true
  }

  /** Hears of what the reader opens and of every change of size; returns what ends that. */
  function watch(element: HTMLElement): () => void {
    const opened = (event: MouseEvent) => {
      const control = event.target instanceof Element ? event.target.closest(OPENS) : null
      if (!control || !element.contains(control)) return
      theirs = true
      // Their click changes the size at the next layout, or not at all.
      window.cancelAnimationFrame(theirsFrame)
      theirsFrame = window.requestAnimationFrame(() => {
        theirsFrame = window.requestAnimationFrame(() => {
          theirs = false
        })
      })
    }
    const resized = new ResizeObserver(() => {
      if (theirs) {
        theirs = false
        following.current = isAtEnd(element)
      }
      follow()
    })
    // Before the control's own handler, so that what it draws is already known to be theirs.
    element.addEventListener('click', opened, true)
    resized.observe(element)
    if (element.firstElementChild) resized.observe(element.firstElementChild)
    return () => {
      element.removeEventListener('click', opened, true)
      resized.disconnect()
      window.cancelAnimationFrame(theirsFrame)
      window.cancelAnimationFrame(upFrame)
    }
  }

  return { moved, follow, watch, join }
}

/** What `useFollowTheEnd` gives the pane that draws the conversation. */
export interface FollowsTheEnd {
  /** What the log's `onScroll` calls. */
  moved: () => void
  /** The reader follows the end from now: what says so calls this, and does not set `following`. */
  join: () => void
}

/**
 * Keeps `log` at its end while `following` says the reader is there (see `follower`). Call it
 * after `useTranscriptPlace`, so that a place put back is not left for the end.
 */
export function useFollowTheEnd(
  log: RefObject<HTMLElement | null>,
  following: RefObject<boolean>,
): FollowsTheEnd {
  const [follows] = useState(() => follower(log, following))
  const { follow, watch } = follows
  useLayoutEffect(follow)
  useEffect(() => {
    const element = log.current
    if (element) return watch(element)
  }, [log, watch])
  return follows
}

/** Where the reader is in `log`. */
export function readPlace(log: HTMLElement): TranscriptPlace {
  if (isAtEnd(log)) return { atEnd: true }
  const top = log.getBoundingClientRect().top
  // How many messages of the latest part are above the one looked at.
  let index = 0
  for (const place of log.querySelectorAll<HTMLElement>(PLACE)) {
    const line = place.matches(EARLIER)
    const box = place.getBoundingClientRect()
    if (box.bottom > top) {
      const offset = box.top - top
      // Inside an earlier part that is shown, the place is its line: back here it is closed.
      if (line) {
        return { atEnd: false, earlier: startOf(place, 'earlier'), offset: Math.max(0, offset) }
      }
      const start = startOf(place.closest<HTMLElement>(TAIL), 'tail')
      return { atEnd: false, start, index, offset }
    }
    if (!line) index++
  }
  return { atEnd: true }
}

/** Put `log` back at `place`; false when the message it names is not there. */
export function applyPlace(log: HTMLElement, place: TranscriptPlace): boolean {
  if (place.atEnd) {
    log.scrollTop = log.scrollHeight
    return true
  }
  let message: HTMLElement | null | undefined
  if ('earlier' in place) {
    message = log.querySelector<HTMLElement>(`[data-earlier="${place.earlier}"]`)
  } else {
    const tail = log.querySelector<HTMLElement>(TAIL)
    if (tail && startOf(tail, 'tail') === place.start) {
      message = tail.querySelectorAll<HTMLElement>('[data-message]')[place.index]
    }
  }
  if (!message) return false
  const top = log.getBoundingClientRect().top
  log.scrollTop += message.getBoundingClientRect().top - top - place.offset
  return true
}

/** How long what another source added stays marked; it only shapes what the reader sees. */
const ARRIVED_MS = 4_000

/** Mark messages another source just added, for a moment (`.arrived-message` in styles.css). */
export function markArrived(messages: readonly HTMLElement[]): void {
  for (const message of messages) {
    message.classList.remove('arrived-message')
    // Read the layout so the animation starts again on a message marked twice in a row.
    void message.offsetWidth
    message.classList.add('arrived-message')
    window.setTimeout(() => message.classList.remove('arrived-message'), ARRIVED_MS)
  }
}

export function rememberPlace(key: string, place: TranscriptPlace): void {
  places.delete(key)
  places.set(key, place)
  if (places.size > KEEP) {
    const oldest = places.keys().next().value
    if (oldest !== undefined) places.delete(oldest)
  }
}

export function rememberedPlace(key: string): TranscriptPlace | undefined {
  return places.get(key)
}

/**
 * Remember where the reader is in `log`, under `key()` as it is when they scroll, and put them
 * back there once `ready` (the messages are on screen), unless `skip` (a search result opens the
 * conversation at its message instead). `onRestored` hears of a place put back that is not the
 * end, so the caller stops following new output. Call it before the effect that follows the end.
 */
export function useTranscriptPlace(
  log: RefObject<HTMLElement | null>,
  key: () => string,
  { ready, skip, onRestored }: { ready: boolean; skip: boolean; onRestored?: () => void },
): void {
  const keyRef = useRef(key)
  keyRef.current = key
  const restored = useRef(false)

  useLayoutEffect(() => {
    const element = log.current
    if (restored.current || !ready || !element) return
    restored.current = true
    if (skip) return
    const place = rememberedPlace(keyRef.current())
    if (place && applyPlace(element, place) && !place.atEnd) onRestored?.()
  })

  // A place still to be saved when the conversation goes (another Agent clicked during a
  // scroll) is saved before the log leaves the page, while it can still be measured.
  const pending = useRef(0)
  const saveNow = useRef(() => {})
  // biome-ignore lint/correctness/useExhaustiveDependencies: the log element lives as long as the caller.
  useEffect(() => {
    const element = log.current
    if (!element) return
    saveNow.current = () => {
      pending.current = 0
      if (element.isConnected) rememberPlace(keyRef.current(), readPlace(element))
    }
    const onScroll = () => {
      // Only scrolling the reader did, or the end being followed, counts: not the first layout.
      if (!restored.current) return
      pending.current ||= window.requestAnimationFrame(() => saveNow.current())
    }
    element.addEventListener('scroll', onScroll, { passive: true })
    return () => element.removeEventListener('scroll', onScroll)
  }, [])
  useLayoutEffect(
    () => () => {
      if (!pending.current) return
      window.cancelAnimationFrame(pending.current)
      saveNow.current()
    },
    [],
  )
}
