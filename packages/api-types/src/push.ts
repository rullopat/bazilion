// Notifications while Bazilion is closed (web push, BAZ-116): the browsers that asked for them,
// and what one notification carries.

/** One browser that gets notifications: a phone's installed Bazilion, a desktop browser. */
export interface PushDevice {
  id: string
  /** Which browser and system, as its User-Agent says: "Chrome on Android". */
  label: string
  createdAt: number
  /** When a notification last reached its push service; null before the first. */
  lastSentAt: number | null
  /** Why the last one was not taken, when it was not. */
  lastError: string | null
  /** The browser that asks. */
  current: boolean
}

/** GET /api/push */
export interface PushState {
  /**
   * The key a browser subscribes with (VAPID, base64url). Only its holder, this Bazilion, can
   * send to a subscription made with it.
   */
  publicKey: string
  devices: PushDevice[]
}

/** POST /api/push/devices: what `PushSubscription.toJSON()` gives. */
export interface PushSubscribeRequest {
  endpoint: string
  keys: { p256dh: string; auth: string }
  /** What the browser calls itself: "Chrome on Android". */
  label: string
}

/** What the service worker is sent, and shows. */
export interface PushMessage {
  title: string
  body: string
  /** A later notification with the same tag takes the place of the earlier one. */
  tag: string
  /** Where a tap leads, a path of the web UI. */
  url: string
}

/** POST /api/push/test */
export interface PushTestResponse {
  /** Devices whose push service took the test notification. */
  sent: number
  failed: Array<{ id: string; label: string; error: string }>
}

/**
 * How often a page that has the focus says so again. The daemon believes it for a little over
 * two of these, so that a page that vanished (a closed lid, a phone in a pocket) stops counting.
 */
export const PRESENCE_REPEAT_MS = 30_000

/** POST /api/presence: whether a Bazilion page of this browser has the focus. */
export interface PresenceRequest {
  focused: boolean
}
