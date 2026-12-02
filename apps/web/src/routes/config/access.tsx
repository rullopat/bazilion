import type {
  AuthenticatedOwnerResponse,
  ListSessionsResponse,
  ListTokensResponse,
  PushState,
  SystemSettingsResponse,
} from '@bazilion/api-types'
import { DEFAULT_WEB_PORT, isLoopbackHost } from '@bazilion/api-types'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { useState } from 'react'
import { ConfigPage } from '../../components/ConfigPage'
import { MintTokenCard, SessionsCard, TokensCard } from '../../components/setup/AccessCards'
import { DeviceNotificationsCard } from '../../components/setup/DeviceNotificationsCard'
import { MAC_APP_TAILSCALE, OtherDevicesCard } from '../../components/setup/OtherDevicesCard'
import { daemonClient } from '../../lib/daemon-client'

const fetchTokens = createServerFn({ method: 'GET' })
  .validator((data: { all: boolean }) => data)
  .handler(async ({ data }) => {
    const client = daemonClient()
    const [tokens, sessions, push, { system }, owner] = await Promise.all([
      client.get<ListTokensResponse>(`/api/tokens${data.all ? '?includeRevoked=1' : ''}`),
      client.get<ListSessionsResponse>('/api/sessions'),
      client.get<PushState>('/api/push'),
      client.get<SystemSettingsResponse>('/api/config/system'),
      client.get<AuthenticatedOwnerResponse>('/api/auth/whoami'),
    ])
    return {
      ...tokens,
      ...sessions,
      devices: push.devices,
      // The address for other devices, with the other settings of the installation itself.
      otherDevices: system.find((card) => card.id === 'gateway') ?? null,
      // Whether Bazilion answers at it: the daemon says which address it honours, and this web
      // server honours one only while it listens on this computer alone (lib/address.ts).
      otherDevicesInUse:
        owner.publicOrigin !== null && isLoopbackHost(process.env.BAZILION_HOST ?? '127.0.0.1'),
      // Where this web server listens: what a gateway is put in front of.
      localAddress: `http://127.0.0.1:${process.env.BAZILION_PORT ?? DEFAULT_WEB_PORT}`,
      // This web server runs on the computer the gateway is set up on.
      macApp:
        process.platform === 'darwin' && (await import('node:fs')).existsSync(MAC_APP_TAILSCALE),
      // Whether a token has expired is counted from one clock, on the server and in the browser.
      now: Date.now(),
    }
  })

export const Route = createFileRoute('/config/access')({
  // The router parses `?all=1` into the number 1 (and would rewrite a string '1' as `"1"`).
  validateSearch: (search: Record<string, unknown>): { all?: 1 } => ({
    all: search.all === 1 ? 1 : undefined,
  }),
  loaderDeps: ({ search }) => ({ all: search.all === 1 }),
  loader: ({ deps }) => fetchTokens({ data: deps }),
  component: AccessPage,
})

function AccessPage() {
  const { tokens, sessions, devices, otherDevices, otherDevicesInUse, localAddress, macApp, now } =
    Route.useLoaderData()
  const includeRevoked = Route.useSearch().all === 1
  const router = useRouter()
  // A saved address starts the card again from what is stored now.
  const [saves, setSaves] = useState(0)

  /** Revoking the session this browser uses signs it out. */
  async function afterRevoke(signedOut: boolean) {
    if (signedOut) window.location.assign('/login')
    else await router.invalidate({ sync: true })
  }

  return (
    <ConfigPage
      title="Access"
      description={
        <>
          Every token has full access to the HTTP API, the CLI and browser login. The{' '}
          <code>bootstrap</code> token from <code>~/.bazilion/auth.json</code> is the one the CLI on
          this computer uses: it can be replaced, not revoked. Mint a separate, revocable token for
          each other device.
        </>
      }
    >
      <MintTokenCard onMinted={() => router.invalidate({ sync: true })} />
      <TokensCard
        tokens={tokens}
        sessions={sessions}
        includeRevoked={includeRevoked}
        now={now}
        onRevoked={afterRevoke}
      />
      <SessionsCard sessions={sessions} onRevoked={afterRevoke} />
      {otherDevices && (
        <OtherDevicesCard
          key={saves}
          settings={otherDevices}
          inUse={otherDevicesInUse}
          localAddress={localAddress}
          macApp={macApp}
          justSaved={saves > 0}
          onSaved={async () => {
            await router.invalidate({ sync: true })
            setSaves((count) => count + 1)
          }}
        />
      )}
      <DeviceNotificationsCard
        devices={devices}
        onChanged={() => router.invalidate({ sync: true })}
      />
    </ConfigPage>
  )
}
