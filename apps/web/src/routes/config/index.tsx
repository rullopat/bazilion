import type {
  Ability,
  ModelsResponse,
  ProviderConfigResponse,
  TestProviderResponse,
} from '@bazilion/api-types'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { useMemo, useState } from 'react'
import { ConfigPage } from '../../components/ConfigPage'
import { AbilitiesCard, MissingAbilitiesCard } from '../../components/setup/AbilitiesCard'
import { AbilityDialog } from '../../components/setup/AbilityDialog'
import { AccountsSection } from '../../components/setup/AccountsSection'
import { AddProviderDialog } from '../../components/setup/AddProviderDialog'
import { ModelPicker } from '../../components/setup/ModelPicker'
import { ProviderSheet } from '../../components/setup/ProviderSheet'
import { StatusLine } from '../../components/setup/StatusLine'
import { ABILITY_NAMES, type Choosable, MEDIA_ORDER, type MediaAbility } from '../../lib/abilities'
import { api } from '../../lib/api'
import { daemonClient } from '../../lib/daemon-client'

/** What is open over the page, in the address so that a link or the back button finds it. */
interface ModelsSearch {
  /** A provider's sheet. */
  provider?: string
  /** "Add a provider": `new` for the list, or a provider id to connect straight away. */
  add?: string
  /** With `add=new`: the ability the list starts on. */
  gives?: Ability
  /** The chat model picker: `true` for every account, or one account's id. */
  pick?: true | string
  /** The chooser of an ability. */
  ability?: Choosable
  /**
   * With `ability`: the way to start chosen. With `add`: the way the account is connected for,
   * chosen in its ability's chooser once it is connected.
   */
  route?: string
  /** With `add`: the chooser that asked for the account, which closing or connecting goes back to. */
  back?: MediaAbility
}

const CHOOSABLE: readonly string[] = [...MEDIA_ORDER, 'fallback', 'review']

const fetchModelsPage = createServerFn({ method: 'GET' }).handler(async () => {
  const daemon = daemonClient()
  const [{ providers }, models] = await Promise.all([
    daemon.get<ProviderConfigResponse>('/api/config/providers'),
    daemon.get<ModelsResponse>('/api/config/models'),
  ])
  // "Tested two minutes ago" is counted from one clock, on the server and in the browser.
  return { providers, models, now: Date.now() }
})

export const Route = createFileRoute('/config/')({
  validateSearch: (search: Record<string, unknown>): ModelsSearch => ({
    ...(typeof search.provider === 'string' && search.provider
      ? { provider: search.provider }
      : {}),
    ...(typeof search.add === 'string' && search.add ? { add: search.add } : {}),
    ...(typeof search.gives === 'string' && search.gives in ABILITY_NAMES
      ? { gives: search.gives as Ability }
      : {}),
    ...(search.pick === true || search.pick === 'true'
      ? { pick: true as const }
      : typeof search.pick === 'string' && search.pick
        ? { pick: search.pick }
        : {}),
    ...(typeof search.ability === 'string' && CHOOSABLE.includes(search.ability)
      ? { ability: search.ability as Choosable }
      : {}),
    ...(typeof search.route === 'string' && search.route ? { route: search.route } : {}),
    ...(typeof search.back === 'string' && (MEDIA_ORDER as readonly string[]).includes(search.back)
      ? { back: search.back as MediaAbility }
      : {}),
  }),
  loader: () => fetchModelsPage(),
  component: ModelsPage,
})

function ModelsPage() {
  const { providers, models, now } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const router = useRouter()
  const [testing, setTesting] = useState(false)

  const listed = providers.filter((provider) => provider.listed)
  const usable = listed.filter((provider) => provider.enabled)
  const open = (next: ModelsSearch) => void navigate({ search: next })
  const close = () => open({})
  const reload = () => router.invalidate({ sync: true })
  const sheet = providers.find((provider) => provider.id === search.provider && provider.listed)
  // The sheet's models, the same list while Chat is the same: the sheet draws its rows when they
  // change, not at each render of the page.
  const sheetId = sheet?.id
  const sheetChat = useMemo(
    () => (sheetId ? models.chat.filter((model) => model.provider === sheetId) : []),
    [models.chat, sheetId],
  )
  const picking =
    search.pick === true ? usable : usable.filter((provider) => provider.id === search.pick)
  // An account connected from an ability's chooser: back to the chooser, with the way chosen.
  const back = search.add ? search.back : undefined
  const backTo = (connected: boolean) =>
    back && open({ ability: back, ...(connected && search.route ? { route: search.route } : {}) })

  async function testAll() {
    setTesting(true)
    try {
      // One short request each; a failure is that provider's state, not an error of the page.
      await Promise.all(
        usable
          .filter((provider) => provider.models.length > 0)
          .map((provider) =>
            api<TestProviderResponse>(
              `/api/config/providers/${encodeURIComponent(provider.id)}/test`,
              { method: 'POST' },
            ).catch(() => undefined),
          ),
      )
      await reload()
    } finally {
      setTesting(false)
    }
  }

  return (
    <ConfigPage
      title="Models"
      description="What your Agents can do, which model does it, and the account behind each one."
    >
      <StatusLine
        providers={listed}
        chat={models.chat}
        now={now}
        testing={testing}
        onOpen={(id) => open({ provider: id })}
        onTestAll={() => void testAll()}
      />
      <AbilitiesCard models={models} onChoose={(ability) => open({ ability })} />
      <AccountsSection
        providers={listed}
        models={models}
        total={providers.length}
        now={now}
        onOpen={(id) => open({ provider: id })}
        onAdd={() => open({ add: 'new' })}
        onPick={(id) => open({ pick: id })}
        onChanged={reload}
      />
      <MissingAbilitiesCard
        models={models}
        providers={providers}
        onConnect={(id) => open({ add: id })}
        onBrowse={(ability) => open({ add: 'new', gives: ability })}
      />

      {search.add && (
        <AddProviderDialog
          key={search.add}
          providers={providers}
          imageRoutes={models.images.routes}
          start={search.add === 'new' ? undefined : search.add}
          {...(search.gives ? { ability: search.gives } : {})}
          onClose={back ? () => backTo(false) : close}
          onConnected={reload}
          {...(back ? { afterConnect: () => backTo(true) } : {})}
          onOpenProvider={(id) => open({ provider: id })}
        />
      )}
      {search.ability && (
        <AbilityDialog
          key={search.ability}
          ability={search.ability}
          {...(search.route ? { route: search.route } : {})}
          models={models}
          onClose={close}
          onChanged={reload}
          onConnect={(ability, route) =>
            open({ add: route.provider, back: ability, route: route.id })
          }
        />
      )}
      {search.pick && picking.length > 0 && (
        <ModelPicker
          providers={picking}
          chat={models.chat}
          onClose={close}
          onSaved={reload}
          onAddProvider={() => open({ add: 'new' })}
        />
      )}
      {sheet && (
        <ProviderSheet
          key={sheet.id}
          provider={sheet}
          chat={sheetChat}
          imageRoutes={models.images.routes.filter((route) => route.provider === sheet.id)}
          imageSelected={models.images.selected}
          onClose={close}
          onChanged={reload}
          onPickModels={() => open({ pick: true })}
          onReconnect={() => open({ add: sheet.id })}
        />
      )}
    </ConfigPage>
  )
}
