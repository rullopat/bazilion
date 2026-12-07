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

import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react'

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

export function isAtEnd(log: HTMLElement): boolean {
  return log.scrollHeight - log.scrollTop - log.clientHeight < AT_END_PX
}

/**
 * The end is more than a view away: far enough for the reader to be offered the way back. The
 * measure is the view itself, so a tall window and a phone each decide by what they show.
 */
export function isFarFromEnd(log: HTMLElement): boolean {
  return log.scrollHeight - log.scrollTop - log.clientHeight > log.clientHeight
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
