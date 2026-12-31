// Setup's tools and `bazilion config list`: each tool with its settings, what it is doing now
// and what a choice would meet on this installation.

import type {
  MemorySearchMethod,
  ServiceCard,
  ServiceFieldState,
  ServiceState,
  SettingOption,
  SystemSettingsResponse,
  ToolsResponse,
} from '@bazilion/api-types'
import { imageRoute } from '../core/image-generation-config.ts'
import {
  type BazilionDb,
  mergeSecretsIntoEnv,
  providerModelRepo,
  providerStateRepo,
  type ServiceDef,
  servicesByCategory,
  setupState,
} from '../core/index.ts'
import { findProvider } from '../core/providers.ts'
import type { ModelFieldKind } from '../core/services.ts'
import { hasCredentials as codexSignedIn } from '../runtime/auth/openai-codex.ts'
import { datedCopies, listCatalogModelsSync } from '../runtime/providers/catalog.ts'
import { checkDockerImage } from '../runtime/shell/docker.ts'
import { resolveShellSecurityConfig } from '../runtime/shell/security.ts'
import { isBrowserEnabled, resolveBrowserConfig } from './browser/config.ts'
import { type OfferedModel, offeredModels } from './memory/service.ts'
import { searchSettings } from './memory/settings.ts'
import { fieldStates, readStoredSettings, type StoredSettings } from './setting-fields.ts'

/** Docker is asked on every load of the page: it gets a moment, not the page. */
const DOCKER_WAIT_MS = 3_000

type Note = NonNullable<SettingOption['note']>
interface Described {
  state: ServiceState
  note?: string
  /** Notes for the options of a choice, by setting name and option value. */
  options?: Record<string, Record<string, Note>>
  /** The models a setting is chosen from, by what its model does. */
  models?: Partial<Record<ModelFieldKind, SettingOption[]>>
}

const on = (label: string): ServiceState => ({ label, tone: 'on' })
const warning = (label: string): ServiceState => ({ label, tone: 'warning' })

/** Whether a model of OpenAI or of a ChatGPT plan is in Chat: those bring their own search. */
function hasSearchingModel(db: BazilionDb, env: NodeJS.ProcessEnv, authToken: string): boolean {
  const enabled = providerStateRepo.listEnabled(db)
  const usable = (id: string, ready: boolean) =>
    ready && enabled.has(id) && providerModelRepo.list(db, id).length > 0
  return (
    usable('openai', Boolean(env.OPENAI_API_KEY?.trim())) ||
    usable('openai-codex', codexSignedIn(db, authToken))
  )
}

function describeSearch(db: BazilionDb, env: NodeJS.ProcessEnv, authToken: string): Described {
  const brave = Boolean(env.BRAVE_API_KEY?.trim())
  const searxng = Boolean(env.SEARXNG_URL?.trim())
  const tavily = Boolean(env.TAVILY_API_KEY?.trim())
  const exa = Boolean(env.EXA_API_KEY?.trim())
  const own = hasSearchingModel(db, env, authToken)
  const ownSearch: Described = {
    state: own ? on('Using the model’s own search') : warning('Nothing to search with'),
  }
  const automatic = brave
    ? 'Now: Brave.'
    : searxng
      ? 'Now: SearXNG.'
      : tavily
        ? 'Now: Tavily.'
        : exa
          ? 'Now: Exa.'
          : own
            ? 'Now: the model’s own search, for Agents on OpenAI or ChatGPT models.'
            : 'Now: nothing. Only OpenAI and ChatGPT models search by themselves, and none is in Chat: save a Brave, Tavily or Exa key or a SearXNG address.'
  const options: Described['options'] = {
    BAZILION_WEB_SEARCH: {
      auto: {
        text: automatic,
        tone: brave || searxng || tavily || exa || own ? 'ok' : 'warning',
      },
      ...(brave ? {} : { brave: { text: 'No Brave API key is saved yet.', tone: 'warning' } }),
      ...(tavily ? {} : { tavily: { text: 'No Tavily API key is saved yet.', tone: 'warning' } }),
      ...(exa ? {} : { exa: { text: 'No Exa API key is saved yet.', tone: 'warning' } }),
      ...(searxng
        ? {}
        : { searxng: { text: 'No SearXNG address is saved yet.', tone: 'warning' } }),
      ...(own
        ? {}
        : {
            native: {
              text: 'No OpenAI or ChatGPT model is in Chat, so no Agent can search.',
              tone: 'warning',
            },
          }),
    },
  }
  const route = env.BAZILION_WEB_SEARCH?.trim() || 'auto'
  const described = ((): Described => {
    switch (route) {
      case 'off':
        return { state: { label: 'Off', tone: 'off' } }
      case 'brave':
        return brave ? { state: on('Using Brave') } : { state: warning('Needs a Brave key') }
      case 'searxng':
        return searxng ? { state: on('Using SearXNG') } : { state: warning('Needs an address') }
      case 'tavily':
        return tavily ? { state: on('Using Tavily') } : { state: warning('Needs a Tavily key') }
      case 'exa':
        return exa ? { state: on('Using Exa') } : { state: warning('Needs an Exa key') }
      case 'native':
        return ownSearch
      case 'auto':
        return brave
          ? { state: on('Using Brave') }
          : searxng
            ? { state: on('Using SearXNG') }
            : tavily
              ? { state: on('Using Tavily') }
              : exa
                ? { state: on('Using Exa') }
                : ownSearch
      default:
        return {
          state: warning('Not usable'),
          note: `The stored choice "${route}" is not one of the search backends.`,
        }
    }
  })()
  return { ...described, options, models: { 'x-search': grokModels(env) } }
}

/**
 * The models that can be asked to search X: xAI's, as the bundled catalog lists them, while its
 * key is saved. Which of them xAI lets search, it says when one is asked.
 */
function grokModels(env: NodeJS.ProcessEnv): SettingOption[] {
  if (!env.XAI_API_KEY?.trim()) return []
  const ids = listCatalogModelsSync('xai')
  const dated = datedCopies(ids)
  const hint = findProvider('xai')?.displayName ?? 'xAI'
  return ids.filter((id) => !dated.has(id)).map((id) => ({ value: id, label: id, hint }))
}

/** Docker's own error, as what is wrong and what to do. */
function dockerProblem(error: string, image: string): string {
  if (/not installed/i.test(error)) return 'Docker is not installed on this computer.'
  if (
    /cannot connect to the docker daemon|docker daemon running|did not (answer|finish)/i.test(error)
  ) {
    return 'Docker is installed but not running. Start it, then open this page again.'
  }
  if (/no such image/i.test(error)) {
    return `Docker is running but does not have the image ${image}. Bazilion never pulls one: run docker pull ${image}`
  }
  return `Docker could not be used: ${error}`
}

async function describeCommands(env: NodeJS.ProcessEnv, said: boolean): Promise<Described> {
  let config: ReturnType<typeof resolveShellSecurityConfig>
  try {
    config = resolveShellSecurityConfig(env)
  } catch (error) {
    return {
      state: warning('Not usable'),
      note: `A stored setting cannot be used, so Agents cannot run commands: ${error instanceof Error ? error.message : String(error)}. Save the choice again to replace it.`,
    }
  }
  const asks =
    config.approvalMode === 'ask'
      ? ', asks first'
      : config.approvalMode === 'review'
        ? ', reviewed first'
        : ''
  const unsaid = {
    state: warning('Not chosen yet'),
    note: 'Nobody has said where commands run, so no Agent can be made yet. Choose, and save.',
  }
  // Docker is not offered on Windows (services.ts), so there is nothing of it to look at.
  if (process.platform === 'win32')
    return said ? { state: on(`Runs on this computer${asks}`) } : unsaid
  const image = config.sandboxImage
  const docker = await Promise.race([
    checkDockerImage(image),
    new Promise<{ ok: false; error: string }>((resolve) =>
      setTimeout(
        () => resolve({ ok: false, error: 'Docker did not answer in time' }),
        DOCKER_WAIT_MS,
      ),
    ),
  ])
  const dockerNote: Note = docker.ok
    ? { text: `Docker is running and has the image ${image}.`, tone: 'ok' }
    : { text: dockerProblem(docker.error, image), tone: 'warning' }
  // A new home has not been asked yet: the default below is what no command has run with.
  if (!said) return { ...unsaid, options: { BAZILION_BASH_SANDBOX: { docker: dockerNote } } }
  const state =
    config.sandboxMode !== 'docker'
      ? on(`Runs on this computer${asks}`)
      : docker.ok
        ? on(`Runs in Docker${asks}`)
        : warning('Docker is not ready')
  return {
    state,
    ...(config.sandboxMode === 'docker' && !docker.ok
      ? { note: 'Agents cannot run commands until this is put right.' }
      : {}),
    options: { BAZILION_BASH_SANDBOX: { docker: dockerNote } },
  }
}

const FOUND: Record<MemorySearchMethod, string> = {
  keywords: 'By their words',
  meaning: 'By meaning',
  reranked: 'By meaning, reranked',
}

/** A model as its menu shows it: its name, and whose it is. */
const modelOption = ({ value, model, providerName, note }: OfferedModel): SettingOption => ({
  value,
  label: model,
  hint: note ? `${providerName} · ${note}` : providerName,
})

/**
 * How notes are found now, what the chosen search still waits for, and the models the connected
 * accounts have for it: their local servers are asked, as Chat asks them for its models.
 */
async function describeMemorySearch(db: BazilionDb): Promise<Described> {
  const { chosen, method, missing, unusable } = searchSettings(db)
  const [first] = missing
  const [second] = unusable
  const offered = await offeredModels(db)
  return {
    state: on(method === chosen ? FOUND[method] : `${FOUND[method]} for now`),
    ...(first
      ? { note: `${FOUND[chosen]} waits: ${first.why}.` }
      : second
        ? { note: `A fallback cannot be used: ${second.why}.` }
        : {}),
    models: {
      embeddings: offered.embeddings.map(modelOption),
      reranking: offered.reranking.map(modelOption),
    },
  }
}

async function describe(
  def: ServiceDef,
  db: BazilionDb,
  env: NodeJS.ProcessEnv,
  authToken: string,
): Promise<Described | undefined> {
  switch (def.id) {
    case 'web-search':
      return describeSearch(db, env, authToken)
    case 'web-pages':
      return {
        state: on(
          env.FIRECRAWL_API_KEY?.trim() ? 'Built-in reader, then Firecrawl' : 'Built-in reader',
        ),
      }
    case 'browser':
      if (!isBrowserEnabled(env)) return { state: { label: 'Off', tone: 'off' } }
      return {
        state: on(
          resolveBrowserConfig(env).attach ? 'On: your running Chrome' : 'On: a browser per Agent',
        ),
      }
    case 'commands':
      return describeCommands(env, setupState(db).commands)
    case 'memory-search':
      return describeMemorySearch(db)
    default:
      return undefined
  }
}

/** Each model setting of a service with the models it is chosen from. */
function withModels(
  def: ServiceDef,
  fields: ServiceFieldState[],
  models: Described['models'],
): ServiceFieldState[] {
  if (!models) return fields
  return fields.map((field) => {
    const input = def.fields.find((each) => each.envVar === field.envVar)?.input
    if (input?.type !== 'model' || field.input.type !== 'model') return field
    return { ...field, input: { ...field.input, options: models[input.kind] ?? [] } }
  })
}

function withNotes(
  fields: ServiceFieldState[],
  notes: Described['options'] = {},
): ServiceFieldState[] {
  return fields.map((field) => {
    const forField = notes[field.envVar]
    if (!forField || field.input.type !== 'choice') return field
    return {
      ...field,
      input: {
        ...field.input,
        options: field.input.options.map((option) =>
          forField[option.value] ? { ...option, note: forField[option.value] } : option,
        ),
      },
    }
  })
}

/** A service's card as its settings alone make it: no look at what the tool is doing. */
function settingsCard(def: ServiceDef, stored: StoredSettings): ServiceCard {
  return {
    id: def.id,
    displayName: def.displayName,
    ...(def.hint ? { hint: def.hint } : {}),
    ...(def.footnote ? { footnote: def.footnote } : {}),
    fields: fieldStates(def.fields, stored),
  }
}

/**
 * The settings of the installation itself (updates, the scheduled backup, the address for other
 * devices) and of the tools. Read from the stores alone: a page that shows one of them does not wait for every
 * tool to say how it is.
 */
export function systemSettings(ctx: { db: BazilionDb; authToken: string }): SystemSettingsResponse {
  const stored = readStoredSettings(ctx.db, ctx.authToken)
  const cards = (category: 'system' | 'tool') =>
    servicesByCategory(category).map((def) => settingsCard(def, stored))
  return { system: cards('system'), tools: cards('tool') }
}

/** Every tool with its settings and state, and the model functions `config list` also prints. */
export async function toolsOverview(ctx: {
  db: BazilionDb
  authToken: string
}): Promise<ToolsResponse> {
  const { db, authToken } = ctx
  const stored = readStoredSettings(db, authToken)
  // What turns run with: the stores under the daemon's own environment.
  const env = mergeSecretsIntoEnv(db, authToken)
  const base = (def: ServiceDef): ServiceCard => settingsCard(def, stored)
  const tools = await Promise.all(
    servicesByCategory('tool').map(async (def): Promise<ServiceCard> => {
      const card = base(def)
      const described = await describe(def, db, env, authToken)
      if (!described) return card
      return {
        ...card,
        state: described.state,
        ...(described.note ? { note: described.note } : {}),
        fields: withModels(def, withNotes(card.fields, described.options), described.models),
      }
    }),
  )
  const image = imageRoute(env, codexSignedIn(db, authToken))
  const functions = servicesByCategory('function').map((def): ServiceCard => {
    const card = base(def)
    return def.id === 'image-generation'
      ? { ...card, note: image.ready ? `Ready: ${image.model}.` : image.reason }
      : card
  })
  return { tools, functions, system: servicesByCategory('system').map(base) }
}
