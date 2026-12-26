import type {
  CatalogModel,
  ChatModelEntry,
  ProviderCatalogResponse,
  ProviderConfigEntry,
  SetProviderModelsResponse,
} from '@bazilion/api-types'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { matchesModel, modelName } from '../../lib/model-facts'
import { useResource } from '../../lib/use-resource'
import { Button } from '../Button'
import { Dialog } from '../Dialog'
import { Segmented } from '../Segmented'
import { SearchField } from '../ui/parts'
import { ModelRow } from './provider-parts'

type Filter = 'all' | 'images' | 'reasoning'

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'images', label: 'Sees images' },
  { id: 'reasoning', label: 'Reasoning' },
]

/** Rows of one provider shown at once; a search narrows the rest down. */
const MAX_ROWS = 80

interface Loaded {
  provider: ProviderConfigEntry
  catalog: ProviderCatalogResponse
}

/**
 * Choose the chat models Agents may use, across every connected provider: names, sizes and prices
 * from the bundled catalog, plus what each provider reports itself. Saving replaces each changed
 * provider's list.
 */
export function ModelPicker({
  providers,
  chat,
  onClose,
  onSaved,
  onAddProvider,
}: {
  /** The providers Agents may use. */
  providers: ProviderConfigEntry[]
  /** The models in use now, for who runs on each. */
  chat: ChatModelEntry[]
  onClose: () => void
  onSaved: () => Promise<void>
  onAddProvider: () => void
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [dated, setDated] = useState(false)
  const [aliases, setAliases] = useState(false)
  const [picked, setPicked] = useState<Record<string, string[]> | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A local server's list read again (Refresh), by provider: the ticks stay as they are.
  const [fresh, setFresh] = useState<Record<string, ProviderCatalogResponse>>({})
  const [refreshing, setRefreshing] = useState<Record<string, string | true>>({})
  const refreshes = useRef(new Map<string, AbortController>())
  useEffect(() => {
    const running = refreshes.current
    return () => {
      for (const request of running.values()) request.abort()
    }
  }, [])

  const ids = providers.map((provider) => provider.id).join(',')
  const catalogs = useResource(
    async (signal) => {
      const loaded = await Promise.all(
        providers.map(async (provider): Promise<Loaded> => {
          const catalog = await api<ProviderCatalogResponse>(
            `/api/config/providers/${encodeURIComponent(provider.id)}/catalog`,
            { signal },
          )
          return { provider, catalog }
        }),
      )
      setPicked(
        Object.fromEntries(
          loaded.map(({ provider, catalog }) => [
            provider.id,
            catalog.models.filter((model) => model.selected).map((model) => model.id),
          ]),
        ),
      )
      return loaded
    },
    [ids],
  )

  // Each provider's list: the one read when the dialog opened, or the one read again since.
  const lists = useMemo(
    () =>
      (catalogs.data ?? []).map(({ provider, catalog }) => ({
        provider,
        catalog: fresh[provider.id] ?? catalog,
      })),
    [catalogs.data, fresh],
  )

  async function refresh(provider: ProviderConfigEntry) {
    refreshes.current.get(provider.id)?.abort()
    const request = new AbortController()
    refreshes.current.set(provider.id, request)
    setRefreshing((current) => ({ ...current, [provider.id]: true }))
    try {
      const catalog = await api<ProviderCatalogResponse>(
        `/api/config/providers/${encodeURIComponent(provider.id)}/catalog`,
        { signal: request.signal },
      )
      setFresh((current) => ({ ...current, [provider.id]: catalog }))
      setRefreshing(({ [provider.id]: _, ...rest }) => rest)
    } catch (cause) {
      if (request.signal.aborted) return
      setRefreshing((current) => ({ ...current, [provider.id]: errorMessage(cause) }))
    } finally {
      if (refreshes.current.get(provider.id) === request) refreshes.current.delete(provider.id)
    }
  }

  const picks = picked ?? {}
  const isPicked = (provider: string, model: string) => picks[provider]?.includes(model) ?? false
  // One for each provider, for good: a key typed in the search draws none of the rows again.
  const togglers = useRef(new Map<string, (model: string) => void>())
  const togglerOf = (provider: string) => {
    let toggler = togglers.current.get(provider)
    if (!toggler) {
      toggler = (model: string) =>
        setPicked((current) => {
          const list = current?.[provider] ?? []
          return {
            ...current,
            [provider]: list.includes(model) ? list.filter((id) => id !== model) : [...list, model],
          }
        })
      togglers.current.set(provider, toggler)
    }
    return toggler
  }

  const shown = (model: CatalogModel, provider: ProviderConfigEntry) => {
    if (query) return matchesModel(model, query)
    if (model.dated && !dated && !isPicked(provider.id, model.id)) return false
    if (model.aliasOf && !aliases && !isPicked(provider.id, model.id)) return false
    if (filter === 'images') return model.images === true
    if (filter === 'reasoning') return model.reasoning === true
    return true
  }

  const changed = useMemo(
    () =>
      lists.filter(({ provider, catalog }) => {
        const before = catalog.models.filter((model) => model.selected).map((model) => model.id)
        const after = picks[provider.id] ?? []
        return before.length !== after.length || before.some((id) => !after.includes(id))
      }),
    [lists, picks],
  )
  // Removing a model somebody runs on is allowed, and said before it happens.
  const stranded = chat.filter(
    (model) =>
      model.usedBy.agents > 0 &&
      changed.some(({ provider }) => provider.id === model.provider) &&
      !isPicked(model.provider, model.id),
  )
  const total = Object.values(picks).reduce((sum, list) => sum + list.length, 0)

  async function save() {
    setSaving(true)
    setError(null)
    try {
      for (const { provider } of changed) {
        await api<SetProviderModelsResponse>(
          `/api/config/providers/${encodeURIComponent(provider.id)}/models`,
          { method: 'PUT', body: { models: picks[provider.id] ?? [] } },
        )
      }
      await onSaved()
      onClose()
    } catch (cause) {
      setError(errorMessage(cause))
      setSaving(false)
    }
  }

  return (
    <Dialog
      title="Chat models"
      description="Tick the models your Agents may use. Each Agent and each template picks one of them."
      onClose={onClose}
      busy={saving}
      className="top-[4dvh] max-h-[92dvh] max-w-3xl translate-y-0 content-start"
    >
      <div className="flex flex-wrap items-center gap-2">
        <SearchField
          label="Search models"
          placeholder="Search by name, for example haiku"
          value={query}
          onChange={setQuery}
          className="flex-1 basis-60"
        />
        <Segmented label="Show" value={filter} options={FILTERS} onChange={setFilter} />
      </div>

      <div className="max-h-[min(58dvh,36rem)] min-h-40 overflow-y-auto rounded-xl border border-border">
        {catalogs.loading && !catalogs.data && (
          <div className="p-4 text-sm text-muted-foreground">Reading the model lists…</div>
        )}
        {catalogs.error && (
          <div role="alert" className="p-4 text-sm text-danger">
            {catalogs.error}
          </div>
        )}
        {catalogs.data?.length === 0 && (
          <div className="p-4 text-sm text-muted-foreground">
            No provider is connected yet. Add one to see its models here.
          </div>
        )}
        {lists.map(({ provider, catalog }) => {
          const matching = withTicked(catalog.models, picks[provider.id]).filter((model) =>
            shown(model, provider),
          )
          const reading = refreshing[provider.id]
          const rows = matching.slice(0, MAX_ROWS)
          const hiddenDated = catalog.models.filter(
            (model) => model.dated && !isPicked(provider.id, model.id),
          ).length
          const hiddenAliases = catalog.models.filter(
            (model) => model.aliasOf && !isPicked(provider.id, model.id),
          ).length
          if (query && matching.length === 0) return null
          return (
            <section key={provider.id} aria-label={provider.displayName}>
              <div className="flex flex-wrap items-baseline gap-x-2 border-b border-border bg-muted/50 px-4 py-2">
                <h3 className="m-0 font-body text-xs font-bold uppercase tracking-[0.08em] text-muted-foreground">
                  {provider.displayName}
                </h3>
                <span className="text-xs text-muted-foreground">
                  {(picks[provider.id] ?? []).length} of {catalog.models.length} in use
                </span>
                {catalog.listError && (
                  <span className="text-xs text-warning">
                    Its own list could not be read: {catalog.listError}
                  </span>
                )}
                {typeof reading === 'string' && (
                  <span role="alert" className="text-xs text-danger">
                    {reading}
                  </span>
                )}
                {provider.connect === 'local' && (
                  <button
                    type="button"
                    disabled={reading === true || saving}
                    aria-label={`Refresh ${provider.displayName}'s list`}
                    onClick={() => void refresh(provider)}
                    className="ml-auto text-xs font-semibold text-primary disabled:text-muted-foreground"
                  >
                    {reading === true ? 'Reading…' : 'Refresh'}
                  </button>
                )}
              </div>
              {rows.length === 0 && (
                <div className="border-b border-border px-4 py-3 text-sm text-muted-foreground">
                  {catalog.models.length === 0 ? 'It lists no model.' : 'Nothing matches.'}
                </div>
              )}
              {rows.map((model) => (
                <ModelRow
                  key={model.id}
                  model={model}
                  plain
                  connect={provider.connect}
                  checked={isPicked(provider.id, model.id)}
                  disabled={saving}
                  onToggle={togglerOf(provider.id)}
                  className="px-4 hover:bg-accent/30"
                />
              ))}
              {matching.length > rows.length && (
                <div className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
                  {matching.length - rows.length} more: search to narrow them down.
                </div>
              )}
              {!query && hiddenDated > 0 && (
                <div className="border-b border-border px-4 py-1.5">
                  <button
                    type="button"
                    onClick={() => setDated((open) => !open)}
                    className="text-xs font-semibold text-primary"
                  >
                    {dated
                      ? 'Hide dated versions'
                      : `Show ${hiddenDated} dated ${hiddenDated === 1 ? 'version' : 'versions'} of the same models`}
                  </button>
                </div>
              )}
              {!query && hiddenAliases > 0 && (
                <div className="border-b border-border px-4 py-1.5">
                  <button
                    type="button"
                    onClick={() => setAliases((open) => !open)}
                    className="text-xs font-semibold text-primary"
                  >
                    {aliases
                      ? 'Hide the other names'
                      : `Show ${hiddenAliases} other ${hiddenAliases === 1 ? 'name' : 'names'} the server gives these models`}
                  </button>
                </div>
              )}
            </section>
          )
        })}
      </div>

      {stranded.length > 0 && (
        <p role="status" className="m-0 rounded-xl bg-warning/10 px-3 py-2 text-sm text-warning">
          {stranded.map((model) => modelName(model)).join(', ')}{' '}
          {stranded.length === 1 ? 'is' : 'are'} in use by Agents. They are refused until you give
          them another model in their Agent tab.
        </p>
      )}
      {error && (
        <p role="alert" className="m-0 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-frost pt-4">
        <span className="min-w-0 flex-1 basis-40 text-sm text-muted-foreground">
          {total === 1 ? '1 model in Chat' : `${total} models in Chat`}
        </span>
        <button
          type="button"
          onClick={onAddProvider}
          className="text-sm font-semibold text-primary"
        >
          A model from another provider?
        </button>
        <Button variant="ghost" disabled={saving} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={saving || changed.length === 0}
          onClick={() => void save()}
        >
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </Dialog>
  )
}

/**
 * The provider's list, and the models ticked in this dialog that it no longer has (a local server
 * read again): they stay, marked, until they are unticked.
 */
function withTicked(models: CatalogModel[], ticked: string[] | undefined): CatalogModel[] {
  const missing = (ticked ?? []).filter((id) => !models.some((model) => model.id === id))
  if (missing.length === 0) return models
  return [
    ...models,
    ...missing.map((id) => ({ id, selected: false, suggested: false, notListed: true })),
  ]
}
