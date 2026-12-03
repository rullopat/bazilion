// Check a URL before the browser navigates to it. All browser traffic goes
// through the SSRF proxy (`proxy.ts`), but schemes such as file: never reach a
// proxy, and a private http(s) target gets a clear error here instead of a
// bare proxy refusal. `allowPrivate` (BAZILION_BROWSER_ALLOW_PRIVATE_NETWORK) skips it.

import { lookup as dnsLookup } from 'node:dns/promises'
import { DEFAULT_DAEMON_PORT, DEFAULT_WEB_PORT } from '@bazilion/api-types'
import { isBlockedHostname, isPrivateIpAddress } from '../../runtime/tools/web-ssrf.ts'
import { publicOrigin } from '../public-origin.ts'

/**
 * Schemes that stay inside the browser and never touch the disk or network.
 * `file:` is deliberately NOT here — it reads local disk and must be blocked.
 */
const SAFE_NON_HTTP_SCHEMES = new Set(['about:', 'data:', 'blob:'])

/**
 * Decide whether a URL must be blocked. Returns a reason string when blocked,
 * or `null` when the request may proceed. Only http(s) reach the IP checks;
 * other schemes are allowed only if they're known-safe in-browser ones —
 * `file:`, `chrome:`, `view-source:`, etc. are blocked so the browser can't be
 * pointed at local disk or privileged pages.
 */
export async function browserBlockReason(
  rawUrl: string,
  allowPrivate: boolean,
): Promise<string | null> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null // let Playwright reject malformed URLs itself
  }
  // Bazilion's own pages, whatever is allowed: in the owner's Chrome they are signed in as the
  // owner, and would let an Agent allow its own commands or change where they run.
  if (isBazilionAddress(url)) return `blocked: ${url.host} is Bazilion itself`
  if (allowPrivate) return null
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return SAFE_NON_HTTP_SCHEMES.has(url.protocol) ? null : `blocked URL scheme: ${url.protocol}`
  }

  const host = url.hostname
  if (isBlockedHostname(host)) return `blocked hostname: ${host}`
  if (isPrivateIpAddress(host)) return `blocked private IP literal: ${host}`

  // Hostname → resolve and re-check every address (anti-rebinding).
  try {
    const results = await dnsLookup(host, { all: true })
    for (const r of results) {
      if (isPrivateIpAddress(r.address)) {
        return `${host} resolves to private IP ${r.address}`
      }
    }
  } catch {
    // Resolution failure: let the browser surface its own DNS error rather
    // than masking it as an SSRF block.
    return null
  }
  return null
}

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0'])

/**
 * Whether a URL is Bazilion's own web UI or daemon: a loopback address on one of their ports, or
 * the address other devices reach Bazilion at.
 */
export function isBazilionAddress(url: URL, env: NodeJS.ProcessEnv = process.env): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const host = url.hostname.toLowerCase()
  const loopback =
    LOOPBACK_NAMES.has(host) || host.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(host)
  if (loopback) {
    const port = url.port || (url.protocol === 'https:' ? '443' : '80')
    const own = [
      env.BAZILION_PORT ?? String(DEFAULT_WEB_PORT),
      env.BAZILION_DAEMON_PORT ?? String(DEFAULT_DAEMON_PORT),
    ]
    if (own.includes(port)) return true
  }
  let origin: string | null = null
  try {
    origin = publicOrigin(env)
  } catch {
    // No database to read the stored address from (a test): there is none.
  }
  return origin !== null && new URL(origin).origin === url.origin
}
