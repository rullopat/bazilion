// What every Agent is doing, for the rail, the conversation and the panels. The live feed pushes
// it (lib/live.tsx); while that is down, /api/activity is asked every few seconds instead. "New
// since you last looked" is remembered in this browser.

import {
  type ActivityNow,
  type ActivityResponse,
  type AgentActivity,
  modelStepLine,
} from '@bazilion/api-types'
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { api } from './api'
import { useLive } from './live'
import { describeStep, writingCall } from './tool-steps'

const POLL_MS = 3_000
const SEEN_KEY = 'bz_seen'

export type AgentStateKind = 'needs' | 'working' | 'paused' | 'fresh' | 'idle'

export interface AgentState {
  kind: AgentStateKind
  text: string
}

/** What the operator had seen of an Agent when they last had its conversation open. */
export interface Seen {
  at: number
  results: number
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`

type NameOf = (agentId: string) => string | undefined

/** A call's arguments as far as a running turn reports them: what it works on, under each name. */
const argsOf = (target: string | null) =>
  target
    ? {
        path: target,
        command: target,
        url: target,
        query: target,
        key: target,
        file: target,
        title: target,
      }
    : null

/** A call that runs, in words: a message by whom it goes to. */
function callDoing(tool: string, target: string | null, nameOf: NameOf): string {
  if (tool === 'send_message')
    return `messaging ${(target ? nameOf(target) : undefined) ?? 'a teammate'}`
  return describeStep(tool, argsOf(target)).doing
}

/**
 * What a running turn is at, as it follows "Working:" (BAZ-164): its model asked, reading,
 * thinking or writing, or the call that runs, with the call a script is making.
 */
export function workingOn(now: ActivityNow, nameOf: NameOf = () => undefined): string {
  if (now.at === 'summary') return 'summarizing the conversation'
  if (now.at === 'tool') {
    // Its own model is loaded first: that is what it waits for, as a reply waits for its model.
    if (now.asks?.loading)
      return modelStepLine({ at: 'loading', model: now.asks.model, ...now.asks.loading }, () => '')
    const doing = callDoing(now.tool, now.target, nameOf)
    if (now.asks) return `${doing} with ${now.asks.model}`
    return now.inside ? `${doing}, ${callDoing(now.inside.tool, now.inside.target, nameOf)}` : doing
  }
  return modelStepLine(now, (tool, target) =>
    tool === 'send_message' ? callDoing(tool, target, nameOf) : writingCall(tool, argsOf(target)),
  )
}

/**
 * An Agent's activity with the wait for its model counted on by `elapsedMs`, this page's own
 * time since the feed sent it (BAZ-164): the feed says how long the model had been waited for
 * at that moment, and sends nothing again for a second that passed.
 */
export function waitedOn(activity: AgentActivity, elapsedMs: number): AgentActivity {
  const now = activity.now
  if (!now || !('waited' in now) || now.waited === undefined) return activity
  const more = Math.floor(Math.max(0, elapsedMs) / 1000)
  return more === 0 ? activity : { ...activity, now: { ...now, waited: now.waited + more } }
}

/** Whether the feed says how long a model has been waited for: all that a page counts on. */
const saysTheWait = (activity: AgentActivity) =>
  activity.now !== null && 'waited' in activity.now && activity.now.waited !== undefined

/**
 * When each reading of an Agent's activity came, by this device's clock: the one that goes on
 * while a laptop sleeps.
 */
const receivedAt = new WeakMap<AgentActivity, number>()

function received(activities: readonly AgentActivity[]): void {
  const at = Date.now()
  for (const activity of activities) if (!receivedAt.has(activity)) receivedAt.set(activity, at)
}

/**
 * One line for an Agent. What needs the operator comes first, then work in progress, then what
 * is new since they last looked.
 */
export function agentState(
  activity: AgentActivity | undefined,
  seen: Seen | undefined,
  nameOf: NameOf = () => undefined,
): AgentState {
  if (!activity) return { kind: 'idle', text: 'Idle' }
  // One phrase wherever an Agent is blocked on the operator: "Waiting for you".
  if (activity.questions > 0) {
    return {
      kind: 'needs',
      text: `Waiting for you: ${activity.questions === 1 ? 'a question' : plural(activity.questions, 'question')}`,
    }
  }
  if (activity.approvals > 0) {
    return {
      kind: 'needs',
      text: `Waiting for you: ${activity.approvals === 1 ? 'a command' : plural(activity.approvals, 'command')} to approve`,
    }
  }
  if (activity.working) {
    // No turn: its conversation is summarized ahead of the turn that would have had to wait.
    if (activity.summarizing)
      return { kind: 'working', text: 'Working: summarizing the conversation' }
    if (!activity.now) return { kind: 'working', text: 'Working' }
    return { kind: 'working', text: `Working: ${workingOn(activity.now, nameOf)}` }
  }
  if (activity.queuePaused) return { kind: 'paused', text: 'Follow-ups paused' }
  if (seen) {
    const files = activity.results - seen.results
    if (files > 0) return { kind: 'fresh', text: plural(files, 'new file') }
    if (activity.lastActivityAt !== null && activity.lastActivityAt > seen.at) {
      return { kind: 'fresh', text: 'New activity' }
    }
  }
  return {
    kind: 'idle',
    text: activity.lastActivityAt === null ? 'No conversation yet' : 'Idle',
  }
}

/** "1 waiting · 2 working" for a Team's header; empty when everyone is idle. */
export function teamSummary(states: readonly AgentState[]): string {
  const count = (kind: AgentStateKind) => states.filter((state) => state.kind === kind).length
  return [
    count('needs') ? `${count('needs')} waiting` : null,
    count('working') ? `${count('working')} working` : null,
    count('fresh') ? `${count('fresh')} new` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * What a Team's line in the list says after its name: what its Agents are doing, or else how many
 * there are. Read aloud it says both, so that the name is never followed by a bare number.
 */
export function teamLine(states: readonly AgentState[]): { shown: string; spoken: string } {
  const agents = `${states.length} Agent${states.length === 1 ? '' : 's'}`
  const summary = teamSummary(states)
  return {
    shown: summary || agents,
    spoken: summary ? `${agents}: ${summary.replaceAll(' · ', ', ')}` : agents,
  }
}

/**
 * The Agents whose turn ended between two readings of the feed: one stopped working, or an idle
 * one's conversation or saved files moved on (a turn shorter than the time between readings).
 */
export function turnsEndedBetween(
  before: readonly AgentActivity[],
  after: readonly AgentActivity[],
): string[] {
  const known = new Map(before.map((activity) => [activity.agentId, activity]))
  return after
    .filter((now) => {
      const was = known.get(now.agentId)
      if (!was || now.working) return false
      return was.working || was.lastActivityAt !== now.lastActivityAt || was.results !== now.results
    })
    .map((now) => now.agentId)
}

interface ActivityValue {
  byAgent: ReadonlyMap<string, AgentActivity>
  stateOf: (agentId: string) => AgentState
  /** Goes up each time any Agent's turn ends: reload what a turn may have changed. */
  turnsEnded: number
  /** Goes up each time this Agent's turn ends: reload what only its turns change. */
  turnsEndedOf: (agentId: string) => number
  refresh: () => void
}

const ActivityContext = createContext<ActivityValue | null>(null)

/**
 * The same value as a store, for the parts of the page that read one thing from it: an Agent's
 * state, or how many turns ended. The feed changes about once a second while any Agent works, and
 * a long list whose every row read the whole value would be drawn again each time.
 */
interface ActivityStore {
  get: () => ActivityValue
  subscribe: (listener: () => void) => () => void
}

const ActivityStoreContext = createContext<ActivityStore | null>(null)

function createActivityStore(initial: ActivityValue): ActivityStore & {
  set: (value: ActivityValue) => void
} {
  let current = initial
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set: (value) => {
      if (value === current) return
      current = value
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

const noSubscription = () => () => {}

/**
 * What `select` reads from the feed, drawn again only when it changes (`same` says when two
 * readings are alike); `fallback` where there is no feed.
 */
export function useActivitySelect<T>(
  select: (value: ActivityValue) => T,
  same: (a: T, b: T) => boolean,
  fallback: T,
): T {
  const store = useContext(ActivityStoreContext)
  const last = useRef<{ value: ActivityValue; select: unknown; result: T } | null>(null)
  const read = () => {
    if (!store) return fallback
    const value = store.get()
    const before = last.current
    if (before && before.value === value && before.select === select) return before.result
    const next = select(value)
    const result = before && same(before.result, next) ? before.result : next
    last.current = { value, select, result }
    return result
  }
  return useSyncExternalStore(store?.subscribe ?? noSubscription, read, read)
}

const sameState = (a: AgentState | null, b: AgentState | null) =>
  a === b || (a !== null && b !== null && a.kind === b.kind && a.text === b.text)

/** One Agent's state, drawn again only when it changes. */
export function useAgentState(agentId: string | null | undefined): AgentState | null {
  const select = useCallback(
    (value: ActivityValue) => (agentId ? value.stateOf(agentId) : null),
    [agentId],
  )
  return useActivitySelect(select, sameState, null)
}

/** The states of several Agents, in their order, drawn again only when one of them changes. */
export function useAgentStates(agentIds: readonly string[]): readonly AgentState[] {
  const key = agentIds.join(' ')
  // biome-ignore lint/correctness/useExhaustiveDependencies: the ids are read through their key.
  const select = useCallback(
    (value: ActivityValue) => agentIds.map((id) => value.stateOf(id)),
    [key],
  )
  return useActivitySelect(select, sameStates, NO_STATES)
}

const NO_STATES: readonly AgentState[] = []
const sameStates = (a: readonly AgentState[], b: readonly AgentState[]) =>
  a.length === b.length && a.every((state, index) => sameState(state, b[index] ?? null))

const readTurnsEnded = (value: ActivityValue) => value.turnsEnded

/** Goes up each time any Agent's turn ends; 0 without a feed. */
export function useTurnsEnded(): number {
  return useActivitySelect(readTurnsEnded, Object.is, 0)
}

/** Goes up each time this Agent's turn ends; 0 without a feed. */
export function useTurnsEndedOf(agentId: string | null | undefined): number {
  const select = useCallback(
    (value: ActivityValue) => (agentId ? value.turnsEndedOf(agentId) : 0),
    [agentId],
  )
  return useActivitySelect(select, Object.is, 0)
}

/**
 * How many commands and tools of the Agent wait for an approval, drawn again only when that
 * changes; 0 without a feed.
 */
export function useApprovalsWaiting(agentId: string): number {
  const select = useCallback(
    (value: ActivityValue) => value.byAgent.get(agentId)?.approvals ?? 0,
    [agentId],
  )
  return useActivitySelect(select, Object.is, 0)
}

/** One Agent's raw activity, drawn again only when it changes. */
export function useAgentActivity(agentId: string | null | undefined): AgentActivity | null {
  const select = useCallback(
    (value: ActivityValue) => (agentId ? (value.byAgent.get(agentId) ?? null) : null),
    [agentId],
  )
  return useActivitySelect(select, Object.is, null)
}

/** Ask the daemon for the feed now, as after a change made here. */
export function useActivityRefresh(): () => void {
  const store = useContext(ActivityStoreContext)
  return store ? store.get().refresh : noRefresh
}

const noRefresh = () => {}

/** Whether two readings of one Agent's activity say the same. */
function sameActivity(a: AgentActivity, b: AgentActivity): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function readSeen(): Record<string, Seen> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(SEEN_KEY) ?? '{}')
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, Seen>) : {}
  } catch {
    return {}
  }
}

export function ActivityProvider({
  initial,
  openAgentId,
  names,
  children,
}: {
  /** The feed as the page was rendered. */
  initial: AgentActivity[]
  /** The Agent whose conversation is on screen: it counts as seen. */
  openAgentId: string | null
  names: ReadonlyMap<string, string>
  children: ReactNode
}) {
  const [agents, setAgents] = useState(() => {
    received(initial)
    return initial
  })
  // The time as of the last second this page counted: 0 until it counts, as when it was drawn.
  const [clock, setClock] = useState(0)
  const [seen, setSeen] = useState<Record<string, Seen> | null>(null)
  const [turnsEnded, setTurnsEnded] = useState(0)
  const [endedOf, setEndedOf] = useState<ReadonlyMap<string, number>>(() => new Map())
  const lastRef = useRef(initial)
  const live = useLive()

  const apply = useCallback((incoming: AgentActivity[]) => {
    // What did not change keeps its object, and a reading that changed nothing changes nothing:
    // the parts that read one Agent are drawn again only for that Agent.
    const before = lastRef.current
    const known = new Map(before.map((activity) => [activity.agentId, activity]))
    let changed = incoming.length !== before.length
    const next = incoming.map((activity, index) => {
      const was = known.get(activity.agentId)
      if (was && sameActivity(was, activity)) {
        if (before[index] !== was) changed = true
        return was
      }
      changed = true
      return activity
    })
    if (!changed) return
    const ended = turnsEndedBetween(before, next)
    lastRef.current = next
    received(next)
    setAgents(next)
    if (ended.length === 0) return
    setTurnsEnded((count) => count + 1)
    setEndedOf((counts) => {
      const updated = new Map(counts)
      for (const agentId of ended) updated.set(agentId, (updated.get(agentId) ?? 0) + 1)
      return updated
    })
  }, [])

  const refresh = useCallback(() => {
    api<ActivityResponse>('/api/activity')
      .then((body) => apply(body.agents))
      .catch(() => {
        // The next try comes; the rail keeps what it last knew.
      })
  }, [apply])

  useEffect(
    () => live.subscribe('activity', (event) => apply(event.agents)),
    [live.subscribe, apply],
  )

  // Without the live feed, ask every few seconds while the tab shows.
  useEffect(() => {
    if (live.connected) return
    const timer = setInterval(() => {
      if (!document.hidden) refresh()
    }, POLL_MS)
    const onVisible = () => {
      if (!document.hidden) refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh, live.connected])

  // While a model is waited for, the seconds are counted here: the feed sends none of them.
  const counting = agents.some(saysTheWait)
  useEffect(() => {
    if (!counting) return
    const timer = setInterval(() => setClock(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [counting])

  // What this browser remembers is read after hydration, so the first paint matches the server.
  useEffect(() => setSeen(readSeen()), [])

  // An Agent met for the first time has nothing new; the open conversation is always seen.
  useEffect(() => {
    if (!seen) return
    let next: Record<string, Seen> | null = null
    for (const activity of agents) {
      const current = seen[activity.agentId]
      const now = { at: activity.lastActivityAt ?? 0, results: activity.results }
      const open = activity.agentId === openAgentId && !document.hidden
      if (!current || (open && (current.at !== now.at || current.results !== now.results))) {
        next = { ...(next ?? seen), [activity.agentId]: now }
      }
    }
    if (!next) return
    setSeen(next)
    try {
      window.localStorage.setItem(SEEN_KEY, JSON.stringify(next))
    } catch {
      // Storage is unavailable: the markers last for this page only.
    }
  }, [agents, seen, openAgentId])

  const value = useMemo<ActivityValue>(() => {
    const byAgent = new Map(agents.map((activity) => [activity.agentId, activity]))
    // A reading that came after the clock last moved has waited no longer than it says.
    const counted = (activity: AgentActivity | undefined) =>
      activity && waitedOn(activity, clock - (receivedAt.get(activity) ?? clock))
    return {
      byAgent,
      stateOf: (agentId) =>
        agentState(
          counted(byAgent.get(agentId)),
          agentId === openAgentId ? undefined : seen?.[agentId],
          (id) => names.get(id),
        ),
      turnsEnded,
      turnsEndedOf: (agentId) => endedOf.get(agentId) ?? 0,
      refresh,
    }
  }, [agents, clock, seen, openAgentId, names, turnsEnded, endedOf, refresh])

  const [store] = useState(() => createActivityStore(value))
  useLayoutEffect(() => store.set(value), [store, value])

  return (
    <ActivityStoreContext.Provider value={store}>
      <ActivityContext.Provider value={value}>{children}</ActivityContext.Provider>
    </ActivityStoreContext.Provider>
  )
}

export function useActivity(): ActivityValue {
  const value = useContext(ActivityContext)
  if (!value) throw new Error('useActivity needs an ActivityProvider')
  return value
}

/** The feed when there is one: a conversation can also render on its own. */
export function useActivityOptional(): ActivityValue | null {
  return useContext(ActivityContext)
}

/** A short clock or date for "last active": 12:04 today, Tue this week, 12 Nov otherwise. */
export function shortTime(at: number, now = Date.now()): string {
  const date = new Date(at)
  const today = new Date(now)
  if (date.toDateString() === today.toDateString()) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  if (now - at < 6 * 24 * 3_600_000) return date.toLocaleDateString([], { weekday: 'short' })
  return date.toLocaleDateString([], { day: 'numeric', month: 'short' })
}
