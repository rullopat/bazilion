import { DEFAULT_DAEMON_PORT } from '@bazilion/api-types'
import { type BazilionClient, createClient as createPackageClient } from '@bazilion/client'
import { runningDaemonPort } from '../../daemon/src/lib/daemon-liveness.ts'
import { readAuthFile } from './auth-file.ts'
import { resolveCliPaths } from './paths.ts'

export type { BazilionClient } from '@bazilion/client'
export { ApiClientError } from '@bazilion/client'

interface ClientConfig {
  serverUrl: string
  token: string
}

export function loadClientConfig(): ClientConfig {
  const envUrl = process.env.BAZILION_SERVER || undefined
  const envToken = process.env.BAZILION_TOKEN || undefined
  if (envUrl && envToken) return { serverUrl: envUrl, token: envToken }

  const paths = resolveCliPaths()
  const auth = readAuthFile(paths.authFile)
  // `bazilion login` writes `remote`; when present it targets another host
  // (Tailscale, LAN). Env vars still win so CI / ad-hoc invocations can
  // override without editing auth.json.
  if (auth.remote?.server && auth.remote.token) {
    return {
      serverUrl: envUrl ?? auth.remote.server,
      token: auth.remote.token,
    }
  }
  // The daemon of this home on the port it was started on, which its pidfile says.
  const port = runningDaemonPort(paths.home) ?? DEFAULT_DAEMON_PORT
  return {
    serverUrl: envUrl ?? `http://127.0.0.1:${port}`,
    token: auth.token,
  }
}

export function createClient(): BazilionClient {
  const { serverUrl, token } = loadClientConfig()
  return createPackageClient({ serverUrl, token })
}
