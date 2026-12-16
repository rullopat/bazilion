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
  if (envUrl) return { serverUrl: envUrl, token: auth.token }
  // The daemon of this home, on the port it said it listens on, and nothing else: whatever else
  // answers on a port (another program, while Bazilion is stopped) never gets the token.
  const port = runningDaemonPort(paths.home)
  if (port === null) throw new Error(notRunning(paths.home))
  return { serverUrl: `http://127.0.0.1:${port}`, token: auth.token }
}

/** What to say when no daemon of the home runs. */
export function notRunning(home: string): string {
  return `Bazilion is not running on ${home}. Start it with \`bazilion dashboard\`${
    process.platform === 'darwin'
      ? ' or the Bazilion app'
      : process.platform === 'win32'
        ? ' or from the Start menu'
        : ''
  }, or name a running one with BAZILION_SERVER.`
}

export function createClient(): BazilionClient {
  const { serverUrl, token } = loadClientConfig()
  return createPackageClient({ serverUrl, token })
}
