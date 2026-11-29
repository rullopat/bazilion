// Which release is out, and an update on its way (BAZ-113): what GET /api/update answers, kept
// current by the live feed's `update` event. While an update is on its way the daemon goes away
// and comes back, so this asks every two seconds until an answer says how it went. When the new
// release is the one that answers and this page is the old one's, it reloads itself.

import type { StartUpdateRequest, UpdateStatus } from '@bazilion/api-types'
import { useEffect, useSyncExternalStore } from 'react'
import { api } from './api'
import { isServerUpdated } from './build'
import { useLive } from './live'

/** How often the page asks while an update is on its way. */
const FOLLOW_MS = 2_000

interface Store {
  /** Null until the daemon has answered once. */
  status: UpdateStatus | null
  /** The release an update is installing; set from the first sign of one until it ends. */
  following: string | null
  /** While following: the server does not answer (it is restarting). */
  away: boolean
}

let store: Store = { status: null, following: null, away: false }
const listeners = new Set<() => void>()

function set(change: Partial<Store>): void {
  store = { ...store, ...change }
  for (const listener of listeners) listener()
}

/** An answer of the daemon: the page follows an update from its first sign to its outcome. */
export function noteUpdateStatus(status: UpdateStatus): void {
  // An answer that was overtaken on its way (a live event from before a request's answer).
  if (store.status && status.revision < store.status.revision) return
  const followed = store.following
  if (status.phase !== 'idle') {
    set({ status, away: false, following: status.target ?? followed })
    return
  }
  // The update this page followed is over. The release it installed runs: a page of the
  // previous release loads the new one (what was typed and not sent is kept, as for any
  // reload). A page that is the new release's already (it was loaded since) stays. Otherwise
  // the outcome, in `status.last`, says why not.
  if (followed !== null && status.current === followed && isServerUpdated()) {
    set({ status, away: true })
    window.location.reload()
    return
  }
  set({ status, away: false, following: null })
}

async function ask(): Promise<void> {
  try {
    noteUpdateStatus(await api<UpdateStatus>('/api/update'))
  } catch {
    // No answer: while an update is on its way, that is Bazilion restarting.
    if (store.following) set({ away: true })
  }
}

export function useUpdateStore(): Store {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => store,
    () => store,
  )
}

/** The status the page was rendered with, until the daemon says more. */
export function useUpdateStatus(initial?: UpdateStatus | null): UpdateStatus | null {
  return useUpdateStore().status ?? initial ?? null
}

/** Ask the registry now. */
export async function checkForUpdate(): Promise<void> {
  noteUpdateStatus(await api<UpdateStatus>('/api/update/check', { method: 'POST' }))
}

/** Update to the release the person was shown. */
export async function startUpdate(version: string): Promise<void> {
  const body: StartUpdateRequest = { version }
  noteUpdateStatus(await api<UpdateStatus>('/api/update', { method: 'POST', body }))
}

/** Give up an update that still waits for turns. */
export async function cancelUpdate(): Promise<void> {
  noteUpdateStatus(await api<UpdateStatus>('/api/update', { method: 'DELETE' }))
}

/** The outcome has been read. */
export async function dismissUpdateOutcome(): Promise<void> {
  noteUpdateStatus(await api<UpdateStatus>('/api/update/seen', { method: 'POST' }))
}

/** Whether the daemon looks for new releases by itself. */
export async function setUpdateChecks(on: boolean): Promise<void> {
  await api('/api/config/fields/BAZILION_UPDATE_CHECK', {
    method: 'PUT',
    body: { value: on ? 'true' : 'false' },
  })
  await ask()
}

/**
 * Mounted once: hears the live feed, asks once when the page opens (the feed is closed until
 * setup is complete), and follows an update that is on its way.
 */
export function UpdateWatcher({ enabled }: { enabled: boolean }) {
  // `subscribe` stays the same function while the feed comes and goes: subscribing again would
  // replay the last event it kept, from before an update began.
  const { subscribe } = useLive()
  const { following } = useUpdateStore()

  useEffect(() => {
    if (!enabled) return
    void ask()
    return subscribe('update', (event) => {
      // The end of an update this page follows is asked for instead: the answer also says
      // which build the server is, which the live feed does not, and so whether to reload.
      if (store.following && event.status.phase === 'idle') void ask()
      else noteUpdateStatus(event.status)
    })
  }, [enabled, subscribe])

  useEffect(() => {
    if (!enabled || !following) return
    const timer = window.setInterval(() => void ask(), FOLLOW_MS)
    return () => window.clearInterval(timer)
  }, [enabled, following])

  return null
}

/** Test-only. */
export function _resetUpdateForTest(): void {
  store = { status: null, following: null, away: false }
}
