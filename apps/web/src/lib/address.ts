// Which of Bazilion's two addresses a request came by (packages/api-types/src/public-origin.ts):
// the computer's own, on loopback, or the public one that a private gateway serves. Server only.
//
// The public address is the daemon's to know: it is a stored setting as well as a variable of the
// environment. So for a request that does not name this computer the web server asks the daemon
// whether the host it names is that address, each time: a change holds from the next request,
// and a request that names this computer costs nothing more. While the daemon does not answer
// (it is restarting), the last host it said yes to holds, so that a page on another device can
// follow an update.

import {
  DEFAULT_DAEMON_PORT,
  FORWARDING_HEADERS,
  isLoopbackHost,
  LOCAL_ADDRESS,
  type PublicAddressResponse,
  type PublicOriginConfig,
  publicOriginConfig,
} from '@bazilion/api-types'

/** What a request gets that names neither address. It is plain text: a phone shows it as it is. */
export const NOT_THIS_ADDRESS =
  'Bazilion is not set to answer at this address. On its own computer, give it this address for other devices: Setup → You and your devices, or `bazilion config set BAZILION_PUBLIC_ORIGIN https://<this name>`.'

/** What a request gets while the daemon cannot be asked and nothing is remembered of its host. */
export const DAEMON_AWAY =
  'Bazilion is starting, or its daemon does not answer: it cannot say yet whether this is its address. Try again in a moment.'

/**
 * What Tailscale Serve puts on a request that came in through Funnel, from the whole internet;
 * it removes the header from whatever a device sent, so only Funnel's own requests carry it.
 */
const FUNNEL_HEADER = 'tailscale-funnel-request'

/** What a request gets that came in through Funnel. */
export const OVER_FUNNEL =
  'Bazilion does not answer over Tailscale Funnel, which opens it to the whole internet. It is for your own devices: reach it with Tailscale Serve, and turn Funnel off on its computer.'

/** The public host the daemon last said yes to. */
let confirmed: string | null = null

/** The public address named in this server's own environment: it holds without asking. */
function namedOrigin(): string | null {
  return publicOriginConfig(process.env.BAZILION_PUBLIC_ORIGIN).origin
}

/** A public address needs a web server that only its gateway reaches (apps/cli/src/web-server.ts). */
function listensOnLoopback(): boolean {
  return isLoopbackHost(process.env.BAZILION_HOST ?? '127.0.0.1')
}

/** Whether a `Host` header names this computer. */
function namesThisComputer(host: string): boolean {
  try {
    return isLoopbackHost(new URL(`http://${host}`).hostname)
  } catch {
    return false
  }
}

/** Whether `host` is the public address's; null when the daemon cannot be asked and it is not the one remembered. */
async function daemonSaysPublic(host: string): Promise<boolean | null> {
  const daemon = process.env.BAZILION_DAEMON ?? `http://127.0.0.1:${DEFAULT_DAEMON_PORT}`
  try {
    const response = await fetch(`${daemon}/api/gateway/address?${new URLSearchParams({ host })}`)
    if (response.ok) {
      const answer = (await response.json()) as PublicAddressResponse
      if (answer.public === true) confirmed = host
      else if (confirmed === host) confirmed = null
      return answer.public === true
    }
  } catch {
    // The daemon is away: what it last said holds.
  }
  return confirmed === host ? true : null
}

/**
 * The address a request came by; `neither` when it names neither of the two; `unknown` when it
 * names another host than this computer and the daemon cannot be asked about it; `funnel` when
 * it came from the internet, which is let in at no address.
 */
export type Admission = PublicOriginConfig | 'neither' | 'unknown' | 'funnel'

/**
 * Which address a request came by.
 *  - The public one: the request names its host.
 *  - The computer itself: a loopback host, and no header of a proxy. What a gateway forwards
 *    carries one whatever host the device named (FORWARDING_HEADERS), so no other device
 *    passes as this computer.
 * What came in through Funnel is let in at neither: the address is for the owner's own devices.
 */
export async function requestAddress(request: Request): Promise<Admission> {
  if (request.headers.has(FUNNEL_HEADER)) return 'funnel'
  const host = request.headers.get('host')
  if (!host) return 'neither'
  const named = namedOrigin()
  if (named && new URL(named).host === host) return publicOriginConfig(named)
  if (namesThisComputer(host) && isLoopbackHost(new URL(request.url).hostname)) {
    return FORWARDING_HEADERS.some((name) => request.headers.has(name)) ? 'neither' : LOCAL_ADDRESS
  }
  if (named || !listensOnLoopback()) return 'neither'
  const said = await daemonSaysPublic(host)
  if (said === null) return 'unknown'
  return said ? publicOriginConfig(`https://${host}`) : 'neither'
}

/**
 * The same for a request the gateway has let in (src/start.ts lets in no other): one that names
 * this computer came by its own address, any other by the public one.
 */
export function admittedAddress(host: string | null | undefined): PublicOriginConfig {
  if (!host) return LOCAL_ADDRESS
  const named = namedOrigin()
  if (named && new URL(named).host === host) return publicOriginConfig(named)
  if (namesThisComputer(host)) return LOCAL_ADDRESS
  try {
    return publicOriginConfig(`https://${host}`)
  } catch {
    return LOCAL_ADDRESS
  }
}

/** Test-only. */
export function _resetAddressForTest(): void {
  confirmed = null
}
