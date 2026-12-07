// The timeline of a conversation: a rail at its right that stands for all the conversation shows,
// from its first line to its last. It has a mark where each of the reader's own messages is,
// where a day starts and where earlier messages were summarized, and a band for the stretch in
// view. Pointing at a mark says what it is; choosing it goes there.
//
// The marks are read from what the transcript drew (`data-mark`), so the rail knows nothing of
// messages, and whatever draws a conversation can have one. Where a mark stands is its place in
// the page, as a scrollbar's is: a long answer takes more of the rail than a short one.

import {
  type KeyboardEvent,
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { dayLabel, timeOfDay, timeRange } from '../../lib/message-time'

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
      onClick={(event) => {
        // Chosen with the keyboard: the rail's own click goes by where the pointer is.
        event.stopPropagation()
        go(index)
      }}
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
    view.style.top = `${(element.scrollTop / total) * 100}%`
    view.style.height = `${(element.clientHeight / total) * 100}%`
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
      // A transcript that follows its end takes the reader back there at each new word, before a
      // slow scroll has left it: from the end they are taken to the mark at once.
      const behavior = following?.current ? 'auto' : 'smooth'
      if (following) following.current = false
      // The conversation alone moves, not the page around it; the mark keeps the air above it.
      const above = Number.parseFloat(getComputedStyle(mark).marginTop) || 0
      const top = mark.getBoundingClientRect().top - element.getBoundingClientRect().top - above
      element.scrollTo({ top: element.scrollTop + top, behavior })
      setStop(index)
    },
    [log, following],
  )

  /** The mark nearest to a height of the rail. */
  function nearest(clientY: number): number | null {
    const rail = track.current
    const element = log.current
    if (!rail || !element || marks.length === 0) return null
    const box = rail.getBoundingClientRect()
    const at = ((clientY - box.top) / box.height) * element.scrollHeight
    let best = 0
    marks.forEach((mark, index) => {
      if (Math.abs(mark.top - at) < Math.abs((marks[best]?.top ?? 0) - at)) best = index
    })
    return best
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
    <div className="relative hidden w-5 shrink-0 sm:block" data-timeline="">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the pointer's way to the marks, which are buttons of their own for the keyboard. */}
      <div
        ref={track}
        {...(marks.length > 0
          ? {
              role: 'toolbar',
              'aria-orientation': 'vertical',
              'aria-label': 'Timeline of the conversation',
            }
          : {})}
        className={`absolute inset-x-0 inset-y-3 ${marks.length > 0 ? 'cursor-pointer' : ''}`}
        onPointerMove={(event) => setPointed(nearest(event.clientY))}
        onPointerLeave={() => setPointed(null)}
        onClick={(event) => {
          const index = nearest(event.clientY)
          if (index !== null) go(index)
        }}
        onKeyDown={onKeyDown}
      >
        <div
          ref={band}
          hidden
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0.5 rounded-sm bg-sapphire-glow"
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
