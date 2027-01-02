import type {
  CatalogModel,
  ConnectProviderRequest,
  ConnectProviderResponse,
  ProviderCatalogResponse,
  ProviderConfigEntry,
  ProviderFailure,
  ServiceFieldState,
  SettingFill,
} from '@bazilion/api-types'
import { ChevronRight, Images, X } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { abilityWords, andList, fillSettings } from '../../lib/abilities'
import { ApiError, api, errorMessage } from '../../lib/api'
import { cheapest, initialPicks, matchesModel, modelName } from '../../lib/model-facts'
import { useResource } from '../../lib/use-resource'
import { Button } from '../Button'
import { SearchField, Waiting } from '../ui/parts'
import { FailureBox, ModelRow } from './provider-parts'
import { FillChecks } from './ServerFills'

/** A connection that was saved, with the lines of What Agents can do it filled. */
export type Connected = Extract<ConnectProviderResponse, { connected: true }> & {
  filled?: readonly SettingFill[]
}

/** Rows of a long catalog shown at once; typing narrows it down. */
const MAX_ROWS = 60

function initialValues(provider: ProviderConfigEntry): Record<string, string> {
  const values: Record<string, string> = {}
  for (const field of provider.fields) {
    values[field.envVar] = field.kind === 'config' ? (field.value ?? '') : ''
  }
  // A local server answers at its usual address until another one is typed.
  const address = provider.fields.find((field) => field.kind === 'config' && !field.advanced)
  if (provider.connect === 'local' && address && !address.set) {
    values[address.envVar] = provider.address ?? ''
  }
  return values
}

/** The fields whose value is not what is stored: only those are sent. */
function changedFields(
  provider: ProviderConfigEntry,
  values: Record<string, string>,
): Record<string, string> {
  const changed: Record<string, string> = {}
  for (const field of provider.fields) {
    const value = (values[field.envVar] ?? '').trim()
    if (field.kind === 'secret') {
      if (value) changed[field.envVar] = value
    } else if (value !== (field.value ?? '')) {
      // The usual address of a local server is the default: nothing to store.
      if (!field.set && provider.connect === 'local' && value === provider.address) continue
      changed[field.envVar] = value
    }
  }
  return changed
}

/**
 * Connect a provider in one step: its key, sign-in or address, the models Agents may use, and one
 * button that tests before anything is saved. Used by "Add a provider" and by the first run. A
 * model server that says what its models are for (llama-swap) is taken whole (BAZ-168): every
 * chat model it lists is ticked, and so is each line of What Agents can do that has no model
 * and that it has one for.
 */
export function ProviderConnect({
  provider,
  onConnected,
}: {
  provider: ProviderConfigEntry
  onConnected: (result: Connected) => void | Promise<void>
}) {
  const more = provider.media ? [] : provider.gives.filter((ability) => ability !== 'chat')
  const [values, setValues] = useState(() => initialValues(provider))
  // What a local server's own list is asked with: the address and the key, once typed.
  const [lookup, setLookup] = useState(() => changedLookup(provider, initialValues(provider)))
  const [picked, setPicked] = useState<Set<string> | null>(null)
  // The lines the server would fill that are left as they are: none, until one is unticked.
  const [left, setLeft] = useState<ReadonlySet<string>>(NO_PICKS)
  const [extra, setExtra] = useState<string[]>([])
  const [typedModel, setTypedModel] = useState('')
  // The reader asked for the whole catalog, where a long one shows what is suggested.
  const [seeAll, setSeeAll] = useState(false)
  const [showMore, setShowMore] = useState(false)
  const [query, setQuery] = useState('')
  const [phase, setPhase] = useState<'idle' | 'signin' | 'connecting'>('idle')
  const [signedIn, setSignedIn] = useState(provider.configured)
  const [failure, setFailure] = useState<ProviderFailure | null>(null)
  const [error, setError] = useState<string | null>(null)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  // The form can be taller than its dialog: what went wrong is brought into view.
  const outcome = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (failure || error) outcome.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [failure, error])

  const catalog = useResource(
    (signal) =>
      api<ProviderCatalogResponse>(
        `/api/config/providers/${encodeURIComponent(provider.id)}/catalog`,
        { body: { fields: lookup }, signal },
      ),
    [provider.id, JSON.stringify(lookup)],
  )
  const models = useMemo<CatalogModel[]>(() => {
    // Suggested models lead, in the provider's own order: the first model saved becomes the
    // Default template's on a first run.
    const rank = (model: CatalogModel) => {
      const at = provider.suggested.indexOf(model.id)
      return at === -1 ? provider.suggested.length : at
    }
    const listed = [...(catalog.data?.models ?? [])].sort((a, b) => rank(a) - rank(b))
    const known = new Set(listed.map((model) => model.id))
    return [
      ...listed,
      ...extra
        .filter((id) => !known.has(id))
        .map((id) => ({ id, selected: false, suggested: false })),
    ]
  }, [catalog.data, extra, provider.suggested])

  // Tick the suggested models once the list is known, and again when another server answers.
  useEffect(() => {
    const listed = catalog.data?.models
    if (!listed) return
    setPicked((current) => {
      if (current && [...current].some((id) => listed.some((model) => model.id === id))) {
        return current
      }
      return new Set(initialPicks(listed))
    })
  }, [catalog.data])
  // A short list, or one with nothing to suggest, is shown whole. It goes by the list that is
  // there: the one of a server that answers after none did, or at another address, is judged
  // for itself, and not by the empty one before it. Ticking never changes this: the rows stay
  // where they are while they are being chosen.
  const whole = useMemo(() => {
    const listed = catalog.data?.models
    return listed !== undefined && (listed.length <= 6 || initialPicks(listed).length === 0)
  }, [catalog.data])

  const picks = picked ?? NO_PICKS
  const fills = catalog.data?.fills ?? NO_FILLS
  const leave = useCallback(
    (place: string) =>
      setLeft((current) => {
        const next = new Set(current)
        if (next.has(place)) next.delete(place)
        else next.add(place)
        return next
      }),
    [],
  )
  // What the list shows, worked out when the list, the ticks or the search change: not at each
  // key typed in a field beside it (the API key, the address).
  const chosen = useMemo(() => models.filter((model) => picks.has(model.id)), [models, picks])
  const asked = useMemo(() => cheapest(chosen), [chosen])
  const busy = phase !== 'idle'
  const local = provider.connect === 'local'
  const signin = provider.connect === 'signin'
  const mainFields = provider.fields.filter((field) => !field.advanced)
  const advancedFields = provider.fields.filter((field) => field.advanced)
  // A server that answers and refuses its list asks for a key, or for another one than the
  // list was asked with: the field for it is shown, since it is among the rarer settings.
  const refused = local && catalog.data?.listRefused === true
  const keyField = provider.fields.find((field) => field.kind === 'secret')
  const keyAdvanced = keyField?.advanced === true
  useEffect(() => {
    if (refused && keyAdvanced) setShowMore(true)
  }, [refused, keyAdvanced])
  const credentialsReady =
    signin ||
    provider.configured ||
    mainFields.every((field) => field.set || (values[field.envVar] ?? '').trim().length > 0)
  const shortlist = useMemo(
    () => models.filter((model) => model.suggested || model.selected || picks.has(model.id)),
    [models, picks],
  )
  const browsing = seeAll || whole
  const matching = useMemo(
    () =>
      browsing
        ? models.filter((model) =>
            // A dated copy stays out of the way unless it is searched for or already ticked.
            query ? matchesModel(model, query) : !model.dated || picks.has(model.id),
          )
        : shortlist,
    [browsing, models, query, picks, shortlist],
  )
  // Only a catalog that is searched is cut: what is suggested, in Chat or ticked is shown
  // whole, since nothing beside that list would find a row left out of it.
  const rows = useMemo(
    () => (browsing ? matching.slice(0, MAX_ROWS) : matching),
    [browsing, matching],
  )
  // A server taken whole suggests every model it lists: the mark would be on each of them.
  const wholeList = useMemo(
    () => models.length > 1 && models.every((model) => model.suggested),
    [models],
  )
  // The same for the life of the form: a key typed beside the list draws none of its rows.
  const toggle = useCallback(
    (id: string) =>
      setPicked((current) => {
        const next = new Set(current)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      }),
    [],
  )

  function addTyped() {
    const id = typedModel.trim()
    if (!id) return
    setExtra((current) => (current.includes(id) ? current : [...current, id]))
    setPicked((current) => new Set(current).add(id))
    setTypedModel('')
  }

  async function submit(test: boolean) {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setFailure(null)
    setError(null)
    try {
      if (signin && !signedIn) {
        setPhase('signin')
        await api('/api/auth/openai/login', { method: 'POST', signal: controller.signal })
        setSignedIn(true)
      }
      setPhase('connecting')
      const settings = fillSettings(fills, left)
      const body: ConnectProviderRequest = {
        fields: changedFields(provider, values),
        models: chosen.map((model) => model.id),
        ...(Object.keys(settings).length > 0 ? { settings } : {}),
        // A test needs a model to ask: with none ticked this only saves.
        ...(test && chosen.length > 0 ? {} : { test: false }),
      }
      const result = await api<ConnectProviderResponse>(
        `/api/config/providers/${encodeURIComponent(provider.id)}/connect`,
        { body, signal: controller.signal },
      )
      if (controller.signal.aborted) return
      if (result.connected) {
        await onConnected({ ...result, filled: fills.filter((fill) => !left.has(fill.place)) })
      } else setFailure(result.failure)
    } catch (cause) {
      if (controller.signal.aborted) return
      setError(errorMessage(cause))
      // Refused as no longer so (a line got a model since the list was read, the server lists
      // other models now): nothing was saved, and the list is read again.
      if (cause instanceof ApiError && cause.status === 409) void catalog.reload()
    } finally {
      if (request.current === controller) setPhase('idle')
    }
  }

  let testNote = provider.media
    ? `${provider.displayName} has no chat models. Its key is saved for the abilities that use it, and checked when one does.`
    : 'No chat model is ticked, so nothing is tested.'
  if (chosen.length > 0) {
    const target = asked ? modelName(asked) : 'a model'
    const rank = asked?.price ? 'cheapest' : 'first'
    const which = chosen.length > 1 ? `${target}, the ${rank} one ticked` : target
    testNote =
      signin && !signedIn
        ? `After the sign-in, one short message goes to ${which}.`
        : `The test sends one short message to ${which}.`
    if (asked?.price && !signin) testNote += ' It costs a fraction of a cent.'
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void submit(true)
      }}
      className="grid gap-4"
    >
      {provider.hint && <p className="m-0 text-sm text-muted-foreground">{provider.hint}</p>}

      {signin && (
        <p className="m-0 rounded-md border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
          {signedIn
            ? 'You are signed in with ChatGPT. Bazilion renews the sign-in by itself.'
            : 'A browser tab opens on the machine Bazilion runs on, and you sign in with your ChatGPT account there. On another machine, run bazilion provider chatgpt login --device-code on it instead.'}
        </p>
      )}

      {mainFields.map((field, index) => (
        <FieldInput
          key={field.envVar}
          field={field}
          value={values[field.envVar] ?? ''}
          disabled={busy}
          autoFocus={index === 0 && !local}
          onChange={(value) => setValues((current) => ({ ...current, [field.envVar]: value }))}
          onCommit={local ? () => setLookup(changedLookup(provider, values)) : undefined}
        />
      ))}

      {advancedFields.length > 0 && (
        <div>
          <button
            type="button"
            aria-expanded={showMore}
            onClick={() => setShowMore((open) => !open)}
            className="flex items-center gap-1.5 text-sm font-semibold text-foreground"
          >
            <ChevronRight
              className={`size-4 text-muted-foreground transition-transform ${showMore ? 'rotate-90' : ''}`}
              aria-hidden="true"
            />
            More settings
          </button>
          {showMore && (
            <div className="mt-2 grid gap-3 rounded-md border border-border bg-muted/40 p-3">
              {advancedFields.map((field) => (
                <FieldInput
                  key={field.envVar}
                  field={field}
                  value={values[field.envVar] ?? ''}
                  disabled={busy}
                  onChange={(value) =>
                    setValues((current) => ({ ...current, [field.envVar]: value }))
                  }
                  onCommit={local ? () => setLookup(changedLookup(provider, values)) : undefined}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* A media account has no chat models to choose (ElevenLabs). */}
      {!provider.media && (
        <fieldset className="m-0 min-w-0 border-0 p-0">
          <legend className="mb-2 flex w-full flex-wrap items-baseline gap-x-2 p-0">
            <span className="text-sm font-semibold text-foreground">
              Models your Agents can use
            </span>
            <span className="text-xs text-muted-foreground">
              {local
                ? 'What the server reports. You can change this later.'
                : `${models.length} available. You can change this later.`}
            </span>
          </legend>

          {local && catalog.data?.listError && (
            <div className="mb-2 flex flex-wrap items-center gap-3 rounded-md border border-warning/35 bg-warning/10 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                {refused ? (
                  <Refused
                    provider={provider}
                    address={values[mainFields[0]?.envVar ?? ''] || 'that address'}
                    // The key the list was asked with: one typed here, else the saved one.
                    sent={
                      keyField === undefined
                        ? 'none'
                        : lookup[keyField.envVar]
                          ? 'typed'
                          : keyField.set
                            ? 'saved'
                            : 'none'
                    }
                    where={keyAdvanced ? ' under More settings' : ''}
                  />
                ) : (
                  <>
                    Nothing answers at {values[mainFields[0]?.envVar ?? ''] || 'that address'}.
                    Start {provider.displayName} and switch its server on.
                  </>
                )}
              </span>
              <Button
                variant="ghost"
                disabled={catalog.loading}
                onClick={() => {
                  setLookup(changedLookup(provider, values))
                  void catalog.reload()
                }}
              >
                {catalog.loading ? 'Looking…' : 'Look again'}
              </Button>
            </div>
          )}

          {browsing && models.length > 8 && (
            <SearchField
              label={`Search ${provider.displayName} models`}
              placeholder="Search by name"
              value={query}
              onChange={setQuery}
              className="mb-2"
            />
          )}
          {browsing && models.length > 8 && chosen.length > 0 && (
            <Ticked chosen={chosen} busy={busy} onToggle={toggle} />
          )}

          <div className="max-h-72 overflow-y-auto rounded-md border border-border">
            {catalog.loading && !catalog.data && (
              <div className="p-3 text-sm text-muted-foreground">Reading the model list…</div>
            )}
            {catalog.error && <div className="p-3 text-sm text-danger">{catalog.error}</div>}
            {catalog.data && rows.length === 0 && (
              <div className="p-3 text-sm text-muted-foreground">
                {query
                  ? 'No model matches.'
                  : local
                    ? 'The server lists no model yet.'
                    : 'No models are listed for this provider. Add one by its id below.'}
              </div>
            )}
            {rows.map((model) => (
              <ModelRow
                key={model.id}
                model={model}
                connect={provider.connect}
                checked={picks.has(model.id)}
                disabled={busy}
                onToggle={toggle}
                plain={wholeList}
                className="px-3 last:border-b-0"
              />
            ))}
            {matching.length > rows.length && (
              <div className="p-3 text-xs text-muted-foreground">
                {matching.length - rows.length} more: search to narrow them down.
              </div>
            )}
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            {!browsing && models.length > shortlist.length && (
              <button
                type="button"
                onClick={() => setSeeAll(true)}
                className="text-sm font-semibold text-primary"
              >
                See all {models.length}
              </button>
            )}
            {browsing && !local && (
              <span className="flex min-w-0 flex-1 basis-64 items-center gap-2">
                <input
                  type="text"
                  aria-label="A model id that is not listed"
                  placeholder="A model id that is not listed"
                  value={typedModel}
                  disabled={busy}
                  onChange={(event) => setTypedModel(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      addTyped()
                    }
                  }}
                  className="min-h-10 font-mono text-sm"
                />
                <Button variant="ghost" disabled={busy || !typedModel.trim()} onClick={addTyped}>
                  Add
                </Button>
              </span>
            )}
          </div>
        </fieldset>
      )}

      {fills.length > 0 && (
        <fieldset className="m-0 min-w-0 border-0 p-0">
          <legend className="mb-2 flex w-full flex-wrap items-baseline gap-x-2 p-0">
            <span className="text-sm font-semibold text-foreground">
              What else your Agents can do with it
            </span>
            <span className="text-xs text-muted-foreground">
              Each has no model yet, and gets the server’s. You can change this later.
            </span>
          </legend>
          <FillChecks fills={fills} left={left} disabled={busy} onToggle={leave} />
        </fieldset>
      )}

      {more.length > 0 && fills.length === 0 && (
        <p className="m-0 flex items-start gap-2 text-sm text-muted-foreground">
          <Images className="mt-0.5 size-4 shrink-0 text-accent-foreground" aria-hidden="true" />
          <span>
            {signin
              ? 'The same sign-in'
              : provider.connect === 'local'
                ? 'The same server'
                : 'The same key'}{' '}
            can also be used for {andList(more.map(abilityWords))}.
          </span>
        </p>
      )}

      <div ref={outcome} className="grid gap-3 empty:hidden">
        {failure && <FailureBox failure={failure} />}
        {error && (
          <p role="alert" className="m-0 rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">
            {error}
          </p>
        )}
      </div>

      {busy ? (
        <Waiting>
          {phase === 'signin'
            ? 'Waiting for the ChatGPT sign-in in the browser…'
            : asked
              ? `Asking ${modelName(asked)} for a short reply…`
              : 'Saving…'}
        </Waiting>
      ) : (
        <div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button
              variant="primary"
              type="submit"
              disabled={!credentialsReady || (local && chosen.length === 0)}
            >
              {signin && !signedIn
                ? 'Sign in with ChatGPT'
                : chosen.length === 0
                  ? 'Connect'
                  : 'Connect and test'}
            </Button>
            {chosen.length > 0 && !(signin && !signedIn) && (
              <button
                type="button"
                disabled={!credentialsReady}
                onClick={() => void submit(false)}
                className="text-sm font-semibold text-primary disabled:opacity-50"
              >
                Save without testing
              </button>
            )}
          </div>
          <p className="m-0 mt-2 text-xs text-muted-foreground">{testNote}</p>
        </div>
      )}
    </form>
  )
}

/**
 * What a local server's own list is asked with where that is not what is saved: the address
 * being typed, and a key typed beside it, since a server that asks for one lists nothing to a
 * request without it. Nothing of it is stored by looking.
 */
function changedLookup(
  provider: ProviderConfigEntry,
  values: Record<string, string>,
): Record<string, string> {
  return provider.connect === 'local' ? changedFields(provider, values) : {}
}

/** A server that answered and would not list its models: what it wants, in place of "start it". */
function Refused({
  provider,
  address,
  sent,
  where,
}: {
  provider: ProviderConfigEntry
  address: string
  sent: 'typed' | 'saved' | 'none'
  where: string
}) {
  if (sent === 'none') {
    return (
      <>
        {provider.displayName} at {address} asks for an API key. Type it{where}.
      </>
    )
  }
  return (
    <>
      {provider.displayName} at {address} does not take {sent === 'typed' ? 'this' : 'the saved'}{' '}
      API key. Type {sent === 'typed' ? 'another' : 'the one it asks for'}
      {where}.
    </>
  )
}

function FieldInput({
  field,
  value,
  disabled,
  autoFocus = false,
  onChange,
  onCommit,
}: {
  field: ServiceFieldState
  value: string
  disabled: boolean
  autoFocus?: boolean
  onChange: (value: string) => void
  /** The value is complete: the field lost focus or Enter was pressed. */
  onCommit?: () => void
}) {
  const secret = field.kind === 'secret'
  return (
    <label className="m-0 text-sm font-semibold text-foreground">
      {field.label}
      <input
        type={secret ? 'password' : 'text'}
        value={value}
        disabled={disabled}
        // biome-ignore lint/a11y/noAutofocus: the one field this form is opened to fill.
        autoFocus={autoFocus}
        autoComplete="off"
        spellCheck={false}
        placeholder={
          secret && field.set ? 'Saved. Paste another to replace it.' : (field.placeholder ?? '')
        }
        onChange={(event) => onChange(event.target.value)}
        onBlur={onCommit}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && onCommit) {
            event.preventDefault()
            onCommit()
          }
        }}
        className="mt-1.5 font-mono font-normal"
      />
      {(field.description || secret) && (
        <span className="mt-1 block text-xs font-normal text-muted-foreground">
          {field.description ??
            'Stored encrypted on the machine Bazilion runs on. It is never shown again.'}
        </span>
      )}
    </label>
  )
}

const NO_PICKS: ReadonlySet<string> = new Set()
const NO_FILLS: readonly SettingFill[] = []

/** The ticked models, each a way to untick it: drawn again when the ticks change. */
const Ticked = memo(function Ticked({
  chosen,
  busy,
  onToggle,
}: {
  chosen: CatalogModel[]
  busy: boolean
  onToggle: (id: string) => void
}) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs">
      <span className="text-muted-foreground">Ticked:</span>
      {chosen.map((model) => (
        <button
          key={model.id}
          type="button"
          disabled={busy}
          onClick={() => onToggle(model.id)}
          aria-label={`Untick ${modelName(model)}`}
          className="inline-flex items-center gap-1 rounded-full bg-accent px-2.5 py-1 font-semibold text-accent-foreground"
        >
          {modelName(model)}
          <X className="size-3" aria-hidden="true" />
        </button>
      ))}
    </div>
  )
})
