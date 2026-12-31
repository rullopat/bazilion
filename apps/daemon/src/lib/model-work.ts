// Which providers' models are being sent requests now: by a turn or a helper (its model, and the
// fallback it may move to), by a conversation being compacted, by a summary being made ahead of
// time. A model on the owner's own server answers one request after another, so work nobody
// asked for asks here whether that server is free before it starts, and hears what starts there
// afterwards, to give way to it.
//
// Kept apart from the Agents' registrations (agent-cancel.ts), which say something else: a
// helper holds no Agent, a change to an Agent sends no model anything, and a turn's fallback
// may be another provider's.

import { parseModelString } from '../core/providers.ts'

interface State {
  /** The providers of each piece of work that runs. */
  running: Set<ReadonlySet<string>>
  listeners: Set<(providers: ReadonlySet<string>) => void>
}

// One state per process, whatever a bundler makes of this module.
const STATE_KEY = Symbol.for('bazilion.model-work')

function state(): State {
  const g = globalThis as unknown as Record<symbol, State | undefined>
  let current = g[STATE_KEY]
  if (!current) {
    current = { running: new Set(), listeners: new Set() }
    g[STATE_KEY] = current
  }
  return current
}

/** The provider of a model named `provider:model`; null for a name that is none. */
export function providerOf(model: string | null | undefined): string | null {
  if (!model) return null
  try {
    return parseModelString(model).providerName
  } catch {
    return null
  }
}

/**
 * Work starts that sends these models requests (`provider:model` each; one that is no model's
 * name counts for nothing). The function returned ends it, once.
 */
export function modelWorkStarts(models: ReadonlyArray<string | null | undefined>): () => void {
  const current = state()
  const providers: ReadonlySet<string> = new Set(
    models.map(providerOf).filter((name): name is string => name !== null),
  )
  current.running.add(providers)
  for (const listener of current.listeners) {
    try {
      listener(providers)
    } catch (error) {
      console.warn(`A listener to the models' work failed: ${(error as Error).message}`)
    }
  }
  return () => {
    current.running.delete(providers)
  }
}

/** Whether anything sends this provider's models requests now. */
export function providerAtWork(provider: string): boolean {
  for (const providers of state().running) if (providers.has(provider)) return true
  return false
}

/** Hear work start, with the providers it is on; the function returned stops listening. */
export function onModelWork(listener: (providers: ReadonlySet<string>) => void): () => void {
  const current = state()
  current.listeners.add(listener)
  return () => {
    current.listeners.delete(listener)
  }
}

/** Tests that leave work running and go on: as when nothing runs. */
export function _resetModelWorkForTest(): void {
  state().running.clear()
}
