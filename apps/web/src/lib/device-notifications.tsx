// Notifications on this device: when an Agent starts waiting for the owner (a question, a command
// to approve), ends a turn of a conversation with them or ends a schedule's run. Off until turned on from the session
// menu or Setup → You and your devices, which asks the browser's permission. Where the browser has a push
// service, the daemon sends them and they arrive also while Bazilion is closed (BAZ-116); where
// it has none, an open page shows them itself, for what waits. The choice is kept in this browser.

import type { AttentionItem, PushState, PushSubscribeRequest } from '@bazilion/api-types'
import { useRouter } from '@tanstack/react-router'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { api } from './api'
import { useLive } from './live'

const KEY = 'bz_notify'
const REACH_KEY = 'bz_notify_reach'
const CHANGED = 'bz-notify-change'
/** A burst (several Agents at once) shows at most this many notifications. */
const MAX_AT_ONCE = 3
const WORKER = '/sw.js'

export type NotificationsState =
  /** The browser has no notifications here (an http:// address other than this computer). */
  | 'unsupported'
  /** An iPhone or iPad has them for Bazilion on the Home Screen only, not in a browser tab. */
  | 'install'
  /** The browser refuses them for this site; only its site settings can change that. */
  | 'blocked'
  | 'off'
  | 'on'

/**
 * How they arrive: sent by the daemon, also while Bazilion is closed; shown by an open page; or
 * by an open page while the browser's push service is asked for the first.
 */
export type NotificationsReach = 'closed' | 'asking' | 'open'

/** An iPhone or an iPad, which calls itself a Mac. */
function appleTouch(userAgent: string, touchPoints: number): boolean {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1)
}

function read(): NotificationsState {
  if (typeof window === 'undefined') return 'unsupported'
  if (!('Notification' in window) || !window.isSecureContext)
    return window.isSecureContext && appleTouch(navigator.userAgent, navigator.maxTouchPoints)
      ? 'install'
      : 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  let chosen = false
  try {
    chosen = window.localStorage.getItem(KEY) === 'on'
  } catch {
    chosen = false
  }
  return chosen && Notification.permission === 'granted' ? 'on' : 'off'
}

/** The subscription being asked for, if one is: a browser's first can take half a minute. */
let asking: Promise<boolean> | null = null

function readReach(): NotificationsReach {
  return asking ? 'asking' : readStoredReach()
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGED, onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener(CHANGED, onChange)
    window.removeEventListener('storage', onChange)
  }
}

function store(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Storage is unavailable: the choice lasts for this page only.
  }
  window.dispatchEvent(new Event(CHANGED))
}

/** Whether notifications are on in this browser; the server renders "off". */
export function useNotificationsState(): NotificationsState {
  return useSyncExternalStore(subscribe, read, () => 'off')
}

/** How this browser's notifications arrive; the server renders "open". */
export function useNotificationsReach(): NotificationsReach {
  return useSyncExternalStore(subscribe, readReach, () => 'open')
}

/** A key as the daemon gives it (base64url), as the bytes a browser subscribes with. */
export function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const binary = atob(key.replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** Whether a subscription was made with this key: one made with another is never delivered to. */
export function sameKey(held: ArrayBuffer | null | undefined, key: string): boolean {
  if (!held) return false
  const mine = new Uint8Array(held)
  const theirs = keyBytes(key)
  return mine.length === theirs.length && mine.every((byte, index) => byte === theirs[index])
}

/** What the device is listed as: "Chrome on Android", "Bazilion app on iPhone". */
export function deviceLabel(userAgent: string, touchPoints: number, installed: boolean): string {
  const system = /iPhone|iPod/.test(userAgent)
    ? 'iPhone'
    : /iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1)
      ? 'iPad'
      : /Android/.test(userAgent)
        ? 'Android'
        : /Macintosh|Mac OS X/.test(userAgent)
          ? 'Mac'
          : /Windows/.test(userAgent)
            ? 'Windows'
            : /CrOS/.test(userAgent)
              ? 'ChromeOS'
              : /Linux/.test(userAgent)
                ? 'Linux'
                : ''
  const browser = installed
    ? 'Bazilion app'
    : /Edg\//.test(userAgent)
      ? 'Edge'
      : /OPR\//.test(userAgent)
        ? 'Opera'
        : /SamsungBrowser/.test(userAgent)
          ? 'Samsung Internet'
          : /Firefox|FxiOS/.test(userAgent)
            ? 'Firefox'
            : /Chrome|Chromium|CriOS/.test(userAgent)
              ? 'Chrome'
              : /Safari/.test(userAgent)
                ? 'Safari'
                : 'A browser'
  return system ? `${browser} on ${system}` : browser
}

function installed(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

/**
 * Have the browser's push service deliver for this Bazilion, and tell the daemon where. False
 * when the browser has no push service (or it does not answer): an open page then notifies.
 */
async function subscribeThisBrowser(): Promise<boolean> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false
  try {
    const registration = await navigator.serviceWorker.register(WORKER)
    await navigator.serviceWorker.ready
    const { publicKey } = await api<PushState>('/api/push')
    let subscription = await registration.pushManager.getSubscription()
    // Made with another key (another home, a restored one): this Bazilion could not send to it.
    if (subscription && !sameKey(subscription.options.applicationServerKey, publicKey)) {
      await subscription.unsubscribe()
      subscription = null
    }
    // No limit of ours on how long this takes: a browser that never asked before first signs
    // on to its push service, which took Chrome half a minute when it was tried.
    subscription ??= await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(publicKey),
    })
    const { endpoint, keys } = subscription.toJSON()
    if (!endpoint || !keys?.p256dh || !keys.auth) return false
    await api('/api/push/devices', {
      body: {
        endpoint,
        keys: { p256dh: keys.p256dh, auth: keys.auth },
        label: deviceLabel(navigator.userAgent, navigator.maxTouchPoints, installed()),
      } satisfies PushSubscribeRequest,
    })
    return true
  } catch {
    return false
  }
}

async function unsubscribeThisBrowser(): Promise<void> {
  try {
    await api('/api/push/devices/current', { method: 'DELETE' })
  } catch {
    // The daemon is away: its copy goes when the push service says the subscription is no more.
  }
  try {
    const registration = await navigator.serviceWorker?.getRegistration(WORKER)
    await (await registration?.pushManager.getSubscription())?.unsubscribe()
  } catch {
    // No push service here.
  }
}

/**
 * Ask the push service, once at a time, and keep the answer: until it comes the reach reads
 * "asking", and an open page goes on notifying.
 */
function ask(): Promise<boolean> {
  asking ??= subscribeThisBrowser().then(async (reached) => {
    asking = null
    // Turned off while the push service was still being asked: what it gave is given back.
    if (reached && read() !== 'on') {
      await unsubscribeThisBrowser()
      store(REACH_KEY, 'open')
      return false
    }
    // Stored either way, so that every reader hears the asking is over.
    store(REACH_KEY, reached ? 'closed' : readStoredReach())
    return reached
  })
  window.dispatchEvent(new Event(CHANGED))
  return asking
}

function readStoredReach(): 'closed' | 'open' {
  try {
    return window.localStorage.getItem(REACH_KEY) === 'closed' ? 'closed' : 'open'
  } catch {
    return 'open'
  }
}

/**
 * Ask the browser's permission (it must follow a click) and turn notifications on if granted.
 * They are on from then; that they also arrive while Bazilion is closed follows when the
 * browser's push service has answered.
 */
export async function turnNotificationsOn(): Promise<NotificationsState> {
  const before = read()
  if (before === 'unsupported' || before === 'install') return before
  const permission =
    Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
  store(KEY, permission === 'granted' ? 'on' : 'off')
  if (permission === 'granted') void ask()
  return read()
}

export async function turnNotificationsOff(): Promise<void> {
  store(KEY, 'off')
  store(REACH_KEY, 'open')
  await unsubscribeThisBrowser()
}

/**
 * For a browser that is notified by an open page only: have its push service deliver too, so
 * that notifications arrive while Bazilion is closed. False when it has none. Asked for by the
 * owner, never done by itself: it is what brings a service of the browser's maker in.
 */
export function reachWhileClosed(): Promise<boolean> {
  return read() === 'on' ? ask() : Promise.resolve(false)
}

/**
 * At page load, for a browser that is notified while closed: the daemon (still) knows where to
 * send. A browser that logged in again, a home that was restored, a push service that gave
 * another address. One that could not be reached this time is tried again at the next load.
 */
export async function keepSubscription(): Promise<void> {
  if (read() !== 'on' || readStoredReach() !== 'closed') return
  const kept = await subscribeThisBrowser()
  // Turned off while the daemon was being told: it is told again that this browser is out.
  if (kept && read() !== 'on') await unsubscribeThisBrowser()
}

/** The items that started waiting since `known`, oldest first, at most a few. */
export function newlyWaiting(
  known: ReadonlySet<string>,
  waiting: readonly AttentionItem[],
): AttentionItem[] {
  return waiting
    .filter((item) => !known.has(item.key))
    .toSorted((a, b) => a.occurredAt - b.occurredAt)
    .slice(0, MAX_AT_ONCE)
}

/**
 * Rendered once, inside the live feed's provider: keeps this browser's subscription, opens what a
 * tapped notification names, and shows the notifications itself where the daemon cannot send them.
 */
export function DeviceNotifier({ enabled }: { enabled: boolean }) {
  const live = useLive()
  const router = useRouter()
  const known = useRef<Set<string> | null>(null)

  useEffect(() => {
    if (enabled) void keepSubscription()
  }, [enabled])

  // A notification tapped while this page is open: the service worker names the conversation.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.serviceWorker) return
    const onMessage = (event: MessageEvent<{ type?: unknown; url?: unknown }>) => {
      const { type, url } = event.data ?? {}
      if (type !== 'bazilion-open' || typeof url !== 'string' || !url.startsWith('/')) return
      // As the service worker checks it: a path of this site, read as the browser reads it.
      const target = new URL(url, window.location.origin)
      if (target.origin !== window.location.origin) return
      void router.navigate({ href: target.pathname + target.search + target.hash })
    }
    navigator.serviceWorker.addEventListener('message', onMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onMessage)
  }, [router])

  useEffect(
    () =>
      live.subscribe('attention', (event) => {
        const first = known.current === null
        const fresh = first ? [] : newlyWaiting(known.current ?? new Set(), event.waiting)
        // What already waited when the page opened is on screen; only later arrivals notify.
        known.current = new Set(event.waiting.map((item) => item.key))
        // With a push service the daemon sends them, and the service worker shows them.
        if (fresh.length === 0 || read() !== 'on' || readReach() === 'closed') return
        // One tab notifies, and only when the operator is not looking at Bazilion.
        if (!live.isLeader() || live.anyTabFocused()) return
        for (const item of fresh) {
          let notification: Notification
          try {
            notification = new Notification(item.title, {
              body: item.diagnostic,
              tag: item.key,
              icon: '/icon-192.png',
            })
          } catch {
            // Some browsers (Chrome on Android) show notifications only from a service worker.
            return
          }
          notification.onclick = () => {
            window.focus()
            notification.close()
            void router.navigate({ href: item.href })
          }
        }
      }),
    [live.subscribe, live.isLeader, live.anyTabFocused, router],
  )
  return null
}
