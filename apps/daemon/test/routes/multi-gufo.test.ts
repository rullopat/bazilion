// BAZ-148: multi-gufo in Setup. Its chat models are the ones its listing says chat, its other
// models are offered under the setting for what they make, and its address is told apart from
// llama.cpp's.
import type {
  ConnectProviderResponse,
  LocalProvidersResponse,
  ModelsResponse,
  ProviderCatalogResponse,
  ProviderConfigResponse,
} from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openConfig, teamRepo } from '../../src/core/index.ts'
import { closeMemory, memorySearchStatus, teamMemory } from '../../src/lib/memory/service.ts'
import { configRouter } from '../../src/routes/config.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { type GufoStandIn, startGufo } from '../lib/multi-gufo-server.ts'

let env: TestEnv
let gufo: GufoStandIn
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: 'test-only' }),
}))

const SETTINGS = [
  'MULTI_GUFO_URL',
  'MULTI_GUFO_API_KEY',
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
]

beforeEach(async () => {
  env = makeTestEnv()
  for (const name of SETTINGS) vi.stubEnv(name, undefined)
  gufo = await startGufo()
})
afterEach(async () => {
  await closeMemory(env.db)
  await gufo.stop()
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
      '/providers/multi-gufo/connect',
      json('POST', { fields: { MULTI_GUFO_URL: gufo.url }, models: ['chat'], test: false }),
    )
  ).json()) as ConnectProviderResponse

test('its chat models are the ones that chat, each with its other names, starting with `chat`; the others say where they go', async () => {
  const catalog = (await (
    await configRouter.request(
      '/providers/multi-gufo/catalog',
      json('POST', { fields: { MULTI_GUFO_URL: gufo.url } }),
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
  expect(catalog.others).toEqual([
    { id: 'qwen-image-2.1-turbo', kind: 'images', setting: 'BAZILION_IMAGE_MODEL' },
    { id: 'qwen3-tts-customvoice', kind: 'speech', setting: 'BAZILION_SPEECH_MODEL' },
    { id: 'qwen3-tts-voicedesign', kind: 'speech' },
    { id: 'qwen3-asr', kind: 'transcription', setting: 'BAZILION_TRANSCRIPTION_MODEL' },
    { id: 'minimax-h3', kind: 'video', setting: 'BAZILION_VIDEO_MODEL' },
    { id: 'yue2-3b', kind: 'audio', setting: 'BAZILION_AUDIO_MODEL' },
    { id: 'embeddinggemma-2', kind: 'embeddings', setting: 'BAZILION_MEMORY_EMBEDDINGS' },
    { id: 'qwen3-reranker-0.6b', kind: 'reranking', setting: 'BAZILION_MEMORY_RERANKER' },
  ])
  const { providers } = await get<ProviderConfigResponse>('/providers')
  expect(providers.find((entry) => entry.id === 'multi-gufo')?.gives).toEqual([
    'chat',
    'images',
    'video',
    'audio',
    'speech',
    'transcription',
  ])
})

test('on this computer, a multi-gufo address is multi-gufo, not llama.cpp', async () => {
  vi.stubEnv('LMSTUDIO_URL', 'http://127.0.0.1:1/v1')
  vi.stubEnv('OLLAMA_URL', 'http://127.0.0.1:1/v1')
  vi.stubEnv('LLAMACPP_URL', gufo.url)
  vi.stubEnv('MULTI_GUFO_URL', gufo.url)
  const { servers } = await get<LocalProvidersResponse>('/providers/local')
  expect(servers.map((server) => [server.id, server.found, server.models])).toEqual([
    ['lmstudio', false, []],
    ['ollama', false, []],
    ['llamacpp', false, expect.any(Array)],
    ['multi-gufo', true, ['qwen4-35b', 'qwen4-35b-1m']],
  ])
})

test('connected, its models are offered under the setting for what they make', async () => {
  expect((await connect()).connected).toBe(true)
  const models = await get<ModelsResponse>('/models')
  const offered = (routes: { id: string }[]) =>
    routes.filter((route) => route.id.startsWith('multi-gufo:')).map((route) => route.id)
  // Each model by its own name, then the other names the server gives it.
  expect(offered(models.images.routes)).toEqual([
    'multi-gufo:qwen-image-2.1-turbo',
    'multi-gufo:image',
  ])
  expect(offered(models.video.routes)).toEqual(['multi-gufo:minimax-h3', 'multi-gufo:video'])
  expect(offered(models.audio.routes)).toEqual(['multi-gufo:yue2-3b', 'multi-gufo:music'])
  expect(offered(models.speech.routes)).toEqual([
    'multi-gufo:qwen3-tts-customvoice',
    'multi-gufo:speech',
    'multi-gufo:tts-1',
  ])
  expect(offered(models.transcription.routes)).toEqual([
    'multi-gufo:qwen3-asr',
    'multi-gufo:transcribe',
    'multi-gufo:whisper-1',
  ])
  expect(models.images.routes.slice(-2)).toEqual([
    {
      id: 'multi-gufo:qwen-image-2.1-turbo',
      model: 'qwen-image-2.1-turbo',
      provider: 'multi-gufo',
      providerName: 'multi-gufo',
      billing: 'Runs on your multi-gufo server',
      ready: true,
    },
    {
      id: 'multi-gufo:image',
      model: 'image',
      provider: 'multi-gufo',
      providerName: 'multi-gufo',
      billing:
        'Now qwen-image-2.1-turbo · follows whichever model your multi-gufo server gives this name',
      ready: true,
    },
  ])
  // Saved as `chat`, the chat model is the one the server gives that name, listed and offered
  // once, with its window before it is loaded.
  expect(models.chat.map((entry) => [entry.value, entry.aliasOf, entry.window.tokens])).toEqual([
    ['multi-gufo:chat', 'qwen4-35b', 524_288],
  ])
  expect(models.chat[0]).toMatchObject({
    images: true,
    reasoning: true,
    reasoningLevels: ['off', 'low', 'high', 'xhigh'],
    reasoningDefault: 'high',
  })
  const catalog = await get<ProviderCatalogResponse>('/providers/multi-gufo/catalog')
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
  expect((await setField('BAZILION_SPEECH_MODEL', 'multi-gufo:tts-1')).status).toBe(200)
  const aliased = await get<ModelsResponse>('/models')
  expect(aliased.speech.selected).toBe('multi-gufo:tts-1')
  expect(offered(aliased.speech.routes)).toContain('multi-gufo:tts-1')
  // A model it lists for something else is said to be that.
  expect((await setField('BAZILION_VIDEO_MODEL', 'multi-gufo:chat')).status).toBe(200)
  const other = (await get<ModelsResponse>('/models')).video.routes.at(-1)
  expect(other).toMatchObject({
    id: 'multi-gufo:chat',
    billing: 'multi-gufo lists it, but not for this',
  })

  // Chosen, and then no longer listed (or the server is away): it stays chosen, and says so.
  expect((await setField('BAZILION_IMAGE_MODEL', 'multi-gufo:sketch')).status).toBe(200)
  const unlisted = await get<ModelsResponse>('/models')
  expect(unlisted.images.selected).toBe('multi-gufo:sketch')
  expect(unlisted.images.routes.at(-1)).toMatchObject({
    id: 'multi-gufo:sketch',
    billing: 'multi-gufo does not list it now',
    ready: true,
  })
  await gufo.stop()
  const away = await get<ModelsResponse>('/models')
  expect(offered(away.images.routes)).toEqual(['multi-gufo:sketch'])
  expect(away.images.routes.at(-1)?.billing).toMatch(/^multi-gufo does not answer: /)
  gufo = await startGufo()
})

test('the media settings take a model multi-gufo lists, and lose it when multi-gufo goes', async () => {
  await connect()
  for (const [name, value] of [
    ['BAZILION_IMAGE_MODEL', 'multi-gufo:image'],
    ['BAZILION_VIDEO_MODEL', 'multi-gufo:minimax-h3'],
    ['BAZILION_AUDIO_MODEL', 'multi-gufo:music'],
    ['BAZILION_SPEECH_MODEL', 'multi-gufo:qwen3-tts-customvoice'],
    ['BAZILION_TRANSCRIPTION_MODEL', 'multi-gufo:transcribe'],
  ] as const)
    expect((await setField(name, value)).status).toBe(200)
  const refused = await setField('BAZILION_VIDEO_MODEL', 'llamacpp:minimax-h3')
  expect(refused.status).toBe(400)
  expect(((await refused.json()) as { error: string }).error).toMatch(
    /, or multi-gufo:<model> for a model it lists$/,
  )
  expect((await setField('BAZILION_VIDEO_MODEL', 'multi-gufo:')).status).toBe(400)
  // Memory search can use its embedding model and its reranker, by a name it gives them too.
  expect((await setField('BAZILION_MEMORY_EMBEDDINGS', 'multi-gufo:embed')).status).toBe(200)
  expect((await setField('BAZILION_MEMORY_RERANKER', 'multi-gufo:rerank')).status).toBe(200)

  const removed = await configRouter.request('/providers/multi-gufo', { method: 'DELETE' })
  expect(removed.status).toBe(200)
  const config = openConfig(env.db).getAll()
  for (const name of SETTINGS.slice(5)) expect(config[name] ?? '').toBe('')
})

test("another server's model that memory search was given stays when multi-gufo goes", async () => {
  await connect()
  expect((await setField('BAZILION_MEMORY_EMBEDDINGS', 'ollama:nomic-embed-text')).status).toBe(200)
  expect((await setField('BAZILION_MEMORY_RERANKER', 'multi-gufo:rerank')).status).toBe(200)
  expect((await configRouter.request('/providers/multi-gufo', { method: 'DELETE' })).status).toBe(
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
    offered: {
      embeddings: ['multi-gufo:embeddinggemma-2'],
      rerankers: ['multi-gufo:qwen3-reranker-0.6b'],
    },
  })
  // Named as the stack names them, whichever model that is.
  expect((await setField('BAZILION_MEMORY_EMBEDDINGS', 'multi-gufo:embed')).status).toBe(200)
  expect((await setField('BAZILION_MEMORY_RERANKER', 'multi-gufo:rerank')).status).toBe(200)
  const [team] = teamRepo.list(env.db, env.paths)
  if (!team) throw new Error('the test home has no Team')
  const memory = teamMemory(env.db, env.paths, team)
  await memory.write('trip.md', '# Trip\n\nWe take the night train to the coast.')
  await memory.write('car.md', '# Car\n\nThe car needs new tyres before winter.')
  await vi.waitFor(async () =>
    expect(await memorySearchStatus(env.db, env.paths)).toMatchObject({
      inUse: 'reranked',
      embeddings: 'multi-gufo:embed',
      reranker: 'multi-gufo:rerank',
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
    gufo.received.filter((request) => request.path === path).map((request) => request.json)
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
