// BAZ-148: llama-swap in Setup. Its chat models are the ones its listing says chat, its other
// models are offered under the setting for what they make, and its address is told apart from
// llama.cpp's. BAZ-158: its selectors are chat models that say which models they stand for.
import type {
  ConnectProviderResponse,
  LocalProvidersResponse,
  ModelsResponse,
  ProviderCatalogResponse,
  ProviderConfigResponse,
  ToolsResponse,
} from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openConfig, teamRepo } from '../../src/core/index.ts'
import { closeMemory, memorySearchStatus, teamMemory } from '../../src/lib/memory/service.ts'
import { configRouter } from '../../src/routes/config.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { type SwapStandIn, selector, startSwap } from '../lib/llama-swap-server.ts'

let env: TestEnv
let swap: SwapStandIn
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: 'test-only' }),
}))

/** The kinds only a model server of the owner's own has (BAZ-167), with their settings. */
const NEW_KINDS = {
  'voice-design': 'BAZILION_VOICE_DESIGN_MODEL',
  'voice-cloning': 'BAZILION_VOICE_CLONING_MODEL',
  svg: 'BAZILION_SVG_MODEL',
  decisions: 'BAZILION_DECISIONS_MODEL',
  moderation: 'BAZILION_MODERATION_MODEL',
} as const

const SETTINGS = [
  'LLAMA_SWAP_URL',
  'LLAMA_SWAP_API_KEY',
  'LMSTUDIO_URL',
  'OLLAMA_URL',
  'LLAMACPP_URL',
  'BAZILION_IMAGE_MODEL',
  'BAZILION_VIDEO_MODEL',
  'BAZILION_AUDIO_MODEL',
  'BAZILION_SPEECH_MODEL',
  'BAZILION_TRANSCRIPTION_MODEL',
  'BAZILION_MEMORY_EMBEDDINGS',
  'BAZILION_MEMORY_RERANKER',
  'BAZILION_MEMORY_EMBEDDINGS_FALLBACK',
  'BAZILION_MEMORY_RERANKER_FALLBACK',
  ...Object.values(NEW_KINDS).flatMap((setting) => [
    setting,
    setting.replace('_MODEL', '_FALLBACK_MODEL'),
  ]),
]

beforeEach(async () => {
  env = makeTestEnv()
  for (const name of SETTINGS) vi.stubEnv(name, undefined)
  swap = await startSwap()
})
afterEach(async () => {
  await closeMemory(env.db)
  await swap.stop()
  env.cleanup()
  vi.unstubAllEnvs()
})

const json = (method: string, body?: unknown) => ({
  method,
  headers: { 'content-type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const get = async <T>(path: string) => (await (await configRouter.request(path)).json()) as T
const setField = (name: string, value: string) =>
  configRouter.request(`/fields/${name}`, json('PUT', { value }))
const connect = async () =>
  (await (
    await configRouter.request(
      '/providers/llama-swap/connect',
      json('POST', { fields: { LLAMA_SWAP_URL: swap.url }, models: ['chat'], test: false }),
    )
  ).json()) as ConnectProviderResponse

test('its chat models are the ones that chat, each with its other names, starting with `chat`; the others say where they go', async () => {
  const catalog = (await (
    await configRouter.request(
      '/providers/llama-swap/catalog',
      json('POST', { fields: { LLAMA_SWAP_URL: swap.url } }),
    )
  ).json()) as ProviderCatalogResponse
  // Each with its window, loaded or not, so the two sizes of one model are told apart, and with
  // whether it reads pictures and its reasoning levels.
  const levels = { reasoning: true, reasoningLevels: ['off', 'low', 'high', 'xhigh'] }
  const half = {
    contextWindow: 524_288,
    images: true,
    ...levels,
    reasoningDefault: 'high',
    selected: false,
  }
  const whole = { contextWindow: 1_048_576, images: true, ...levels, selected: false }
  expect(catalog.models).toEqual([
    { id: 'qwen4-35b', ...half, suggested: false },
    { id: 'chat', aliasOf: 'qwen4-35b', ...half, suggested: true },
    { id: 'qwen4', aliasOf: 'qwen4-35b', ...half, suggested: false },
    { id: 'qwen4-35b-1m', ...whole, suggested: false },
    { id: 'chat-1m', aliasOf: 'qwen4-35b-1m', ...whole, suggested: false },
  ])
  // Each with the settings that take it: a speech model goes where its way of speaking is
  // asked for (BAZ-167).
  expect(catalog.others).toEqual([
    { id: 'qwen-image-2.1-turbo', kind: 'images', settings: ['BAZILION_IMAGE_MODEL'] },
    { id: 'qwen3-tts-customvoice', kind: 'speech', settings: ['BAZILION_SPEECH_MODEL'] },
    { id: 'qwen3-tts-voicedesign', kind: 'speech', settings: ['BAZILION_VOICE_DESIGN_MODEL'] },
    { id: 'qwen3-tts-base', kind: 'speech', settings: ['BAZILION_VOICE_CLONING_MODEL'] },
    { id: 'qwen3-asr', kind: 'transcription', settings: ['BAZILION_TRANSCRIPTION_MODEL'] },
    { id: 'minimax-h3', kind: 'video', settings: ['BAZILION_VIDEO_MODEL'] },
    { id: 'yue2-3b', kind: 'audio', settings: ['BAZILION_AUDIO_MODEL'] },
    { id: 'embeddinggemma-2', kind: 'embeddings', settings: ['BAZILION_MEMORY_EMBEDDINGS'] },
    { id: 'qwen3-reranker-0.6b', kind: 'reranking', settings: ['BAZILION_MEMORY_RERANKER'] },
    { id: 'qwen3guard-gen-4b', kind: 'moderation', settings: ['BAZILION_MODERATION_MODEL'] },
    { id: 'pplx-decider-flash-v1.3', kind: 'decisions', settings: ['BAZILION_DECISIONS_MODEL'] },
    { id: 'unlimited-svg', kind: 'svg', settings: ['BAZILION_SVG_MODEL'] },
  ])
  // The picture-to-SVG model is listed as a chat model is, and is none.
  expect(catalog.models.map((model) => model.id)).not.toContain('unlimited-svg')
  const { providers } = await get<ProviderConfigResponse>('/providers')
  expect(providers.find((entry) => entry.id === 'llama-swap')?.gives).toEqual([
    'chat',
    'images',
    'svg',
    'video',
    'audio',
    'speech',
    'voice-design',
    'voice-cloning',
    'transcription',
    'decisions',
    'moderation',
  ])
})

test('on this computer, a llama-swap address is llama-swap, not llama.cpp', async () => {
  vi.stubEnv('LMSTUDIO_URL', 'http://127.0.0.1:1/v1')
  vi.stubEnv('OLLAMA_URL', 'http://127.0.0.1:1/v1')
  vi.stubEnv('LLAMACPP_URL', swap.url)
  vi.stubEnv('LLAMA_SWAP_URL', swap.url)
  const { servers } = await get<LocalProvidersResponse>('/providers/local')
  expect(servers.map((server) => [server.id, server.found, server.models])).toEqual([
    ['lmstudio', false, []],
    ['ollama', false, []],
    ['llamacpp', false, expect.any(Array)],
    ['llama-swap', true, ['qwen4-35b', 'qwen4-35b-1m']],
  ])
})

test('a selector is a chat model like the others, and says which models it stands for', async () => {
  swap.selectors = [
    selector('either-size', ['chat', 'qwen4-35b-1m'], {
      name: 'Either size',
      description: 'Whichever of the two is loaded.',
    }),
    // One that stands for a model that does not chat is not offered.
    selector('anything', ['chat', 'image']),
  ]
  const catalog = (await (
    await configRouter.request(
      '/providers/llama-swap/catalog',
      json('POST', { fields: { LLAMA_SWAP_URL: swap.url } }),
    )
  ).json()) as ProviderCatalogResponse
  // After the models, and never the one a new connection starts with.
  expect(catalog.models.map((model) => [model.id, model.suggested])).toEqual([
    ['qwen4-35b', false],
    ['chat', true],
    ['qwen4', false],
    ['qwen4-35b-1m', false],
    ['chat-1m', false],
    ['either-size', false],
  ])
  // The smaller window of the two, and what both have: their default only if it is the same.
  const either = {
    id: 'either-size',
    name: 'Either size',
    description: 'Whichever of the two is loaded.',
    oneOf: ['qwen4-35b', 'qwen4-35b-1m'],
    contextWindow: 524_288,
    images: true,
    reasoning: true,
    reasoningLevels: ['off', 'low', 'high', 'xhigh'],
  }
  expect(catalog.models.at(-1)).toEqual({ ...either, selected: false, suggested: false })
  expect(catalog.others?.map((model) => model.id)).not.toContain('anything')

  // Chosen, it is in the menus with the same, and nothing is asked of a model to know it.
  const connected = (await (
    await configRouter.request(
      '/providers/llama-swap/connect',
      json('POST', {
        fields: { LLAMA_SWAP_URL: swap.url },
        models: ['either-size', 'chat'],
        test: false,
      }),
    )
  ).json()) as ConnectProviderResponse
  expect(connected.connected).toBe(true)
  const models = await get<ModelsResponse>('/models')
  expect(
    models.chat.map((entry) => [entry.value, entry.oneOf, entry.aliasOf, entry.window.tokens]),
  ).toEqual([
    ['llama-swap:either-size', ['qwen4-35b', 'qwen4-35b-1m'], undefined, 524_288],
    ['llama-swap:chat', undefined, 'qwen4-35b', 524_288],
  ])
  expect(models.chat[0]).toMatchObject({
    name: 'Either size',
    description: 'Whichever of the two is loaded.',
    images: true,
    reasoning: true,
    reasoningLevels: ['off', 'low', 'high', 'xhigh'],
  })
  expect(models.chat[0]).not.toHaveProperty('reasoningDefault')
  expect(swap.received.every((request) => request.path === '/v1/models')).toBe(true)
  const saved = await get<ProviderCatalogResponse>('/providers/llama-swap/catalog')
  expect(saved.models.find((model) => model.id === 'either-size')).toEqual({
    ...either,
    selected: true,
    suggested: false,
  })

  // The server no longer has it: it stays chosen, and is said not to be listed.
  swap.selectors = []
  const gone = await get<ProviderCatalogResponse>('/providers/llama-swap/catalog')
  expect(gone.models.find((model) => model.id === 'either-size')).toMatchObject({
    selected: true,
    notListed: true,
  })
})

test('on this computer, a llama-swap that describes none of its models is llama-swap all the same', async () => {
  swap.selectors = [selector('either', ['one', 'two'])]
  const bare: { data: unknown[] } = swap.listed
  bare.data = ['one', 'two'].map((id) => ({
    id,
    object: 'model',
    owned_by: 'llama-swap',
    meta: { llamaswap: { type: 'model' } },
  }))
  vi.stubEnv('LMSTUDIO_URL', 'http://127.0.0.1:1/v1')
  vi.stubEnv('OLLAMA_URL', 'http://127.0.0.1:1/v1')
  vi.stubEnv('LLAMACPP_URL', swap.url)
  vi.stubEnv('LLAMA_SWAP_URL', swap.url)
  const { servers } = await get<LocalProvidersResponse>('/providers/local')
  expect(servers.slice(2).map((server) => [server.id, server.found, server.models])).toEqual([
    ['llamacpp', false, expect.any(Array)],
    ['llama-swap', true, ['one', 'two', 'either']],
  ])
})

test('connected, its models are offered under the setting for what they make', async () => {
  expect((await connect()).connected).toBe(true)
  const models = await get<ModelsResponse>('/models')
  const offered = (routes: { id: string }[]) =>
    routes.filter((route) => route.id.startsWith('llama-swap:')).map((route) => route.id)
  // Each model by its own name, then the other names the server gives it.
  expect(offered(models.images.routes)).toEqual([
    'llama-swap:qwen-image-2.1-turbo',
    'llama-swap:image',
  ])
  expect(offered(models.video.routes)).toEqual(['llama-swap:minimax-h3', 'llama-swap:video'])
  expect(offered(models.audio.routes)).toEqual(['llama-swap:yue2-3b', 'llama-swap:music'])
  expect(offered(models.speech.routes)).toEqual([
    'llama-swap:qwen3-tts-customvoice',
    'llama-swap:speech',
    'llama-swap:tts-1',
  ])
  expect(offered(models.transcription.routes)).toEqual([
    'llama-swap:qwen3-asr',
    'llama-swap:transcribe',
    'llama-swap:whisper-1',
  ])
  expect(models.images.routes.slice(-2)).toEqual([
    {
      id: 'llama-swap:qwen-image-2.1-turbo',
      model: 'qwen-image-2.1-turbo',
      provider: 'llama-swap',
      providerName: 'llama-swap',
      billing: 'Runs on your llama-swap server',
      ready: true,
    },
    {
      id: 'llama-swap:image',
      model: 'image',
      provider: 'llama-swap',
      providerName: 'llama-swap',
      billing:
        'Now qwen-image-2.1-turbo · follows whichever model your llama-swap server gives this name',
      ready: true,
    },
  ])
  // Saved as `chat`, the chat model is the one the server gives that name, listed and offered
  // once, with its window before it is loaded.
  expect(models.chat.map((entry) => [entry.value, entry.aliasOf, entry.window.tokens])).toEqual([
    ['llama-swap:chat', 'qwen4-35b', 524_288],
  ])
  expect(models.chat[0]).toMatchObject({
    images: true,
    reasoning: true,
    reasoningLevels: ['off', 'low', 'high', 'xhigh'],
    reasoningDefault: 'high',
  })
  const catalog = await get<ProviderCatalogResponse>('/providers/llama-swap/catalog')
  expect(catalog.models.filter((model) => model.selected)).toEqual([
    {
      id: 'chat',
      aliasOf: 'qwen4-35b',
      contextWindow: 524_288,
      images: true,
      reasoning: true,
      reasoningLevels: ['off', 'low', 'high', 'xhigh'],
      reasoningDefault: 'high',
      selected: true,
      suggested: false,
    },
  ])
  expect(catalog.models.filter((model) => model.notListed)).toEqual([])

  // Chosen by an alias, it is offered under the name chosen.
  expect((await setField('BAZILION_SPEECH_MODEL', 'llama-swap:tts-1')).status).toBe(200)
  const aliased = await get<ModelsResponse>('/models')
  expect(aliased.speech.selected).toBe('llama-swap:tts-1')
  expect(offered(aliased.speech.routes)).toContain('llama-swap:tts-1')
  // A model it lists for something else is said to be that.
  expect((await setField('BAZILION_VIDEO_MODEL', 'llama-swap:chat')).status).toBe(200)
  const other = (await get<ModelsResponse>('/models')).video.routes.at(-1)
  expect(other).toMatchObject({
    id: 'llama-swap:chat',
    billing: 'llama-swap lists it, but not for this',
  })

  // Chosen, and then no longer listed (or the server is away): it stays chosen, and says so.
  expect((await setField('BAZILION_IMAGE_MODEL', 'llama-swap:sketch')).status).toBe(200)
  const unlisted = await get<ModelsResponse>('/models')
  expect(unlisted.images.selected).toBe('llama-swap:sketch')
  expect(unlisted.images.routes.at(-1)).toMatchObject({
    id: 'llama-swap:sketch',
    billing: 'llama-swap does not list it now',
    ready: true,
  })
  await swap.stop()
  const away = await get<ModelsResponse>('/models')
  expect(offered(away.images.routes)).toEqual(['llama-swap:sketch'])
  expect(away.images.routes.at(-1)?.billing).toMatch(/^llama-swap does not answer: /)
  swap = await startSwap()
})

test('what only a server of one’s own does is offered from its listing, and goes with it (BAZ-167)', async () => {
  const kinds = Object.keys(NEW_KINDS) as (keyof typeof NEW_KINDS)[]
  // No hosted account gives any of them: before a server is connected there is nothing to list.
  const before = await get<ModelsResponse>('/models')
  for (const kind of kinds)
    expect(before[kind]).toEqual({ selected: 'off', fallback: 'off', routes: [], chosenBy: [] })
  await connect()
  const models = await get<ModelsResponse>('/models')
  // Each model by its own name, then the other names the server gives it.
  expect(
    Object.fromEntries(kinds.map((kind) => [kind, models[kind].routes.map(({ id }) => id)])),
  ).toEqual({
    'voice-design': ['llama-swap:qwen3-tts-voicedesign', 'llama-swap:speech-design'],
    'voice-cloning': ['llama-swap:qwen3-tts-base', 'llama-swap:speech-clone'],
    svg: ['llama-swap:unlimited-svg', 'llama-swap:svg'],
    decisions: ['llama-swap:pplx-decider-flash-v1.3', 'llama-swap:decide'],
    moderation: ['llama-swap:qwen3guard-gen-4b', 'llama-swap:guard'],
  })
  // Speech keeps the models with a voice to name, and the chat models are the ones that chat.
  expect(models.speech.routes.map(({ model }) => model)).not.toContain('qwen3-tts-base')
  for (const [kind, setting] of Object.entries(NEW_KINDS)) {
    const [model, alias] = models[kind as keyof typeof NEW_KINDS].routes
    expect((await setField(setting, alias?.id ?? '')).status).toBe(200)
    const fallback = setting.replace('_MODEL', '_FALLBACK_MODEL')
    expect((await setField(fallback, model?.id ?? '')).status).toBe(200)
  }
  const chosen = await get<ModelsResponse>('/models')
  expect(chosen.svg).toMatchObject({
    selected: 'llama-swap:svg',
    fallback: 'llama-swap:unlimited-svg',
  })
  // Another provider's model is refused, with what the setting takes.
  const refused = await setField('BAZILION_SVG_MODEL', 'openai:gpt-image-2')
  expect(refused.status).toBe(400)
  expect(((await refused.json()) as { error: string }).error).toMatch(
    /off, or llama-swap:<model> for a model it lists$/,
  )
  // A speech model that only has named voices is said not to be one that clones.
  expect((await setField('BAZILION_VOICE_CLONING_MODEL', 'llama-swap:speech')).status).toBe(200)
  expect((await get<ModelsResponse>('/models'))['voice-cloning'].routes.at(-1)).toMatchObject({
    id: 'llama-swap:speech',
    billing: 'llama-swap lists it, but not for this',
  })
  // `bazilion config list` has them, each with its fallback.
  const { functions } = await get<ToolsResponse>('/tools')
  expect(
    functions
      .filter((card) => card.fields.some((entry) => entry.envVar === NEW_KINDS.decisions))
      .map((card) => [card.displayName, card.fields.map((entry) => [entry.envVar, entry.value])]),
  ).toEqual([
    [
      'Decisions',
      [
        ['BAZILION_DECISIONS_MODEL', 'llama-swap:decide'],
        ['BAZILION_DECISIONS_FALLBACK_MODEL', 'llama-swap:pplx-decider-flash-v1.3'],
      ],
    ],
  ])
  // The server gone, nothing is chosen from it any more.
  expect((await configRouter.request('/providers/llama-swap', { method: 'DELETE' })).status).toBe(
    200,
  )
  const config = openConfig(env.db).getAll()
  for (const setting of Object.values(NEW_KINDS)) {
    expect(config[setting] ?? '').toBe('')
    expect(config[setting.replace('_MODEL', '_FALLBACK_MODEL')] ?? '').toBe('')
  }
})

test('the media settings take a model llama-swap lists, and lose it when llama-swap goes', async () => {
  await connect()
  for (const [name, value] of [
    ['BAZILION_IMAGE_MODEL', 'llama-swap:image'],
    ['BAZILION_VIDEO_MODEL', 'llama-swap:minimax-h3'],
    ['BAZILION_AUDIO_MODEL', 'llama-swap:music'],
    ['BAZILION_SPEECH_MODEL', 'llama-swap:qwen3-tts-customvoice'],
    ['BAZILION_TRANSCRIPTION_MODEL', 'llama-swap:transcribe'],
  ] as const)
    expect((await setField(name, value)).status).toBe(200)
  const refused = await setField('BAZILION_VIDEO_MODEL', 'llamacpp:minimax-h3')
  expect(refused.status).toBe(400)
  expect(((await refused.json()) as { error: string }).error).toMatch(
    /, or llama-swap:<model> for a model it lists$/,
  )
  expect((await setField('BAZILION_VIDEO_MODEL', 'llama-swap:')).status).toBe(400)
  // Memory search can use its embedding model and its reranker, by a name it gives them too,
  // and as the ones behind another's.
  expect((await setField('BAZILION_MEMORY_EMBEDDINGS', 'llama-swap:embed')).status).toBe(200)
  expect((await setField('BAZILION_MEMORY_RERANKER', 'llama-swap:rerank')).status).toBe(200)
  for (const name of ['BAZILION_MEMORY_EMBEDDINGS_FALLBACK', 'BAZILION_MEMORY_RERANKER_FALLBACK'])
    expect((await setField(name, 'llama-swap:another')).status).toBe(200)

  const removed = await configRouter.request('/providers/llama-swap', { method: 'DELETE' })
  expect(removed.status).toBe(200)
  const config = openConfig(env.db).getAll()
  for (const name of SETTINGS.slice(5)) expect(config[name] ?? '').toBe('')
})

test("another server's model that memory search was given stays when llama-swap goes", async () => {
  await connect()
  expect((await setField('BAZILION_MEMORY_EMBEDDINGS', 'ollama:nomic-embed-text')).status).toBe(200)
  expect((await setField('BAZILION_MEMORY_RERANKER', 'llama-swap:rerank')).status).toBe(200)
  expect((await configRouter.request('/providers/llama-swap', { method: 'DELETE' })).status).toBe(
    200,
  )
  const config = openConfig(env.db).getAll()
  expect(config.BAZILION_MEMORY_EMBEDDINGS).toBe('ollama:nomic-embed-text')
  expect(config.BAZILION_MEMORY_RERANKER ?? '').toBe('')
})

test('memory search runs on its embedding model and its reranker, each asked as it answers', async () => {
  await connect()
  expect((await setField('BAZILION_MEMORY_SEARCH', 'reranked')).status).toBe(200)
  // Nothing is named yet: Setup offers what its listing says embeds and reranks.
  expect(await memorySearchStatus(env.db, env.paths)).toMatchObject({
    chosen: 'reranked',
    inUse: 'keywords',
    // Each model, then the other name the stack gives it.
    offered: {
      embeddings: ['llama-swap:embeddinggemma-2', 'llama-swap:embed'],
      rerankers: ['llama-swap:qwen3-reranker-0.6b', 'llama-swap:rerank'],
    },
  })
  // Named as the stack names them, whichever model that is.
  expect((await setField('BAZILION_MEMORY_EMBEDDINGS', 'llama-swap:embed')).status).toBe(200)
  expect((await setField('BAZILION_MEMORY_RERANKER', 'llama-swap:rerank')).status).toBe(200)
  const [team] = teamRepo.list(env.db, env.paths)
  if (!team) throw new Error('the test home has no Team')
  const memory = teamMemory(env.db, env.paths, team)
  await memory.write('trip.md', '# Trip\n\nWe take the night train to the coast.')
  await memory.write('car.md', '# Car\n\nThe car needs new tyres before winter.')
  await vi.waitFor(async () =>
    expect(await memorySearchStatus(env.db, env.paths)).toMatchObject({
      inUse: 'reranked',
      embeddings: 'llama-swap:embed',
      reranker: 'llama-swap:rerank',
      missing: [],
      notes: 2,
      waiting: 0,
    }),
  )
  expect((await memory.search('the night train')).map((hit) => hit.key)).toEqual([
    'trip.md',
    'car.md',
  ])

  const sent = (path: string) =>
    swap.received.filter((request) => request.path === path).map((request) => request.json)
  // The server adds the model's own words for a note and for a question: it is told which.
  const embedded = sent('/v1/embeddings')
  expect(embedded.filter((body) => body?.prompt_name === 'document')).toEqual([
    expect.objectContaining({ model: 'embed', encoding_format: 'float' }),
  ])
  expect(embedded.at(-1)).toEqual({
    model: 'embed',
    input: ['the night train'],
    encoding_format: 'float',
    prompt_name: 'query',
  })
  expect(sent('/v1/rerank')).toEqual([
    {
      model: 'rerank',
      query: 'the night train',
      documents: expect.arrayContaining(['# Trip\n\nWe take the night train to the coast.']),
    },
  ])
})

test('the Memory search settings offer its models in a menu, each fallback beside the model it stands behind', async () => {
  await connect()
  const { tools } = await get<ToolsResponse>('/tools')
  const fields = tools.find((tool) => tool.id === 'memory-search')?.fields ?? []
  const field = (name: string) => fields.find((each) => each.envVar === name)
  const embedding = [
    { value: 'llama-swap:embeddinggemma-2', label: 'embeddinggemma-2', hint: 'llama-swap' },
    { value: 'llama-swap:embed', label: 'embed', hint: 'llama-swap · now embeddinggemma-2' },
  ]
  const reranking = [
    { value: 'llama-swap:qwen3-reranker-0.6b', label: 'qwen3-reranker-0.6b', hint: 'llama-swap' },
    { value: 'llama-swap:rerank', label: 'rerank', hint: 'llama-swap · now qwen3-reranker-0.6b' },
  ]
  expect(field('BAZILION_MEMORY_EMBEDDINGS')?.input).toMatchObject({
    type: 'model',
    options: embedding,
    none: 'notes are found by their words',
  })
  expect(field('BAZILION_MEMORY_EMBEDDINGS_FALLBACK')).toMatchObject({
    behind: 'BAZILION_MEMORY_EMBEDDINGS',
    input: { type: 'model', options: embedding },
  })
  expect(field('BAZILION_MEMORY_RERANKER')?.input).toMatchObject({
    type: 'model',
    options: reranking,
  })
  expect(field('BAZILION_MEMORY_RERANKER_FALLBACK')).toMatchObject({
    behind: 'BAZILION_MEMORY_RERANKER',
    input: { type: 'model', options: reranking },
  })
  // Who has such models is said for a home whose accounts have none.
  const input = field('BAZILION_MEMORY_RERANKER')?.input
  expect(input?.type === 'model' && input.providers).toEqual(['llama.cpp', 'llama-swap'])

  // A model of a provider that has no such models is refused, also as a fallback.
  const refused = await setField('BAZILION_MEMORY_RERANKER_FALLBACK', 'openai:gpt-5-mini')
  expect(refused.status).toBe(400)
  expect(((await refused.json()) as { error: string }).error).toMatch(
    /^BAZILION_MEMORY_RERANKER_FALLBACK must be a reranker as provider:model/,
  )
})

test('a fallback embedding model and a fallback reranker on another server answer when its own are away', async () => {
  const other = await startSwap()
  try {
    await connect()
    vi.stubEnv('LLAMACPP_URL', other.url)
    for (const [name, value] of [
      ['BAZILION_MEMORY_SEARCH', 'reranked'],
      ['BAZILION_MEMORY_EMBEDDINGS', 'llama-swap:embed'],
      ['BAZILION_MEMORY_EMBEDDINGS_FALLBACK', 'llamacpp:embeddinggemma-2'],
      ['BAZILION_MEMORY_RERANKER', 'llama-swap:rerank'],
      ['BAZILION_MEMORY_RERANKER_FALLBACK', 'llamacpp:qwen3-reranker-0.6b'],
    ] as const)
      expect((await setField(name, value)).status).toBe(200)
    const [team] = teamRepo.list(env.db, env.paths)
    if (!team) throw new Error('the test home has no Team')
    const memory = teamMemory(env.db, env.paths, team)
    await memory.write('trip.md', '# Trip\n\nWe take the night train to the coast.')
    await memory.write('car.md', '# Car\n\nThe car needs new tyres before winter.')
    // Both embed every note: the fallback's vectors are there before it is needed.
    await vi.waitFor(async () =>
      expect(await memorySearchStatus(env.db, env.paths)).toMatchObject({
        inUse: 'reranked',
        embeddings: 'llama-swap:embed',
        reranker: 'llama-swap:rerank',
        fallbacks: {
          embeddings: 'llamacpp:embeddinggemma-2',
          reranker: 'llamacpp:qwen3-reranker-0.6b',
        },
        unusable: [],
        waiting: 0,
        fallbackWaiting: 0,
      }),
    )
    const asked = (server: typeof swap, path: string) =>
      server.received.filter((request) => request.path === path).length
    // While its own models answer, a search asks the other server nothing.
    const before = {
      embeddings: asked(other, '/v1/embeddings'),
      rerank: asked(other, '/v1/rerank'),
    }
    expect((await memory.search('the night train')).map((hit) => hit.key)[0]).toBe('trip.md')
    expect(asked(other, '/v1/embeddings')).toBe(before.embeddings)
    expect(before.rerank).toBe(0)

    // Its own two are gone: the other server's embed the next question and put the notes in
    // order. (A question asked again is not embedded again.)
    swap.listed.data = swap.listed.data.filter(
      (model) => model.id !== 'embeddinggemma-2' && model.id !== 'qwen3-reranker-0.6b',
    )
    expect((await memory.search('a night train to the coast')).map((hit) => hit.key)).toEqual([
      'trip.md',
      'car.md',
    ])
    expect(asked(other, '/v1/embeddings')).toBe(before.embeddings + 1)
    expect(asked(other, '/v1/rerank')).toBe(1)
  } finally {
    await other.stop()
  }
})

test('a fallback that cannot be used is said, and the search goes on without it', async () => {
  await connect()
  for (const [name, value] of [
    ['BAZILION_MEMORY_EMBEDDINGS', 'llama-swap:embed'],
    // OpenAI has embedding models, and no key here.
    ['BAZILION_MEMORY_EMBEDDINGS_FALLBACK', 'openai:text-embedding-3-small'],
  ] as const)
    expect((await setField(name, value)).status).toBe(200)
  vi.stubEnv('OPENAI_API_KEY', undefined)
  const status = await memorySearchStatus(env.db, env.paths)
  expect(status).toMatchObject({
    inUse: 'meaning',
    embeddings: 'llama-swap:embed',
    fallbacks: {},
    missing: [],
    unusable: [
      {
        kind: 'embeddings',
        named: 'openai:text-embedding-3-small',
        why: 'OpenAI is not connected: it has no key',
        fallback: true,
      },
    ],
  })
  expect(status.fallbackWaiting).toBeUndefined()
  const { tools } = await get<ToolsResponse>('/tools')
  expect(tools.find((tool) => tool.id === 'memory-search')?.note).toBe(
    'A fallback cannot be used: OpenAI is not connected: it has no key.',
  )
})
