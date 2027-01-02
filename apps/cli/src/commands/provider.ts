import {
  type AuthenticatedOwnerResponse,
  type CatalogModel,
  type ConnectProviderRequest,
  type ConnectProviderResponse,
  formatTokens,
  type ModelsResponse,
  type ModelWindow,
  type OtherModel,
  type ProviderCatalogResponse,
  type ProviderCheck,
  type ProviderConfigEntry,
  type ProviderConfigResponse,
  type ProviderFailure,
  type ProviderTestRequest,
  type ProviderTestResponse,
  type SetModelWindowRequest,
  type SetModelWindowResponse,
  type SetProviderEnabledResponse,
  type SetProviderModelsRequest,
  type SetProviderModelsResponse,
  type SettingFill,
  type TestProviderResponse,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { type BazilionClient, createClient } from '../client.ts'
import { apiPath, askFirst, askSecret, positional, printRows, yesFlag } from '../command-helpers.ts'
import { collectFlagValues } from '../repeatable-args.ts'
import { chatgptCommand } from './provider-chatgpt.ts'

const providerArg = positional('Provider id (e.g. anthropic)')

const STATE: Record<ProviderConfigEntry['state'], string> = {
  working: 'working',
  failing: 'failing',
  untested: 'not tested',
  incomplete: 'needs credentials',
  off: 'off',
}

async function loadProvider(client: BazilionClient, id: string): Promise<ProviderConfigEntry> {
  const { providers } = await client.get<ProviderConfigResponse>('/api/config/providers')
  const provider = providers.find((entry) => entry.id === id)
  if (!provider) throw new Error(`unknown provider: ${id} (see: bazilion provider list --all)`)
  return provider
}

function checkLine(check: ProviderCheck): string {
  const when = new Date(check.at).toISOString().replace(/\.\d+Z$/, 'Z')
  return check.ok
    ? `${check.model} answered in ${((check.ms ?? 0) / 1000).toFixed(1)} s (${when})`
    : `${check.failure?.title ?? 'failed'} (${when})`
}

function printFailure(failure: ProviderFailure): void {
  console.error(failure.title)
  console.error(failure.hint)
  if (failure.detail) console.error(`details: ${failure.detail}`)
}

const listCmd = defineCommand({
  meta: {
    name: 'list',
    description: 'List the providers in use with their state; --all lists every provider',
  },
  args: {
    all: { type: 'boolean', description: 'Also list providers that are not set up' },
    enabled: { type: 'boolean', description: 'Show only providers that are switched on' },
  },
  async run({ args }) {
    const { providers } = await createClient().get<ProviderConfigResponse>('/api/config/providers')
    printRows(
      providers
        .filter((p) => (args.enabled ? p.enabled : args.all || p.listed))
        .map((p) => [
          p.id,
          p.listed ? STATE[p.state] : 'not set up',
          p.media ? '' : p.models.length === 1 ? '1 model' : `${p.models.length} models`,
          p.gives.join(', '),
          p.check ? checkLine(p.check) : '',
        ]),
      args.all
        ? '(no providers to show)'
        : '(no provider is set up: bazilion provider connect <id>, or list them all with --all)',
    )
  },
})

const connectCmd = defineCommand({
  meta: {
    name: 'connect',
    description:
      'Connect a provider in one step: save its key or address, choose models, test, switch on',
  },
  args: {
    name: providerArg,
    key: {
      type: 'string',
      description: 'API key or access token (asked for, without echo, when left out)',
    },
    url: { type: 'string', description: 'Address of a local model server' },
    set: {
      type: 'string',
      description: 'Another setting of the provider as NAME=value (repeatable)',
    },
    models: {
      type: 'string',
      description: 'Comma-separated chat models (default: the suggested ones)',
    },
    test: {
      type: 'boolean',
      default: true,
      description: 'Ask a model for a short reply before saving anything (--no-test skips it)',
    },
    abilities: {
      type: 'boolean',
      default: true,
      description:
        'On a first connection to a server that says what its models are for (llama-swap), also give each ability and memory search that has no model one of its models (--no-abilities leaves them)',
    },
  },
  async run({ args, rawArgs }) {
    const client = createClient()
    const provider = await loadProvider(client, args.name)
    const fields: Record<string, string> = {}
    for (const pair of collectFlagValues(rawArgs, 'set')) {
      const at = pair.indexOf('=')
      if (at <= 0) throw new Error(`--set takes NAME=value, got "${pair}"`)
      fields[pair.slice(0, at)] = pair.slice(at + 1)
    }
    const main = provider.fields.filter((field) => !field.advanced)
    const secret = main.find((field) => field.kind === 'secret')
    const address = main.find((field) => field.kind === 'config')
    if (args.url) {
      if (provider.connect !== 'local' || !address) {
        throw new Error(`--url is for local model servers; ${provider.id} takes --key or --set`)
      }
      fields[address.envVar] = args.url
    }
    if (args.key) {
      const target = secret ?? provider.fields.find((field) => field.kind === 'secret')
      if (!target) throw new Error(`${provider.id} takes no key`)
      fields[target.envVar] = args.key
    } else if (secret && !provider.configured && !(secret.envVar in fields)) {
      const typed = await askSecret(`${provider.displayName} ${secret.label}: `)
      if (!typed) throw new Error('no key given')
      fields[secret.envVar] = typed
    }

    const models = args.models
      ?.split(',')
      .map((model) => model.trim())
      .filter(Boolean)
    // A media account (ElevenLabs) has no chat models: its key alone is saved, untested.
    if (
      !models &&
      provider.models.length === 0 &&
      provider.suggested.length === 0 &&
      !provider.media
    ) {
      if (provider.connect !== 'local') {
        throw new Error(
          `choose chat models with --models (see: bazilion provider models ${provider.id})`,
        )
      }
    }
    // A local server on its first connection is asked what it has, at the address being
    // connected: the chat models to begin with (what it lists first; every one of a llama-swap
    // server's), and what it has a model for that nothing is chosen for yet (BAZ-168). One
    // connected before keeps what it has: `provider models <name> --all` takes what is new.
    let chosen = models
    let fills: SettingFill[] = []
    if (
      provider.connect === 'local' &&
      provider.models.length === 0 &&
      (!chosen || args.abilities)
    ) {
      const catalog = await client.post<ProviderCatalogResponse>(
        apiPath('config', 'providers', provider.id, 'catalog'),
        { fields },
      )
      chosen ??= catalog.models.filter((model) => model.suggested).map((model) => model.id)
      if (args.abilities) fills = catalog.fills ?? []
    }

    const body: ConnectProviderRequest = {
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
      ...(provider.media ? { models: [] } : chosen ? { models: chosen } : {}),
      ...(fills.length > 0 ? { settings: settingsOf(fills) } : {}),
      ...(args.test && !provider.media ? {} : { test: false }),
    }
    const result = await client.post<ConnectProviderResponse>(
      apiPath('config', 'providers', provider.id, 'connect'),
      body,
    )
    if (!result.connected) {
      printFailure(result.failure)
      console.error('Nothing was saved.')
      process.exitCode = 1
      return
    }
    console.log(`${result.provider.id}: connected`)
    if (result.check) console.log(`  ${checkLine(result.check)}`)
    else console.log('  not tested')
    console.log(`  models: ${result.provider.models.join(', ') || '(none)'}`)
    if (fills.length > 0) {
      console.log('  also set, for what had no model:')
      for (const line of fillLines(fills)) console.log(`    ${line}`)
    }
    for (const dropped of result.dropped) console.log(`  left out: ${dropped.model}`)
    for (const t of result.movedTemplates) console.log(`  template ${t.id} now uses ${t.model}`)
    // On a new installation one thing is left before the first Agent, and nobody answers it
    // for the owner: where commands run.
    const { setup } = await client.get<AuthenticatedOwnerResponse>('/api/auth/whoami')
    // A daemon from before 0.69.0 says nothing of it, and asks nothing.
    if (setup?.model && !setup.commands) {
      console.log('')
      console.log('One thing is left before the first Agent: say where Agents run commands.')
      console.log('  bazilion config set BAZILION_BASH_SANDBOX docker')
      console.log('      a fresh container without network for every command (needs Docker)')
      console.log('  bazilion config set BAZILION_BASH_SANDBOX off')
      console.log('      on this computer, as you: a command can reach whatever you can')
      console.log(
        'What Bazilion protects, and what it does not: https://bazilion.com/docs/security/',
      )
      // Suggested, never asked: Agents have a browser of their own.
      console.log('')
      console.log(
        "Optional: for Agents to work in your Chrome too, add Bazilion's extension to it once.",
      )
      console.log('  bazilion chrome-extension      says how, and whether Chrome is connected')
    }
  },
})

const disconnectCmd = defineCommand({
  meta: {
    name: 'disconnect',
    description: 'Forget a provider: its stored key or sign-in, its chat models and its test',
  },
  args: {
    name: providerArg,
    yes: yesFlag,
  },
  async run({ args }) {
    const client = createClient()
    const provider = await loadProvider(client, args.name)
    const question = `Disconnect ${provider.displayName} and remove its stored credentials?`
    if (!(await askFirst(args.yes, question))) return console.log('nothing was changed')
    const result = await client.del<SetProviderModelsResponse>(
      apiPath('config', 'providers', provider.id),
    )
    console.log(`${provider.id}: disconnected`)
    for (const t of result.movedTemplates) console.log(`template ${t.id} now uses ${t.model}`)
  },
})

const modelsCmd = defineCommand({
  meta: {
    name: 'models',
    description:
      'Show a provider’s chat models (the ones Agents may use, and what it offers), or set the ones Agents may use',
  },
  args: {
    name: providerArg,
    models: {
      type: 'positional',
      required: false,
      description:
        'The chat models Agents may use, comma-separated ("" clears them); leave out to show',
    },
    all: {
      type: 'boolean',
      description:
        'Take everything a connected server of your own lists (llama-swap): every chat model not in use yet, and one of its models for each ability and for memory search that has none',
    },
  },
  async run({ args }) {
    if (args.all) {
      if (args.models !== undefined) throw new Error('give a list of models or --all, not both')
      return takeAll(args.name)
    }
    if (args.models !== undefined) return saveModels(args.name, args.models)
    const client = createClient()
    const p = await loadProvider(client, args.name)
    const catalog = await client.get<ProviderCatalogResponse>(
      apiPath('config', 'providers', p.id, 'catalog'),
    )
    console.log(`# ${p.id} (${p.listed ? STATE[p.state] : 'not set up'})`)
    if (p.hint) console.log(`  ${p.hint}`)
    console.log(`  gives: ${p.gives.join(', ')}`)
    for (const field of p.fields) console.log(`  ${field.envVar}: ${field.set ? 'set' : 'unset'}`)
    if (!p.enabled) console.log(`  (connect with \`bazilion provider connect ${p.id}\`)`)

    console.log('\n## in use')
    if (p.models.length === 0)
      console.log('  (none: `provider connect`, or `provider models <name> <list>`)')
    else {
      const { chat } = await client.get<ModelsResponse>('/api/config/models')
      const entries = new Map(chat.map((entry) => [entry.value, entry]))
      const offered = new Map(catalog.models.map((model) => [model.id, model]))
      printRows(
        p.models.map((m) => {
          const entry = entries.get(`${p.id}:${m}`)
          const model = offered.get(m)
          return [
            `  ${m}`,
            entry ? `context: ${windowText(entry.window)}` : '',
            readsText(entry?.images),
            reasoningText(entry),
            model?.notListed
              ? 'not listed by the server now'
              : model?.aliasOf
                ? aliasText(model.aliasOf)
                : model?.oneOf
                  ? selectorText(model.oneOf, model.name)
                  : '',
          ]
        }),
        '',
      )
    }

    console.log('\n## offered')
    if (catalog.listError) console.log(`  (the provider's own list failed: ${catalog.listError})`)
    printRows(
      catalog.models.map((model) => [
        `  ${model.id}`,
        model.aliasOf
          ? aliasText(model.aliasOf)
          : model.oneOf
            ? selectorText(model.oneOf, model.name)
            : (model.name ?? ''),
        model.contextWindow ? formatTokens(model.contextWindow) : '',
        readsText(model.images),
        reasoningText(model),
        model.price ? `$${model.price.input} in, $${model.price.output} out per 1M` : '',
        model.suggested ? 'suggested' : '',
        model.assumed ? 'the server does not say what it is for' : '',
      ]),
      '  (nothing listed)',
    )
    // The names that stand for several models (llama-swap's selectors), each with its models in
    // the order the server prefers them.
    const several = catalog.models.filter((model) => model.oneOf)
    if (several.length > 0) {
      console.log('\n## names for several models')
      for (const model of several) {
        console.log(`  ${model.id}: ${model.oneOf?.join(', ')}`)
        if (model.description) console.log(`    ${model.description}`)
      }
    }
    // A server that says what each model is (llama-swap): its other models, and how to choose them.
    if (catalog.others?.length) {
      console.log('\n## other models')
      printRows(
        // A line for each setting that takes the model: a speech model can go under three.
        catalog.others.flatMap((model) => {
          const row = (use: string) => [`  ${model.id}`, OTHER_KIND[model.kind], use]
          return model.settings.length > 0
            ? model.settings.map((setting) =>
                row(`bazilion config set ${setting} ${p.id}:${model.id}`),
              )
            : [row('(not used by Bazilion)')]
        }),
        '',
      )
    }
    // What a connected server has that is not in use: its new chat models, and a model for
    // what still has none (BAZ-168).
    const news = p.enabled ? notInUse(catalog) : undefined
    if (news && (news.chat.length > 0 || news.fills.length > 0)) {
      console.log('\n## not in use yet')
      if (news.chat.length > 0) console.log(`  chat: ${news.chat.join(', ')}`)
      for (const line of fillLines(news.fills)) console.log(`  ${line}`)
      console.log(`  take all of it: bazilion provider models ${p.id} --all`)
    }
  },
})

/**
 * The names a server's list says nothing of and that are not in Chat, in a line: they are not
 * taken with the rest, since such a model may be one that embeds or transcribes. Undefined when
 * there is none.
 */
function unsaidLine(provider: string, catalog: ProviderCatalogResponse): string | undefined {
  const unsaid = catalog.models
    .filter((model) => model.assumed && !model.selected && !model.notListed)
    .map((model) => model.id)
  if (unsaid.length === 0) return undefined
  const what =
    unsaid.length === 1
      ? 'the server does not say what it is for; if it is a chat model, it is chosen by name'
      : 'the server does not say what they are for; a chat model among them is chosen by name'
  return `not taken: ${unsaid.join(', ')} (${what}: bazilion provider models ${provider} <list>)`
}

/** The settings some fills store, together. */
function settingsOf(fills: readonly SettingFill[]): Record<string, string> {
  return Object.assign({}, ...fills.map((fill) => fill.values))
}

/** Each setting a fill stores, as `config set` takes it, with the model a name stands for now. */
function fillLines(fills: readonly SettingFill[]): string[] {
  return fills.flatMap((fill) =>
    Object.entries(fill.values).map(([setting, value]) => {
      const now = fill.models.find((model) => model.setting === setting)?.now
      return `${setting} ${value}${now ? ` (now ${now})` : ''}`
    }),
  )
}

/**
 * What a server that says what its models are for has and Bazilion does not use yet: the names
 * its list says are for chat that are not in Chat, and what it would fill. A model the list
 * says nothing of is none of them (`assumed`): it is chosen by name. Undefined for a provider
 * whose list says no such thing: its whole catalog is not there to be taken at once.
 */
function notInUse(
  catalog: ProviderCatalogResponse,
): { chat: string[]; fills: SettingFill[] } | undefined {
  if (!catalog.fills || catalog.listError) return undefined
  return {
    chat: catalog.models
      .filter((model) => !model.selected && !model.notListed && !model.assumed)
      .map((model) => model.id),
    fills: catalog.fills,
  }
}

/** `provider models <name> --all`: everything a connected server lists that is not in use. */
async function takeAll(name: string): Promise<void> {
  const client = createClient()
  const p = await loadProvider(client, name)
  if (!p.enabled) {
    throw new Error(`${p.id} is not connected (see: bazilion provider connect ${p.id})`)
  }
  const catalog = await client.get<ProviderCatalogResponse>(
    apiPath('config', 'providers', p.id, 'catalog'),
  )
  if (catalog.listError) {
    throw new Error(
      catalog.listRefused
        ? `${p.displayName} answers and does not list its models: ${catalog.listError}. It asks for an API key, or for another one than the one saved. Nothing was changed.`
        : `${p.displayName} does not answer: ${catalog.listError}. Nothing was changed.`,
    )
  }
  const news = notInUse(catalog)
  if (!news) {
    throw new Error(
      `--all is for a server that says what its models are for (llama-swap); choose ${p.id}'s chat models by name`,
    )
  }
  const unsaid = unsaidLine(p.id, catalog)
  if (news.chat.length === 0 && news.fills.length === 0) {
    console.log(unsaid ?? `everything ${p.id} lists is in use`)
    return
  }
  // Added to what is in Chat, which the daemon reads at that moment: nothing there is replaced.
  const body: SetProviderModelsRequest = {
    add: news.chat,
    ...(news.fills.length > 0 ? { settings: settingsOf(news.fills) } : {}),
  }
  await client.put<SetProviderModelsResponse>(apiPath('config', 'providers', p.id, 'models'), body)
  if (news.chat.length > 0) {
    console.log(`added ${news.chat.length} chat model(s) to ${p.id}`)
    for (const model of news.chat) console.log(`  ${model}`)
  }
  if (news.fills.length > 0) {
    console.log('set, for what had no model:')
    for (const line of fillLines(news.fills)) console.log(`  ${line}`)
  }
  if (unsaid) console.log(unsaid)
}

const OTHER_KIND: Record<OtherModel['kind'], string> = {
  images: 'images',
  video: 'video',
  audio: 'music and sound',
  speech: 'speech',
  transcription: 'transcription',
  embeddings: 'memory search by meaning',
  reranking: 'memory search, reranked',
  svg: 'picture to SVG',
  decisions: 'decisions',
  moderation: 'moderation',
}

async function saveModels(provider: string, list: string): Promise<void> {
  const models = list
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const body: SetProviderModelsRequest = { models }
  const saved = await createClient().put<SetProviderModelsResponse>(
    apiPath('config', 'providers', provider, 'models'),
    body,
  )
  console.log(`saved ${saved.models.length} model(s) for ${provider}`)
  for (const m of saved.models) console.log(`  ${m}`)
  for (const t of saved.movedTemplates) console.log(`template ${t.id} now uses ${t.model}`)
}

/** What another name the server gives a model means: chosen, it moves with the name. */
function aliasText(model: string): string {
  return `now ${model}; follows whichever model the server gives this name`
}

/**
 * What a name that stands for several models means, in a row of a list: the server picks one of
 * them at each request. After what the server calls it, when it calls it something. Which models
 * they are is said below the lists: a server can give a name a dozen of them.
 */
function selectorText(models: readonly string[], name?: string): string {
  const [only] = models
  const means =
    only && models.length === 1
      ? `stands for ${only} alone`
      : `one of ${models.length} models, picked by the server at each request`
  return name ? `${name}: ${means}` : means
}

/** Whether a model reads pictures; empty when nothing says it. */
function readsText(images: boolean | undefined): string {
  return images === undefined ? '' : images ? 'sees images' : 'text only'
}

/** The reasoning levels a model has; empty when its server does not say them. */
function reasoningText(
  model: Pick<CatalogModel, 'reasoningLevels' | 'reasoningDefault' | 'reasoning'> | undefined,
): string {
  const levels = model?.reasoningLevels
  if (!levels) return ''
  // A name for several models that reason and share no level: none is sent to them.
  if (levels.length === 0) return model.reasoning ? 'reasoning: each model’s own' : 'no reasoning'
  const standard = model.reasoningDefault ? ` (default ${model.reasoningDefault})` : ''
  return `reasoning: ${levels.join(', ')}${standard}`
}

/** A chat model's window and what says it. */
export function windowText(window: ModelWindow): string {
  if (window.source === 'when loaded')
    return `from the server, once a turn loads the model${window.set ? `; ${window.set.toLocaleString('en-US')} set for when it does not say` : ''}`
  if (window.tokens === null)
    return 'not known, so turns on it are refused (set it with `provider window`)'
  const from =
    window.source === 'catalog'
      ? "Pi's catalog"
      : window.source === 'server'
        ? 'the server'
        : 'set by you'
  const fallback =
    window.source === 'server' && window.set
      ? `; ${window.set.toLocaleString('en-US')} set for when it does not say`
      : ''
  return `${window.tokens.toLocaleString('en-US')} tokens (${from})${fallback}`
}

const windowCmd = defineCommand({
  meta: {
    name: 'window',
    description:
      "Show or set a chat model's context window, for one whose window neither Pi's catalog nor its server says",
  },
  args: {
    model: positional('A model string such as ollama:qwen3'),
    tokens: {
      type: 'positional',
      required: false,
      description: 'The window in tokens, as the model was loaded with; leave out to show it',
    },
    clear: { type: 'boolean', description: 'Forget the window set by hand' },
  },
  async run({ args }) {
    const client = createClient()
    if (args.clear || args.tokens) {
      const tokens = args.clear ? null : Number(String(args.tokens).replace(/[,_]/g, ''))
      if (tokens !== null && !(Number.isSafeInteger(tokens) && tokens > 0)) {
        throw new Error(`not a whole number of tokens: ${args.tokens}`)
      }
      const body: SetModelWindowRequest = { model: args.model, tokens }
      const { window } = await client.put<SetModelWindowResponse>('/api/config/models/window', body)
      console.log(`${args.model}: ${windowText(window)}`)
      return
    }
    const { chat } = await client.get<ModelsResponse>('/api/config/models')
    const entry = chat.find((model) => model.value === args.model)
    if (!entry) {
      throw new Error(
        `${args.model} is not a chat model (see: bazilion provider models <provider>)`,
      )
    }
    console.log(`${args.model}: ${windowText(entry.window)}`)
  },
})

async function setEnabled(name: string, enabled: boolean): Promise<void> {
  const res = await createClient().put<SetProviderEnabledResponse>(
    apiPath('config', 'providers', name, 'enabled'),
    { enabled },
  )
  console.log(`${res.name}: ${res.enabled ? 'enabled' : 'disabled'}`)
}

const enableCmd = defineCommand({
  meta: { name: 'enable', description: 'Switch a connected provider back on' },
  args: { name: providerArg },
  run: ({ args }) => setEnabled(args.name, true),
})

const disableCmd = defineCommand({
  meta: {
    name: 'disable',
    description: 'Pause a provider without removing its key; Agents on its models are refused',
  },
  args: { name: providerArg },
  run: ({ args }) => setEnabled(args.name, false),
})

const testCmd = defineCommand({
  meta: {
    name: 'test',
    description: 'Test a provider (its cheapest model in use) or send one chat to a provider:model',
  },
  args: {
    model: positional('Provider id, or a model string such as anthropic:claude-haiku-5-5'),
    message: { type: 'string', description: 'Message text for a model string' },
  },
  async run({ args }) {
    const client = createClient()
    if (!args.model.includes(':')) {
      const { check } = await client.post<TestProviderResponse>(
        apiPath('config', 'providers', args.model, 'test'),
      )
      if (check.ok) {
        console.log(`${args.model}: ${checkLine(check)}`)
        return
      }
      if (check.failure) printFailure(check.failure)
      process.exitCode = 1
      return
    }
    const body: ProviderTestRequest = { model: args.model, message: args.message }
    console.log(`-> ${args.model}: ${args.message ?? 'say hi briefly'}`)
    const res = await client.post<ProviderTestResponse>('/api/providers/test', body)
    console.log(`<- ${res.content}`)
    if (res.usage) {
      console.log(`(${res.usage.promptTokens} in, ${res.usage.completionTokens} out)`)
    }
  },
})

export const providerCommand = defineCommand({
  meta: { name: 'provider', description: 'Connect, test and manage LLM providers' },
  subCommands: {
    list: listCmd,
    connect: connectCmd,
    disconnect: disconnectCmd,
    test: testCmd,
    models: modelsCmd,
    window: windowCmd,
    enable: enableCmd,
    disable: disableCmd,
    chatgpt: chatgptCommand,
  },
})
