// One notification to one browser: encrypted for it, signed as this Bazilion, handed to the
// push service whose address the browser gave.

import type { PushMessage } from '@bazilion/api-types'
import { guardedFetch } from '../../runtime/tools/web-ssrf.ts'
import { encryptPushMessage, pushReceiver } from './encrypt.ts'
import { type VapidKeys, vapidAuthorization } from './vapid.ts'

/** How long the daemon waits for a push service to answer. */
const ANSWER_MS = 15_000

export interface PushTarget {
  endpoint: string
  p256dh: string
  auth: string
}

export interface PushDelivery {
  /** How long the push service keeps the message for a device that is off, in seconds. */
  ttlSeconds: number
  /**
   * A message that takes the place of an undelivered one with the same topic. At most 32
   * characters of the base64url alphabet (RFC 8030).
   */
  topic?: string
}

export type PushResult =
  | { ok: true }
  /** `gone`: the push service no longer knows the subscription, so it never will again. */
  | { ok: false; gone: boolean; error: string }

/**
 * Where messages go out. Tests put a stand-in push service here: `fetchImpl` in place of the
 * network, and `allowPrivate` so that its made-up host names are not looked up.
 */
export const pushTransport: {
  fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>
  allowPrivate?: boolean
} = {}

/** Why an address is not one to send to, or null. A push service is always reached over HTTPS. */
export function pushEndpointProblem(endpoint: unknown): string | null {
  if (typeof endpoint !== 'string' || endpoint.length === 0) return 'endpoint is required'
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return 'endpoint is not an address'
  }
  if (url.protocol !== 'https:') return 'endpoint must be an https address'
  if (url.username || url.password) return 'endpoint must not carry credentials'
  return null
}

export async function sendPush(
  keys: VapidKeys,
  target: PushTarget,
  message: PushMessage,
  delivery: PushDelivery,
): Promise<PushResult> {
  const problem = pushEndpointProblem(target.endpoint)
  if (problem) return { ok: false, gone: false, error: problem }
  let body: Buffer
  try {
    body = encryptPushMessage(Buffer.from(JSON.stringify(message), 'utf8'), pushReceiver(target))
  } catch (error) {
    return { ok: false, gone: false, error: error instanceof Error ? error.message : String(error) }
  }
  let release: (() => Promise<void>) | undefined
  try {
    // The address came from a browser: it is resolved here, refused when private, and the
    // request goes to the address that was checked. A push service does not redirect.
    const fetched = await guardedFetch({
      url: target.endpoint,
      maxRedirects: 0,
      timeoutMs: ANSWER_MS,
      ...(pushTransport.fetchImpl ? { fetchImpl: pushTransport.fetchImpl } : {}),
      ...(pushTransport.allowPrivate ? { allowPrivate: true } : {}),
      init: {
        method: 'POST',
        headers: {
          authorization: vapidAuthorization(keys, target.endpoint),
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: String(Math.max(0, Math.floor(delivery.ttlSeconds))),
          // The device is woken for it: someone is being waited for.
          urgency: 'high',
          ...(delivery.topic ? { topic: delivery.topic } : {}),
        },
        body: new Uint8Array(body),
      },
    })
    release = fetched.release
    const { status } = fetched.response
    if (status >= 200 && status < 300) return { ok: true }
    // RFC 8030: 404 and 410 say the subscription is no more.
    if (status === 404 || status === 410)
      return { ok: false, gone: true, error: 'the browser no longer has this subscription' }
    const said = (await fetched.response.text().catch(() => '')).replace(/\s+/g, ' ').trim()
    return {
      ok: false,
      gone: false,
      error: `the push service answered ${status}${said ? `: ${said.slice(0, 200)}` : ''}`,
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { ok: false, gone: false, error: `the push service was not reached (${reason})` }
  } finally {
    await release?.()
  }
}
