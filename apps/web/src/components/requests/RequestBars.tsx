// One bar per request to the model, oldest first: its prompt tokens, those the provider read from
// its cache below and those it processed again above, with a mark over each whose start was not
// the request before's. A turn whose first bar is processed whole lost the cache (issue #178).
// Pointing at a bar, or moving along them with the arrow keys, says its figures; a click or Enter
// selects it. Every request has its bar: past the width they scroll sideways.

import { formatTokens, type ModelRequestSummary } from '@bazilion/api-types'
import { type KeyboardEvent, memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  cacheLine,
  percent,
  promptOf,
  REPLY_WORDS,
  replyState,
  startBroken,
  startLabel,
} from '../../lib/model-requests'
import { cn } from '../../lib/utils'

/** The height of the tallest bar, and the room above it for its mark (pixels; layout only). */
const PLOT = 144
const MARK_ROOM = 12
/** Between a bar's two parts, as between two bars: the card's colour separates them. */
const GAP = 2

/** The mark of a start that changed: a small triangle pointing down at its bar. */
export function StartMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 8 6"
      aria-hidden="true"
      className={cn('h-1.5 w-2 shrink-0 fill-current text-foreground', className)}
    >
      <path d="M0 0h8L4 6z" />
    </svg>
  )
}

/** The chart's key: what each colour and the mark stand for. */
export function BarsLegend() {
  return (
    <ul className="m-0 flex list-none flex-wrap items-center gap-x-4 gap-y-1 p-0 text-xs text-muted-foreground">
      <li className="flex items-center gap-1.5">
        <span aria-hidden="true" className="size-2.5 shrink-0 rounded-[3px] bg-chart-cache" />
        Read from the cache
      </li>
      <li className="flex items-center gap-1.5">
        <span aria-hidden="true" className="size-2.5 shrink-0 rounded-[3px] bg-chart-processed" />
        Processed
      </li>
      <li className="flex items-center gap-1.5">
        <StartMark />
        Start changed, or another model
      </li>
    </ul>
  )
}

/** What a request's bar says, in words: its readout, and its name for assistive technology. */
export function barWords(request: ModelRequestSummary, waiting: boolean): string {
  const prompt = promptOf(request.reply?.usage)
  const reply = replyState(request, waiting)
  const tokens = prompt
    ? prompt.cached > 0 && prompt.processed > 0
      ? `${prompt.total.toLocaleString()} prompt tokens: ${prompt.cached.toLocaleString()} from the cache (${percent(prompt.cached / prompt.total)}), ${prompt.processed.toLocaleString()} processed`
      : `${prompt.total.toLocaleString()} prompt tokens, ${cacheLine(prompt)}`
    : reply.kind === 'ok'
      ? 'no token counts'
      : REPLY_WORDS[reply.kind].toLowerCase()
  return `Request ${request.n}: ${tokens}. ${startLabel(request.start)}.`
}

export function RequestBars({
  requests,
  selected,
  waiting,
  onSelect,
}: {
  requests: readonly ModelRequestSummary[]
  /** The `n` of the request shown in detail. */
  selected: number | null
  /** The newest request's reply may still come: its Agent is working. */
  waiting: boolean
  onSelect: (n: number) => void
}) {
  // The bar pointed at or moved to names itself above the bars; the others are dimmed by the
  // style sheet. A bar is drawn again only when it changes, not as the pointer moves.
  const [active, setActive] = useState<number | null>(null)
  const [focused, setFocused] = useState<number | null>(null)
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const strip = useRef<HTMLDivElement | null>(null)
  const prompts = useMemo(
    () => requests.map((request) => promptOf(request.reply?.usage)),
    [requests],
  )
  const most = Math.max(0, ...prompts.map((prompt) => prompt?.total ?? 0))
  const selectedAt = requests.findIndex((request) => request.n === selected)
  const last = requests.length - 1
  // One stop for the Tab key: the bar last moved to, else the selected one, else the newest.
  const stop = focused !== null && focused <= last ? focused : selectedAt >= 0 ? selectedAt : last
  const shownAt = active ?? (selectedAt >= 0 ? selectedAt : last)
  const shown = requests[shownAt]
  const waitingFor = (index: number) => waiting && index === last

  // The selected bar in view: sideways only, so the sheet itself does not move.
  useEffect(() => {
    const box = strip.current
    const bar = buttons.current[selectedAt]
    if (!box || !bar) return
    // The bars' group is positioned and starts the strip: a bar's offset is from the strip's start.
    const left = bar.offsetLeft
    if (left < box.scrollLeft || left + bar.offsetWidth > box.scrollLeft + box.clientWidth) {
      box.scrollLeft = left - box.clientWidth / 2 + bar.offsetWidth / 2
    }
  }, [selectedAt])

  // The bars hold these for good; they act with what this render has.
  const latest = useRef({ last, onSelect })
  latest.current = { last, onSelect }
  const actions = useMemo<BarActions>(
    () => ({
      select: (n) => latest.current.onSelect(n),
      point: (index) => setActive(index),
      focus: (index) => {
        setFocused(index)
        setActive(index)
      },
      leave: () => setActive(null),
      ref: (index, element) => {
        buttons.current[index] = element
      },
      move: (event, index) => {
        const end = latest.current.last
        const next =
          event.key === 'ArrowLeft' || event.key === 'ArrowDown'
            ? Math.max(index - 1, 0)
            : event.key === 'ArrowRight' || event.key === 'ArrowUp'
              ? Math.min(index + 1, end)
              : event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? end
                  : null
        if (next === null) return
        event.preventDefault()
        buttons.current[next]?.focus()
      },
    }),
    [],
  )

  return (
    <div className="grid gap-2">
      <BarsLegend />
      <div className="flex min-h-9 flex-wrap items-end justify-between gap-x-4 gap-y-1 text-xs">
        <span className="tabular-nums text-muted-foreground">
          {most > 0 ? `${formatTokens(most)} tokens` : ''}
        </span>
        {/* The bar's own name says the same to assistive technology. */}
        <span aria-hidden="true" className="min-w-0 text-right font-medium text-foreground">
          {shown ? barWords(shown, waitingFor(shownAt)) : ''}
        </span>
      </div>
      <div ref={strip} className="overflow-x-auto pb-8">
        <div
          role="toolbar"
          aria-label="Prompt tokens of each request, oldest first"
          onPointerLeave={actions.leave}
          className="group/bars relative flex w-max min-w-full items-end border-b border-border"
          style={{ height: PLOT + MARK_ROOM }}
        >
          {/* The top of the scale, a hairline behind the bars. */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 border-t border-border/70"
            style={{ top: MARK_ROOM }}
          />
          {requests.map((request, index) => {
            const prompt = prompts[index]
            const scale = (value: number) =>
              most > 0 && value > 0 ? Math.max((value / most) * PLOT, GAP) : 0
            return (
              <Bar
                key={request.n}
                request={request}
                index={index}
                processed={scale(prompt?.processed ?? 0)}
                cached={scale(prompt?.cached ?? 0)}
                reply={Boolean(prompt && prompt.total > 0)}
                selected={index === selectedAt}
                stop={index === stop}
                numbered={index === 0 || index === last}
                waiting={waitingFor(index)}
                actions={actions}
              />
            )
          })}
        </div>
      </div>
    </div>
  )
}

/** What a bar does; the same object for the life of the bars. */
interface BarActions {
  select: (n: number) => void
  point: (index: number) => void
  focus: (index: number) => void
  leave: () => void
  ref: (index: number, element: HTMLButtonElement | null) => void
  move: (event: KeyboardEvent<HTMLButtonElement>, index: number) => void
}

/**
 * One request's bar, drawn again only when it changes. While one bar is pointed at or has the
 * focus, the others are dimmed by the style sheet, not drawn again.
 */
const Bar = memo(function Bar({
  request,
  index,
  processed,
  cached,
  reply,
  selected,
  stop,
  numbered,
  waiting,
  actions,
}: {
  request: ModelRequestSummary
  index: number
  processed: number
  cached: number
  /** Its reply said its tokens. */
  reply: boolean
  selected: boolean
  /** The one the Tab key stops at. */
  stop: boolean
  /** The first and the last are numbered under their bars. */
  numbered: boolean
  waiting: boolean
  actions: BarActions
}) {
  return (
    <button
      ref={(element) => actions.ref(index, element)}
      type="button"
      tabIndex={stop ? 0 : -1}
      aria-label={barWords(request, waiting)}
      aria-current={selected ? 'true' : undefined}
      onClick={() => actions.select(request.n)}
      onKeyDown={(event) => actions.move(event, index)}
      onFocus={() => actions.focus(index)}
      onBlur={actions.leave}
      onPointerEnter={() => actions.point(index)}
      className="relative flex h-full min-w-3.5 flex-1 basis-0 cursor-pointer flex-col items-center justify-end px-px focus-visible:outline-offset-[-2px] group-has-[button:focus]/bars:opacity-55 group-has-[button:hover]/bars:opacity-55 hover:opacity-100! focus:opacity-100!"
    >
      {startBroken(request.start) && <StartMark className="mb-0.5" />}
      {reply ? (
        <span
          className="flex w-full max-w-6 flex-col"
          style={{ gap: processed && cached ? GAP : 0 }}
        >
          {processed > 0 && (
            <span
              className="block rounded-t-[4px] bg-chart-processed"
              style={{ height: processed }}
            />
          )}
          {cached > 0 && (
            <span
              className={cn('block bg-chart-cache', processed === 0 && 'rounded-t-[4px]')}
              style={{ height: cached }}
            />
          )}
        </span>
      ) : (
        // No reply, or none that said its tokens: a stub on the baseline.
        <span className="block h-1 w-full max-w-6 rounded-t-[2px] bg-fawn" />
      )}
      {selected && (
        <span
          aria-hidden="true"
          className="absolute -bottom-[7px] h-[3px] w-full max-w-6 rounded-full bg-foreground"
        />
      )}
      {numbered && (
        <span
          aria-hidden="true"
          className="absolute top-full mt-3 whitespace-nowrap text-xs tabular-nums text-muted-foreground"
        >
          #{request.n}
        </span>
      )}
    </button>
  )
})
