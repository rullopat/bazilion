// Pi model runtime for one provider:model, with credentials held in memory only: Pi never reads
// or writes its own auth or model files, and never fetches catalogs from the network.

import { MODEL_REASONING_LEVELS, type ProviderTestResponse } from '@bazilion/api-types'
import type { Api, Model } from '@earendil-works/pi-ai'
import { InMemoryCredentialStore } from '@earendil-works/pi-ai'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { fetch as undiciFetch } from 'undici'
import {
  effortOf,
  type ListedReasoning,
  listedReasoning,
  listedSelector,
  reasons,
} from '../../core/llama-swap.ts'
import {
  findProvider,
  type LocalWindowSource,
  parseModelString,
  piProviderName,
  providerApiKey,
  providerCredentialEnv,
  providerEndpoint,
} from '../../core/providers.ts'
import { catalogContextWindow } from './catalog.ts'

export interface PiModelSpec {
  providerName: string
  modelId: string
  /** Where credentials and the endpoint are read from (the merged daemon env). */
  env: Readonly<Record<string, string | undefined>>
  /** Wins over the key in `env`: the ChatGPT access token. */
  apiKey?: string
  /** Wins over the endpoint in `env`, for a provider that has no setting for one. */
  baseUrl?: string
  /**
   * The context window set by hand (Setup → Accounts and apps), for a model whose window neither Pi's catalog
   * nor its server says.
   */
  contextWindow?: number
  /** Send a local server no reasoning level: it reasons as it does by default. */
  defaultReasoning?: boolean
}

/**
 * How long a local server is given to say what window it loaded a model with. Having it load the
 * model takes as long as the load: that waits on, and stopping the turn ends it.
 */
const LOCAL_WINDOW_TIMEOUT_MS = 2_000
/** How long the daemon reuses a server's answer before asking again, and a server's silence. */
const LOCAL_WINDOW_TTL_MS = 5 * 60 * 1000
const LOCAL_WINDOW_MISS_TTL_MS = 60_000

/**
 * What a local server says of a model's window: the one it loaded the model with; `not loaded`
 * while it has not loaded the model (a turn has it load the model, as the turn's first request
 * would, and reads the window then); null when it does not say.
 */
export type ServerWindow = number | 'not loaded' | null

/** What a local server says of one of its models. */
export interface ServerModel {
  window: ServerWindow
  /** Whether it reads pictures; absent when the server does not say. */
  images?: boolean
  /** Its reasoning; absent when the server does not say (all but llama-swap). */
  reasoning?: ListedReasoning
  /**
   * The name stands for several models (llama-swap's selector): what they share is said.
   * `unknown` when they are not all chat models its server lists: nothing is known of them then.
   */
  selector?: 'chat' | 'unknown'
}

/** What local servers last answered, by `provider:model`. */
const serverModels = new Map<string, ServerModel & { at: number }>()
/** The window each local model's latest turn was given, as the worker reported it. */
const turnWindows = new Map<string, number>()

function positive(value: unknown): number | null {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : null
}

/** The server's own API root: its OpenAI-compatible address without the trailing `/v1`. */
function serverRoot(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')
}

/**
 * A local server's JSON, by a GET, or a POST of `body`; null for an error. `loading` waits as long
 * as a load takes.
 */
async function getJson(
  url: string,
  apiKey: string | undefined,
  options: { loading?: boolean; body?: object } = {},
): Promise<unknown> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  if (options.body) headers['content-type'] = 'application/json'
  const res = await undiciFetch(url, {
    headers,
    ...(options.body ? { method: 'POST', body: JSON.stringify(options.body) } : {}),
    ...(options.loading ? {} : { signal: AbortSignal.timeout(LOCAL_WINDOW_TIMEOUT_MS) }),
  })
  return res.ok ? await res.json() : null
}

interface LlamaCppListingEntry {
  id?: string
  aliases?: string[]
  /** llama-swap lists a model's other names here. */
  meta?: { n_ctx?: unknown; n_context?: unknown; llamaswap?: { aliases?: unknown } }
  n_ctx?: unknown
  context_window?: unknown
  /** A server that serves several models (router mode) says whether each is loaded. */
  status?: { value?: unknown }
  /** What it reads and writes: `input_modalities` names `image` when it reads pictures. */
  architecture?: { input_modalities?: unknown }
  /** llama-swap: the efforts it takes, as `supported_efforts`. */
  reasoning?: unknown
}

/** What a server says of a model, with whether it reads pictures only when it says so. */
function serverModel(window: ServerWindow, images: boolean | undefined): ServerModel {
  return { window, ...(images === undefined ? {} : { images }) }
}

function llamaCppEntryWindow(entry: LlamaCppListingEntry | undefined): number | null {
  if (!entry) return null
  const candidates = [entry.meta?.n_ctx, entry.meta?.n_context, entry.n_ctx, entry.context_window]
  for (const candidate of candidates) {
    const window = positive(candidate)
    if (window) return window
  }
  return null
}

/**
 * llama.cpp: the window one request gets, a slot's, and whether it reads pictures, in `/props`. `model` picks the model on a
 * server that serves several (router mode), which loads it for the asking unless told not to
 * (`autoload=false`), as Setup does; one that serves one model leaves both unread.
 * Failing that, its model listing: a model it lists as not loaded, or a window it states there.
 */
async function llamaCppModel(
  baseUrl: string,
  apiKey: string | undefined,
  modelId: string,
  load: boolean,
): Promise<ServerModel> {
  const query = `model=${encodeURIComponent(modelId)}${load ? '' : '&autoload=false'}`
  // A server that fails to answer here may still list the model: its listing is asked then.
  const props = (await getJson(`${serverRoot(baseUrl)}/props?${query}`, apiKey, {
    loading: load,
  }).catch(() => null)) as {
    default_generation_settings?: { n_ctx?: unknown }
    modalities?: { vision?: unknown }
  } | null
  const window = positive(props?.default_generation_settings?.n_ctx)
  const vision = props?.modalities?.vision
  const images = typeof vision === 'boolean' ? vision : undefined
  if (window) return serverModel(window, images)
  const listing = await getJson(listingUrl(baseUrl), apiKey)
  return serverModel(
    llamaCppListed(listing, modelId),
    images ?? listedReadsImages(listedEntry(listing, modelId)),
  )
}

function listingUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/models`
}

/**
 * llama-swap: what its listing states of the model, loaded or not: what it reads, its reasoning
 * levels, and its window, which is the context the model is started with; so a turn knows it
 * without loading the model. A model whose window the listing does not state (one listed before
 * multi-gufo 0.4.1, or one its configuration does not describe) is asked as llama.cpp's is.
 */
async function swapModel(
  baseUrl: string,
  apiKey: string | undefined,
  modelId: string,
  load: boolean,
): Promise<ServerModel> {
  const read = () => getJson(listingUrl(baseUrl), apiKey).catch(() => null)
  const listing = await read()
  const selector = swapSelector(listing, modelId)
  if (selector) return selector
  const entry = listedEntry(listing, modelId)
  const images = listedReadsImages(entry)
  const said = listedReasoning(entry)
  const reasoning = said ? { reasoning: said } : {}
  const stated = llamaCppEntryWindow(entry)
  if (stated) return { ...serverModel(stated, images), ...reasoning }
  const asked = await llamaCppModel(baseUrl, apiKey, modelId, load)
  // Without its list, nothing said whether the name stands for several models, and the window
  // just read would be that of the one the server picked. It has answered since: its list is
  // asked once more, and a selector goes by that.
  const late = listing ? undefined : swapSelector(await read(), modelId)
  return late ?? { ...serverModel(asked.window, images ?? asked.images), ...reasoning }
}

/**
 * A selector of a llama-swap listing (BAZ-158), undefined for any other name: any of its models
 * may answer, so the window is the smallest of theirs and the rest what they share. Nothing is
 * loaded for it: which one answers is the server's to choose.
 */
function swapSelector(listing: unknown, modelId: string): ServerModel | undefined {
  const selector = listedSelector(listing, modelId)
  if (!selector) return undefined
  return {
    ...serverModel(selector.window ?? null, selector.images),
    ...(selector.reasoning ? { reasoning: selector.reasoning } : {}),
    selector: selector.oneOf ? 'chat' : 'unknown',
  }
}

/** A listed model by its id or one of its aliases (llama-swap takes either). */
function listedEntry(body: unknown, modelId: string): LlamaCppListingEntry | undefined {
  const data = (body as { data?: LlamaCppListingEntry[] } | null)?.data
  if (!Array.isArray(data)) return undefined
  const named = (entry: LlamaCppListingEntry) => {
    const aliases = [entry.aliases, entry.meta?.llamaswap?.aliases]
    return aliases.some((list) => Array.isArray(list) && list.includes(modelId))
  }
  return data.find((entry) => entry?.id === modelId) ?? data.find((entry) => entry && named(entry))
}

/** Whether a listed model reads pictures; undefined when its entry does not say what it reads. */
function listedReadsImages(entry: LlamaCppListingEntry | undefined): boolean | undefined {
  const reads = entry?.architecture?.input_modalities
  return Array.isArray(reads) ? reads.includes('image') : undefined
}

/** What llama.cpp's model listing says of a model: not loaded yet, or a window stated there. */
function llamaCppListed(body: unknown, modelId: string): ServerWindow {
  const data = (body as { data?: LlamaCppListingEntry[] } | null)?.data
  if (!Array.isArray(data)) return null
  const exact = listedEntry(body, modelId)
  const status = exact?.status?.value
  if (typeof status === 'string' && status !== 'loaded') return 'not loaded'
  if (exact) return llamaCppEntryWindow(exact)
  // A server that serves one model reports it under its own id only sometimes; accept the
  // listing's only stated window when there is exactly one.
  const stated = [...new Set(data.map(llamaCppEntryWindow).filter((w): w is number => w !== null))]
  return stated.length === 1 ? (stated[0] ?? null) : null
}

interface LmStudioModel {
  key?: string
  capabilities?: { vision?: unknown }
  loaded_instances?: Array<{ id?: string; config?: { context_length?: unknown } }>
}

/**
 * LM Studio: the context length an instance of the model is loaded with; a model it lists with no
 * instance is not loaded yet (LM Studio loads it for the first request that names it).
 */
function lmStudioModel(body: unknown, modelId: string): ServerModel {
  const models = (body as { models?: LmStudioModel[] } | null)?.models
  if (!Array.isArray(models)) return { window: null }
  const said = (model: LmStudioModel, window: ServerWindow) => {
    const vision = model.capabilities?.vision
    return serverModel(window, typeof vision === 'boolean' ? vision : undefined)
  }
  for (const model of models) {
    const instances = model?.loaded_instances ?? []
    const instance =
      instances.find((candidate) => candidate?.id === modelId) ??
      (model?.key === modelId ? instances[0] : undefined)
    if (instance) return said(model, positive(instance.config?.context_length))
  }
  const listed = models.find((model) => model?.key === modelId)
  return listed ? said(listed, 'not loaded') : { window: null }
}

/** An Ollama name with its tag: `qwen3` is `qwen3:latest`. */
function ollamaTagged(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1).includes(':') ? name : `${name}:latest`
}

/**
 * Ollama: the context length of the running model; one that is not running is not loaded yet
 * (Ollama loads it for the first request that names it, with the context its settings give).
 */
function ollamaWindow(body: unknown, modelId: string): ServerWindow {
  const models = (
    body as { models?: Array<{ name?: string; model?: string; context_length?: unknown }> } | null
  )?.models
  if (!Array.isArray(models)) return null
  const wanted = ollamaTagged(modelId)
  const running = models.find(
    (model) =>
      (model?.name && ollamaTagged(model.name) === wanted) ||
      (model?.model && ollamaTagged(model.model) === wanted),
  )
  return running ? positive(running.context_length) : 'not loaded'
}

/** Ollama: whether a model reads pictures, loaded or not; undefined when it does not say. */
async function ollamaReadsImages(
  baseUrl: string,
  apiKey: string | undefined,
  modelId: string,
): Promise<boolean | undefined> {
  const body = { model: modelId }
  const said = (await getJson(`${serverRoot(baseUrl)}/api/show`, apiKey, { body }).catch(
    () => null,
  )) as { capabilities?: unknown } | null
  return Array.isArray(said?.capabilities) ? said.capabilities.includes('vision') : undefined
}

/**
 * Have a local server load a model the way a turn's first request would: that request itself, for
 * a reply of one token, through its OpenAI-compatible API. LM Studio and Ollama load the model for
 * it with their own settings, the context included. It waits as long as the load takes.
 */
async function loadAsARequestWould(
  baseUrl: string,
  apiKey: string | undefined,
  modelId: string,
): Promise<void> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  const res = await undiciFetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: modelId,
      messages: [{ role: 'user', content: 'Hi' }],
      max_tokens: 1,
      stream: false,
    }),
  })
  await res.arrayBuffer()
}

/**
 * Ask a local server what window it loaded a model with and whether the model reads pictures.
 * With `load` (a turn about to send the model its first request), a model it has not loaded yet
 * is loaded first, as that request would have it, and the window it got is read then.
 */
async function askServer(
  source: LocalWindowSource,
  baseUrl: string,
  apiKey: string | undefined,
  modelId: string,
  options: { load?: boolean } = {},
): Promise<ServerModel> {
  const load = options.load === true
  try {
    if (source === 'llamacpp') return await llamaCppModel(baseUrl, apiKey, modelId, load)
    if (source === 'llama-swap') return await swapModel(baseUrl, apiKey, modelId, load)
    const read = async (): Promise<ServerModel> => {
      if (source === 'lmstudio')
        return lmStudioModel(await getJson(`${serverRoot(baseUrl)}/api/v1/models`, apiKey), modelId)
      const [running, images] = await Promise.all([
        getJson(`${serverRoot(baseUrl)}/api/ps`, apiKey),
        ollamaReadsImages(baseUrl, apiKey, modelId),
      ])
      return serverModel(ollamaWindow(running, modelId), images)
    }
    const said = await read()
    if (said.window !== 'not loaded' || !load) return said
    await loadAsARequestWould(baseUrl, apiKey, modelId)
    return await read()
  } catch {
    return { window: null }
  }
}

/**
 * What a local server says of a model. A turn asks every time (`fresh`); the daemon's Accounts and
 * apps page reuses an answer for a while, and a silence for less.
 */
export async function localServerModel(
  providerName: string,
  modelId: string,
  env: Readonly<Record<string, string | undefined>>,
  options: { fresh?: boolean } = {},
): Promise<ServerModel> {
  const source = findProvider(providerName)?.local?.window
  const baseUrl =
    providerEndpoint(providerName, env) ?? findProvider(providerName)?.endpoint?.fallback
  if (!source || !baseUrl) return { window: null }
  const key = `${providerName}:${modelId}`
  const hit = serverModels.get(key)
  const ttl = typeof hit?.window === 'number' ? LOCAL_WINDOW_TTL_MS : LOCAL_WINDOW_MISS_TTL_MS
  if (!options.fresh && hit && Date.now() - hit.at < ttl) return hit
  const said = await askServer(source, baseUrl, providerApiKey(providerName, env), modelId)
  serverModels.set(key, { ...said, at: Date.now() })
  return said
}

/**
 * Remember the window a local model's turn was given: the worker reports it on its done frame,
 * and the daemon's own reads of the window (the meter, chat-context) show it.
 */
export function rememberLocalModelWindow(model: string, window: number): void {
  try {
    const { providerName } = parseModelString(model)
    if (!findProvider(providerName)?.local) return
    const tokens = positive(window)
    if (tokens) turnWindows.set(model, tokens)
  } catch {
    // Not a provider:model string; nothing to remember.
  }
}

/**
 * The window the daemon shows for `provider:model`: Pi's catalog's for a hosted model; for a
 * local one, the window its latest turn was given, or what its server last said; otherwise the
 * one set by hand (`setting`). Null when nothing says it: a turn on it is refused.
 */
export function turnContextWindow(model: string, setting: number | null): number | null {
  let providerName: string
  try {
    providerName = parseModelString(model).providerName
  } catch {
    return null
  }
  if (findProvider(providerName)?.local) {
    const server = serverModels.get(model)?.window
    return turnWindows.get(model) ?? (typeof server === 'number' ? server : null) ?? setting
  }
  return catalogContextWindow(model) ?? setting
}

/**
 * A turn refused for want of a window. `server` is what a local server said, and whether it was
 * asked to load the model; absent for a model of a hosted provider's endpoint.
 */
function unknownWindowError(
  providerName: string,
  modelId: string,
  server?: { said: ServerWindow; loadAsked: boolean; selector?: ServerModel['selector'] },
): Error {
  const provider = findProvider(providerName)
  const name = provider?.displayName ?? providerName
  const model = `${providerName}:${modelId}`
  const why = !server
    ? `${modelId} is not in ${name}'s catalog, so its context window is unknown`
    : server.selector === 'unknown'
      ? `${name} does not list every model ${modelId} stands for as a chat model, so its context window is unknown`
      : server.selector
        ? `${name} does not say the context window of every model ${modelId} stands for`
        : server.said === 'not loaded'
          ? server.loadAsked
            ? `${name} did not load ${modelId} when asked, so it did not say its context window`
            : `${name} has not loaded ${modelId}, so it does not say its context window yet`
          : provider?.local?.window === 'llamacpp' || provider?.local?.window === 'llama-swap'
            ? `${name} did not say the context window it was started with`
            : `${name} did not say the context window of ${modelId}`
  return new Error(
    `${why}, and none is set for it. Set it in Setup → Accounts and apps, or run \`bazilion provider window ${model} <tokens>\`.`,
  )
}

/**
 * A model Pi's catalog lacks, sent to an OpenAI-compatible endpoint. Its reply may use whatever
 * the window leaves (Pi fits each reply's limit into it). `window` is null only for the provider
 * test, whose one short request does not depend on it. `images`: it reads pictures; Pi leaves them
 * out of what a model gets that is not known to. `said`: its reasoning levels; without
 * them no level is sent, and the server reasons as it does by default.
 */
function endpointModel(
  providerName: string,
  modelId: string,
  baseUrl: string,
  window: number | null,
  images = false,
  said?: ListedReasoning,
): Model<Api> {
  const reasoning = said !== undefined && reasons(said)
  return {
    id: modelId,
    name: modelId,
    api: 'openai-completions',
    provider: piProviderName(providerName),
    baseUrl,
    reasoning,
    // Pi moves a level that is null here to the nearest one the model has.
    ...(reasoning
      ? {
          thinkingLevelMap: Object.fromEntries(
            MODEL_REASONING_LEVELS.map((level) => [
              level,
              said?.levels.includes(level) ? effortOf(level) : null,
            ]),
          ),
        }
      : {}),
    input: images ? ['text', 'image'] : ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    // 0 is Pi's unknown: it then keeps the request's own reply limit.
    contextWindow: window ?? 0,
    maxTokens: window ?? 0,
  }
}

/**
 * Build the runtime and resolve the model; an uncatalogued id needs an endpoint. A turn needs the
 * model's context window: Pi's catalog, the local server or the value set by hand says it, or the
 * turn is refused. The provider test (`window: 'not needed'`) sends one short request without it.
 */
export async function createPiModel(
  spec: PiModelSpec,
  options: { window?: 'needed' | 'not needed' } = {},
): Promise<{ runtime: ModelRuntime; model: Model<Api> }> {
  const { runtime, model } = await createPiModels(spec, undefined, options)
  return { runtime, model }
}

/**
 * A turn's runtime with its model and, when it has one, its fallback (BAZ-128): one runtime holds
 * the credentials of both, so the session can move to the fallback within the turn. A fallback
 * that cannot be built (a window nothing says) is left out, with why: the turn runs without it.
 */
export async function createPiModels(
  spec: PiModelSpec,
  fallback?: PiModelSpec,
  options: { window?: 'needed' | 'not needed'; load?: boolean } = {},
): Promise<{
  runtime: ModelRuntime
  model: Model<Api>
  fallback?: Model<Api>
  fallbackProblem?: string
}> {
  const needsWindow = options.window !== 'not needed'
  const credentials = new InMemoryCredentialStore()
  await addCredentials(credentials, spec)
  if (fallback && piProviderName(fallback.providerName) !== piProviderName(spec.providerName)) {
    await addCredentials(credentials, fallback)
  }
  const runtime = await ModelRuntime.create({
    credentials,
    modelsPath: null,
    allowModelNetwork: false,
  })
  // A local server's models, by provider: registering one again replaces its list.
  const local = new Map<string, Model<Api>[]>()
  // The turn's model is loaded for its window if its server has not loaded it, as the turn's first
  // request would have it; a fallback, which may never be asked, is not. Nor is the model of work
  // nobody waits for (`load: false`): it is read as its server has it.
  const model = await resolveModel(runtime, spec, needsWindow, local, {
    load: needsWindow && options.load !== false,
  })
  if (!fallback) return { runtime, model }
  try {
    return { runtime, model, fallback: await resolveModel(runtime, fallback, true, local) }
  } catch (error) {
    return {
      runtime,
      model,
      fallbackProblem: error instanceof Error ? error.message : String(error),
    }
  }
}

/** The provider's credentials, as Pi reads them: the ChatGPT token, a key, or its environment. */
async function addCredentials(credentials: InMemoryCredentialStore, spec: PiModelSpec) {
  const piName = piProviderName(spec.providerName)
  const apiKey = spec.apiKey ?? providerApiKey(spec.providerName, spec.env)
  const credentialEnv = providerCredentialEnv(spec.providerName, spec.env)
  if (!apiKey && !credentialEnv) return
  await credentials.modify(piName, async () =>
    piName === 'openai-codex' && apiKey
      ? {
          type: 'oauth',
          access: apiKey,
          // Bazilion refreshes the token itself (Agent.getApiKey); Pi's OAuth shape needs these.
          refresh: '',
          expires: Number.MAX_SAFE_INTEGER,
        }
      : {
          type: 'api_key',
          ...(apiKey ? { key: apiKey } : {}),
          ...(credentialEnv ? { env: credentialEnv } : {}),
        },
  )
}

async function resolveModel(
  runtime: ModelRuntime,
  spec: PiModelSpec,
  needsWindow: boolean,
  local: Map<string, Model<Api>[]>,
  options: { load?: boolean } = {},
): Promise<Model<Api>> {
  const { providerName, modelId, env } = spec
  const piName = piProviderName(providerName)
  const apiKey = spec.apiKey ?? providerApiKey(providerName, env)
  const endpoint = spec.baseUrl ?? providerEndpoint(providerName, env)
  const provider = findProvider(providerName)
  const baseUrl = endpoint ?? provider?.endpoint?.fallback
  if (provider?.local) {
    // A local server's model is not in Pi's catalog: the server says whether it reads pictures, its
    // reasoning levels, and the window it loaded the model with, or the value set by hand does.
    const {
      window: said,
      images,
      reasoning,
      selector,
    }: ServerModel = needsWindow && baseUrl
      ? await askServer(provider.local.window, baseUrl, apiKey, modelId, options)
      : { window: null }
    const window = (typeof said === 'number' ? said : null) ?? spec.contextWindow ?? null
    if (!window && needsWindow) {
      throw unknownWindowError(providerName, modelId, {
        said,
        loadAsked: options.load === true,
        ...(selector ? { selector } : {}),
      })
    }
    const model = endpointModel(
      providerName,
      modelId,
      baseUrl ?? '',
      window,
      images,
      spec.defaultReasoning ? undefined : reasoning,
    )
    // Pi refuses a registered window of 0: the provider test's model, whose window is unknown,
    // goes to the provider's address unregistered.
    const models = [...(local.get(piName) ?? []), ...(window ? [model] : [])]
    local.set(piName, models)
    runtime.registerProvider(piName, {
      baseUrl: baseUrl ?? '',
      api: 'openai-completions',
      authHeader: provider.local.authHeader,
      apiKey: apiKey ?? provider.local.key,
      models,
    })
    if (!window) return model
  }

  const known = runtime.getModel(piName, modelId)
  if (known) {
    return {
      ...known,
      // Anthropic's client adds the `/v1` to the address it is given.
      ...(endpoint
        ? { baseUrl: known.api === 'anthropic-messages' ? serverRoot(endpoint) : endpoint }
        : {}),
      ...(provider?.namesConversation
        ? { compat: { ...known.compat, ...provider.namesConversation } }
        : {}),
    }
  }
  // Fatal by design: built without a base URL, the request would go to some default endpoint
  // while carrying this provider's credential.
  if (!baseUrl) {
    throw new Error(
      `Unknown model "${modelId}" for provider "${providerName}": it is not in that provider's catalog, and no endpoint is configured for it. Choose a catalogued model, or configure an endpoint for a custom one.`,
    )
  }
  const window = spec.contextWindow ?? null
  if (!window && needsWindow) throw unknownWindowError(providerName, modelId)
  return endpointModel(providerName, modelId, baseUrl, window)
}

/** One request with a system prompt, through the same runtime a turn uses; the reply's text. */
export async function completeOnce(
  spec: PiModelSpec & { systemPrompt: string; message: string; signal?: AbortSignal },
): Promise<string> {
  const { runtime, model } = await createPiModel(spec, { window: 'not needed' })
  const reply = await runtime.completeSimple(
    model,
    {
      systemPrompt: spec.systemPrompt,
      messages: [{ role: 'user', content: spec.message, timestamp: Date.now() }],
    },
    spec.signal ? { signal: spec.signal } : {},
  )
  if (reply.stopReason === 'error' || reply.stopReason === 'aborted') {
    throw new Error(reply.errorMessage ?? 'provider request failed')
  }
  return reply.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
}

/** The provider test: one short real request through the same runtime a turn uses. */
export async function testProviderModel(
  spec: PiModelSpec & { message: string; signal?: AbortSignal },
): Promise<ProviderTestResponse> {
  const { runtime, model } = await createPiModel(spec, { window: 'not needed' })
  const reply = await runtime.completeSimple(
    model,
    {
      systemPrompt: '',
      messages: [{ role: 'user', content: spec.message, timestamp: Date.now() }],
    },
    { maxTokens: 256, ...(spec.signal ? { signal: spec.signal } : {}) },
  )
  if (reply.stopReason === 'error' || reply.stopReason === 'aborted') {
    throw new Error(reply.errorMessage ?? 'provider request failed')
  }
  return {
    content: reply.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
    usage: { promptTokens: reply.usage.input, completionTokens: reply.usage.output },
  }
}
