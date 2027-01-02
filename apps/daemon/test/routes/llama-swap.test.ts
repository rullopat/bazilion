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

test('its chat models are the ones that chat, each with its other names, every one ticked and `chat` first; the others say where they go', async () => {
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
  // `chat` leads, the name a connection asks for a reply and saves first (BAZ-168).
  expect(catalog.models).toEqual([
    { id: 'chat', aliasOf: 'qwen4-35b', ...half, suggested: true },
    { id: 'qwen4-35b', ...half, suggested: true },
    { id: 'qwen4', aliasOf: 'qwen4-35b', ...half, suggested: true },
    { id: 'qwen4-35b-1m', ...whole, suggested: true },
    { id: 'chat-1m', aliasOf: 'qwen4-35b-1m', ...whole, suggested: true },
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
  // After the models, ticked as they are, and never the one a new connection starts with.
  expect(catalog.models.map((model) => [model.id, model.suggested])).toEqual([
    ['chat', true],
    ['qwen4-35b', true],
    ['qwen4', true],
    ['qwen4-35b-1m', true],
    ['chat-1m', true],
    ['either-size', true],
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
  expect(catalog.models.at(-1)).toEqual({ ...either, selected: false, suggested: true })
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

// ─── BAZ-168: connecting takes everything the server has ──────────────────

const catalogAt = async (fields: Record<string, string> = { LLAMA_SWAP_URL: swap.url }) =>
  (await (
    await configRouter.request('/providers/llama-swap/catalog', json('POST', { fields }))
  ).json()) as ProviderCatalogResponse

/** What the stand-in's stack gives each line that has nothing, as the catalog says it. */
const EVERYTHING = {
  BAZILION_IMAGE_MODEL: 'llama-swap:image',
  BAZILION_SVG_MODEL: 'llama-swap:svg',
  BAZILION_VIDEO_MODEL: 'llama-swap:video',
  BAZILION_AUDIO_MODEL: 'llama-swap:music',
  BAZILION_TRANSCRIPTION_MODEL: 'llama-swap:transcribe',
  BAZILION_SPEECH_MODEL: 'llama-swap:speech',
  BAZILION_VOICE_DESIGN_MODEL: 'llama-swap:speech-design',
  BAZILION_VOICE_CLONING_MODEL: 'llama-swap:speech-clone',
  BAZILION_DECISIONS_MODEL: 'llama-swap:decide',
  BAZILION_MODERATION_MODEL: 'llama-swap:guard',
  BAZILION_MEMORY_EMBEDDINGS: 'llama-swap:embed',
  BAZILION_MEMORY_RERANKER: 'llama-swap:rerank',
  BAZILION_MEMORY_SEARCH: 'reranked',
}

test('a server not connected yet says what it would fill: every line that has nothing, by the name its stack gives the model', async () => {
  const { fills } = await catalogAt()
  expect(fills?.map((fill) => fill.place)).toEqual([
    'images',
    'svg',
    'video',
    'audio',
    'transcription',
    'speech',
    'voice-design',
    'voice-cloning',
    'decisions',
    'moderation',
    'memory-search',
  ])
  expect(Object.assign({}, ...(fills ?? []).map((fill) => fill.values))).toEqual(EVERYTHING)
  // Each model by the name the setting gets and the model that name stands for now.
  expect(fills?.[0]).toEqual({
    place: 'images',
    values: { BAZILION_IMAGE_MODEL: 'llama-swap:image' },
    models: [{ setting: 'BAZILION_IMAGE_MODEL', name: 'image', now: 'qwen-image-2.1-turbo' }],
  })
  expect(fills?.at(-1)).toEqual({
    place: 'memory-search',
    values: {
      BAZILION_MEMORY_EMBEDDINGS: 'llama-swap:embed',
      BAZILION_MEMORY_RERANKER: 'llama-swap:rerank',
      BAZILION_MEMORY_SEARCH: 'reranked',
    },
    models: [
      { setting: 'BAZILION_MEMORY_EMBEDDINGS', name: 'embed', now: 'embeddinggemma-2' },
      { setting: 'BAZILION_MEMORY_RERANKER', name: 'rerank', now: 'qwen3-reranker-0.6b' },
    ],
  })
  // Looking stores nothing.
  expect(openConfig(env.db).getAll()).toEqual({})
})

test('a stack that names no model for a line gives the first it lists for it, and a name counts only on a model of that kind', async () => {
  const entries = swap.listed.data as {
    id: string
    meta: { llamaswap: { aliases: string[] } }
  }[]
  const entry = (id: string) => entries.find((each) => each.id === id)
  const image = entry('qwen-image-2.1-turbo')
  // The stack's name for its image model is on a chat model: it says nothing of images.
  if (image) image.meta.llamaswap.aliases = []
  entry('qwen4-35b-1m')?.meta.llamaswap.aliases.push('image')
  // A second model that transcribes, listed first, without the stack's name.
  const asr = entries.findIndex((each) => each.id === 'qwen3-asr')
  entries.splice(asr, 0, {
    ...structuredClone(entries[asr] as (typeof entries)[number]),
    id: 'another-asr',
    meta: { llamaswap: { ...structuredClone(entries[asr]?.meta.llamaswap), aliases: [] } },
  } as (typeof entries)[number])
  const { fills } = await catalogAt()
  const of = (place: string) => fills?.find((fill) => fill.place === place)
  expect(of('images')).toEqual({
    place: 'images',
    values: { BAZILION_IMAGE_MODEL: 'llama-swap:qwen-image-2.1-turbo' },
    models: [{ setting: 'BAZILION_IMAGE_MODEL', name: 'qwen-image-2.1-turbo' }],
  })
  // Of two that transcribe, the one the stack names `transcribe`, wherever it is listed.
  expect(of('transcription')?.values).toEqual({
    BAZILION_TRANSCRIPTION_MODEL: 'llama-swap:transcribe',
  })
})

test('a server that asks for a key says so in place of its list, and lists everything to a key typed beside its address: looking stores neither', async () => {
  swap.key = 'the-key-it-asks-for'
  const keyOf = (providers: ProviderConfigResponse['providers']) =>
    providers
      .find((provider) => provider.id === 'llama-swap')
      ?.fields.find((field) => field.envVar === 'LLAMA_SWAP_API_KEY')
  // Without its key the server answers and refuses: said as that, and not as a server that is
  // away, which is told to be started.
  const refused = await catalogAt()
  expect(refused).toEqual({ models: [], listError: '401 Unauthorized', listRefused: true })
  expect(await catalogAt({ LLAMA_SWAP_URL: swap.url, LLAMA_SWAP_API_KEY: 'another' })).toEqual({
    models: [],
    listError: '401 Unauthorized',
    listRefused: true,
  })
  // A server that is away refuses nothing.
  const away = await catalogAt({ LLAMA_SWAP_URL: 'http://127.0.0.1:9/v1' })
  expect(away.listError).toBeTruthy()
  expect(away.listRefused).toBeUndefined()

  // With the key, typed and not saved, it lists as any other: every chat name, every line.
  const fields = { LLAMA_SWAP_URL: swap.url, LLAMA_SWAP_API_KEY: 'the-key-it-asks-for' }
  const listed = await catalogAt(fields)
  expect(listed.listError).toBeUndefined()
  expect(listed.listRefused).toBeUndefined()
  const models = listed.models.filter((model) => model.suggested).map((model) => model.id)
  expect(models).toEqual(['chat', 'qwen4-35b', 'qwen4', 'qwen4-35b-1m', 'chat-1m'])
  expect(Object.assign({}, ...(listed.fills ?? []).map((fill) => fill.values))).toEqual(EVERYTHING)
  expect(swap.received.at(-1)?.headers.get('authorization')).toBe('Bearer the-key-it-asks-for')
  // Looking stored nothing: no address, and no key.
  expect(openConfig(env.db).getAll()).toEqual({})
  expect(keyOf((await get<ProviderConfigResponse>('/providers')).providers)?.set).toBe(false)

  // The connection made from that list is tested with the key and stores it with the rest.
  const settings = Object.assign({}, ...(listed.fills ?? []).map((fill) => fill.values))
  const known = swap.received.length
  const connected = (await (
    await configRouter.request(
      '/providers/llama-swap/connect',
      json('POST', { fields, models, settings }),
    )
  ).json()) as ConnectProviderResponse
  expect(connected).toMatchObject({ connected: true, check: { ok: true, model: 'chat' } })
  const chat = swap.received.filter((request) => request.path === '/v1/chat/completions')
  expect(chat.map((request) => request.headers.get('authorization'))).toEqual([
    'Bearer the-key-it-asks-for',
  ])
  expect(openConfig(env.db).getAll()).toMatchObject({ LLAMA_SWAP_URL: swap.url, ...EVERYTHING })
  expect(keyOf((await get<ProviderConfigResponse>('/providers')).providers)?.set).toBe(true)
  // Its page reads the list with the saved key from then on.
  const saved = await get<ProviderCatalogResponse>('/providers/llama-swap/catalog')
  expect(saved.listError).toBeUndefined()
  expect(saved.fills).toEqual([])
  // No request it was sent went without the key, once the key was known.
  const since = swap.received.slice(known)
  expect(since.length).toBeGreaterThan(1)
  expect(since.map((request) => request.headers.get('authorization'))).toEqual(
    since.map(() => 'Bearer the-key-it-asks-for'),
  )
})

test('a line that has something keeps it: another model, none by the owner’s choice, or what the environment names', async () => {
  const config = openConfig(env.db)
  // None, chosen on the line's own page.
  config.set('BAZILION_IMAGE_MODEL', 'off')
  config.set('BAZILION_VIDEO_MODEL', 'llama-swap:minimax-h3')
  vi.stubEnv('BAZILION_SPEECH_MODEL', 'llama-swap:tts-1')
  // Notes found by their words because the owner said so: no model is asked.
  config.set('BAZILION_MEMORY_SEARCH', 'keywords')
  const places = async () => (await catalogAt()).fills?.map((fill) => fill.place)
  expect(await places()).toEqual([
    'svg',
    'audio',
    'transcription',
    'voice-design',
    'voice-cloning',
    'decisions',
    'moderation',
  ])
  const memory = async () =>
    (await catalogAt()).fills?.find((fill) => fill.place === 'memory-search')?.values
  // By meaning, chosen: an embedding model, and no reranker nobody asked for.
  config.set('BAZILION_MEMORY_SEARCH', 'meaning')
  expect(await memory()).toEqual({ BAZILION_MEMORY_EMBEDDINGS: 'llama-swap:embed' })
  // Reranked, chosen: both models, and the choice stays as it is.
  config.set('BAZILION_MEMORY_SEARCH', 'reranked')
  expect(await memory()).toEqual({
    BAZILION_MEMORY_EMBEDDINGS: 'llama-swap:embed',
    BAZILION_MEMORY_RERANKER: 'llama-swap:rerank',
  })
  // An embedding model is there and the search was never chosen: the reranker, and its search.
  config.remove('BAZILION_MEMORY_SEARCH')
  config.set('BAZILION_MEMORY_EMBEDDINGS', 'llamacpp:bge-m3')
  expect(await memory()).toEqual({
    BAZILION_MEMORY_RERANKER: 'llama-swap:rerank',
    BAZILION_MEMORY_SEARCH: 'reranked',
  })
  // Both are there: nothing to give.
  config.set('BAZILION_MEMORY_RERANKER', 'llamacpp:bge-reranker-v2-m3')
  expect(await memory()).toBeUndefined()
})

test('an empty variable in the daemon’s environment frees no line: what is saved under it is a choice, and is kept', async () => {
  const config = openConfig(env.db)
  config.set('BAZILION_IMAGE_MODEL', 'off')
  config.set('BAZILION_VIDEO_MODEL', 'llamacpp:wan-2')
  config.set('BAZILION_MEMORY_SEARCH', 'keywords')
  config.set('BAZILION_MEMORY_EMBEDDINGS', 'llamacpp:bge-m3')
  // `NAME=` in a unit file or a shell: no value, and what reads the stores goes on reading them.
  for (const name of [
    'BAZILION_IMAGE_MODEL',
    'BAZILION_VIDEO_MODEL',
    'BAZILION_MEMORY_SEARCH',
    'BAZILION_MEMORY_EMBEDDINGS',
  ]) {
    vi.stubEnv(name, '')
  }
  const saved = config.getAll()
  const { fills } = await catalogAt()
  const places = fills?.map((fill) => fill.place)
  expect(places).toContain('svg')
  expect(places).not.toContain('images')
  expect(places).not.toContain('video')
  expect(places).not.toContain('memory-search')
  // Named all the same, as a page that read an older list would: nothing is stored.
  for (const settings of [
    { BAZILION_IMAGE_MODEL: 'llama-swap:image' },
    { BAZILION_VIDEO_MODEL: 'llama-swap:video' },
    {
      BAZILION_MEMORY_EMBEDDINGS: 'llama-swap:embed',
      BAZILION_MEMORY_RERANKER: 'llama-swap:rerank',
      BAZILION_MEMORY_SEARCH: 'reranked',
    },
  ]) {
    const response = await configRouter.request(
      '/providers/llama-swap/connect',
      json('POST', {
        fields: { LLAMA_SWAP_URL: swap.url },
        models: ['chat'],
        test: false,
        settings,
      }),
    )
    expect(response.status).toBe(409)
    expect(((await response.json()) as { error: string }).error).toBe(
      notOffered(...Object.keys(settings)),
    )
    expect(config.getAll()).toEqual(saved)
  }
  // An empty variable over nothing saved is a line without a value, as it is without the variable.
  vi.stubEnv('BAZILION_SVG_MODEL', '')
  expect((await catalogAt()).fills?.map((fill) => fill.place)).toContain('svg')
})

test('connecting stores what its request names with the connection, and then has nothing more to give', async () => {
  const catalog = await catalogAt()
  const models = catalog.models.filter((model) => model.suggested).map((model) => model.id)
  expect(models).toEqual(['chat', 'qwen4-35b', 'qwen4', 'qwen4-35b-1m', 'chat-1m'])
  const settings = Object.assign({}, ...(catalog.fills ?? []).map((fill) => fill.values))
  const connected = (await (
    await configRouter.request(
      '/providers/llama-swap/connect',
      json('POST', { fields: { LLAMA_SWAP_URL: swap.url }, models, settings }),
    )
  ).json()) as ConnectProviderResponse
  // One short message, to the name the list starts with.
  expect(connected).toMatchObject({ connected: true, check: { ok: true, model: 'chat' } })
  expect(connected.connected && connected.provider.models).toEqual(models)
  const chats = swap.received.filter((request) => request.path === '/v1/chat/completions')
  expect(chats.map((request) => request.json?.model)).toEqual(['chat'])

  expect(openConfig(env.db).getAll()).toMatchObject(EVERYTHING)
  const after = await get<ModelsResponse>('/models')
  expect(after.images.selected).toBe('llama-swap:image')
  expect(after.moderation.selected).toBe('llama-swap:guard')
  expect(after.chat.map((entry) => entry.value)).toEqual(
    models.map((model) => `llama-swap:${model}`),
  )
  // The notes are found as the search now says, with the two models it was given.
  const search = await memorySearchStatus(env.db, env.paths)
  expect(search).toMatchObject({
    chosen: 'reranked',
    embeddings: 'llama-swap:embed',
    reranker: 'llama-swap:rerank',
    missing: [],
  })
  const saved = await get<ProviderCatalogResponse>('/providers/llama-swap/catalog')
  expect(saved.fills).toEqual([])
  // What is in use is what is ticked: nothing more is suggested.
  expect(saved.models.every((model) => model.selected && !model.suggested)).toBe(true)
})

test('a connection stores no setting that is not a model of its own server, and then stores nothing at all', async () => {
  const refused = async (settings: unknown) => {
    const response = await configRouter.request(
      '/providers/llama-swap/connect',
      json('POST', {
        fields: { LLAMA_SWAP_URL: swap.url },
        models: ['chat'],
        settings,
        test: false,
      }),
    )
    const { error } = (await response.json()) as { error: string }
    return [response.status, error]
  }
  expect(await refused({ BAZILION_BASH_SANDBOX: 'off' })).toEqual([
    400,
    'BAZILION_BASH_SANDBOX is not a setting that connecting llama-swap stores',
  ])
  expect(await refused({ BAZILION_IMAGE_MODEL: 'openai:gpt-image-2' })).toEqual([
    400,
    'BAZILION_IMAGE_MODEL must name a model of llama-swap, as llama-swap:<model>',
  ])
  expect(await refused({ BAZILION_MEMORY_EMBEDDINGS: 'llamacpp:bge-m3' })).toEqual([
    400,
    'BAZILION_MEMORY_EMBEDDINGS must name a model of llama-swap, as llama-swap:<model>',
  ])
  // Nothing is cleared this way, and a good setting beside a bad one is not stored either.
  expect(await refused({ BAZILION_IMAGE_MODEL: '' })).toEqual([
    400,
    'BAZILION_IMAGE_MODEL must have a value',
  ])
  expect(
    await refused({ BAZILION_VIDEO_MODEL: 'llama-swap:video', BAZILION_MEMORY_SEARCH: 'best' }),
  ).toEqual([400, expect.stringContaining('BAZILION_MEMORY_SEARCH must be one of')])
  expect(await refused(['BAZILION_IMAGE_MODEL'])).toEqual([
    400,
    'settings must be an object of setting names and values',
  ])
  // A fallback is nothing a connection fills.
  expect(await refused({ BAZILION_IMAGE_FALLBACK_MODEL: 'llama-swap:image' })).toEqual([
    400,
    'BAZILION_IMAGE_FALLBACK_MODEL is not a setting that connecting llama-swap stores',
  ])
  expect(await refused({ BAZILION_MEMORY_EMBEDDINGS_FALLBACK: 'llama-swap:embed' })).toEqual([
    400,
    'BAZILION_MEMORY_EMBEDDINGS_FALLBACK is not a setting that connecting llama-swap stores',
  ])
  expect(openConfig(env.db).getAll()).toEqual({})
  const { providers } = await get<ProviderConfigResponse>('/providers')
  expect(providers.find((entry) => entry.id === 'llama-swap')).toMatchObject({
    enabled: false,
    models: [],
  })

  // A connection that fails its test stores none of them.
  swap.chatFails = 'the model could not be loaded'
  const connecting = () =>
    configRouter.request(
      '/providers/llama-swap/connect',
      json('POST', {
        fields: { LLAMA_SWAP_URL: swap.url },
        models: ['chat'],
        settings: { BAZILION_IMAGE_MODEL: 'llama-swap:image' },
      }),
    )
  const failed = (await (await connecting()).json()) as ConnectProviderResponse
  expect(failed.connected).toBe(false)
  expect(openConfig(env.db).getAll()).toEqual({})

  // A server that no longer answers has no list to hold them against: nothing is taken from it.
  await swap.stop()
  const away = await connecting()
  expect(away.status).toBe(409)
  expect(((await away.json()) as { error: string }).error).toMatch(
    /^llama-swap does not answer \(.+\), so nothing of what it lists can be taken\. Nothing was saved\.$/,
  )
  expect(openConfig(env.db).getAll()).toEqual({})
  swap = await startSwap()
})

/** The daemon's word for settings that are not what the server's list would give now. */
const notOffered = (...names: string[]) =>
  `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} not what llama-swap would fill now: a setting that has a value keeps it, and one without gets the model the server’s list names for it today. Nothing was saved.`

test('a connection stores only what the server’s list gives a line now, each line whole: another model, a line in part or a way of searching alone is refused', async () => {
  const refused = async (settings: unknown) => {
    const response = await configRouter.request(
      '/providers/llama-swap/connect',
      json('POST', { fields: { LLAMA_SWAP_URL: swap.url }, models: ['chat'], settings }),
    )
    const { error } = (await response.json()) as { error: string }
    return [response.status, error]
  }
  // A chat model where a video model goes.
  expect(await refused({ BAZILION_VIDEO_MODEL: 'llama-swap:chat' })).toEqual([
    409,
    notOffered('BAZILION_VIDEO_MODEL'),
  ])
  // A model of the right kind that is not the one the line would get.
  expect(await refused({ BAZILION_IMAGE_MODEL: 'llama-swap:qwen-image-2.1-turbo' })).toEqual([
    409,
    notOffered('BAZILION_IMAGE_MODEL'),
  ])
  // How notes are searched, without the models that way asks for.
  expect(await refused({ BAZILION_MEMORY_SEARCH: 'keywords' })).toEqual([
    409,
    notOffered('BAZILION_MEMORY_SEARCH'),
  ])
  expect(await refused({ BAZILION_MEMORY_SEARCH: 'reranked' })).toEqual([
    409,
    notOffered('BAZILION_MEMORY_SEARCH'),
  ])
  // Memory search in part: its line is taken whole or left.
  expect(
    await refused({
      BAZILION_IMAGE_MODEL: 'llama-swap:image',
      BAZILION_MEMORY_EMBEDDINGS: 'llama-swap:embed',
    }),
  ).toEqual([409, notOffered('BAZILION_MEMORY_EMBEDDINGS')])
  // Refused before a model is asked for a reply, and nothing is stored.
  expect(swap.received.some((request) => request.path === '/v1/chat/completions')).toBe(false)
  expect(openConfig(env.db).getAll()).toEqual({})
  const { providers } = await get<ProviderConfigResponse>('/providers')
  expect(providers.find((entry) => entry.id === 'llama-swap')).toMatchObject({
    enabled: false,
    models: [],
  })
})

test('a line that got a value after the list was read keeps it: the connection that still names it stores nothing, and the list read again gives the rest', async () => {
  const catalog = await catalogAt()
  const models = catalog.models.filter((model) => model.suggested).map((model) => model.id)
  const settings = Object.assign({}, ...(catalog.fills ?? []).map((fill) => fill.values))
  expect(settings).toEqual(EVERYTHING)
  // Meanwhile, in another window: no pictures, another account's video model, notes found by
  // their words; and the daemon's environment names the model for music.
  const config = openConfig(env.db)
  config.set('BAZILION_IMAGE_MODEL', 'off')
  config.set('BAZILION_VIDEO_MODEL', 'google:veo-3.1-generate-preview')
  config.set('BAZILION_MEMORY_SEARCH', 'keywords')
  vi.stubEnv('BAZILION_AUDIO_MODEL', 'llama-swap:yue2-3b')
  const chosen = config.getAll()
  const connecting = (body: Record<string, string>) =>
    configRouter.request(
      '/providers/llama-swap/connect',
      json('POST', { fields: { LLAMA_SWAP_URL: swap.url }, models, settings: body }),
    )
  const stale = await connecting(settings)
  expect(stale.status).toBe(409)
  expect(((await stale.json()) as { error: string }).error).toBe(
    notOffered(
      'BAZILION_IMAGE_MODEL',
      'BAZILION_VIDEO_MODEL',
      'BAZILION_AUDIO_MODEL',
      'BAZILION_MEMORY_EMBEDDINGS',
      'BAZILION_MEMORY_RERANKER',
      'BAZILION_MEMORY_SEARCH',
    ),
  )
  expect(config.getAll()).toEqual(chosen)
  expect(swap.received.some((request) => request.path === '/v1/chat/completions')).toBe(false)
  const { providers } = await get<ProviderConfigResponse>('/providers')
  expect(providers.find((entry) => entry.id === 'llama-swap')).toMatchObject({
    enabled: false,
    models: [],
  })

  // Read again, the list gives the lines that still have nothing.
  const again = await catalogAt()
  expect(again.fills?.map((fill) => fill.place)).toEqual([
    'svg',
    'transcription',
    'speech',
    'voice-design',
    'voice-cloning',
    'decisions',
    'moderation',
  ])
  const rest = Object.assign({}, ...(again.fills ?? []).map((fill) => fill.values))
  const saved = await connecting(rest)
  expect(saved.status).toBe(200)
  expect(((await saved.json()) as ConnectProviderResponse).connected).toBe(true)
  // What was chosen is as it was, and nothing is written under what the environment names.
  expect(config.getAll()).toEqual({
    ...chosen,
    ...rest,
    LLAMA_SWAP_URL: swap.url,
    // The reply the connection asked for, as Setup shows it.
    PROVIDER_CHECKS: expect.any(String),
  })
  expect(config.get('BAZILION_AUDIO_MODEL')).toBeUndefined()
})

test('a choice made while the model is asked for its reply is kept too: the connection stores nothing', async () => {
  const catalog = await catalogAt()
  const settings = Object.assign({}, ...(catalog.fills ?? []).map((fill) => fill.values))
  const config = openConfig(env.db)
  // While the short message is answered, Images gets None in another window.
  swap.beforeChat = () => config.set('BAZILION_IMAGE_MODEL', 'off')
  const response = await configRouter.request(
    '/providers/llama-swap/connect',
    json('POST', { fields: { LLAMA_SWAP_URL: swap.url }, models: ['chat'], settings }),
  )
  expect(response.status).toBe(409)
  expect(((await response.json()) as { error: string }).error).toBe(
    notOffered('BAZILION_IMAGE_MODEL'),
  )
  // The model was asked, and answered: it is the store that held the request against the home.
  expect(swap.received.some((request) => request.path === '/v1/chat/completions')).toBe(true)
  expect(config.getAll()).toEqual({ BAZILION_IMAGE_MODEL: 'off' })
  const { providers } = await get<ProviderConfigResponse>('/providers')
  expect(providers.find((entry) => entry.id === 'llama-swap')).toMatchObject({
    enabled: false,
    models: [],
  })
})

test('a model the server stops listing while its reply is waited for is not stored: the list is read again after the test', async () => {
  const catalog = await catalogAt()
  const settings = Object.assign({}, ...(catalog.fills ?? []).map((fill) => fill.values))
  expect(settings.BAZILION_IMAGE_MODEL).toBe('llama-swap:image')
  // A model that has to be loaded takes a while to answer: meanwhile the stack loses its
  // image model.
  swap.beforeChat = () => {
    swap.listed.data = swap.listed.data.filter((entry) => entry.id !== 'qwen-image-2.1-turbo')
  }
  const response = await configRouter.request(
    '/providers/llama-swap/connect',
    json('POST', { fields: { LLAMA_SWAP_URL: swap.url }, models: ['chat'], settings }),
  )
  expect(response.status).toBe(409)
  expect(((await response.json()) as { error: string }).error).toBe(
    notOffered('BAZILION_IMAGE_MODEL'),
  )
  expect(swap.received.some((request) => request.path === '/v1/chat/completions')).toBe(true)
  expect(openConfig(env.db).getAll()).toEqual({})
  const { providers } = await get<ProviderConfigResponse>('/providers')
  expect(providers.find((entry) => entry.id === 'llama-swap')).toMatchObject({
    enabled: false,
    models: [],
  })
  // Read again, the list gives the rest, and that is stored.
  swap.beforeChat = null
  const again = await catalogAt()
  expect(again.fills?.map((fill) => fill.place)).not.toContain('images')
  const rest = Object.assign({}, ...(again.fills ?? []).map((fill) => fill.values))
  const connected = await configRouter.request(
    '/providers/llama-swap/connect',
    json('POST', { fields: { LLAMA_SWAP_URL: swap.url }, models: ['chat'], settings: rest }),
  )
  expect(connected.status).toBe(200)
  expect(openConfig(env.db).get('BAZILION_VIDEO_MODEL')).toBe('llama-swap:video')
  expect(openConfig(env.db).get('BAZILION_IMAGE_MODEL')).toBeUndefined()
})

test('a name with a blank at its end is not offered, for a line or for chat, and the connection goes through', async () => {
  const entries = swap.listed.data as { id: string; meta: { llamaswap: { aliases: string[] } } }[]
  const image = entries.find((each) => each.id === 'qwen-image-2.1-turbo')
  const large = entries.find((each) => each.id === 'qwen4-35b-1m')
  if (!image || !large) throw new Error('the stand-in lists no such models')
  // A setting and the list of chat models take a name without the blanks around it: these two
  // would be stored, and then asked for, under names the server does not have.
  image.id = 'sd-xl-turbo '
  image.meta.llamaswap.aliases = []
  large.id = 'qwen4-35b-1m '
  large.meta.llamaswap.aliases = ['chat-1m ']
  const catalog = await catalogAt()
  expect(catalog.fills?.map((fill) => fill.place)).not.toContain('images')
  expect(catalog.fills?.map((fill) => fill.place)).toContain('video')
  const ids = catalog.models.map((model) => model.id)
  expect(ids).toEqual(['chat', 'qwen4-35b', 'qwen4'])
  const settings = Object.assign({}, ...(catalog.fills ?? []).map((fill) => fill.values))
  const connected = await configRouter.request(
    '/providers/llama-swap/connect',
    json('POST', { fields: { LLAMA_SWAP_URL: swap.url }, models: ids, settings }),
  )
  expect(connected.status).toBe(200)
  expect(((await connected.json()) as ConnectProviderResponse).connected).toBe(true)
  expect(openConfig(env.db).get('BAZILION_IMAGE_MODEL')).toBeUndefined()
  // Connected, nothing of it is "not in use yet", so that nothing is refused at every attempt.
  const after = await catalogAt({})
  expect(after.models.filter((model) => !model.selected)).toEqual([])
  expect(after.fills).toEqual([])
})

test('a line whose only model has a name its setting does not take is not offered, and the connection goes through', async () => {
  const entries = swap.listed.data as { id: string; meta: { llamaswap: { aliases: string[] } } }[]
  const image = entries.find((each) => each.id === 'qwen-image-2.1-turbo')
  if (!image) throw new Error('the stand-in lists no image model')
  // A name with a blank in it, and no other name: a setting holds one word after its provider.
  image.id = 'sd xl turbo'
  image.meta.llamaswap.aliases = []
  const catalog = await catalogAt()
  expect(catalog.fills?.map((fill) => fill.place)).not.toContain('images')
  expect(catalog.fills?.map((fill) => fill.place)).toContain('video')
  const settings = Object.assign({}, ...(catalog.fills ?? []).map((fill) => fill.values))
  const connected = await configRouter.request(
    '/providers/llama-swap/connect',
    json('POST', { fields: { LLAMA_SWAP_URL: swap.url }, models: ['chat'], settings }),
  )
  expect(connected.status).toBe(200)
  expect(((await connected.json()) as ConnectProviderResponse).connected).toBe(true)
  expect(openConfig(env.db).get('BAZILION_IMAGE_MODEL')).toBeUndefined()
  expect(openConfig(env.db).get('BAZILION_VIDEO_MODEL')).toBe('llama-swap:video')
})

test('a llama-swap whose list says nothing of its models is not taken whole: one is suggested as on any server, and none is what is not in use yet', async () => {
  // As a llama-swap lists models whose configuration states nothing of them.
  const silent = (id: string) => ({ id, meta: { llamaswap: { type: 'model', aliases: [] } } })
  const names = ['llama3-8b', 'nomic-embed-text', 'bge-reranker', 'whisper-large']
  swap.listed.data = names.map(silent) as unknown as typeof swap.listed.data
  const facts = async () =>
    (await catalogAt()).models.map((model) => [model.id, model.suggested, model.assumed === true])
  expect(await facts()).toEqual([
    ['llama3-8b', true, true],
    ['nomic-embed-text', false, true],
    ['bge-reranker', false, true],
    ['whisper-large', false, true],
  ])
  expect((await catalogAt()).fills).toEqual([])
  // Beside a model the list does say is for chat, that one is what a connection starts with.
  ;(swap.listed.data as unknown[]).push({
    ...silent('qwen4-mini'),
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  })
  expect(await facts()).toEqual([
    ['qwen4-mini', true, false],
    ['llama3-8b', false, true],
    ['nomic-embed-text', false, true],
    ['bge-reranker', false, true],
    ['whisper-large', false, true],
  ])

  const put = (body: unknown) =>
    configRouter.request('/providers/llama-swap/models', json('PUT', body))
  expect(
    (
      await configRouter.request(
        '/providers/llama-swap/connect',
        json('POST', { fields: { LLAMA_SWAP_URL: swap.url }, models: ['qwen4-mini'] }),
      )
    ).status,
  ).toBe(200)
  // Taken with the rest it is not: the list does not say it is a chat model.
  const taken = await put({ add: ['nomic-embed-text'] })
  expect(taken.status).toBe(409)
  expect(((await taken.json()) as { error: string }).error).toBe(
    'nomic-embed-text is not a name llama-swap lists for chat now. Nothing was saved.',
  )
  // Chosen by its name, as on any server of one's own, it is the owner's word that it chats.
  expect((await put({ models: ['qwen4-mini', 'llama3-8b'] })).status).toBe(200)
  expect((await get<ModelsResponse>('/models')).chat.map((entry) => entry.value)).toEqual([
    'llama-swap:qwen4-mini',
    'llama-swap:llama3-8b',
  ])
})

test('a connected server gives what it lists since: new chat names are added to the ones in Chat, with the lines that still have nothing', async () => {
  expect((await connect()).connected).toBe(true)
  const config = openConfig(env.db)
  config.set('BAZILION_IMAGE_MODEL', 'llama-swap:image')
  const catalog = await get<ProviderCatalogResponse>('/providers/llama-swap/catalog')
  // Connected with `chat` alone: the rest is offered, and nothing is ticked for the owner.
  expect(catalog.models.map((model) => [model.id, model.selected, model.suggested])).toEqual([
    ['chat', true, false],
    ['qwen4-35b', false, false],
    ['qwen4', false, false],
    ['qwen4-35b-1m', false, false],
    ['chat-1m', false, false],
  ])
  expect(catalog.fills?.map((fill) => fill.place)).not.toContain('images')
  const settings = Object.assign({}, ...(catalog.fills ?? []).map((fill) => fill.values))
  const put = async (body: unknown) => {
    const response = await configRouter.request('/providers/llama-swap/models', json('PUT', body))
    const answer = (await response.json()) as { error?: string; models?: string[] }
    return [response.status, answer.error ?? answer.models]
  }
  const chat = async () => (await get<ModelsResponse>('/models')).chat.map((entry) => entry.value)
  const before = config.getAll()

  // A whole list replaces the list and stores no setting; the two ways are not mixed.
  expect(await put({ models: ['chat', 'qwen4-35b-1m'], settings })).toEqual([
    400,
    'settings are stored with add, not with a whole list of models',
  ])
  expect(await put({ models: ['chat'], add: ['qwen4-35b-1m'] })).toEqual([
    400,
    'give models or add, not both',
  ])
  expect(await put({ add: 'qwen4-35b-1m' })).toEqual([400, 'add must be an array of strings'])
  // One setting that cannot be stored: the list stays as it was, and so does every setting.
  expect(
    await put({ add: ['qwen4-35b-1m'], settings: { ...settings, BAZILION_VIDEO_MODEL: 'video' } }),
  ).toEqual([400, expect.stringContaining('BAZILION_VIDEO_MODEL must be one of')])
  // A name the server does not list for chat: its image model by the stack's name, or nothing.
  expect(await put({ add: ['qwen4-35b-1m', 'image'], settings })).toEqual([
    409,
    'image is not a name llama-swap lists for chat now. Nothing was saved.',
  ])
  expect(await put({ add: ['gone', 'image'] })).toEqual([
    409,
    'gone, image are not names llama-swap lists for chat now. Nothing was saved.',
  ])
  // A line that has a model by now, named as if it had none.
  expect(
    await put({
      add: ['qwen4-35b-1m'],
      settings: { ...settings, BAZILION_IMAGE_MODEL: 'llama-swap:image' },
    }),
  ).toEqual([409, notOffered('BAZILION_IMAGE_MODEL')])
  expect(config.getAll()).toEqual(before)
  expect(await chat()).toEqual(['llama-swap:chat'])

  // Meanwhile a terminal put another model in Chat, and Video got None in another window: the
  // request made from the list read before stores nothing.
  expect(await put({ models: ['chat', 'qwen4'] })).toEqual([200, ['chat', 'qwen4']])
  config.set('BAZILION_VIDEO_MODEL', 'off')
  expect(await put({ add: ['qwen4-35b-1m'], settings })).toEqual([
    409,
    notOffered('BAZILION_VIDEO_MODEL'),
  ])
  expect(config.getAll()).toEqual({ ...before, BAZILION_VIDEO_MODEL: 'off' })
  expect(await chat()).toEqual(['llama-swap:chat', 'llama-swap:qwen4'])

  // What the list says now, added after what is in Chat: the model added meanwhile stays.
  const now = await get<ProviderCatalogResponse>('/providers/llama-swap/catalog')
  expect(now.fills?.map((fill) => fill.place)).not.toContain('video')
  const rest = Object.assign({}, ...(now.fills ?? []).map((fill) => fill.values))
  expect(await put({ add: ['qwen4-35b-1m', 'qwen4'], settings: rest })).toEqual([
    200,
    ['chat', 'qwen4', 'qwen4-35b-1m'],
  ])
  const { BAZILION_IMAGE_MODEL: _, BAZILION_VIDEO_MODEL: __, ...others } = EVERYTHING
  expect(config.getAll()).toEqual({
    LLAMA_SWAP_URL: swap.url,
    BAZILION_IMAGE_MODEL: 'llama-swap:image',
    BAZILION_VIDEO_MODEL: 'off',
    ...others,
  })
  expect((await get<ProviderCatalogResponse>('/providers/llama-swap/catalog')).fills).toEqual([])
  // Asked again, there is nothing to store: the same names change nothing, the same settings
  // are no longer what the list would give.
  expect(await put({ add: ['qwen4-35b-1m'] })).toEqual([200, ['chat', 'qwen4', 'qwen4-35b-1m']])
  expect(await put({ add: [], settings: rest })).toEqual([409, notOffered(...Object.keys(rest))])

  // Only a connected server is added to, and one that is off is not even asked for its list.
  await configRouter.request('/providers/llama-swap/enabled', json('PUT', { enabled: false }))
  const asked = swap.received.length
  expect(await put({ add: ['chat-1m'] })).toEqual([
    409,
    'llama-swap is not in use: connect it, or switch it on, first. Nothing was saved.',
  ])
  expect(swap.received.length).toBe(asked)
  expect(
    await (
      await configRouter.request('/providers/lmstudio/models', json('PUT', { add: ['x'] }))
    ).json(),
  ).toEqual({
    error:
      'add is for a server whose list says what its models are for (llama-swap): give LM Studio its whole list as models',
  })
})

test('a server disconnected while its list is waited for takes nothing: an addition asks again whether it is in use where it stores', async () => {
  expect((await connect()).connected).toBe(true)
  const entries = swap.listed.data as unknown as Record<string, unknown>[]
  entries.push({
    id: 'paper-writer-14b',
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    meta: { llamaswap: { type: 'model', aliases: [] } },
    status: { value: 'unloaded' },
  })
  // While the daemon waits for the list, the server is disconnected in another window.
  let disconnected = 0
  swap.beforeList = async () => {
    swap.beforeList = null
    disconnected = (await configRouter.request('/providers/llama-swap', json('DELETE'))).status
  }
  const response = await configRouter.request(
    '/providers/llama-swap/models',
    json('PUT', {
      add: ['paper-writer-14b'],
      settings: { BAZILION_VIDEO_MODEL: 'llama-swap:video' },
    }),
  )
  expect(disconnected).toBe(200)
  expect(response.status).toBe(409)
  expect(((await response.json()) as { error: string }).error).toBe(
    'llama-swap is not in use: connect it, or switch it on, first. Nothing was saved.',
  )
  expect(openConfig(env.db).getAll()).toEqual({})
  const { providers } = await get<ProviderConfigResponse>('/providers')
  expect(providers.find((entry) => entry.id === 'llama-swap')).toMatchObject({
    enabled: false,
    models: [],
  })
})

test('notes written before a connection are embedded once it stores the models for memory search, and again found by their words once it is gone', async () => {
  const [team] = teamRepo.list(env.db, env.paths)
  if (!team) throw new Error('the test home has no Team')
  const memory = teamMemory(env.db, env.paths, team)
  await memory.write('trip.md', '# Trip\n\nWe take the night train to the coast.')
  await memory.write('car.md', '# Car\n\nThe car needs new tyres before winter.')
  expect(await memorySearchStatus(env.db, env.paths)).toMatchObject({
    chosen: 'meaning',
    inUse: 'keywords',
    notes: 2,
  })
  const catalog = await catalogAt()
  const settings = Object.assign({}, ...(catalog.fills ?? []).map((fill) => fill.values))
  const connected = await configRouter.request(
    '/providers/llama-swap/connect',
    json('POST', { fields: { LLAMA_SWAP_URL: swap.url }, models: ['chat'], settings }),
  )
  expect(connected.status).toBe(200)
  // The search is told at once: nobody has to open its page or write a note first.
  const embedded = () => swap.received.filter((request) => request.path === '/v1/embeddings').length
  await vi.waitFor(() => expect(embedded()).toBeGreaterThan(0))
  await vi.waitFor(async () =>
    expect(await memorySearchStatus(env.db, env.paths)).toMatchObject({
      chosen: 'reranked',
      inUse: 'reranked',
      embeddings: 'llama-swap:embed',
      reranker: 'llama-swap:rerank',
      missing: [],
      notes: 2,
      waiting: 0,
    }),
  )

  // Disconnected, the home searches as before anything was connected: the way of searching the
  // connection set goes with the two models it was set for.
  expect((await configRouter.request('/providers/llama-swap', json('DELETE'))).status).toBe(200)
  expect(openConfig(env.db).getAll()).toEqual({})
  expect(await memorySearchStatus(env.db, env.paths)).toMatchObject({
    chosen: 'meaning',
    inUse: 'keywords',
  })
})

test('notes are embedded as soon as a connected server’s models for memory search are added', async () => {
  const [team] = teamRepo.list(env.db, env.paths)
  if (!team) throw new Error('the test home has no Team')
  await teamMemory(env.db, env.paths, team).write('trip.md', '# Trip\n\nThe night train.')
  expect((await connect()).connected).toBe(true)
  const catalog = await get<ProviderCatalogResponse>('/providers/llama-swap/catalog')
  const settings = Object.assign({}, ...(catalog.fills ?? []).map((fill) => fill.values))
  const added = await configRouter.request(
    '/providers/llama-swap/models',
    json('PUT', { add: [], settings }),
  )
  expect(added.status).toBe(200)
  await vi.waitFor(() =>
    expect(swap.received.some((request) => request.path === '/v1/embeddings')).toBe(true),
  )
  await vi.waitFor(async () =>
    expect(await memorySearchStatus(env.db, env.paths)).toMatchObject({
      inUse: 'reranked',
      notes: 1,
      waiting: 0,
    }),
  )
})

test('disconnecting takes back a reranked search with its reranker, and leaves every other way of searching as it was chosen', async () => {
  const config = openConfig(env.db)
  const disconnected = async (search: string, embeddings: string, reranker: string) => {
    expect((await connect()).connected).toBe(true)
    config.set('BAZILION_MEMORY_SEARCH', search)
    config.set('BAZILION_MEMORY_EMBEDDINGS', embeddings)
    config.set('BAZILION_MEMORY_RERANKER', reranker)
    expect((await configRouter.request('/providers/llama-swap', json('DELETE'))).status).toBe(200)
    const left = config.getAll()
    for (const name of Object.keys(left)) config.remove(name)
    return left
  }
  // Reranked with its two models: as before anything was chosen.
  expect(await disconnected('reranked', 'llama-swap:embed', 'llama-swap:rerank')).toEqual({})
  // Its reranker beside another account's embedding model, which is what a connection gives a
  // home that had the embedding model alone: the search goes with the reranker.
  expect(await disconnected('reranked', 'llamacpp:bge-m3', 'llama-swap:rerank')).toEqual({
    BAZILION_MEMORY_EMBEDDINGS: 'llamacpp:bge-m3',
  })
  // Another account's reranker: the search stays as chosen, and Setup says what it misses.
  expect(await disconnected('reranked', 'llama-swap:embed', 'llamacpp:bge-reranker-v2-m3')).toEqual(
    {
      BAZILION_MEMORY_SEARCH: 'reranked',
      BAZILION_MEMORY_RERANKER: 'llamacpp:bge-reranker-v2-m3',
    },
  )
  // By meaning, which no connection sets: the owner's choice.
  expect(await disconnected('meaning', 'llama-swap:embed', 'llama-swap:rerank')).toEqual({
    BAZILION_MEMORY_SEARCH: 'meaning',
  })
})

test('a home with an embedding model of another account is, after llama-swap came and went, as it was', async () => {
  const config = openConfig(env.db)
  config.set('BAZILION_MEMORY_EMBEDDINGS', 'llamacpp:bge-m3')
  const before = config.getAll()
  const catalog = await catalogAt()
  expect(catalog.fills?.find((fill) => fill.place === 'memory-search')?.values).toEqual({
    BAZILION_MEMORY_RERANKER: 'llama-swap:rerank',
    BAZILION_MEMORY_SEARCH: 'reranked',
  })
  const settings = Object.assign({}, ...(catalog.fills ?? []).map((fill) => fill.values))
  const connected = await configRouter.request(
    '/providers/llama-swap/connect',
    json('POST', { fields: { LLAMA_SWAP_URL: swap.url }, models: ['chat'], settings }),
  )
  expect(connected.status).toBe(200)
  expect(config.get('BAZILION_MEMORY_SEARCH')).toBe('reranked')
  expect((await configRouter.request('/providers/llama-swap', json('DELETE'))).status).toBe(200)
  expect(config.getAll()).toEqual(before)
})

test('another provider’s disconnect leaves a reranked search the owner chose with its models', async () => {
  const config = openConfig(env.db)
  const connected = await configRouter.request(
    '/providers/llamacpp/connect',
    json('POST', {
      fields: { LLAMACPP_URL: 'http://127.0.0.1:9/v1' },
      models: ['qwen3-4b'],
      test: false,
    }),
  )
  expect(connected.status).toBe(200)
  expect(((await connected.json()) as ConnectProviderResponse).connected).toBe(true)
  config.set('BAZILION_MEMORY_SEARCH', 'reranked')
  config.set('BAZILION_MEMORY_EMBEDDINGS', 'llamacpp:bge-m3')
  config.set('BAZILION_MEMORY_RERANKER', 'llamacpp:bge-reranker-v2-m3')
  expect((await configRouter.request('/providers/llamacpp', json('DELETE'))).status).toBe(200)
  // Its two models go, as before; no connection of its own set the search, so none takes it back.
  expect(config.getAll()).toEqual({ BAZILION_MEMORY_SEARCH: 'reranked' })
})
