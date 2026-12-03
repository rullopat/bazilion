// The gateway boundary. TanStack Start runs this middleware for every request it handles: pages,
// the /api/* forwarder and server functions alike, so each check below exists once. A request is
// let in by one of Bazilion's two addresses (lib/address.ts), and checked by that address's rules.

import type { PublicOriginConfig } from '@bazilion/api-types'
import { createMiddleware, createStart } from '@tanstack/react-start'
import { DAEMON_AWAY, NOT_THIS_ADDRESS, OVER_FUNNEL, requestAddress } from './lib/address'
import { BUILD_HEADER, PAGE_BUILD } from './lib/build'
import { cookieValues } from './lib/cookies'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  // Chromium derives the Origin of a same-origin form POST from the referrer policy; `no-referrer`
  // would send `Origin: null` and fail the login check below. `same-origin` still withholds
  // referrers from every other site.
  'referrer-policy': 'same-origin',
  // The microphone is this page's alone, for dictation in the chat (BAZ-096).
  'permissions-policy': 'camera=(), microphone=(self), geolocation=()',
  'x-frame-options': 'DENY',
  // Speech played from the page (Read aloud, a voice sample) is a blob: URL; a canvas frame
  // inherits this policy, so it may also show inline pictures, fonts and media (BAZ-096, BAZ-097).
  'content-security-policy':
    "default-src 'self'; base-uri 'self'; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; img-src 'self' data: blob:; media-src 'self' data: blob:; object-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'",
}

function text(body: string, status: number): Response {
  return new Response(body, { status })
}

/**
 * The refusal for a request that may not pass, or null. `config` is the address it came by: the
 * computer's own carries no header of a proxy (lib/address.ts has seen to that).
 */
function refuse(request: Request, config: PublicOriginConfig): Response | null {
  const url = new URL(request.url)
  const origin = config.origin ?? url.origin
  if (config.production) {
    const host = new URL(origin).host
    if (request.headers.get('host') !== host) return text(NOT_THIS_ADDRESS, 403)
    const forwardedHost = request.headers.get('x-forwarded-host')
    const forwardedProto = request.headers.get('x-forwarded-proto')
    if (
      (forwardedHost && forwardedHost !== host) ||
      (forwardedProto && forwardedProto !== 'https')
    ) {
      return text('invalid forwarding headers', 400)
    }
    if (request.headers.has('forwarded')) return text('invalid forwarding headers', 400)
  }
  const cookies = request.headers.get('cookie')
  const sessions = cookieValues(cookies, config.sessionCookie)
  const csrfs = cookieValues(cookies, config.csrfCookie)
  if (sessions.length > 1 || csrfs.length > 1) return text('ambiguous cookies', 400)
  if (SAFE_METHODS.has(request.method)) return null

  // A state-changing request that carries the browser session (or logs in) must come from this
  // origin, and a session request must also echo the session's CSRF cookie. Login is checked by
  // Origin only: its HTML form cannot send the CSRF header, a stale cookie from an ended session
  // must not lock the owner out, and the daemon replaces both cookies with a fresh session.
  // Bearer and anonymous requests are left to the daemon, which authenticates every request.
  const session = sessions[0]
  const login = url.pathname === '/api/login'
  if (!session && !login) return null
  if (request.headers.get('origin') !== origin) {
    const form = request.headers
      .get('content-type')
      ?.startsWith('application/x-www-form-urlencoded')
    if (login && form && request.headers.get('accept')?.includes('text/html')) {
      return new Response(null, { status: 303, headers: { location: '/login?error=origin' } })
    }
    return text('origin validation failed', 403)
  }
  if (login) return null
  const csrf = csrfs[0]
  if (!csrf || request.headers.get('x-bazilion-csrf') !== csrf) {
    return text('csrf validation failed', 403)
  }
  return null
}

function withSecurityHeaders(response: Response, production: boolean): Response {
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    // A stricter policy the daemon set for what it serves (a file, a picture) is kept.
    if (name === 'content-security-policy' && headers.has(name)) continue
    headers.set(name, value)
  }
  // Every response says which build answered: an open tab of an older one offers a reload.
  headers.set(BUILD_HEADER, PAGE_BUILD)
  if (production) headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains')
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

const gateway = createMiddleware().server(async ({ request, next }) => {
  const address = await requestAddress(request)
  if (address === 'funnel') return withSecurityHeaders(text(OVER_FUNNEL, 403), false)
  if (address === 'unknown') return withSecurityHeaders(text(DAEMON_AWAY, 503), false)
  if (address === 'neither') return withSecurityHeaders(text(NOT_THIS_ADDRESS, 403), false)
  const refusal = refuse(request, address)
  if (refusal) return withSecurityHeaders(refusal, address.production)
  const result = await next()
  return { ...result, response: withSecurityHeaders(result.response, address.production) }
})

export const startInstance = createStart(() => ({ requestMiddleware: [gateway] }))
