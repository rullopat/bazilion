import type {
  CatalogModel,
  MediaAbility,
  ModelsResponse,
  OtherModel,
  ProviderCatalogResponse,
  ProviderConfigEntry,
  SetProviderModelsResponse,
  SettingFill,
  TestProviderResponse,
} from '@bazilion/api-types'
import { Link } from '@tanstack/react-router'
import { Boxes, Check, KeyRound, MessageSquare, SlidersHorizontal, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { andList, fillName, MEDIA, MEDIA_ORDER, routeUse } from '../../lib/abilities'
import { api, errorMessage } from '../../lib/api'
import { ago, modelName } from '../../lib/model-facts'
import { Button } from '../Button'
import { ConfirmDialog } from '../ConfirmDialog'
import { FieldRow } from '../FieldRow'
import { SwitchRow } from '../ui/form'
import { CardBody, CardList, Chip, ListRow, SetupCard, Waiting } from '../ui/parts'
import { ChatModels } from './ChatModels'
import { FailureBox } from './provider-parts'
import { TakeAll } from './TakeAll'

/**
 * One provider: whether it answers, its credentials, its models in Chat, what else it is used for,
 * and the rarer settings. Every change here reloads the page.
 */
export function ProviderDetail({
  provider,
  models,
  now,
  onGone,
  onChanged,
  onPickModels,
  onReconnect,
}: {
  provider: ProviderConfigEntry
  models: ModelsResponse
  /** The clock "Tested two minutes ago" is counted from, on the server and in the browser. */
  now: number
  /** It was disconnected: back to the list. */
  onGone: () => void
  onChanged: () => Promise<void>
  onPickModels: () => void
  /** Open the connect form for it: a new key or address is tested before it replaces the old. */
  onReconnect: () => void
}) {
  const [busy, setBusy] = useState<'test' | 'switch' | 'signin' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  // A local server's list, read when Refresh is pressed: what it has that Chat has not, and the
  // models in Chat it no longer has. Read again under the dialog that shows it, it stays as it
  // was until the new one is there (`catalog` while `reading`).
  const [listing, setListing] = useState<
    | { state: 'reading'; catalog: ProviderCatalogResponse | null }
    | { state: 'read'; catalog: ProviderCatalogResponse }
    | { state: 'failed'; error: string }
    | null
  >(null)
  const reading = useRef<AbortController | null>(null)
  useEffect(() => () => reading.current?.abort(), [])
  // The dialog that adds what the server lists and is not in use yet.
  const [taking, setTaking] = useState(false)
  const path = `/api/config/providers/${encodeURIComponent(provider.id)}`
  const { state, check } = provider
  const signin = provider.connect === 'signin'
  const mainFields = provider.fields.filter((field) => !field.advanced)
  const advancedFields = provider.fields.filter((field) => field.advanced)
  // Its models in Chat, the same list while Chat is the same: a test running draws none of them.
  const chat = useMemo(
    () => models.chat.filter((model) => model.provider === provider.id),
    [models.chat, provider.id],
  )
  const agents = chat.reduce((sum, model) => sum + model.usedBy.agents, 0)
  const media = mediaUses(models, provider.id)
  const stops = media.filter((entry) => entry.used).map((entry) => MEDIA[entry.ability].name)

  async function run(kind: 'test' | 'switch' | 'signin', work: () => Promise<unknown>) {
    setBusy(kind)
    setError(null)
    try {
      await work()
      await onChanged()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(null)
    }
  }
  const test = () =>
    run('test', () => api<TestProviderResponse>(`${path}/test`, { method: 'POST' }))
  const setEnabled = (enabled: boolean) =>
    run('switch', () => api(`${path}/enabled`, { method: 'PUT', body: { enabled } }))
  const signIn = () => run('signin', () => api('/api/auth/openai/login', { method: 'POST' }))

  async function refresh(keep = false) {
    reading.current?.abort()
    const request = new AbortController()
    reading.current = request
    setListing((current) => ({
      state: 'reading',
      catalog: keep && current && 'catalog' in current ? current.catalog : null,
    }))
    try {
      // The page's own part is read with the list, so that what the list is held against (what
      // is in Chat) is no older than the list: nothing tells an open page what a terminal
      // changed meanwhile.
      const [catalog] = await Promise.all([
        api<ProviderCatalogResponse>(`${path}/catalog`, { signal: request.signal }),
        onChanged(),
      ])
      if (request.signal.aborted) return
      setListing({ state: 'read', catalog })
    } catch (cause) {
      if (!request.signal.aborted) setListing({ state: 'failed', error: errorMessage(cause) })
    }
  }
  const listed = (listing && 'catalog' in listing ? listing.catalog : null) ?? undefined
  const unlisted = useMemo(
    () => new Set(listed?.models.filter((model) => model.notListed).map((model) => model.id)),
    [listed],
  )
  // What is in Chat is what this page shows as in Chat: every change made here reads it again,
  // and so does each reading of the list, so it is never older than the list. The list is the
  // server's word on what it has, not on what is in use: by the time it is looked at, a model
  // it called chosen may have been taken out of Chat, and is then one more that is not in use.
  const inUse = useMemo(() => new Set(provider.models), [provider.models])
  // Models by their own names: one in Chat by another name the server gives it is in Chat.
  const notInChat = useMemo(() => {
    if (!listed || listed.listError) return []
    const inChat = new Set(
      listed.models
        .filter((model) => inUse.has(model.id))
        .map((model) => model.aliasOf ?? model.id),
    )
    return listed.models.filter(
      (model) => !model.aliasOf && !model.notListed && !inChat.has(model.id),
    )
  }, [listed, inUse])

  // A server that says what its models are for (llama-swap) is taken whole (BAZ-168): every name
  // its list says is for chat that is not in Chat, and the lines of What Agents can do it would
  // fill. A model the list says nothing of is chosen by name under Choose models, never taken
  // with the rest: it may not be a chat model.
  const news = useMemo(() => {
    if (!listed?.fills || listed.listError) return undefined
    return {
      chat: listed.models.filter(
        (model) => !inUse.has(model.id) && !model.notListed && !model.assumed,
      ),
      fills: listed.fills,
    }
  }, [listed, inUse])
  // What its list says nothing of and is not in Chat: said apart, and added by name.
  const unsaid = useMemo(
    () => (news ? notInChat.filter((model) => model.assumed) : []),
    [news, notInChat],
  )
  // The dialog shows what the list says: without one (a read that failed, a server that no
  // longer answers) it is closed, and does not open by itself at the next list.
  useEffect(() => {
    if (taking && !news) setTaking(false)
  }, [taking, news])

  async function disconnect() {
    await api<SetProviderModelsResponse>(path, { method: 'DELETE' })
    await onChanged()
    onGone()
  }

  const canTest = provider.models.length > 0
  const testButton = (label: string, primary = false) => (
    <Button
      variant={primary ? 'primary' : 'ghost'}
      disabled={busy !== null}
      onClick={() => void test()}
    >
      {label}
    </Button>
  )

  return (
    <>
      {busy === 'test' ? (
        <div className="rounded-lg border border-border bg-muted/40 p-4">
          <Waiting>Asking for a short reply…</Waiting>
        </div>
      ) : busy === 'signin' ? (
        <div className="rounded-lg border border-border bg-muted/40 p-4">
          <Waiting>Waiting for the ChatGPT sign-in in the browser…</Waiting>
        </div>
      ) : state === 'working' && check ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-success/30 bg-success/10 p-4 text-sm"
        >
          <Check className="size-5 shrink-0 text-success" aria-hidden="true" />
          <div className="min-w-0 flex-1 basis-48">
            <div className="font-semibold text-foreground">
              {check.modelName ?? check.model} answered in {((check.ms ?? 0) / 1000).toFixed(1)} s
            </div>
            <div className="text-muted-foreground">Tested {ago(check.at, now)}</div>
          </div>
          {testButton('Test again')}
        </div>
      ) : state === 'failing' && check?.failure ? (
        <FailureBox failure={check.failure}>
          <span className="mr-auto self-center text-xs text-muted-foreground">
            Tried {ago(check.at, now)}
          </span>
          {check.failure.kind === 'credentials' && (
            <Button variant="ghost" onClick={signin ? () => void signIn() : onReconnect}>
              {signin ? 'Sign in again' : 'Replace the key'}
            </Button>
          )}
          {testButton('Try again', true)}
        </FailureBox>
      ) : state === 'incomplete' ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/35 bg-warning/10 p-4 text-sm"
        >
          <div className="min-w-0 flex-1 basis-48">
            <div className="font-semibold text-foreground">
              {signin ? 'Not signed in' : 'Switched on, but its credentials are missing'}
            </div>
            <div className="text-muted-foreground">
              Agents on its models are refused until it is connected again.
            </div>
          </div>
          <Button variant="primary" onClick={signin ? () => void signIn() : onReconnect}>
            {signin ? 'Sign in with ChatGPT' : 'Connect'}
          </Button>
        </div>
      ) : state === 'off' ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/40 p-4 text-sm"
        >
          <div className="min-w-0 flex-1 basis-48">
            <div className="font-semibold text-foreground">
              {provider.models.length === 0 ? 'Saved, not in use' : 'Turned off'}
            </div>
            <div className="text-muted-foreground">
              {provider.models.length === 0
                ? 'Connect it to choose its models and test it.'
                : 'Its models are out of Chat until you turn it on again. What is saved stays saved.'}
            </div>
          </div>
          {provider.models.length === 0 ? (
            <Button variant="primary" disabled={busy !== null} onClick={onReconnect}>
              Connect
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={busy !== null || !provider.configured}
              onClick={() => void setEnabled(true)}
            >
              Turn on
            </Button>
          )}
        </div>
      ) : (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/40 p-4 text-sm"
        >
          <div className="min-w-0 flex-1 basis-48">
            <div className="font-semibold text-foreground">Not tested yet</div>
            <div className="text-muted-foreground">
              {canTest
                ? 'A test sends one short message to its cheapest model in Chat.'
                : 'It has no model in Chat, so there is nothing to ask.'}
            </div>
          </div>
          {canTest && testButton('Test now', true)}
        </div>
      )}

      {error && (
        <p role="alert" className="m-0 rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}

      <SetupCard
        labelledBy="account-credentials"
        icon={<KeyRound className="size-5" />}
        title={signin ? 'Sign-in' : provider.connect === 'local' ? 'Address' : 'Key'}
        description={
          signin
            ? 'With your own ChatGPT plan.'
            : provider.connect === 'local'
              ? 'Where the model server answers.'
              : 'Stored encrypted, and used for everything this account does.'
        }
      >
        <CardBody>
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1 basis-56 text-sm">
              {signin ? (
                provider.configured ? (
                  <>
                    Signed in with your ChatGPT account
                    {provider.account && (
                      <span className="text-muted-foreground"> ({provider.account})</span>
                    )}
                    . Bazilion renews the sign-in by itself.
                  </>
                ) : (
                  'Not signed in.'
                )
              ) : mainFields.length === 0 ? (
                <span className="text-muted-foreground">
                  {provider.configured
                    ? 'Read from the environment of the machine Bazilion runs on.'
                    : 'Not found in the environment of the machine Bazilion runs on.'}
                </span>
              ) : (
                <dl className="m-0 grid gap-1">
                  {mainFields.map((field) => (
                    <div key={field.envVar} className="flex flex-wrap gap-x-2">
                      <dt className="text-muted-foreground">{field.label}</dt>
                      <dd className="m-0 min-w-0 break-all font-mono text-[0.85em]">
                        {field.kind === 'secret'
                          ? field.set
                            ? `${field.preview ?? 'saved'}, stored encrypted`
                            : 'not saved'
                          : field.value || (provider.address ?? 'not set')}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
            {signin ? (
              <Button variant="ghost" disabled={busy !== null} onClick={() => void signIn()}>
                {provider.configured ? 'Sign in again' : 'Sign in with ChatGPT'}
              </Button>
            ) : (
              mainFields.length > 0 && (
                <Button variant="ghost" disabled={busy !== null} onClick={onReconnect}>
                  {provider.connect === 'local'
                    ? 'Change the address'
                    : mainFields.some((field) => field.kind === 'secret' && !field.set)
                      ? 'Add the key'
                      : 'Replace the key'}
                </Button>
              )
            )}
          </div>
        </CardBody>
      </SetupCard>

      {provider.gives.includes('chat') && (
        <SetupCard
          labelledBy="account-models"
          icon={<MessageSquare className="size-5" />}
          title="Chat models"
          description="The models your Agents can think with, and who runs on each."
          action={
            provider.enabled && (
              <div className="flex flex-wrap gap-2">
                {provider.connect === 'local' && (
                  <Button
                    variant="ghost"
                    disabled={listing?.state === 'reading'}
                    onClick={() => void refresh()}
                  >
                    {listing?.state === 'reading' ? 'Reading…' : 'Refresh'}
                  </Button>
                )}
                <Button variant="ghost" onClick={onPickModels}>
                  Choose models
                </Button>
              </div>
            )
          }
        >
          <ChatModels provider={provider} models={chat} unlisted={unlisted} onChanged={onChanged} />
          {listing && listing.state !== 'reading' && (
            <CardBody className="gap-2">
              {listing?.state === 'failed' && (
                <p role="alert" className="m-0 text-sm text-danger">
                  {listing.error}
                </p>
              )}
              {listed?.listError &&
                (listed.listRefused ? (
                  <p role="status" className="m-0 text-sm text-warning">
                    {provider.displayName} answers and does not list its models: {listed.listError}.
                    It asks for an API key, or for another one than the one saved: see Settings,
                    below.
                  </p>
                ) : (
                  <p role="status" className="m-0 text-sm text-warning">
                    Nothing answers at its address: {listed.listError}. Start {provider.displayName}{' '}
                    and switch its server on.
                  </p>
                ))}
              {news &&
                (news.chat.length === 0 && news.fills.length === 0 ? (
                  unsaid.length === 0 && (
                    <p role="status" className="m-0 text-sm text-muted-foreground">
                      Everything the server lists is in use.
                    </p>
                  )
                ) : (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <p
                      role="status"
                      className="m-0 min-w-0 flex-1 basis-64 text-sm text-muted-foreground"
                    >
                      {newsLine(news)}
                    </p>
                    <Button variant="primary" onClick={() => setTaking(true)}>
                      Add everything
                    </Button>
                  </div>
                ))}
              {listed && !listed.listError && !news && (
                <p role="status" className="m-0 text-sm text-muted-foreground">
                  {notInChat.length === 0
                    ? 'Everything the server lists is in Chat.'
                    : `The server also lists ${notInChat.length === 1 ? '1 model' : `${notInChat.length} models`} that ${notInChat.length === 1 ? 'is' : 'are'} not in Chat: ${notInChat.map((model) => modelName(model)).join(', ')}. Choose models to add ${notInChat.length === 1 ? 'it' : 'them'}.`}
                </p>
              )}
              {news && unsaid.length > 0 && (
                <p role="status" className="m-0 text-sm text-muted-foreground">
                  {unsaidLine(unsaid)}
                </p>
              )}
              {listed && !listed.listError && listed.others && listed.others.length > 0 && (
                <p className="m-0 text-sm text-muted-foreground">{othersLine(listed.others)}</p>
              )}
            </CardBody>
          )}
        </SetupCard>
      )}

      {media.length > 0 && (
        <SetupCard
          labelledBy="account-media"
          icon={<Boxes className="size-5" />}
          title={provider.media ? 'What it is used for' : 'What it is also used for'}
          description="Each is chosen on the ability’s own page."
        >
          <CardList>
            {media.map(({ ability, names, use, used }) => (
              <ListRow
                key={ability}
                inline
                title={MEDIA[ability].name}
                chip={used && <Chip tone="success">In use</Chip>}
                meta={
                  <>
                    <span>{names}</span>
                    <span>{use}</span>
                  </>
                }
                actions={
                  <Link
                    to="/config"
                    search={{ open: ability }}
                    className="ghost-btn no-underline"
                    aria-label={`Open ${MEDIA[ability].name}`}
                  >
                    Open
                  </Link>
                }
              />
            ))}
          </CardList>
        </SetupCard>
      )}

      <SetupCard
        labelledBy="account-settings"
        icon={<SlidersHorizontal className="size-5" />}
        title="Settings"
        description="Pause it, or change what is rarely changed."
      >
        <CardBody>
          <SwitchRow
            label="Agents may use this provider"
            description="Turn off to pause it without removing what is saved."
            checked={provider.enabled}
            disabled={busy !== null || (!provider.enabled && !provider.configured)}
            onChange={(enabled) => void setEnabled(enabled)}
          />
          {advancedFields.map((field) => (
            <FieldRow
              key={field.envVar}
              field={field}
              // A list the server would not give was asked with the settings as they were: it
              // is asked again with what was just saved, which may be the key it wanted.
              onSaved={() => {
                if (listed?.listError) void refresh()
              }}
            />
          ))}
          {provider.fields.length > 0 && (
            <p className="m-0 text-xs text-muted-foreground">
              Setting names, for <code>bazilion config set</code> and the daemon’s environment:{' '}
              {provider.fields.map((field) => field.envVar).join(', ')}. A value set in the
              environment wins over the one saved here.
            </p>
          )}
        </CardBody>
      </SetupCard>

      <SetupCard
        labelledBy="account-delete"
        icon={<Trash2 className="size-5" />}
        title={`Disconnect ${provider.displayName}`}
        description={`Removes ${
          signin ? 'the sign-in' : provider.connect === 'local' ? 'the address' : 'the key'
        }, its models from Chat and its test.`}
        action={
          <Button
            variant="danger"
            disabled={busy !== null}
            onClick={() => setConfirmDisconnect(true)}
          >
            Disconnect
          </Button>
        }
      />

      {taking && news && (
        <TakeAll
          provider={provider}
          chat={news.chat}
          fills={news.fills}
          reading={listing?.state === 'reading'}
          onClose={() => setTaking(false)}
          onStale={() => {
            // What was refused was changed somewhere else: the list is read again, and the
            // page's own part with it.
            void refresh(true)
          }}
          onSaved={async () => {
            await onChanged()
            setTaking(false)
            // The list is read again: what was added is no longer offered.
            void refresh()
          }}
        />
      )}

      <ConfirmDialog
        open={confirmDisconnect}
        onOpenChange={setConfirmDisconnect}
        title={`Disconnect ${provider.displayName}?`}
        description={
          <>
            <p className="m-0">
              This removes{' '}
              {signin
                ? 'the saved ChatGPT sign-in'
                : provider.connect === 'local'
                  ? 'the saved address'
                  : 'the saved credentials'}{' '}
              and takes its {provider.models.length === 1 ? 'model' : 'models'} out of Chat.
            </p>
            {agents > 0 && (
              <p className="m-0 mt-2">
                {agents === 1 ? '1 Agent runs' : `${agents} Agents run`} on its models and will be
                refused until given another model. Agent templates move to another model by
                themselves.
              </p>
            )}
            {stops.length > 0 && (
              <p className="m-0 mt-2">
                {andList(stops)} {stops.length === 1 ? 'uses' : 'use'} it too, and{' '}
                {stops.length === 1 ? 'stops' : 'stop'} until another model is chosen, unless a
                fallback steps in.
              </p>
            )}
          </>
        }
        confirmLabel={`Disconnect ${provider.displayName}`}
        onConfirm={disconnect}
      />
    </>
  )
}

/** The media abilities an account does or could do, with its models and what each is used for. */
function mediaUses(
  models: ModelsResponse,
  provider: string,
): { ability: MediaAbility; names: string; use: string; used: boolean }[] {
  return MEDIA_ORDER.flatMap((ability) => {
    const entry = models[ability]
    const routes = entry.routes.filter((route) => route.provider === provider)
    if (routes.length === 0) return []
    const uses = routes
      .map((route) => routeUse(entry, route.id))
      .filter((use) => use !== 'Not used yet')
    return [
      {
        ability,
        names: routes.map((route) => route.model).join(', '),
        use: uses.length > 0 ? uses.join(' · ') : 'Not used yet',
        used: uses.length > 0,
      },
    ]
  })
}

/** The models a server's list says nothing of and that are not in Chat, in a sentence. */
function unsaidLine(models: readonly CatalogModel[]): string {
  const names = models.map((model) => modelName(model)).join(', ')
  return models.length === 1
    ? `Its list does not say what ${names} is for, so it is not added with the rest. Choose models to add it, if it is a chat model.`
    : `Its list does not say what ${models.length} models are for, so they are not added with the rest: ${names}. Choose models to add the ones that are chat models.`
}

/** What a server lists that is not in use yet, in a sentence. */
function newsLine(news: { chat: readonly CatalogModel[]; fills: readonly SettingFill[] }): string {
  const names = news.chat.map((model) => modelName(model)).join(', ')
  const chat =
    news.chat.length === 0
      ? ''
      : `${news.chat.length === 1 ? '1 chat model' : `${news.chat.length} chat models`} (${names})`
  const lines = news.fills.length === 0 ? '' : `a model for ${andList(news.fills.map(fillName))}`
  return `Not in use yet: ${[chat, lines].filter(Boolean).join(', and ')}.`
}

/** Where each setting that takes a server's model is chosen, by the setting's name. */
const SETTING_PLACE = new Map<string, string>([
  ...MEDIA_ORDER.map((ability): [string, string] => [MEDIA[ability].field, MEDIA[ability].name]),
  ['BAZILION_MEMORY_EMBEDDINGS', 'Memory search'],
  ['BAZILION_MEMORY_RERANKER', 'Memory search'],
])

/** Where a server's models that are not for chat are chosen: "image under Images; …". */
function othersLine(others: readonly OtherModel[]): string {
  const chosen = new Map<string, string[]>()
  const unused: string[] = []
  for (const model of others) {
    // A speech model is chosen wherever it speaks the way that is asked for there.
    const places = new Set(model.settings.flatMap((setting) => SETTING_PLACE.get(setting) ?? []))
    if (places.size === 0) unused.push(model.id)
    for (const place of places) chosen.set(place, [...(chosen.get(place) ?? []), model.id])
  }
  const places = [...chosen].map(([place, ids]) => `${andList(ids)} under ${place}`)
  return [
    places.length > 0 ? `Its other models are chosen elsewhere: ${places.join('; ')}.` : '',
    unused.length > 0 ? `Bazilion does not use ${unused.join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join(' ')
}
