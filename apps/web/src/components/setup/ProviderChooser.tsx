import type { Ability, LocalProvidersResponse, ProviderConfigEntry } from '@bazilion/api-types'
import { Check, ChevronRight } from 'lucide-react'
import { useMemo, useState } from 'react'
import { ABILITY_NAMES, abilityWords, andList } from '../../lib/abilities'
import { api } from '../../lib/api'
import { providerStatus } from '../../lib/model-facts'
import { useResource } from '../../lib/use-resource'
import { matchesText } from '../../lib/web-services'
import { SearchField } from '../ui/parts'
import type { Connected } from './ProviderConnect'
import { ProviderAvatar } from './provider-parts'

type LocalServers = LocalProvidersResponse['servers']

/** A local server's address without the scheme and path: what a person recognises. */
export function hostOf(address: string): string {
  try {
    return new URL(address).host
  } catch {
    return address
  }
}

export function localLine(server: LocalServers[number] | undefined, looking: boolean): string {
  if (!server) return looking ? 'Looking…' : 'A model server on this computer'
  if (!server.found) return `Nothing at ${hostOf(server.address)}`
  const count = server.models.length
  return `Running at ${hostOf(server.address)}, ${count === 1 ? '1 model' : `${count} models`}`
}

function matches(provider: ProviderConfigEntry, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return [provider.displayName, provider.id, provider.hint ?? ''].some((text) =>
    text.toLowerCase().includes(needle),
  )
}

/** Something to add that is not a provider: an app, a web service. */
export interface OtherChoice {
  id: string
  name: string
  about: string
  /** One is added already, and how it is called. */
  added?: string | undefined
  /** Offered whatever was searched for: what is not found by name can still be added this way. */
  always?: boolean
  onPick: () => void
}

const ABILITIES = Object.keys(ABILITY_NAMES) as Ability[]

/**
 * Every provider, the most used and the local ones first; `onPick` opens the next step. With
 * `byAbility`, each says what it gives, and chips narrow the list to the ones that give one.
 */
export function ProviderChooser({
  providers,
  expanded = false,
  byAbility = false,
  ability: startAbility,
  others,
  onPick,
}: {
  providers: ProviderConfigEntry[]
  /** Show every provider at once instead of folding the long tail. */
  expanded?: boolean
  /** Say what each provider gives, and offer to list those that give one ability. */
  byAbility?: boolean
  /** The ability the list starts on. */
  ability?: Ability
  /** What else can be added: apps before the providers, web services after them. */
  others?: { apps: readonly OtherChoice[]; web: readonly OtherChoice[] }
  onPick: (provider: ProviderConfigEntry) => void
}) {
  const [query, setQuery] = useState('')
  const [ability, setAbility] = useState<Ability | null>(startAbility ?? null)
  const [showMore, setShowMore] = useState(expanded)
  const local = useResource(
    (signal) => api<LocalProvidersResponse>('/api/config/providers/local', { signal }),
    [],
  )
  const now = useMemo(() => Date.now(), [])
  const visible = providers.filter(
    (provider) => matches(provider, query) && (!ability || provider.gives.includes(ability)),
  )
  const group = (name: ProviderConfigEntry['group']) =>
    visible.filter((provider) => provider.group === name)
  const more = group('more')
  // A search or an ability narrows the list enough to show it whole.
  const searching = query.trim().length > 0 || ability !== null

  const tile = (provider: ProviderConfigEntry) => {
    const server = local.data?.servers.find((entry) => entry.id === provider.id)
    const found = provider.group === 'local' && server?.found
    const sub = provider.listed
      ? providerStatus(provider, now).label
      : provider.group === 'local'
        ? localLine(server, local.loading)
        : (provider.hint ?? provider.id)
    return (
      <button
        key={provider.id}
        type="button"
        onClick={() => onPick(provider)}
        className="flex min-h-16 min-w-0 items-center gap-3 rounded-md border border-border bg-card px-3.5 py-2.5 text-left transition-colors hover:border-primary/40 hover:bg-accent/40"
      >
        <ProviderAvatar
          name={provider.displayName}
          tone={provider.listed || found ? 'success' : 'neutral'}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-foreground">
            {provider.displayName}
          </span>
          <span
            className={`line-clamp-2 text-xs leading-snug ${provider.listed || found ? 'text-success' : 'text-muted-foreground'}`}
          >
            {sub}
          </span>
          {byAbility && (
            <span className="mt-1 flex flex-wrap gap-1">
              {provider.gives.map((given) => (
                <span
                  key={given}
                  className={`rounded-full border px-2 text-[0.6875rem] font-semibold leading-5 ${given === ability ? 'border-primary bg-primary text-primary-foreground' : 'border-primary/30 bg-accent/40 text-accent-foreground'}`}
                >
                  {ABILITY_NAMES[given]}
                </span>
              ))}
            </span>
          )}
        </span>
        {provider.listed ? (
          <Check className="size-4 shrink-0 text-success" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
      </button>
    )
  }
  const otherTile = (choice: OtherChoice) => (
    <button
      key={choice.id}
      type="button"
      onClick={choice.onPick}
      className="flex min-h-16 min-w-0 items-center gap-3 rounded-md border border-border bg-card px-3.5 py-2.5 text-left transition-colors hover:border-primary/40 hover:bg-accent/40"
    >
      <ProviderAvatar name={choice.name} tone={choice.added ? 'success' : 'neutral'} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-foreground">{choice.name}</span>
        <span
          className={`line-clamp-2 text-xs leading-snug ${choice.added ? 'text-success' : 'text-muted-foreground'}`}
        >
          {choice.added ?? choice.about}
        </span>
      </span>
      {choice.added ? (
        <Check className="size-4 shrink-0 text-success" aria-hidden="true" />
      ) : (
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
    </button>
  )
  // An ability is what a provider's models do: chosen, the rest is left out.
  const found = (choices: readonly OtherChoice[] = []) =>
    ability
      ? []
      : choices.filter((choice) => choice.always || matchesText([choice.name, choice.about], query))
  const apps = found(others?.apps)
  const web = found(others?.web)
  const nothing = visible.length === 0 && web.length === 0 && apps.every((choice) => choice.always)
  const otherSection = (title: string, choices: readonly OtherChoice[]) =>
    choices.length > 0 && (
      <div>
        <h3 className="m-0 mb-2 font-body text-xs font-bold uppercase tracking-[0.08em] text-muted-foreground">
          {title}
        </h3>
        <div className="grid gap-2 sm:grid-cols-2">{choices.map(otherTile)}</div>
      </div>
    )
  const section = (title: string, entries: ProviderConfigEntry[]) =>
    entries.length > 0 && (
      <div>
        <h3 className="m-0 mb-2 font-body text-xs font-bold uppercase tracking-[0.08em] text-muted-foreground">
          {title}
        </h3>
        <div className="grid gap-2 sm:grid-cols-2">{entries.map(tile)}</div>
      </div>
    )

  return (
    <div className="grid gap-4">
      <SearchField
        label={others ? 'Search accounts and apps' : 'Search providers'}
        placeholder={others ? 'Search by name' : `Search ${providers.length} providers`}
        value={query}
        onChange={setQuery}
      />
      {byAbility && (
        <fieldset className="m-0 border-0 p-0">
          <legend className="sr-only">Gives</legend>
          <div className="flex flex-wrap gap-1.5">
            {[null, ...ABILITIES].map((entry) => (
              <button
                key={entry ?? 'all'}
                type="button"
                aria-pressed={ability === entry}
                onClick={() => setAbility(entry)}
                className={`min-h-8 rounded-full border px-3 text-xs font-semibold transition-colors ${ability === entry ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground hover:bg-accent/40'}`}
              >
                {entry ? ABILITY_NAMES[entry] : 'All'}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      {nothing && (
        <p className="m-0 text-sm text-muted-foreground">
          {others && !ability
            ? 'Nothing by that name. Another app adds any MCP server.'
            : query.trim()
              ? `No provider matches “${query}”${ability ? ` and gives ${ABILITY_NAMES[ability]}` : ''}.`
              : 'No provider gives that.'}
        </p>
      )}
      {otherSection('Apps your Agents work in', apps)}
      {section(others ? 'Accounts that give models' : 'Most used', group('popular'))}
      {section('On this computer', group('local'))}
      {(searching || showMore) && section('More', more)}
      {!searching && !showMore && more.length > 0 && (
        <button
          type="button"
          onClick={() => setShowMore(true)}
          className="justify-self-start text-sm font-semibold text-primary"
        >
          Show {more.length} more:{' '}
          {more
            .slice(0, 4)
            .map((provider) => provider.displayName)
            .join(', ')}
          …
        </button>
      )}
      {otherSection('Web services', web)}
    </div>
  )
}

/** What a finished connect says: who answered, what was added, what was left out. */
export function ConnectedSummary({ result }: { result: Connected }) {
  const { provider, check, dropped, movedTemplates } = result
  const count = provider.models.length
  // What its models were chosen for with the connection, and what they can still be chosen for.
  const filled = result.filled ?? []
  const more = provider.gives.filter(
    (ability) => ability !== 'chat' && !filled.some((fill) => fill.place === ability),
  )
  return (
    <div role="status" className="flex items-start gap-4">
      <span
        aria-hidden="true"
        className={`flex size-11 shrink-0 items-center justify-center rounded-full ${check ? 'bg-success/10 text-success' : 'bg-muted text-muted-foreground'}`}
      >
        <Check className="size-6" />
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <div className="text-base font-semibold text-foreground">
          {check
            ? `${provider.displayName} is connected`
            : `${provider.displayName} is saved, not tested`}
        </div>
        <ul className="m-0 mt-1 list-none space-y-0.5 p-0 text-muted-foreground">
          {check && (
            <li>
              {check.modelName ?? check.model} answered in {((check.ms ?? 0) / 1000).toFixed(1)} s.
            </li>
          )}
          {provider.gives.includes('chat') && (
            <li>
              {count === 0
                ? 'No chat model is in use from it.'
                : count === 1
                  ? '1 model is in Chat.'
                  : `${count} models are in Chat.`}
              {!check && count > 0 && ' Test it from its page before you rely on it.'}
            </li>
          )}
          {dropped.map((entry) => (
            <li key={entry.model} className="text-warning">
              {entry.model} was left out: this account cannot use it.
            </li>
          ))}
          {filled.length > 0 && (
            <li>
              Its models now do{' '}
              {andList(
                filled.map((fill) =>
                  fill.place === 'memory-search' ? 'memory search' : abilityWords(fill.place),
                ),
              )}
              .
            </li>
          )}
          {more.length > 0 && <li>It can also be chosen for {andList(more.map(abilityWords))}.</li>}
          {movedTemplates.map((template) => (
            <li key={template.id}>
              The {template.name} template now uses {template.model}.
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
