// "Something the live feed shows may have changed." The question and approval registries, turn
// start and end, and Attention acknowledgements raise it so the feed answers at once; it imports
// nothing, so any module can raise it without an import cycle.

const listeners = new Set<() => void>()
const activityListeners = new Set<() => void>()

function tell(heard: ReadonlySet<() => void>): void {
  // A listener's failure is its own: whatever raised the signal goes on, and the others hear it.
  for (const listener of heard) {
    try {
      listener()
    } catch (error) {
      console.warn(`A listener to the live feed's changes failed: ${(error as Error).message}`)
    }
  }
}

export function signalLiveChange(): void {
  tell(listeners)
}

export function onLiveChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * "What a working Agent is at has changed", and nothing else (BAZ-164): its model reads on,
 * thinks, writes. It comes several times for each request of a turn, so only the feed's activity
 * hears it: what waits for a turn to end, or for the owner, has nothing to look at.
 */
export function signalActivityChange(): void {
  tell(activityListeners)
}

export function onActivityChange(listener: () => void): () => void {
  activityListeners.add(listener)
  return () => activityListeners.delete(listener)
}
