// The way back down for a reader who has scrolled up in a conversation: a pill over the end of
// the transcript, shown as soon as they have left the end (from where the transcript no longer
// follows what comes in), until they are back there. With messages that came in below it says
// how many and goes to the first of them; without, to the end.
//
// "Came in below" is counted here, for this page: the messages there were when the reader was
// last at the end are the ones read. Nothing of it is kept.

import { ArrowDown } from 'lucide-react'
import {
  memo,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'
import { isAtEnd, TAIL_MESSAGE } from '../../lib/transcript-scroll'
import { Button } from '../Button'

/** What the pane that draws the transcript tells the pill. */
export interface ToTheEndHandle {
  /** The transcript changed, and its latest part (`TAIL_MESSAGE`) holds this many messages now. */
  counted(messages: number): void
}

interface Shown {
  /** The reader has left the end. */
  away: boolean
  /** Messages that came in below since the reader left the end. */
  unread: number
}

const NOTHING: Shown = { away: false, unread: 0 }

export const ToTheEnd = memo(function ToTheEnd({
  ref,
  log,
  atEnd,
  join,
}: {
  ref: Ref<ToTheEndHandle>
  log: RefObject<HTMLElement | null>
  /** Whether the reader is at the end, which the transcript then follows. */
  atEnd: RefObject<boolean>
  /** The reader follows the end from now (`useFollowTheEnd`): the way there says so. */
  join: () => void
}) {
  const [shown, setShown] = useState(NOTHING)
  /** How many messages the transcript has, and how many of them the reader has been past. */
  const count = useRef(0)
  const read = useRef(-1)

  const measure = useCallback(() => {
    const element = log.current
    if (!element) return
    // At the end everything is read. So is what a conversation holds when it opens, and what is
    // left of it when messages were taken away (a new conversation, an edit of its last turn).
    if (atEnd.current || read.current < 0 || count.current < read.current) {
      read.current = count.current
    }
    const next = {
      // Read from the view itself too: it can come to its end without a scroll (what was below
      // went away), and the transcript has not heard of that.
      away: !atEnd.current && !isAtEnd(element),
      unread: count.current - read.current,
    }
    setShown((now) => (now.away === next.away && now.unread === next.unread ? now : next))
  }, [log, atEnd])

  useImperativeHandle(
    ref,
    () => ({
      counted(messages) {
        count.current = messages
        measure()
      },
    }),
    [measure],
  )

  // The reader scrolled, or the view or what it holds changed its size.
  useEffect(() => {
    const element = log.current
    if (!element) return
    let frame = 0
    const later = () => {
      frame ||= window.requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    }
    element.addEventListener('scroll', later, { passive: true })
    const resized = new ResizeObserver(later)
    resized.observe(element)
    if (element.firstElementChild) resized.observe(element.firstElementChild)
    return () => {
      element.removeEventListener('scroll', later)
      resized.disconnect()
      window.cancelAnimationFrame(frame)
    }
  }, [log, measure])

  // On its way to the end after the button was pressed, the transcript follows it already. A
  // reader who stops it on the way (the wheel, a finger put down, the scroll bar taken) is where
  // they stopped, and follows nothing from there. The scroll bar may be the timeline, which
  // stands beside the transcript in the same row: what happens there is heard in the row.
  const onTheWay = useRef<(() => void) | null>(null)
  useEffect(() => () => onTheWay.current?.(), [])
  function watchTheWay(element: HTMLElement) {
    onTheWay.current?.()
    const row = element.parentElement ?? element
    const over = () => {
      row.removeEventListener('wheel', stopped)
      row.removeEventListener('touchstart', stopped)
      row.removeEventListener('pointerdown', stopped)
      element.removeEventListener('scroll', arrived)
      onTheWay.current = null
    }
    const stopped = () => {
      over()
      atEnd.current = isAtEnd(element)
      measure()
    }
    const arrived = () => {
      if (isAtEnd(element)) over()
    }
    row.addEventListener('wheel', stopped, { passive: true })
    row.addEventListener('touchstart', stopped, { passive: true })
    row.addEventListener('pointerdown', stopped)
    element.addEventListener('scroll', arrived, { passive: true })
    onTheWay.current = over
  }

  if (!shown.away && shown.unread === 0) return null

  function go() {
    const element = log.current
    if (!element) return
    const first =
      shown.unread > 0
        ? element.querySelectorAll<HTMLElement>(TAIL_MESSAGE)[read.current]
        : undefined
    // They are read from here on: the pill then offers the end.
    read.current = count.current
    if (first) {
      // The transcript alone moves, not the page around it; the message keeps the air above it.
      const above = Number.parseFloat(getComputedStyle(first).marginTop) || 0
      const top = first.getBoundingClientRect().top - element.getBoundingClientRect().top - above
      element.scrollTo({ top: element.scrollTop + top, behavior: 'smooth' })
    } else {
      // From here on they follow the end, also while the transcript is on its way there: what
      // comes in meanwhile is not left below them.
      join()
      element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
      watchTheWay(element)
    }
    measure()
  }

  const unread =
    shown.unread > 0 ? `${shown.unread} new message${shown.unread === 1 ? '' : 's'}` : null
  return (
    <div className="pointer-events-none relative z-10 -mt-12 mb-2 flex justify-center">
      {unread ? (
        <Button
          variant="primary"
          onClick={go}
          title="Go to the first of them"
          className="pointer-events-auto rounded-full shadow-baziu-sm"
        >
          {unread}
          <ArrowDown className="size-4" aria-hidden="true" />
        </Button>
      ) : (
        <Button
          variant="ghost"
          onClick={go}
          aria-label="Go to the latest message"
          title="Go to the latest message"
          className="pointer-events-auto size-10 rounded-full bg-card p-0 shadow-baziu-sm"
        >
          <ArrowDown className="size-4" aria-hidden="true" />
        </Button>
      )}
    </div>
  )
})
