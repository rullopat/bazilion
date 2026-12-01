// Bazilion's two addresses and the cookie names that follow from each. The computer itself always
// reaches it over plain HTTP on loopback. Other devices reach it at one HTTPS origin that a private
// gateway serves (BAZILION_PUBLIC_ORIGIN: the daemon's environment, else the stored setting). The
// daemon and the web server both read the rule here, so they always agree.

export interface PublicOriginConfig {
  /** The exact HTTPS origin, or null for loopback development. */
  origin: string | null
  production: boolean
  sessionCookie: '__Host-bz_session' | 'bz_session_dev'
  csrfCookie: '__Host-bz_csrf' | 'bz_csrf_dev'
}

/** The configuration for a BAZILION_PUBLIC_ORIGIN value; anything but an exact HTTPS origin throws. */
export function publicOriginConfig(raw: string | undefined): PublicOriginConfig {
  const value = raw?.trim()
  if (!value) {
    return {
      origin: null,
      production: false,
      sessionCookie: 'bz_session_dev',
      csrfCookie: 'bz_csrf_dev',
    }
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('BAZILION_PUBLIC_ORIGIN must be an exact HTTPS origin')
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.origin !== value.replace(/\/$/, '')
  ) {
    throw new Error('BAZILION_PUBLIC_ORIGIN must be an exact HTTPS origin')
  }
  return {
    origin: url.origin,
    production: true,
    sessionCookie: '__Host-bz_session',
    csrfCookie: '__Host-bz_csrf',
  }
}

export function isLoopbackHost(hostname: string): boolean {
  return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostname)
}

/** The address of the computer itself: loopback, plain HTTP. */
export const LOCAL_ADDRESS: PublicOriginConfig = publicOriginConfig(undefined)

/**
 * The header in which the web server tells the daemon that a browser came by the public address
 * (`ADDRESS_PUBLIC`): the daemon never sees the host a browser named. The web server removes
 * whatever a client sent under this name.
 */
export const ADDRESS_HEADER = 'x-bazilion-address'
export const ADDRESS_PUBLIC = 'public'

/**
 * What a proxy adds to a request it forwards. Tailscale Serve sets the `x-forwarded-` ones on
 * everything it passes on, whatever host the device named: a request that carries one did not
 * come from this computer's own browser.
 */
export const FORWARDING_HEADERS = [
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
] as const

/** What `GET /api/gateway/address?host=…` answers: whether `host` is the public address's. */
export interface PublicAddressResponse {
  public: boolean
}
