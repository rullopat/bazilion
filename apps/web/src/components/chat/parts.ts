// What a page holds of a conversation. A conversation that was compacted opens with its latest
// part: the messages from the latest compaction on, which the Agent still reads as they were
// written. The parts before it are told of (`EarlierPart`: where each is, and from when to when)
// and shown when their reader asks for one, each read alone.

import type {
  CompactionMark,
  ConversationMessagesResponse,
  EarlierPart,
  ProviderMessage,
} from '@bazilion/api-types'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api, errorMessage } from '../../lib/api'

/** The end of a conversation, as a page holds it. */
export interface Held {
  /** Where `messages` start in the conversation: what is before was not sent. */
  start: number
  messages: ProviderMessage[]
  /** The parts before `start`, oldest first; none when the page holds the conversation whole. */
  earlier: EarlierPart[]
}

/** A conversation as the daemon gives it to open: whole, or its latest part. */
export function opened(sent: { messages: ProviderMessage[]; earlier?: EarlierPart[] }): Held {
  const earlier = sent.earlier ?? []
  return { start: earlier.at(-1)?.to ?? 0, messages: sent.messages, earlier }
}

/**
 * What the daemon sent, taken into what the page holds: joined to it when it says where it
 * starts (`from`: how many messages the page said it has, so the end of what it holds; whoever
 * asked sees to it that the page still holds those), in its place otherwise.
 */
export function taken(
  held: Held,
  sent: { messages: ProviderMessage[]; from?: number; earlier?: EarlierPart[] },
): Held {
  if (sent.from === undefined) return opened(sent)
  const kept = held.messages.slice(0, Math.max(0, sent.from - held.start))
  return { ...held, messages: [...kept, ...sent.messages] }
}

/** How many messages the conversation holds up to the last one of the page's. */
export function countOf(held: Held): number {
  return held.start + held.messages.length
}

/**
 * The messages the page has, as the daemon is told: how many the conversation holds up to the
 * page's last one, and when that one was written. A latest part that holds nothing yet (a
 * compaction kept nothing, or its only message is being replaced) ends where the earlier ones do.
 */
export function lastOf(held: Held): { count: number; at: number | undefined } {
  const last = held.messages.at(-1)
  return { count: countOf(held), at: last ? last.at : held.earlier.at(-1)?.lastAt }
}

/**
 * Whether the parts the page was told of are still the conversation's: each ends where a summary
 * starts, and no summary starts elsewhere before the page's own messages. An edit of the last
 * message can take a compaction away, and the next one starts elsewhere: the conversation is
 * then opened again. (A compaction during a turn starts among the page's messages, where its
 * line is drawn.)
 */
export function fits(held: Held, compactions: readonly CompactionMark[]): boolean {
  const ends = new Set(held.earlier.map((part) => part.to))
  const starts = new Set(compactions.map((mark) => mark.index))
  for (const end of ends) if (!starts.has(end)) return false
  for (const start of starts) if (start > 0 && start < held.start && !ends.has(start)) return false
  return true
}

/** The summaries that end an earlier part: drawn after its messages when they are shown. */
export function summariesAfter(
  part: EarlierPart,
  held: Pick<Held, 'start'>,
  compactions: readonly CompactionMark[],
): CompactionMark[] {
  // Those that stand before the page's own messages are drawn with them.
  return part.to >= held.start ? [] : compactions.filter((mark) => mark.index === part.to)
}

/** An earlier part its reader asked for. */
export type EarlierShown =
  | { status: 'loading' }
  | { status: 'shown'; messages: ProviderMessage[] }
  | { status: 'failed'; error: string }

/** Whether `messages` are the ones `part` tells of: as many, written from when to when it says. */
export function isPart(part: EarlierPart, messages: readonly ProviderMessage[]): boolean {
  return (
    messages.length === part.to - part.from &&
    messages[0]?.at === part.firstAt &&
    messages.at(-1)?.at === part.lastAt
  )
}

const samePart = (a: EarlierPart, b: EarlierPart) =>
  a.from === b.from && a.to === b.to && a.firstAt === b.firstAt && a.lastAt === b.lastAt

const NONE: ReadonlyMap<number, EarlierShown> = new Map()

/**
 * A part that is not the conversation's any more: said on its line while the conversation is
 * loaded again, which brings the parts it has now. It stays said if that brings the same part,
 * so that nothing asks for it over and over.
 */
const CHANGED: EarlierShown = {
  status: 'failed',
  error: 'the conversation changed after this page loaded it',
}

/**
 * The earlier parts of a conversation that are shown, by where each starts. `path` is the
 * conversation's API path (null before there is a conversation). A part that is no longer the
 * conversation's (it was cut, or written anew, since the page was told of it) is not shown:
 * `onStale` hears of it, to load the conversation again. With `all`, every part is shown without
 * being asked for (a search counts over the whole conversation).
 */
export function useEarlierParts(
  path: string | null,
  earlier: readonly EarlierPart[],
  onStale?: () => void,
  all = false,
) {
  const [shown, setShown] = useState(NONE)
  const latest = useRef({ path, earlier, onStale })
  latest.current = { path, earlier, onStale }

  // What was shown of another conversation, or of parts this one no longer has, goes with them.
  const told = useRef({ path, earlier })
  useEffect(() => {
    const before = told.current
    told.current = { path, earlier }
    if (before.path !== path) {
      setShown(NONE)
    } else if (before.earlier !== earlier) {
      setShown((current) => {
        const kept = new Map<number, EarlierShown>()
        for (const part of earlier) {
          const was = before.earlier.find((other) => other.from === part.from)
          const state = current.get(part.from)
          if (state && was && samePart(was, part)) kept.set(part.from, state)
        }
        return kept.size === current.size ? current : kept
      })
    }
  }, [path, earlier])

  const put = useCallback((from: number, state: EarlierShown | null) => {
    setShown((current) => {
      const next = new Map(current)
      if (state) next.set(from, state)
      else next.delete(from)
      return next
    })
  }, [])

  const show = useCallback(
    async (part: EarlierPart) => {
      const base = latest.current.path
      if (!base) return
      put(part.from, { status: 'loading' })
      // Still this conversation's part when the answer is here: nothing to show otherwise.
      const still = () =>
        latest.current.path === base &&
        latest.current.earlier.some((other) => samePart(other, part))
      try {
        const { messages } = await api<ConversationMessagesResponse>(
          `${base}/messages?from=${part.from}&to=${part.to}`,
        )
        if (!still()) return
        if (isPart(part, messages)) {
          put(part.from, { status: 'shown', messages })
        } else {
          put(part.from, CHANGED)
          latest.current.onStale?.()
        }
      } catch (error) {
        if (!still()) return
        // The conversation holds no such messages any more.
        if (error instanceof ApiError && error.status === 404) {
          put(part.from, CHANGED)
          latest.current.onStale?.()
        } else {
          put(part.from, { status: 'failed', error: errorMessage(error) })
        }
      }
    },
    [put],
  )
  const hide = useCallback((part: EarlierPart) => put(part.from, null), [put])

  /** Every part is on screen, or could not be read: the page shows all it can of the conversation. */
  const whole = earlier.every((part) => {
    const status = shown.get(part.from)?.status
    return status === 'shown' || status === 'failed'
  })
  // Asked for as long as one is neither here, on its way, nor known to be unreadable: also one
  // whose messages went because the conversation's parts became others.
  useEffect(() => {
    if (!all) return
    for (const part of earlier) if (!shown.has(part.from)) void show(part)
  }, [all, earlier, shown, show])

  return { shown, show, hide, whole }
}
