// What `pnpm check:real` calls: each LLM provider and each paid tool the keys in the operator's
// environment reach, how, and what may be printed of their answers. Nothing here calls anything;
// scripts/real-check.ts runs the plan.

import { IMAGE_ROUTES, isImageModel } from '../../apps/daemon/src/core/image-generation-config.ts'
import {
  AUDIO_ROUTES,
  isMediaModel,
  providerKey,
  SPEECH_ROUTES,
  VIDEO_ROUTES,
} from '../../apps/daemon/src/core/media-routes.ts'
import {
  findProvider,
  isProviderConfigured,
  PROVIDERS,
  type ProviderDef,
  providerEndpoint,
  suggestedModels,
} from '../../apps/daemon/src/core/providers.ts'
import { SERVICES } from '../../apps/daemon/src/core/services.ts'
import { TRANSCRIPTION_ROUTES } from '../../apps/daemon/src/core/transcription-config.ts'
import { followTurn } from '../../apps/daemon/src/lib/turn-outcome.ts'
import { X_SEARCH_DEFAULT_MODEL } from '../../apps/daemon/src/lib/x-search.ts'
import { listCatalogEntries } from '../../apps/daemon/src/runtime/providers/catalog.ts'
import type { ChatFrame } from '../../packages/api-types/src/events.ts'

type Env = Readonly<Record<string, string | undefined>>

export type CheckKind =
  | 'provider'
  | 'search'
  | 'fetch'
  | 'x-search'
  | 'embeddings'
  | 'image'
  | 'speech'
  | 'transcription'
  | 'sound'
  | 'music'
  | 'video'

/**
 * An embedding model of each provider that has one for memory search and is reached with a key:
 * the first the provider table offers for it.
 */
export const EMBEDDING_MODELS: readonly (readonly [string, string])[] = PROVIDERS.flatMap(
  (provider) => {
    const [model] = provider.embeddings?.models ?? []
    return model && !provider.local ? [[provider.id, model] as const] : []
  },
)

/** These cost far more per call: they run only when `--only` names their kind or id. */
const COSTLY: ReadonlySet<CheckKind> = new Set(['music', 'video'])

export interface Check {
  /** Its name on its line and for `--only`. */
  id: string
  kind: CheckKind
  /** Further names `--only` takes for it: `providers` or `tools`, and whose key it uses. */
  tags: string[]
  /** What it calls, in a few words. */
  calls: string
  /** Why it does not run; absent when it runs. */
  skip?: string
  /** The provider whose key it uses (its id in providers.ts). */
  provider?: string
  /** The chat model a provider check asks. */
  model?: string
  /** The media route (`provider:model`) or search backend a tool check calls. */
  route?: string
  /** For a provider check: variables its scratch daemon is started without. */
  without?: string[]
}

/** What the model servers on this machine said when asked for their models. */
export type LocalServers = Record<string, { models: string[] } | { error: string }>

export interface Options {
  only: string[]
  list: boolean
  help: boolean
  /** `--model provider:model`: the chat model to ask, by provider id. */
  models: Map<string, string>
}

export class UsageError extends Error {}

export const USAGE = `Usage: pnpm check:real [--only <names>] [--model <provider:model>] [--list]

Calls each LLM provider and each paid tool once, with the keys in this environment, through
Bazilion's own code, and prints what works. Needs \`pnpm build\` first for the providers.

  --only <names>            only these: a check's name, its kind (providers, tools, search,
                            image, speech, transcription, sound, music, video, …) or whose key
                            it uses (openai, elevenlabs, …); comma-separated or repeated.
                            Music and video run only when named by kind or name.
  --model <provider:model>  the chat model to ask a provider (repeatable); by default its
                            cheapest suggested or catalogued model.
  --list                    print what would be called, and with which model, and exit.`

/** The value of `--name value` or `--name=value`, and how many arguments it took. */
function optionValue(argv: readonly string[], at: number, name: string): [string, number] {
  const arg = argv[at] as string
  if (arg.startsWith(`${name}=`)) return [arg.slice(name.length + 1), 1]
  const next = argv[at + 1]
  if (next === undefined || next.startsWith('--')) throw new UsageError(`${name} needs a value`)
  return [next, 2]
}

export function parseOptions(argv: readonly string[]): Options {
  const options: Options = { only: [], list: false, help: false, models: new Map() }
  for (let at = 0; at < argv.length; ) {
    const arg = argv[at] as string
    if (arg === '--') {
      at += 1
    } else if (arg === '--list') {
      options.list = true
      at += 1
    } else if (arg === '--help' || arg === '-h') {
      options.help = true
      at += 1
    } else if (arg === '--only' || arg.startsWith('--only=')) {
      const [value, took] = optionValue(argv, at, '--only')
      const names = value
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean)
      if (names.length === 0) throw new UsageError('--only needs a name')
      options.only.push(...names)
      at += took
    } else if (arg === '--model' || arg.startsWith('--model=')) {
      const [value, took] = optionValue(argv, at, '--model')
      const colon = value.indexOf(':')
      const provider = value.slice(0, Math.max(colon, 0))
      const model = value.slice(colon + 1).trim()
      if (colon <= 0 || !model) throw new UsageError(`--model takes provider:model, not ${value}`)
      const def = findProvider(provider)
      if (!def || def.media) throw new UsageError(`--model: ${provider} is not a chat provider`)
      options.models.set(provider, model)
      at += took
    } else {
      throw new UsageError(`unknown option ${arg}`)
    }
  }
  return options
}

// ─── Which model a provider is asked ─────────────────────────────────────

/** `candidates` with the cheapest list price first; unpriced ones keep their order, last. */
function cheapest(providerId: string, candidates: readonly string[]): string | undefined {
  const price = new Map(
    listCatalogEntries(providerId).map((model) => [
      model.id,
      model.price ? model.price.input + model.price.output : Number.POSITIVE_INFINITY,
    ]),
  )
  const cost = (model: string) => price.get(model) ?? Number.POSITIVE_INFINITY
  return candidates
    .map((model, index) => ({ model, index }))
    .sort((a, b) => cost(a.model) - cost(b.model) || a.index - b.index)[0]?.model
}

/**
 * The model a provider check asks: the one named with `--model`, else the one Setup suggests
 * (Pi's default for the provider, the one an owner gets), else the cheapest chat model of Pi's
 * catalog.
 */
export function modelFor(provider: ProviderDef, models: ReadonlyMap<string, string>) {
  const named = models.get(provider.id)
  if (named) return named
  const [suggested] = suggestedModels(provider)
  if (suggested) return suggested
  const chat = listCatalogEntries(provider.id)
    .map((model) => model.id)
    .filter((id) => !isImageModel(provider.id, id) && !isMediaModel(provider.id, id))
  return cheapest(provider.id, chat)
}

// ─── The checks ──────────────────────────────────────────────────────────

const SIGN_IN = 'not checked: needs a sign-in (ChatGPT), which no environment variable gives'
const OAUTH_TOKEN = 'ANTHROPIC_OAUTH_TOKEN'

function either(names: readonly string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : `${names[0]}`
}

function all(names: readonly string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : `${names[0]}`
}

/** Why a hosted provider has no credentials here. */
function missing(provider: ProviderDef): string {
  if (!provider.configured) return `no ${either(provider.keyEnv ?? [])}`
  if (provider.fields.length > 0) return `needs ${all(provider.fields.map((f) => f.envVar))}`
  return `no credentials in the environment: ${provider.hint ?? either(provider.credentialEnv ?? [])}`
}

function providerChecks(env: Env, options: Options, local: LocalServers): Check[] {
  const checks: Check[] = []
  for (const provider of PROVIDERS) {
    // An account for media only: its key is checked by the tools that use it.
    if (provider.media) continue
    const base = {
      id: provider.id,
      kind: 'provider' as const,
      tags: ['providers', provider.id],
      provider: provider.id,
      // The OAuth token wins over the API key when both are set: each is checked on its own.
      without: [OAUTH_TOKEN],
    }
    if (provider.id === 'openai-codex') {
      checks.push({ ...base, calls: 'a turn on a ChatGPT model', skip: SIGN_IN })
      continue
    }
    const model = modelFor(provider, options.models)
    const turn = (on: string | undefined) => (on ? `a turn on ${on}` : 'a turn')
    const noModel = `no model known: name one with --model ${provider.id}:<model>`
    if (provider.local) {
      const address = providerEndpoint(provider.id, env) ?? provider.endpoint?.fallback ?? ''
      const server = local[provider.id]
      const listed = server && 'models' in server ? server.models[0] : undefined
      const chosen = options.models.get(provider.id) ?? listed
      const skip = !server
        ? `nothing answers at ${address}`
        : 'error' in server
          ? /^\d{3}\b/.test(server.error)
            ? `${address} answers ${server.error}`
            : `nothing answers at ${address}`
          : !chosen
            ? `${address} lists no models`
            : undefined
      checks.push({
        ...base,
        calls: chosen ? `a turn on ${chosen} at ${address}` : `a turn at ${address}`,
        ...(chosen ? { model: chosen } : {}),
        ...(skip ? { skip } : {}),
      })
      continue
    }
    if (provider.id === 'anthropic') {
      const variants = [
        { id: 'anthropic', key: 'ANTHROPIC_API_KEY', without: [OAUTH_TOKEN] },
        { id: 'anthropic-oauth', key: OAUTH_TOKEN, without: ['ANTHROPIC_API_KEY'] },
      ]
      for (const variant of variants) {
        const skip = !env[variant.key]?.trim() ? `no ${variant.key}` : !model ? noModel : undefined
        checks.push({
          ...base,
          id: variant.id,
          without: variant.without,
          calls: `${turn(model)} with ${variant.key}`,
          ...(model ? { model } : {}),
          ...(skip ? { skip } : {}),
        })
      }
      continue
    }
    const skip = !isProviderConfigured(provider.id, env)
      ? missing(provider)
      : !model
        ? noModel
        : undefined
    checks.push({
      ...base,
      calls: turn(model),
      ...(model ? { model } : {}),
      ...(skip ? { skip } : {}),
    })
  }
  return checks
}

export const SEARCH_QUERY = 'Wikipedia'
export const FETCH_URL = 'https://example.com/'
export const SPOKEN_WORD = 'Hello.'

/** The variables holding a provider's key, as a skip reason. */
function noKey(provider: string): string {
  return `no ${either(findProvider(provider)?.keyEnv ?? [provider])}`
}

function toolChecks(env: Env, options: Options): Check[] {
  const checks: Check[] = []
  const tool = (check: Omit<Check, 'tags'> & { tag: string }, has: boolean, why: string) => {
    const { tag, ...rest } = check
    checks.push({ ...rest, tags: ['tools', tag], ...(has ? {} : { skip: why }) })
  }
  for (const [backend, variable, name] of [
    ['brave', 'BRAVE_API_KEY', 'Brave Search'],
    ['searxng', 'SEARXNG_URL', 'SearXNG'],
    ['tavily', 'TAVILY_API_KEY', 'Tavily'],
    ['exa', 'EXA_API_KEY', 'Exa'],
  ] as const) {
    tool(
      {
        id: `search:${backend}`,
        kind: 'search',
        tag: backend,
        route: backend,
        calls: `a search for "${SEARCH_QUERY}" with ${name}`,
      },
      Boolean(env[variable]?.trim()),
      `no ${variable}`,
    )
  }
  const openai = findProvider('openai') as ProviderDef
  const openaiModel = modelFor(openai, options.models)
  tool(
    {
      id: 'search:openai',
      kind: 'search',
      tag: 'openai',
      route: 'openai',
      provider: 'openai',
      ...(openaiModel ? { model: openaiModel } : {}),
      calls: `the web search of ${openaiModel ?? 'an OpenAI model'} for "${SEARCH_QUERY}"`,
    },
    Boolean(providerKey('openai', env)),
    noKey('openai'),
  )
  checks.push({
    id: 'search:openai-codex',
    kind: 'search',
    tags: ['tools', 'openai-codex'],
    calls: 'the web search of a ChatGPT model',
    skip: SIGN_IN,
  })
  tool(
    {
      id: 'fetch:firecrawl',
      kind: 'fetch',
      tag: 'firecrawl',
      calls: `Firecrawl renders ${FETCH_URL}`,
    },
    Boolean(env.FIRECRAWL_API_KEY?.trim()),
    'no FIRECRAWL_API_KEY',
  )
  tool(
    {
      id: 'x-search',
      kind: 'x-search',
      tag: 'xai',
      provider: 'xai',
      calls: `an X search on ${env.BAZILION_X_SEARCH_MODEL?.trim() || X_SEARCH_DEFAULT_MODEL}`,
    },
    Boolean(providerKey('xai', env)),
    noKey('xai'),
  )
  // Memory search by meaning with a provider's embedding model, as the memory index asks it.
  for (const [provider, model] of EMBEDDING_MODELS) {
    tool(
      {
        id: `embeddings:${provider}`,
        kind: 'embeddings',
        tag: provider,
        provider,
        model,
        calls: `${model} embeds three notes, and a question finds one by meaning`,
      },
      Boolean(providerKey(provider, env)),
      noKey(provider),
    )
  }
  const drawn = new Set<string>()
  for (const route of IMAGE_ROUTES) {
    // One picture per account: the routes of one provider share its code.
    if (drawn.has(route.provider)) continue
    drawn.add(route.provider)
    const base = {
      id: `image:${route.provider}`,
      kind: 'image' as const,
      tag: route.provider,
      provider: route.provider,
      route: route.id,
      calls: `one picture from ${route.model}`,
    }
    if (route.provider === 'openai-codex') {
      tool(base, false, SIGN_IN)
      continue
    }
    tool(base, Boolean(providerKey(route.provider, env)), noKey(route.provider))
  }
  const media = (
    kind: CheckKind,
    routes: readonly { id: string; model: string; provider: string }[],
    calls: (model: string) => string,
  ) => {
    for (const route of routes) {
      tool(
        {
          id: `${kind}:${route.provider}`,
          kind,
          tag: route.provider,
          provider: route.provider,
          route: route.id,
          calls: calls(route.model),
        },
        Boolean(providerKey(route.provider, env)),
        noKey(route.provider),
      )
    }
  }
  media('speech', SPEECH_ROUTES, (model) => `${model} says "${SPOKEN_WORD}"`)
  media(
    'transcription',
    TRANSCRIPTION_ROUTES,
    (model) => `${model} transcribes the spoken "${SPOKEN_WORD}"`,
  )
  media(
    'sound',
    AUDIO_ROUTES.filter((route) => (route.makes as readonly string[]).includes('sound')),
    (model) => `a one-second sound effect from ${model}`,
  )
  media(
    'music',
    AUDIO_ROUTES.filter((route) => (route.makes as readonly string[]).includes('music')),
    (model) => `a short piece of music from ${model}`,
  )
  media('video', VIDEO_ROUTES, (model) => `the shortest video ${model} makes`)
  return checks
}

/** Every check, whatever `--only` says, in the order they run. */
export function allChecks(env: Env, options: Options, local: LocalServers = {}): Check[] {
  return [...providerChecks(env, options, local), ...toolChecks(env, options)]
}

/** Names `--only` gave that name no check. */
export function unknownNames(checks: readonly Check[], only: readonly string[]): string[] {
  const known = new Set(checks.flatMap((check) => [check.id, check.kind, ...check.tags]))
  return only.filter((name) => !known.has(name))
}

/**
 * The checks `--only` selects (all of them without it), each with why it does not run when it
 * does not. Music and video run only when named by kind or name; selected otherwise, they say
 * how to run them.
 */
export function planChecks(env: Env, options: Options, local: LocalServers = {}): Check[] {
  const only = options.only
  const plan: Check[] = []
  for (const check of allChecks(env, options, local)) {
    const named = only.includes(check.id) || only.includes(check.kind)
    if (only.length > 0 && !named && !check.tags.some((tag) => only.includes(tag))) continue
    if (COSTLY.has(check.kind) && !named && !check.skip) {
      plan.push({
        ...check,
        skip: `costs more per call: run it with --only ${check.kind} or --only ${check.id}`,
      })
    } else {
      plan.push(check)
    }
  }
  return plan
}

// ─── The scratch daemon's environment ────────────────────────────────────

/** Names of settings that are not a provider's: tools, model functions, integrations, system. */
const NOT_PROVIDER_SETTINGS = new Set(
  SERVICES.filter((service) => service.category !== 'provider').flatMap((service) =>
    service.fields.map((field) => field.envVar),
  ),
)

/**
 * What the scratch daemon starts from: this environment with the providers' credentials, without
 * Bazilion's own settings (Telegram, scheduled backups, the browser, search keys, the address and
 * port, …), so that it reaches nothing of the operator's but the providers, and without `without`.
 */
export function daemonEnvironment(env: Env, without: readonly string[] = []): NodeJS.ProcessEnv {
  const kept: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || without.includes(name)) continue
    if (/^(BAZILION|TELEGRAM|BROWSER|BACKUP)_/.test(name)) continue
    if (NOT_PROVIDER_SETTINGS.has(name)) continue
    kept[name] = value
  }
  return kept
}

// ─── What a turn said ────────────────────────────────────────────────────

/** A chat turn's NDJSON stream: the reply, or why the turn failed. */
export function readTurn(stream: string): { reply: string } | { error: string } {
  // As Bazilion reads a turn: a request the provider refused and Pi made again, then answered,
  // is not how it ended.
  const outcome = followTurn()
  let reply = ''
  for (const line of stream.split('\n')) {
    if (!line.trim()) continue
    let frame: ChatFrame
    try {
      frame = JSON.parse(line) as ChatFrame
    } catch {
      continue
    }
    outcome.see(frame)
    if (
      frame.kind === 'event' &&
      frame.event.type === 'assistant_message' &&
      frame.event.text.trim()
    )
      reply = frame.event.text.trim()
  }
  if (outcome.failure !== null) return { error: outcome.failure }
  return reply ? { reply } : { error: 'the turn ended without a reply' }
}

// ─── What may be printed ─────────────────────────────────────────────────

const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i
/** Shorter values are not keys, and replacing them would garble the words around them. */
const SHORTEST_SECRET = 8

/** The values in `env` that must never be printed: keys, tokens and other credentials. */
export function secretsOf(env: Env): string[] {
  const names = new Set<string>()
  for (const service of SERVICES)
    for (const field of service.fields) if (field.kind === 'secret') names.add(field.envVar)
  for (const provider of PROVIDERS) for (const name of provider.keyEnv ?? []) names.add(name)
  for (const name of Object.keys(env)) if (SECRET_NAME.test(name)) names.add(name)
  const values = new Set<string>()
  for (const name of names) {
    const value = env[name]?.trim()
    if (value && value.length >= SHORTEST_SECRET) values.add(value)
  }
  return [...values]
}

/** What looks like a key in a provider's message, whatever environment it came from. */
const KEY_SHAPES: ReadonlyArray<[RegExp, string]> = [
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  [/([?&](?:key|api_key|apikey|access_token|token)=)[^&\s"'#]+/gi, '$1[redacted]'],
  [/\b(?:sk|pk|rk|gsk|xai|tvly|fc|hf|nvapi|csk|BSA|AIza)[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  // A long run of letters and digits, as keys and tokens are.
  [/\b(?=[A-Za-z_-]*\d)(?=[\d_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g, '[redacted]'],
]

/** `text` without any of `secrets` (also as URLs and JSON write them) or anything shaped like a key. */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    const forms = new Set([secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)])
    for (const form of forms) out = out.split(form).join('[redacted]')
  }
  for (const [shape, replacement] of KEY_SHAPES) out = out.replace(shape, replacement)
  return out
}

/** One line of at most `max` characters; line breaks escaped in quoted JSON count as spaces. */
export function oneLine(text: string, max = 200): string {
  const line = text
    .replace(/\\[nrt]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

export type Status = 'ok' | 'failed' | 'skipped' | 'stopped' | 'will run'

/** One check's line: what happened, its name, what it said, and how long it took. */
export function formatLine(
  status: Status,
  id: string,
  width: number,
  detail: string,
  ms?: number,
): string {
  const took = ms === undefined ? '' : ` (${(ms / 1000).toFixed(1)} s)`
  return `${status.padEnd(8)}  ${id.padEnd(width)}  ${detail}${took}`
}
