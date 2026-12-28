// The address other devices reach Bazilion at (docs/private-gateway.md): one HTTPS origin that a
// private gateway (Tailscale Serve) serves in front of the loopback web UI. It is
// BAZILION_PUBLIC_ORIGIN in the daemon's environment, else the stored setting of that name, which
// Setup → You and your devices and `bazilion config set` write: the Bazilion app and the services start with an
// environment of their own, so a stored one is the only way to tell them.
//
// The computer itself always has its loopback address too. Which of the two a browser used
// decides its cookies, and only the web server sees the host a browser named, so it says so
// (ADDRESS_HEADER).

import {
  ADDRESS_HEADER,
  ADDRESS_PUBLIC,
  isLoopbackHost,
  LOCAL_ADDRESS,
  type PublicOriginConfig,
  publicOriginConfig,
} from '@bazilion/api-types'
import type { Context } from 'hono'
import { type BazilionDb, openConfig } from '../core/index.ts'
import { getCtx } from './ctx.ts'

export const PUBLIC_ORIGIN_SETTING = 'BAZILION_PUBLIC_ORIGIN'

/** Where this daemon listens (src/index.ts reads the same). */
function daemonHost(env: NodeJS.ProcessEnv): string {
  return env.BAZILION_DAEMON_HOST ?? '127.0.0.1'
}

/**
 * Why a public address cannot be honoured by this daemon, or null. What a gateway serves must be
 * reachable through that gateway alone: a daemon that listens beyond this computer is not.
 */
export function publicOriginRefusal(env: NodeJS.ProcessEnv = process.env): string | null {
  return isLoopbackHost(daemonHost(env))
    ? null
    : `${PUBLIC_ORIGIN_SETTING} requires the daemon to bind loopback only (BAZILION_DAEMON_HOST is ${daemonHost(env)})`
}

/**
 * `raw` as the HTTPS origin a browser would name in a request, or why it is not one. What is
 * typed with capitals, with the usual port, with a dot after the name or in another script than
 * Latin is the same address: it is stored as the browser writes it, since the host of a request
 * is compared with it letter for letter. This computer's own names are refused.
 */
export function checkPublicOrigin(raw: string): { origin: string } | { error: string } {
  const notAnAddress = {
    error: `${PUBLIC_ORIGIN_SETTING} must be an exact HTTPS address with nothing after the name, such as https://bazilion.example.ts.net`,
  }
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return notAnAddress
  }
  const hostname = url.hostname.replace(/\.$/, '')
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    !hostname
  ) {
    return notAnAddress
  }
  if (isLoopbackHost(hostname) || hostname.endsWith('.localhost') || /^127\./.test(hostname)) {
    return {
      error: `${PUBLIC_ORIGIN_SETTING} is the address other devices use: this computer's own (${hostname}) always works and is not set`,
    }
  }
  // The rule the daemon and the web server share has the last word.
  const origin = publicOriginConfig(`https://${hostname}${url.port ? `:${url.port}` : ''}`).origin
  return origin ? { origin } : notAnAddress
}

/**
 * The public address in effect, or null: the environment's, else the stored one. A stored one
 * counts only for a daemon on loopback (one in the environment stops any other from starting).
 */
export function publicOrigin(env: NodeJS.ProcessEnv = process.env, db?: BazilionDb): string | null {
  const named = env[PUBLIC_ORIGIN_SETTING]?.trim()
  if (named) return publicOriginConfig(named).origin
  if (publicOriginRefusal(env)) return null
  const stored = openConfig(db ?? getCtx().db)
    .get(PUBLIC_ORIGIN_SETTING)
    ?.trim()
  if (!stored) return null
  const checked = checkPublicOrigin(stored)
  return 'origin' in checked ? checked.origin : null
}

/** Whether `host` (a name, with its port when it has one) is the public address's. */
export function isPublicHost(host: string, env?: NodeJS.ProcessEnv, db?: BazilionDb): boolean {
  const origin = publicOrigin(env, db)
  return origin !== null && new URL(origin).host === host
}

/**
 * The address a request came by: the public one when the web server says so and there is one,
 * else the computer's own. A client of the daemon itself that claims the public address gains
 * nothing by it: the claim only chooses the names and flags of the cookies it is answered with.
 */
export function requestAddress(c: Context): PublicOriginConfig {
  if (c.req.header(ADDRESS_HEADER) !== ADDRESS_PUBLIC) return LOCAL_ADDRESS
  const origin = publicOrigin()
  return origin ? publicOriginConfig(origin) : LOCAL_ADDRESS
}
