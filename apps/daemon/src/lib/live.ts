// The live feed behind GET /api/events: the activity feed, what is open in Attention and which
// release is out, pushed to every connected browser when they change. A change signal
// (lib/live-signal.ts) has the feed look at all three at once, and one that says only what a
// working Agent is at has it look at the activity alone; besides, the activity is looked at
// every second (saved files, follow-ups) and the other two every five (recorded failures, an
// update's outcome). How long a model has been waited for is sent as it is at that moment, and
// is no change by itself: a page counts it on. It runs only while someone is connected.

import { createHash } from 'node:crypto'
import type { LiveActivityEvent, LiveAttentionEvent, LiveEvent } from '@bazilion/api-types'
import { projectAttention, summarizeAttention } from '../core/attention.ts'
import { readActivity, rosterRevision } from './activity.ts'
import { waitingAttention } from './attention-waiting.ts'
import { getCtx } from './ctx.ts'
import { onActivityChange, onLiveChange } from './live-signal.ts'
import { readLiveUpdate } from './update.ts'

const CHECK_MS = 1_000
/** Attention and updates are looked at every this many checks, unless a signal asks sooner. */
const ATTENTION_EVERY = 5
/** Several signals in a row (a turn starting, its first step) make one look. */
const SETTLE_MS = 25

type Listener = (event: LiveEvent) => void

export function readLiveActivity(): LiveActivityEvent {
  const { db, paths } = getCtx()
  return { type: 'activity', agents: readActivity(db, paths), roster: liveFeed().roster() }
}

export function readLiveAttention(): LiveAttentionEvent {
  const { db } = getCtx()
  const waiting = waitingAttention(db)
  const all = projectAttention(db, { state: 'all', limit: 100_000 }, waiting)
  const revision = createHash('sha256')
    .update(
      all.items
        .map((item) => `${item.key}|${item.updatedAt}|${item.acknowledgedAt ?? ''}`)
        .join('\n'),
    )
    .update(JSON.stringify(all.degraded))
    .digest('hex')
    .slice(0, 16)
  return {
    type: 'attention',
    summary: summarizeAttention(all.items, all.degraded),
    revision,
    waiting: all.items.filter((item) => waiting.some((entry) => entry.key === item.key)),
  }
}

class LiveFeed {
  readonly #listeners = new Set<Listener>()
  #last = new Map<LiveEvent['type'], string>()
  #timer: NodeJS.Timeout | undefined
  #settle: NodeJS.Timeout | undefined
  /** The look that is waited for takes in Attention and the update too. */
  #whole = false
  #ticks = 0
  #unsignal: (() => void) | undefined
  #unsignalActivity: (() => void) | undefined
  /** The digest of the lists as last seen, and how often it was seen to change (`roster`). */
  #rosterSeen: string | undefined
  #rosterChanges = 0

  /** Listen; the current state is sent first. Returns the function that stops listening. */
  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener)
    // Only the newcomer gets this; the next check still tells everyone else about a change.
    for (const event of this.#read()) listener(event)
    if (this.#listeners.size === 1) this.#start()
    return () => {
      this.#listeners.delete(listener)
      if (this.#listeners.size === 0) this.#stop()
    }
  }

  get listeners(): number {
    return this.#listeners.size
  }

  /**
   * The revision of the Teams, Agents and templates that pages are told: the digest of what they
   * are, and how many changes of it this daemon has seen. The digest alone is the same after a
   * change and its undoing (a Team moved and moved back), and a page that loaded its lists
   * between the two would never hear that they are not what it shows. While a page is connected
   * it is asked at every signal, so at every write through the API, and not only at the look
   * that follows a moment later, by which time the two would have cancelled out.
   */
  roster(): string {
    const { db, paths } = getCtx()
    const digest = rosterRevision(db, paths)
    if (digest !== this.#rosterSeen) {
      this.#rosterSeen = digest
      this.#rosterChanges++
    }
    return `${digest}.${this.#rosterChanges}`
  }

  /** Send an event to every browser connected now, once; returns how many there were. */
  broadcast(event: LiveEvent): number {
    for (const listener of this.#listeners) listener(event)
    return this.#listeners.size
  }

  #start(): void {
    this.#timer = setInterval(() => {
      this.#ticks++
      this.#check(this.#ticks % ATTENTION_EVERY === 0)
    }, CHECK_MS)
    this.#timer.unref()
    this.#unsignal = onLiveChange(() => {
      // The lists are looked at now (`roster`); the rest a moment later, once for several signals.
      try {
        this.roster()
      } catch {
        // No home to ask (the daemon is stopping): the look that follows says so, or nothing does.
      }
      this.#look(true)
    })
    // What a working Agent is at changed, and nothing else (BAZ-164): the activity alone.
    this.#unsignalActivity = onActivityChange(() => this.#look(false))
  }

  /** Look a moment later, once for several signals: at everything when one of them asks that. */
  #look(whole: boolean): void {
    this.#whole ||= whole
    this.#settle ??= setTimeout(() => {
      const attention = this.#whole
      this.#settle = undefined
      this.#whole = false
      this.#check(attention)
    }, SETTLE_MS)
  }

  #stop(): void {
    clearInterval(this.#timer)
    clearTimeout(this.#settle)
    this.#timer = undefined
    this.#settle = undefined
    this.#whole = false
    this.#unsignal?.()
    this.#unsignal = undefined
    this.#unsignalActivity?.()
    this.#unsignalActivity = undefined
    this.#last.clear()
  }

  #read(attention = true): LiveEvent[] {
    const events: LiveEvent[] = []
    try {
      events.push(readLiveActivity())
    } catch (error) {
      console.warn(`live feed: activity: ${error instanceof Error ? error.message : error}`)
    }
    if (!attention) return events
    try {
      events.push(readLiveAttention())
    } catch (error) {
      console.warn(`live feed: attention: ${error instanceof Error ? error.message : error}`)
    }
    try {
      events.push(readLiveUpdate())
    } catch (error) {
      console.warn(`live feed: update: ${error instanceof Error ? error.message : error}`)
    }
    return events
  }

  #check(attention: boolean): void {
    if (this.#listeners.size === 0) return
    for (const event of this.#read(attention)) {
      // How long a model has been waited for grows by itself, and a page counts it on from what
      // it was last sent (BAZ-164): a second that passed is no change to send.
      const json = JSON.stringify(event, event.type === 'activity' ? notTheWait : undefined)
      if (this.#last.get(event.type) === json) continue
      this.#last.set(event.type, json)
      for (const listener of this.#listeners) listener(event)
    }
  }
}

/** An activity without how long its models have been waited for: what is compared for a change. */
const notTheWait = (key: string, value: unknown) => (key === 'waited' ? undefined : value)

const FEED_KEY = Symbol.for('bazilion.live.feed')

/** One feed per process, pinned like the turn registry so a split bundle still shares it. */
export function liveFeed(): LiveFeed {
  const holder = globalThis as unknown as Record<symbol, LiveFeed | undefined>
  holder[FEED_KEY] ??= new LiveFeed()
  return holder[FEED_KEY]
}
