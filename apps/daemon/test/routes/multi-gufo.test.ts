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
import { openConfig } from '../../src/core/index.ts'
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
]

beforeEach(async () => {
  env = makeTestEnv()
  for (const name of SETTINGS) vi.stubEnv(name, undefined)
  gufo = await startGufo()
})
afterEach(async () => {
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

test('its chat models are the ones that chat, starting with `chat`; the others say where they go', async () => {
  const catalog = (await (
    await configRouter.request(
      '/providers/multi-gufo/catalog',
      json('POST', { fields: { MULTI_GUFO_URL: gufo.url } }),
    )
  ).json()) as ProviderCatalogResponse
  expect(catalog.models).toEqual([
    { id: 'flash-next', selected: false, suggested: false },
    { id: 'chat', selected: false, suggested: true },
  ])
  expect(catalog.others).toEqual([
    { id: 'image', kind: 'images', setting: 'BAZILION_IMAGE_MODEL' },
    { id: 'speech', kind: 'speech', setting: 'BAZILION_SPEECH_MODEL' },
    { id: 'speech-design', kind: 'speech' },
    { id: 'transcribe', kind: 'transcription', setting: 'BAZILION_TRANSCRIPTION_MODEL' },
    { id: 'minimax-h3', kind: 'video', setting: 'BAZILION_VIDEO_MODEL' },
    { id: 'music', kind: 'audio', setting: 'BAZILION_AUDIO_MODEL' },
    { id: 'embed', kind: 'embeddings', setting: 'BAZILION_MEMORY_EMBEDDINGS' },
    { id: 'rerank', kind: 'reranking' },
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
    ['multi-gufo', true, ['flash-next', 'chat']],
  ])
})

test('connected, its models are offered under the setting for what they make', async () => {
  expect((await connect()).connected).toBe(true)
  const models = await get<ModelsResponse>('/models')
  const offered = (routes: { id: string }[]) =>
    routes.filter((route) => route.id.startsWith('multi-gufo:')).map((route) => route.id)
  expect(offered(models.images.routes)).toEqual(['multi-gufo:image'])
  expect(offered(models.video.routes)).toEqual(['multi-gufo:minimax-h3'])
  expect(offered(models.audio.routes)).toEqual(['multi-gufo:music'])
  expect(offered(models.speech.routes)).toEqual(['multi-gufo:speech'])
  expect(offered(models.transcription.routes)).toEqual(['multi-gufo:transcribe'])
  expect(models.images.routes.at(-1)).toEqual({
    id: 'multi-gufo:image',
    model: 'image',
    provider: 'multi-gufo',
    providerName: 'multi-gufo',
    billing: 'Runs on your multi-gufo server',
    ready: true,
  })
  expect(models.chat.map((entry) => entry.value)).toEqual(['multi-gufo:chat'])

  // Chosen by an alias, it is the model offered, under the name chosen.
  expect((await setField('BAZILION_SPEECH_MODEL', 'multi-gufo:tts-1')).status).toBe(200)
  const aliased = await get<ModelsResponse>('/models')
  expect(offered(aliased.speech.routes)).toEqual(['multi-gufo:tts-1'])
  expect(aliased.speech.routes.at(-1)?.billing).toBe('Runs on your multi-gufo server')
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
    ['BAZILION_SPEECH_MODEL', 'multi-gufo:speech'],
    ['BAZILION_TRANSCRIPTION_MODEL', 'multi-gufo:transcribe'],
  ] as const)
    expect((await setField(name, value)).status).toBe(200)
  const refused = await setField('BAZILION_VIDEO_MODEL', 'llamacpp:minimax-h3')
  expect(refused.status).toBe(400)
  expect(((await refused.json()) as { error: string }).error).toMatch(
    /, or multi-gufo:<model> for a model it lists$/,
  )
  expect((await setField('BAZILION_VIDEO_MODEL', 'multi-gufo:')).status).toBe(400)
  // Memory search by meaning can use its embedding model.
  expect((await setField('BAZILION_MEMORY_EMBEDDINGS', 'multi-gufo:embed')).status).toBe(200)

  const removed = await configRouter.request('/providers/multi-gufo', { method: 'DELETE' })
  expect(removed.status).toBe(200)
  const config = openConfig(env.db).getAll()
  for (const name of SETTINGS.slice(5)) expect(config[name] ?? '').toBe('')
})
