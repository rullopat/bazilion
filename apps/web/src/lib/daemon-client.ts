// Server-only daemon client for route loaders (Vite's import protection keeps it out of the
// client bundle; browser code calls /api through lib/api.ts). It forwards the browser's session
// cookie and nothing else, so loaders can read; every write goes through the /api forwarder.

import { ADDRESS_HEADER, ADDRESS_PUBLIC, DEFAULT_DAEMON_PORT } from '@bazilion/api-types'
import { type BazilionClient, createClient } from '@bazilion/client'
import { getCookie, getRequestHeader } from '@tanstack/react-start/server'
import { admittedAddress } from './address'

export const DAEMON_BASE_URL =
  process.env.BAZILION_DAEMON ?? `http://127.0.0.1:${DEFAULT_DAEMON_PORT}`

export function daemonClient(): BazilionClient {
  // The session of the address the page was asked for (lib/address.ts), said to the daemon too.
  const { sessionCookie, production } = admittedAddress(getRequestHeader('host'))
  const session = getCookie(sessionCookie)
  return createClient({
    serverUrl: DAEMON_BASE_URL,
    token: null,
    headers: {
      ...(session ? { cookie: `${sessionCookie}=${session}` } : {}),
      ...(production ? { [ADDRESS_HEADER]: ADDRESS_PUBLIC } : {}),
    },
  })
}
