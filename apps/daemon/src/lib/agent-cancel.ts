import { DomainError } from '../core/errors.ts'
import { signalLiveChange } from './live-signal.ts'

// In-memory registry of agents currently running a turn and their
// AbortControllers. The chat / scheduler / inbox-wake paths register before
// they spawn a worker; the cancel route looks the agent up and calls
// `abort()`. Doubles as the "is this agent busy?" probe the scheduler uses
// to skip overlapping inbox-wakes and triggers.
//
// Pinned to `globalThis` via a well-known Symbol so there is exactly one
// instance per process even if a bundler ever splits this module across
// chunks. Two different Map instances would make registrations invisible to
// the cancel side.

const REGISTRY_KEY = Symbol.for('bazilion.agent-cancel.registry')

/**
 * Work that holds an Agent and gives way: nobody asked for it (a summary made ahead of time),
 * so a change the owner makes to the Agent takes its place and ends it. A turn does not: it
 * finds the Agent busy, with `busy` as the reason, and waits as it would behind another turn.
 */
export interface YieldingHold {
  /** What the Agent is busy with, as a refusal says it: "summarizing its conversation". */
  busy: string
}

interface Registry {
  active: Map<string, AbortController>
  /** The holds that give way, by their controller. */
  yielding: WeakMap<AbortController, YieldingHold>
  idleWaiters: Map<string, Set<() => void>>
  /** The turns the daemon's stop cut short: their signals, which nothing else had aborted. */
  cut: WeakSet<AbortSignal>
  stopping?: boolean
  stopped?: Promise<void>
}

export class AgentTurnActiveError extends DomainError {
  readonly agentId: string

  constructor(agentId: string, busy = 'with another turn') {
    super(409, `The Agent is busy ${busy}.`, 'agent_turn_active')
    this.agentId = agentId
  }
}

function registry(): Registry {
  const g = globalThis as unknown as Record<symbol, Registry | undefined>
  let r = g[REGISTRY_KEY]
  if (!r) {
    r = {
      active: new Map(),
      yielding: new WeakMap(),
      idleWaiters: new Map(),
      cut: new WeakSet(),
    }
    g[REGISTRY_KEY] = r
  }
  return r
}

const SHUTTING_DOWN = 'daemon_shutting_down'

/**
 * Hold the Agent for a turn, or for a change that counts as one. `hold` marks work that gives
 * way; `takes` is said by a change of the owner's, which ends such work and holds the Agent in
 * its place, at once: what gave way finds it is no longer the holder (`ownsActiveAgent`) and
 * touches nothing more.
 */
export function registerAgent(
  agentId: string,
  controller: AbortController,
  options: { hold?: YieldingHold; takes?: boolean } = {},
): void {
  const state = registry()
  if (state.stopping) throw new Error(SHUTTING_DOWN)
  const holder = state.active.get(agentId)
  const yields = holder ? state.yielding.get(holder) : undefined
  if (holder && !(yields && options.takes)) throw new AgentTurnActiveError(agentId, yields?.busy)
  state.active.set(agentId, controller)
  if (options.hold) state.yielding.set(controller, options.hold)
  // What gave way hears it here, with the Agent already another's.
  holder?.abort()
  signalLiveChange()
}

/** What the Agent is held by, when that is work that gives way; undefined otherwise. */
export function yieldingHold(agentId: string): YieldingHold | undefined {
  const holder = registry().active.get(agentId)
  return holder ? registry().yielding.get(holder) : undefined
}

/** How many Agents are held by work that gives way: nothing waits for it to end. */
export function yieldingHoldCount(): number {
  const state = registry()
  let count = 0
  for (const holder of state.active.values()) if (state.yielding.has(holder)) count++
  return count
}

export function unregisterAgent(agentId: string): void {
  const state = registry()
  if (!state.active.delete(agentId)) return
  const waiters = state.idleWaiters.get(agentId)
  state.idleWaiters.delete(agentId)
  for (const resolve of waiters ?? []) resolve()
  signalLiveChange()
}

/** Let go of the Agent, when this controller is still what holds it. */
export function releaseAgent(agentId: string, controller: AbortController): void {
  if (ownsActiveAgent(agentId, controller)) unregisterAgent(agentId)
}

/** Returns true if the agent had an active turn that was aborted, false otherwise. */
export function cancelAgent(agentId: string): boolean {
  const { active } = registry()
  const c = active.get(agentId)
  if (!c) return false
  c.abort()
  // Keep the registration until runAgentTurn's finally block settles. A
  // lifecycle mutation after cancel must not race the still-unwinding worker.
  return true
}

export function isActiveAgent(agentId: string): boolean {
  return registry().active.has(agentId)
}

/** How many Agents have a turn, or a change that counts as one, running now. */
export function activeTurnCount(): number {
  return registry().active.size
}

/** True while this controller is the Agent's active turn, not a later turn of the same Agent. */
export function ownsActiveAgent(agentId: string, controller: AbortController): boolean {
  return registry().active.get(agentId) === controller
}

/** Fence new admissions and settle every registered turn before daemon-owned resources/DB close. */
export function stopAgentTurns(): Promise<void> {
  const state = registry()
  if (state.stopped) return state.stopped
  state.stopping = true
  const active = [...state.active]
  // Install waiters before abort: a synchronous abort handler may release its registration.
  state.stopped = Promise.all(active.map(([agentId]) => waitForAgentIdle(agentId))).then(() => {})
  for (const [, controller] of active) {
    // One the owner stopped a moment ago, and that still unwinds, is theirs to have stopped.
    if (!controller.signal.aborted) state.cut.add(controller.signal)
    controller.abort()
  }
  return state.stopped
}

/**
 * Whether it was the daemon's stop that cut this turn short, and nobody's Stop before it. Said of
 * the turn, not of the moment: `isStopping()` asked while a turn unwinds answers for a stop that
 * came after the turn was stopped, or after it ended.
 */
export function wasCutByStop(signal: AbortSignal): boolean {
  return registry().cut.has(signal)
}

/** How a turn was ended from outside: cut by the daemon's stop, or stopped by somebody. */
export type Halt = 'cut' | 'stopped'

/** How the turn of this signal was ended from outside, if it was. */
export function haltOfSignal(signal: AbortSignal): Halt | null {
  if (!signal.aborted) return null
  return wasCutByStop(signal) ? 'cut' : 'stopped'
}

/** Resolve when an existing cross-source turn releases this Agent. */
function waitForAgentIdle(agentId: string): Promise<void> {
  const state = registry()
  if (!state.active.has(agentId)) return Promise.resolve()
  return new Promise((resolve) => {
    const waiters = state.idleWaiters.get(agentId) ?? new Set()
    waiters.add(resolve)
    state.idleWaiters.set(agentId, waiters)
  })
}

/**
 * Run a change to an Agent (archive, compaction, browser reset, a new conversation, …) as its
 * active work: it is refused while a turn runs, and a turn that starts meanwhile is refused as
 * busy, so the scheduler and the follow-up queue skip the Agent until it ends.
 */
export async function runAgentLifecycleMutation<T>(
  agentId: string,
  mutation: () => T | Promise<T>,
): Promise<T> {
  // What the owner changes comes before work nobody asked for.
  registerAgent(agentId, new AbortController(), { takes: true })
  try {
    return await mutation()
  } finally {
    unregisterAgent(agentId)
  }
}

export function isAgentTurnActiveError(error: unknown, agentId: string): boolean {
  return error instanceof AgentTurnActiveError && error.agentId === agentId
}

/**
 * Whether the daemon has begun to stop. What hears a turn's signal at the moment it is aborted
 * tells the daemon's stop from the owner's Stop by this; what asks later, once the turn has
 * unwound, asks `wasCutByStop`.
 */
export function isStopping(): boolean {
  return registry().stopping === true
}

/** Tests that stop the daemon's turns and go on: as before the stop. */
export function _resetAgentTurnsForTest(): void {
  const state = registry()
  state.active.clear()
  state.idleWaiters.clear()
  state.stopping = false
  state.stopped = undefined
}

/** registerAgent's refusal once the daemon has begun to shut down. */
export function isShuttingDownError(error: unknown): boolean {
  return error instanceof Error && error.message === SHUTTING_DOWN
}
