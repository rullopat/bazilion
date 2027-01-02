// Setup → Accounts and apps: what Bazilion is connected to, and whether it works. A line opens
// everything about that one thing; one Add button adds any of them.

import type {
  Ability,
  McpServer,
  MediaAbility,
  ModelsResponse,
  ProviderConfigEntry,
  ProviderConfigResponse,
  SystemSettingsResponse,
  TestProviderResponse,
} from '@bazilion/api-types'
import { createFileRoute, Link, useRouter } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { Cable, Plus } from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import { Button } from '../../components/Button'
import { ConfigDetail, ConfigPage } from '../../components/ConfigPage'
import { AddDialog } from '../../components/setup/AddDialog'
import { AppDetail } from '../../components/setup/AppDetail'
import { ModelPicker } from '../../components/setup/ModelPicker'
import { ProviderDetail } from '../../components/setup/ProviderDetail'
import { ProviderAvatar } from '../../components/setup/provider-parts'
import { ServiceDetail } from '../../components/setup/ServiceDetail'
import { StatusLine } from '../../components/setup/StatusLine'
import { Banner, CardEmpty, OpenList, OpenRow } from '../../components/ui/parts'
import { ABILITY_NAMES, isMediaAbility, MEDIA, MEDIA_ORDER, OFF } from '../../lib/abilities'
import { api } from '../../lib/api'
import { daemonClient } from '../../lib/daemon-client'
import { useKeptList } from '../../lib/kept'
import { appLine, appStatus, isSignedOut } from '../../lib/mcp-status'
import { credentialLine, providerStatus } from '../../lib/model-facts'
import { type WebService, webServiceStatus, webServices } from '../../lib/web-services'

/** What is open, in the address so that a link or the back button finds it. */
interface AccountsSearch {
  /** An app, a provider or a web service, by its id. */
  open?: string
  /** "Add an account or app": `new` for the list, or what to connect straight away. */
  add?: string
  /** With `add=new`: the ability the list starts on. */
  gives?: Ability
  /** The chat model picker: `true` for every account, or one account's id. */
  pick?: true | string
  /** With `add`: the ability whose page asked for the account, and is gone back to. */
  back?: MediaAbility
  /** With `back`: the model the account is connected for, chosen there once it is. */
  route?: string
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined)

const fetchAccounts = createServerFn({ method: 'GET' }).handler(async () => {
  const daemon = daemonClient()
  const [{ providers }, models, { servers }, { tools }] = await Promise.all([
    daemon.get<ProviderConfigResponse>('/api/config/providers'),
    daemon.get<ModelsResponse>('/api/config/models'),
    daemon.get<{ servers: McpServer[] }>('/api/mcp-servers'),
    daemon.get<SystemSettingsResponse>('/api/config/system'),
  ])
  // "Tested two minutes ago" is counted from one clock, on the server and in the browser.
  return { providers, models, servers, tools, now: Date.now() }
})

export const Route = createFileRoute('/config/accounts')({
  validateSearch: (search: Record<string, unknown>): AccountsSearch => {
    const open = text(search.open)
    const add = text(search.add)
    const route = text(search.route)
    const pick =
      search.pick === true || search.pick === 'true' ? (true as const) : text(search.pick)
    return {
      ...(open ? { open } : {}),
      ...(add ? { add } : {}),
      ...(typeof search.gives === 'string' && search.gives in ABILITY_NAMES
        ? { gives: search.gives as Ability }
        : {}),
      ...(pick ? { pick } : {}),
      ...(isMediaAbility(search.back) ? { back: search.back } : {}),
      ...(route ? { route } : {}),
    }
  },
  loader: () => fetchAccounts(),
  // Opened, closed or gone back to: what was changed on a line's page is on its line.
  shouldReload: true,
  component: AccountsPage,
})

function AccountsPage() {
  const { providers, models, servers, tools, now } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const router = useRouter()
  const services = useMemo(() => webServices(tools), [tools])
  const go = (next: AccountsSearch) => void navigate({ search: next })
  // What is opened over a page closes to that page.
  const over = search.open ? { open: search.open } : {}
  const reload = () => router.invalidate({ sync: true })
  // What the Add dialog saves over a provider's page (another address, models for the lines that
  // had none) is not what the page read its server's list against: the page starts again,
  // without that list.
  const [connections, setConnections] = useState(0)
  const connected = () => {
    setConnections((count) => count + 1)
    return reload()
  }
  const listed = providers.filter((provider) => provider.listed)

  const server = servers.find((entry) => entry.id === search.open)
  const provider = listed.find((entry) => entry.id === search.open)
  const service = services.find((entry) => entry.id === search.open)

  return (
    <>
      {server ? (
        <AppDetail
          key={server.id}
          server={server}
          taken={servers.filter((other) => other.id !== server.id).map((other) => other.name)}
          onChanged={reload}
          onGone={() => go({})}
        />
      ) : provider ? (
        <ConfigDetail
          key={provider.id}
          back={{ to: '/config/accounts', label: 'Accounts and apps' }}
          title={provider.displayName}
          description={provider.hint ?? credentialLine(provider)}
          status={providerStatus(provider, now)}
        >
          <ProviderDetail
            key={connections}
            provider={provider}
            models={models}
            now={now}
            onGone={() => go({})}
            onChanged={reload}
            onPickModels={() => go({ open: provider.id, pick: provider.id })}
            onReconnect={() => go({ open: provider.id, add: provider.id })}
          />
        </ConfigDetail>
      ) : service ? (
        <ServiceDetail
          key={service.id}
          service={service}
          onChanged={reload}
          onGone={() => go({})}
        />
      ) : (
        <AccountsList
          providers={listed}
          models={models}
          servers={servers}
          services={services}
          now={now}
          onOpen={(id) => go({ open: id })}
          onAdd={() => go({ add: 'new' })}
          onChanged={reload}
        />
      )}
      {search.add && (
        <AddDialog
          key={search.add}
          providers={providers}
          servers={servers}
          services={services}
          {...(search.add === 'new' ? {} : { start: search.add })}
          {...(search.gives ? { ability: search.gives } : {})}
          onClose={() =>
            search.back ? void navigate({ to: '/config', search: { open: search.back } }) : go(over)
          }
          onChanged={connected}
          {...(search.back
            ? {
                afterConnect: () =>
                  void navigate({
                    to: '/config',
                    search: {
                      open: search.back,
                      ...(search.route ? { route: search.route } : {}),
                    },
                  }),
              }
            : {})}
          onOpen={(id) => go({ open: id })}
        />
      )}
      {search.pick && (
        <ModelPicker
          providers={listed.filter(
            (entry) =>
              entry.enabled &&
              entry.gives.includes('chat') &&
              (search.pick === true || entry.id === search.pick),
          )}
          chat={models.chat}
          onClose={() => go(over)}
          onSaved={reload}
          onAddProvider={() => go({ add: 'new', gives: 'chat' })}
        />
      )}
    </>
  )
}

function AccountsList({
  providers,
  models,
  servers,
  services,
  now,
  onOpen,
  onAdd,
  onChanged,
}: {
  providers: ProviderConfigEntry[]
  models: ModelsResponse
  servers: McpServer[]
  services: WebService[]
  now: number
  onOpen: (id: string) => void
  onAdd: () => void
  onChanged: () => Promise<void>
}) {
  const [testing, setTesting] = useState(false)
  const connected = services.filter((service) => service.connected)
  const signedOut = servers.filter(isSignedOut)
  // What a reload brings again unchanged keeps its object: its line is not drawn again.
  const apps = useKeptList(servers, (server) => server.id)
  const uses = useMemo(() => providerUses(models), [models])

  async function testAll() {
    setTesting(true)
    try {
      // One short request each; a failure is that provider's state, not an error of the page.
      await Promise.all(
        providers
          .filter((provider) => provider.enabled && provider.models.length > 0)
          .map((provider) =>
            api<TestProviderResponse>(
              `/api/config/providers/${encodeURIComponent(provider.id)}/test`,
              { method: 'POST' },
            ).catch(() => undefined),
          ),
      )
      await onChanged()
    } finally {
      setTesting(false)
    }
  }

  return (
    <ConfigPage
      title="Accounts and apps"
      description="What Bazilion is connected to, and whether it works."
      actions={
        <Button variant="primary" onClick={onAdd}>
          <Plus className="size-4" aria-hidden="true" />
          Add
        </Button>
      }
    >
      {signedOut.map((server) => (
        <Banner
          key={server.id}
          tone="warning"
          lead={`${server.name} is signed out.`}
          action={
            <Link
              to="/config/accounts"
              search={{ open: server.id }}
              className="btn-primary no-underline"
              aria-label={`Sign in to ${server.name}`}
            >
              Sign in
            </Link>
          }
        >
          What Agents ask of it fails until you sign in again.
        </Banner>
      ))}
      <StatusLine
        providers={providers}
        chat={models.chat}
        now={now}
        testing={testing}
        onOpen={onOpen}
        onTestAll={() => void testAll()}
      />
      {providers.length + servers.length + connected.length === 0 && (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-baziu-sm [&>*]:border-t-0">
          <CardEmpty
            icon={<Cable className="size-5" />}
            title="Nothing connected yet"
            action={
              <Button variant="primary" onClick={onAdd}>
                Add an account or app
              </Button>
            }
          >
            An account gives your Agents a model: a ChatGPT plan, an API key, or a model server on
            this computer.
          </CardEmpty>
        </div>
      )}
      {apps.length > 0 && (
        <OpenList id="accounts-apps" title="Apps your Agents work in">
          {apps.map((server) => (
            <AppRow key={server.id} server={server} />
          ))}
        </OpenList>
      )}
      {providers.length > 0 && (
        <OpenList id="accounts-models" title="Accounts that give models">
          {providers.map((provider) => {
            const status = providerStatus(provider, now)
            return (
              <OpenRow
                key={provider.id}
                to="/config/accounts"
                open={provider.id}
                icon={<ProviderAvatar name={provider.displayName} tone={status.tone} />}
                title={provider.displayName}
                text={[credentialLine(provider), uses.get(provider.id) ?? 'Not used yet'].join(
                  ' · ',
                )}
                status={status}
              />
            )
          })}
        </OpenList>
      )}
      {connected.length > 0 && (
        <OpenList id="accounts-web" title="Web services">
          {connected.map((service) => (
            <OpenRow
              key={service.id}
              to="/config/accounts"
              open={service.id}
              icon={<ProviderAvatar name={service.name} tone="success" />}
              title={service.name}
              text={service.use}
              status={webServiceStatus(service)}
            />
          ))}
        </OpenList>
      )}
    </ConfigPage>
  )
}

const AppRow = memo(function AppRow({ server }: { server: McpServer }) {
  const status = appStatus(server)
  return (
    <OpenRow
      to="/config/accounts"
      open={server.id}
      icon={<ProviderAvatar name={server.name} tone={status.tone} />}
      title={server.name}
      text={appLine(server)}
      status={status}
    />
  )
})

/** What each provider does for Agents now: "2 chat models, Images, Speech". */
function providerUses(models: ModelsResponse): Map<string, string> {
  const uses = new Map<string, string[]>()
  const add = (provider: string, use: string) =>
    uses.set(provider, [...(uses.get(provider) ?? []), use])
  const chat = new Map<string, number>()
  for (const model of models.chat) chat.set(model.provider, (chat.get(model.provider) ?? 0) + 1)
  for (const [provider, count] of chat) {
    add(provider, count === 1 ? '1 chat model' : `${count} chat models`)
  }
  for (const ability of MEDIA_ORDER) {
    const entry = models[ability]
    const chosen = new Set(
      [entry, ...entry.chosenBy].flatMap((each) =>
        'selected' in each ? [each.selected, each.fallback] : [each.model, each.fallback],
      ),
    )
    const by = new Set(
      entry.routes
        .filter((route) => route.id !== OFF && chosen.has(route.id))
        .map((route) => route.provider),
    )
    for (const provider of by) add(provider, MEDIA[ability].name)
  }
  return new Map([...uses].map(([provider, list]) => [provider, list.join(', ')]))
}
