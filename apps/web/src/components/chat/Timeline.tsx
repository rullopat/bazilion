// The timeline of a conversation: a rail at its right that stands for all the conversation shows,
// from its first line to its last. It has a mark where each of the reader's own messages is,
// where a day starts and where earlier messages were summarized, and a handle for the stretch in
// view. Pointing at a mark says what it is; choosing it goes there.
//
// It is the conversation's scroll bar too, the only one while it shows (the pane hides the
// browser's own): the handle is dragged, and a press beside it brings it there.
//
// The marks are read from what the transcript drew (`data-mark`), so the rail knows nothing of
// messages, and whatever draws a conversation can have one. Where a mark stands is its place in
// the page, as a scrollbar's is: a long answer takes more of the rail than a short one.

import {
  type KeyboardEvent,
  memo,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { dayLabel, timeOfDay, timeRange } from '../../lib/message-time'
import { gone, HANDLE_MIN, markAt, perPixel } from '../../lib/timeline-bar'
import { AT_END_PX } from '../../lib/transcript-scroll'

type MarkKind = 'turn' | 'day' | 'earlier' | 'summary'

interface Mark {
  kind: MarkKind
  /** How far down what the conversation shows it stands, in pixels. */
  top: number
  /** What it is, in words. */
  label: string
}

const MARK = '[data-mark]'
const NO_MARKS: readonly Mark[] = []

const KINDS: readonly MarkKind[] = ['turn', 'day', 'earlier', 'summary']
function kindOf(element: HTMLElement): MarkKind {
  const kind = element.dataset.mark
  return KINDS.find((known) => known === kind) ?? 'turn'
}

/** What a mark is, from what the transcript wrote on its element. */
function describe(element: HTMLElement, kind: MarkKind): string {
  const at = Number(element.dataset.markAt) || undefined
  if (kind === 'day') return at ? dayLabel(at) : 'A day starts'
  if (kind === 'summary') return 'Older messages summarized'
  if (kind === 'earlier') {
    const end = Number(element.dataset.markEnd) || undefined
    return `Earlier messages${at && end ? `, ${timeRange(at, end)}` : ''}`
  }
  const words = element.querySelector('[data-mark-text]')?.textContent ?? ''
  const line = words.trim().split('\n', 1)[0] ?? ''
  const when = at ? `${dayLabel(at)}, ${timeOfDay(at)}` : ''
  return [when, line].filter(Boolean).join(' · ')
}

/** What a mark is called by a screen reader: a message says whose it is. */
function nameOf(mark: Mark): string {
  if (mark.kind !== 'turn') return mark.label
  return mark.label ? `Your message, ${mark.label}` : 'Your message'
}

// Colours that stand out from the page in both themes (3:1 or more), since the marks are what the
// rail is for.
const TICK: Record<MarkKind, string> = {
  turn: 'h-[3px] w-2.5 rounded-full bg-sapphire',
  day: 'h-px w-4 bg-mocha',
  earlier: 'size-1.5 rounded-full border border-mocha',
  summary: 'size-1.5 rounded-full border border-mocha',
}

/** Where on the rail a mark `top` pixels down stands; the rail knows how long it all is. */
const placed = (top: number) => ({ top: `calc(${top} / var(--total) * 100%)` })

// The handle is as long as the view's share of the conversation, no shorter than a pointer can
// take and no longer than the rail; it has gone as much of its way along the rail as the view
// has of its own.
const HANDLE_LENGTH = `min(100%, max(calc(var(--share) * 100%), ${HANDLE_MIN}))`
const HANDLE = {
  height: HANDLE_LENGTH,
  top: `calc(var(--gone) * (100% - ${HANDLE_LENGTH}))`,
}

/** A press on the rail that is not over yet. */
interface Held {
  pointer: number
  /** The mark it came down on and has not left: let go there, it is a choice of that mark. */
  mark: HTMLElement | null
  /**
   * Once it has the handle, a drag counts from there, as a scroll bar's does: where the pointer
   * took it, and how far the conversation goes for each pixel from there. A hand that holds
   * still then keeps the conversation still, whatever is written below meanwhile.
   */
  y: number
  each: number | null
  /**
   * Where the conversation was, and its end, read at the first move (a conversation stopped on
   * its way has come to rest by then). While the reader is at the end, which the conversation
   * follows, the end moves with what is written, and where the drag counts from with it.
   */
  from: { top: number; end: number } | null
  /**
   * Where a press beside the handle sends the conversation. It goes there as to a mark, on its
   * way for a moment: a drag counts from there, not from wherever it is on its way.
   */
  to: number | null
}

/**
 * One mark, as a button for the keyboard. Drawn again when it moved or takes the Tab key, not
 * when another mark was added below it.
 */
const Tick = memo(function Tick({
  index,
  kind,
  top,
  name,
  tabStop,
  go,
  point,
  register,
}: {
  index: number
  kind: MarkKind
  top: number
  name: string
  /** The Tab key stops at this one. */
  tabStop: boolean
  go: (index: number) => void
  point: (index: number | null) => void
  register: (index: number, element: HTMLButtonElement | null) => void
}) {
  return (
    <button
      ref={(element) => register(index, element)}
      type="button"
      tabIndex={tabStop ? 0 : -1}
      aria-label={name}
      // Chosen with the keyboard. A pointer never reaches the button: the rail goes by its height.
      onClick={() => go(index)}
      onFocus={() => point(index)}
      onBlur={() => point(null)}
      style={placed(top)}
      // The pointer chooses by height on the rail: close marks would cover each other.
      className="unstyled pointer-events-none absolute inset-x-0 flex h-3 -translate-y-1/2 items-center justify-center rounded-sm"
    >
      <span className={TICK[kind]} aria-hidden="true" />
    </button>
  )
})

export const Timeline = memo(function Timeline({
  log,
  following,
}: {
  /** The element the conversation scrolls in. */
  log: RefObject<HTMLElement | null>
  /** Whether the transcript follows its end: going to a mark stops that. */
  following?: RefObject<boolean>
}) {
  const held = useRef<Held | null>(null)
  const [marks, setMarks] = useState(NO_MARKS)
  /** The mark pointed at, or focused: its words are shown. */
  const [pointed, setPointed] = useState<number | null>(null)
  /** The mark the Tab key stops at; the last one until another was chosen. */
  const [stop, setStop] = useState<number | null>(null)
  const track = useRef<HTMLDivElement | null>(null)
  const band = useRef<HTMLDivElement | null>(null)
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  /** What the marks were read from: their elements, where each stood and when it says it was written. */
  const read = useRef<{ elements: HTMLElement[]; tops: number[]; ats: (string | undefined)[] }>({
    elements: [],
    tops: [],
    ats: [],
  })

  /** The stretch in view, which moves with every scroll: set on the element, nothing drawn again. */
  const showView = useCallback(() => {
    const element = log.current
    const view = band.current
    if (!element || !view) return
    const total = element.scrollHeight
    view.hidden = total <= element.clientHeight
    view.style.setProperty('--share', String(element.clientHeight / total))
    view.style.setProperty('--gone', String(gone(element.scrollTop, total, element.clientHeight)))
  }, [log])

  const measure = useCallback(() => {
    const element = log.current
    const rail = track.current
    if (!element || !rail) return
    const total = element.scrollHeight
    // A conversation that fits its view has nowhere to go.
    const scrolls = total > element.clientHeight
    const origin = element.getBoundingClientRect().top - element.scrollTop
    const elements = scrolls ? Array.from(element.querySelectorAll<HTMLElement>(MARK)) : []
    const tops = elements.map((mark) => Math.round(mark.getBoundingClientRect().top - origin))
    const ats = elements.map((mark) => mark.dataset.markAt)
    const before = read.current
    // New output below moves no mark: the rail is told how long it all is, and draws nothing. A
    // message written again in its place (an edit of the last one) is another mark: its time says.
    const changed =
      elements.length !== before.elements.length ||
      elements.some(
        (mark, index) =>
          mark !== before.elements[index] ||
          tops[index] !== before.tops[index] ||
          ats[index] !== before.ats[index],
      )
    if (changed) {
      read.current = { elements, tops, ats }
      setMarks(
        elements.map((mark, index) => {
          const kind = kindOf(mark)
          return { kind, top: tops[index] ?? 0, label: describe(mark, kind) }
        }),
      )
    }
    rail.style.setProperty('--total', String(total))
    showView()
  }, [log, showView])

  useEffect(() => {
    const element = log.current
    if (!element) return
    measure()
    // Whatever moves a mark changes how tall the conversation is, or how wide its view.
    const resized = new ResizeObserver(measure)
    resized.observe(element)
    if (element.firstElementChild) resized.observe(element.firstElementChild)
    // A mark's time is set when its message is saved, which may change no height.
    const written = new MutationObserver(measure)
    written.observe(element, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-mark-at', 'data-mark-end'],
    })
    let frame = 0
    const scrolled = () => {
      frame ||= window.requestAnimationFrame(() => {
        frame = 0
        showView()
      })
    }
    element.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      resized.disconnect()
      written.disconnect()
      element.removeEventListener('scroll', scrolled)
      window.cancelAnimationFrame(frame)
    }
  }, [log, measure, showView])

  const go = useCallback(
    (index: number) => {
      const element = log.current
      const mark = read.current.elements[index]
      if (!element || !mark?.isConnected) return
      // The conversation alone moves, not the page around it; the mark keeps the air above it,
      // and comes as near the top of the view as the end lets it.
      const above = Number.parseFloat(getComputedStyle(mark).marginTop) || 0
      const top = mark.getBoundingClientRect().top - element.getBoundingClientRect().top - above
      const end = element.scrollHeight - element.clientHeight
      const to = Math.min(element.scrollTop + top, end)
      // A transcript that follows its end takes the reader back there at each new word, before a
      // slow scroll has left it: from the end they are taken to the mark at once.
      const behavior = following?.current ? 'auto' : 'smooth'
      // Going there leaves the end, unless the mark comes no further up than the end is (the
      // latest message, with little below it yet): the reader is still there, and follows on.
      if (following && end - to >= AT_END_PX) following.current = false
      element.scrollTo({ top: to, behavior })
      setStop(index)
    },
    [log, following],
  )

  /** The mark the pointer is on at a height of the window: within what the mark takes of the rail. */
  function markUnder(clientY: number): number | null {
    const rail = track.current
    const element = log.current
    if (!rail || !element || marks.length === 0) return null
    const box = rail.getBoundingClientRect()
    const scale = box.height / element.scrollHeight
    const reach = (buttons.current.find(Boolean)?.offsetHeight ?? 0) / 2
    return markAt(
      marks.map((mark) => mark.top * scale),
      clientY - box.top,
      reach,
    )
  }

  /** How the rail and its handle stand in the window. */
  function rail(): { top: number; length: number; handle: DOMRect } | null {
    const box = track.current?.getBoundingClientRect()
    const handle = band.current?.getBoundingClientRect()
    return box && handle ? { top: box.top, length: box.height, handle } : null
  }

  /**
   * The press has the handle from here on. Taken where it is, the conversation stops there,
   * also when it was on its way somewhere; pressed beside it, the handle comes to the pointer
   * by its middle.
   */
  function take(press: Held, clientY: number) {
    const element = log.current
    const now = rail()
    if (!element || !now) return
    press.mark = null
    setPointed(null)
    press.each = perPixel({
      rail: now.length,
      handle: now.handle.height,
      total: element.scrollHeight,
      view: element.clientHeight,
    })
    const on = clientY >= now.handle.top && clientY <= now.handle.bottom
    press.to = null
    if (on) element.scrollTo({ top: element.scrollTop, behavior: 'instant' })
    else if (press.each !== null) {
      const end = element.scrollHeight - element.clientHeight
      const to = Math.min(Math.max(0, clientY - now.top - now.handle.height / 2) * press.each, end)
      // As to a mark (`go`): smoothly, but at once from an end the transcript follows.
      element.scrollTo({ top: to, behavior: following?.current ? 'auto' : 'smooth' })
      press.to = to
    }
    press.y = clientY
    press.from = null
  }

  /** The handle goes with the pointer, and the conversation with it. */
  function drag(press: Held, clientY: number) {
    const element = log.current
    if (!element || press.each === null) return
    const end = element.scrollHeight - element.clientHeight
    // A reader who follows the end holds the end, also where words came in below the view since
    // the press: counted from the view, the hand's first move would leave them above those.
    press.from ??= { top: press.to ?? (following?.current ? end : element.scrollTop), end }
    // At the end, a hand that goes up a little is taken back there with the next words, as
    // any reader is: its way up counts from the end as it is now, or small moves would never
    // add up to leaving it. Once it has left the end, from where things stood.
    if (following?.current) press.from.top += end - press.from.end
    press.from.end = end
    element.scrollTop = press.from.top + (clientY - press.y) * press.each
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    const handle = band.current
    if (event.button !== 0 || held.current || !handle || handle.hidden) return
    // The rail takes neither the focus from where it is nor a selection of text with it.
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const index = markUnder(event.clientY)
    const press: Held = {
      pointer: event.pointerId,
      mark: index === null ? null : (read.current.elements[index] ?? null),
      y: event.clientY,
      each: null,
      from: null,
      to: null,
    }
    held.current = press
    if (press.mark === null) take(press, event.clientY)
    else setPointed(index)
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const press = held.current
    if (!press) {
      setPointed(markUnder(event.clientY))
      return
    }
    if (press.pointer !== event.pointerId) return
    if (press.mark !== null) {
      // Still on the mark it came down on: a choice of it, if let go here. Off it, a drag.
      const index = markUnder(event.clientY)
      if (index !== null && read.current.elements[index] === press.mark) return
      take(press, event.clientY)
    }
    drag(press, event.clientY)
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const press = held.current
    if (press?.pointer !== event.pointerId) return
    held.current = null
    // The mark itself, wherever it is among the marks by now.
    const index = press.mark ? read.current.elements.indexOf(press.mark) : -1
    if (index >= 0) go(index)
  }

  /** The press ended without being let go (the browser took the pointer): nothing is chosen. */
  function onPointerLost(event: PointerEvent<HTMLDivElement>) {
    if (held.current?.pointer === event.pointerId) held.current = null
  }

  const last = marks.length - 1
  const tabStop = stop !== null && stop <= last ? stop : last

  function onKeyDown(event: KeyboardEvent) {
    const next =
      event.key === 'ArrowDown'
        ? Math.min(last, tabStop + 1)
        : event.key === 'ArrowUp'
          ? Math.max(0, tabStop - 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null
    if (next === null) return
    event.preventDefault()
    setStop(next)
    buttons.current[next]?.focus()
  }

  const register = useCallback((index: number, element: HTMLButtonElement | null) => {
    buttons.current[index] = element
  }, [])
  // Not drawn again while a mark is pointed at; each mark for itself when the marks change.
  const ticks = useMemo(
    () =>
      marks.map((mark, index) => (
        <Tick
          // biome-ignore lint/suspicious/noArrayIndexKey: marks stand in the conversation's order.
          key={index}
          index={index}
          kind={mark.kind}
          top={mark.top}
          name={nameOf(mark)}
          tabStop={index === tabStop}
          go={go}
          point={setPointed}
          register={register}
        />
      )),
    [marks, tabStop, go, register],
  )

  const shown = pointed === null ? undefined : marks[pointed]
  return (
    // Not on a phone: the conversation needs its width there, and nothing points without a pointer.
    <div
      // The whole column is the bar, the air above and below the rail too: the pointer's way to
      // the marks, which are buttons of their own for the keyboard, and to the handle, as a
      // scroll bar's is (the keys scroll the conversation itself). A finger on it drags the
      // handle, not the page.
      className={`group/rail relative hidden w-5 shrink-0 touch-none sm:block ${pointed === null ? '' : 'cursor-pointer'}`}
      data-timeline=""
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerLost}
      onLostPointerCapture={onPointerLost}
      onPointerLeave={() => {
        if (!held.current) setPointed(null)
      }}
      onWheel={(event) => {
        // The wheel over the bar scrolls what the bar is for, as over a browser's own (with
        // Ctrl it is the browser's zoom).
        const element = log.current
        if (element && !event.ctrlKey) element.scrollTop += event.deltaY
      }}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a toolbar when it has marks, whose arrow keys go from one to the next. */}
      <div
        ref={track}
        {...(marks.length > 0
          ? {
              role: 'toolbar',
              'aria-orientation': 'vertical',
              'aria-label': 'Timeline of the conversation',
            }
          : {})}
        className="absolute inset-x-0 inset-y-3"
        onKeyDown={onKeyDown}
      >
        <div
          ref={band}
          hidden
          aria-hidden="true"
          data-timeline-handle=""
          style={HANDLE}
          className="pointer-events-none absolute inset-x-0.5 rounded-md border border-sapphire bg-sapphire/15 group-hover/rail:bg-sapphire/25 group-active/rail:bg-sapphire/30"
        />
        {ticks}
        {shown && (
          <>
            <span
              aria-hidden="true"
              style={placed(shown.top)}
              className="pointer-events-none absolute inset-x-0 h-[5px] -translate-y-1/2 rounded-full bg-sapphire-deep"
            />
            {shown.label && (
              <div
                aria-hidden="true"
                style={placed(shown.top)}
                className="pointer-events-none absolute right-full z-20 mr-1.5 w-max max-w-[min(20rem,60vw)] -translate-y-1/2 truncate rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-baziu-sm"
              >
                {shown.label}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
})
