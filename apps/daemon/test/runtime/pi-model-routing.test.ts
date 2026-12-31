import { MODEL_REASONING_LEVELS, reasoningLevelUsed } from '@bazilion/api-types'
import { clampThinkingLevel } from '@earendil-works/pi-ai'
import { afterEach, expect, test, vi } from 'vitest'
import {
  isProviderConfigured,
  parseModelString,
  providerModelsUrl,
} from '../../src/core/providers.ts'
import { compactionFor } from '../../src/runtime/pi/compaction.ts'
import {
  createPiModel,
  createPiModels,
  localServerModel,
  rememberLocalModelWindow,
  testProviderModel,
  turnContextWindow,
} from '../../src/runtime/providers/pi-runtime.ts'
import { selector } from '../lib/llama-swap-server.ts'
import { type MockServer, startMockServer } from './mock-server.ts'

// Model resolution must fail closed: a model id missing from the catalog, built without an
// endpoint, would go to some default endpoint while carrying this provider's credential.

let mock: MockServer | undefined

afterEach(async () => {
  await mock?.stop()
  mock = undefined
})

test('Azure credentials and catalog use Pi naming', async () => {
  for (const [modelId, api] of [
    ['gpt-6.1-sol', 'azure-openai-responses'],
    ['deepseek-v4-pro', 'openai-completions'],
  ] as const) {
    const { runtime, model } = await createPiModel({
      providerName: 'azure-openai',
      modelId,
      env: { AZURE_OPENAI_API_KEY: 'azure-selected-fixture-key' },
    })
    expect(model).toMatchObject({ provider: 'azure', id: modelId, api })
    expect(JSON.stringify(await runtime.getAuth(model))).toContain('azure-selected-fixture-key')
  }
})

test('an uncatalogued model id with no endpoint is refused instead of misrouted', async () => {
  await expect(
    createPiModel({ providerName: 'groq', modelId: 'not-a-model', env: { GROQ_API_KEY: 'g' } }),
  ).rejects.toThrow(/Unknown model "not-a-model" for provider "groq"/)
})

test('a catalogued model keeps its own endpoint and protocol', async () => {
  const { model } = await createPiModel({
    providerName: 'kimi-coding',
    modelId: 'kimi-for-coding',
    env: {},
  })
  expect(model).toMatchObject({
    provider: 'kimi-coding',
    api: 'openai-completions',
    baseUrl: 'https://api.kimi.com/coding/v1',
  })
  // Fireworks catalogs both protocols, each at its own path.
  const chat = await createPiModel({
    providerName: 'fireworks',
    modelId: 'accounts/fireworks/models/kimi-k3',
    env: {},
  })
  expect(chat.model).toMatchObject({
    api: 'openai-completions',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
  })
})

test('a model newer than the catalog stays on Fireworks’ own endpoint, with the window set for it', async () => {
  const spec = {
    providerName: 'fireworks',
    modelId: 'accounts/fireworks/models/fixture-next-model',
    env: {},
  }
  // Nothing says its window: a turn on it is refused until one is set.
  await expect(createPiModel(spec)).rejects.toThrow(
    /not in Fireworks AI's catalog, so its context window is unknown, and none is set for it\. Set it in Setup → Accounts and apps/,
  )
  const { model } = await createPiModel({ ...spec, contextWindow: 131_072 })
  expect(model).toMatchObject({
    provider: 'fireworks',
    api: 'openai-completions',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    contextWindow: 131_072,
    // A reply may use what the window leaves; Pi fits each request's limit into it.
    maxTokens: 131_072,
  })
})

test('local servers take any model id at their configured or default endpoint', async () => {
  const configured = await createPiModel({
    providerName: 'lmstudio',
    modelId: 'some-locally-loaded-model',
    env: { LMSTUDIO_URL: 'http://127.0.0.1:9999/v1' },
    contextWindow: 8_192,
  })
  expect(configured.model).toMatchObject({
    provider: 'lmstudio',
    baseUrl: 'http://127.0.0.1:9999/v1',
  })
  const ollama = await createPiModel({
    providerName: 'ollama',
    modelId: 'qwen3',
    env: { OLLAMA_URL: 'http://127.0.0.1:1/v1' },
    contextWindow: 8_192,
  })
  expect(ollama.model.baseUrl).toBe('http://127.0.0.1:1/v1')
})

test('an operator endpoint applies to catalogued models too, as Setup shows how to write it', async () => {
  const paths: string[] = []
  mock = await startMockServer((req) => {
    paths.push(new URL(req.url).pathname)
    return Response.json({ error: { message: 'kept by the test' } }, { status: 400 })
  })
  await expect(
    testProviderModel({
      providerName: 'vercel-ai-gateway',
      modelId: 'alibaba/qwen-3-14b',
      env: { AI_GATEWAY_API_KEY: 'fixture', AI_GATEWAY_BASE_URL: `${mock.url}/v1` },
      message: 'say hi',
    }),
  ).rejects.toThrow('kept by the test')
  expect(paths).toEqual(['/v1/messages'])
})

test('the provider test sends one real request through the same runtime', async () => {
  const seen: Array<{ path: string; auth: string | null; body: unknown }> = []
  mock = await startMockServer(async (req) => {
    seen.push({
      path: new URL(req.url).pathname,
      auth: req.headers.get('authorization'),
      body: await req
        .text()
        .then((text) => (text ? JSON.parse(text) : undefined))
        .catch(() => undefined),
    })
    const chunk = (body: unknown) => `data: ${JSON.stringify(body)}\n\n`
    return new Response(
      chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: 'hello' } }] }) +
        chunk({
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
        }) +
        'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    )
  })

  await expect(
    testProviderModel({
      providerName: 'lmstudio',
      modelId: 'loaded-model',
      env: { LMSTUDIO_URL: `${mock.url}/v1` },
      message: 'say hi',
    }),
  ).resolves.toEqual({ content: 'hello', usage: { promptTokens: 7, completionTokens: 2 } })
  // The test needs no window: its one request is the only one, for a model nothing sized.
  expect(seen).toHaveLength(1)
  expect(seen[0]).toMatchObject({ path: '/v1/chat/completions', body: { model: 'loaded-model' } })
  expect(JSON.stringify(seen[0]?.body)).toContain('say hi')

  await testProviderModel({
    providerName: 'fireworks',
    modelId: 'accounts/fixture/models/upstream',
    env: { FIREWORKS_API_KEY: 'fireworks-key' },
    baseUrl: `${mock.url}/v1`,
    message: 'say hi',
  })
  expect(seen[1]).toMatchObject({ path: '/v1/chat/completions', auth: 'Bearer fireworks-key' })
})

test('a failed provider request is reported, not returned as a reply', async () => {
  mock = await startMockServer(() => new Response('invalid api key', { status: 401 }))
  await expect(
    testProviderModel({
      providerName: 'lmstudio',
      modelId: 'loaded-model',
      env: { LMSTUDIO_URL: `${mock.url}/v1` },
      message: 'say hi',
    }),
  ).rejects.toThrow(/401|invalid api key/)
})

test('provider facts: model strings, credentials and live model listings', () => {
  expect(parseModelString('ollama:qwen3:8b')).toEqual({
    providerName: 'ollama',
    modelId: 'qwen3:8b',
  })
  expect(() => parseModelString('no-provider')).toThrow(/provider:model/)

  expect(isProviderConfigured('openai', {})).toBe(false)
  expect(isProviderConfigured('openai', { OPENAI_API_KEY: 'k' })).toBe(true)
  expect(isProviderConfigured('lmstudio', {})).toBe(true)
  expect(isProviderConfigured('bedrock', { AWS_REGION: 'us-east-1' })).toBe(false)
  expect(isProviderConfigured('bedrock', { AWS_PROFILE: 'work' })).toBe(true)
  expect(isProviderConfigured('cloudflare-workers-ai', { CLOUDFLARE_API_KEY: 'k' })).toBe(false)
  expect(isProviderConfigured('not-a-provider', { OPENAI_API_KEY: 'k' })).toBe(false)

  expect(providerModelsUrl('ollama', {})).toBe('http://127.0.0.1:11434/v1')
  expect(providerModelsUrl('lmstudio', { LMSTUDIO_URL: 'http://lan:1234/v1' })).toBe(
    'http://lan:1234/v1',
  )
  expect(providerModelsUrl('vercel-ai-gateway', {})).toBe('https://ai-gateway.vercel.sh/v1')
  expect(providerModelsUrl('anthropic', {})).toBeUndefined()
})

/** A stand-in local server answering only its own model listing. */
async function serverListing(path: string, body: unknown): Promise<void> {
  mock = await startMockServer((req) => {
    const url = new URL(req.url)
    return url.pathname === path
      ? Response.json(body)
      : new Response(`unexpected path: ${url.pathname}`, { status: 404 })
  })
}

test('llama.cpp says the window it was started with, by id or alias', async () => {
  await serverListing('/v1/models', {
    object: 'list',
    data: [
      { id: 'windowed-model', aliases: ['the-alias'], object: 'model', meta: { n_ctx: 196_608 } },
    ],
  })
  const env = { LLAMACPP_URL: `${mock?.url}/v1` }
  for (const modelId of ['windowed-model', 'the-alias']) {
    const { model } = await createPiModel({ providerName: 'llamacpp', modelId, env })
    expect(model.contextWindow).toBe(196_608)
    expect(model.maxTokens).toBe(196_608)
  }
})

test('llama.cpp says the window one request gets in /props, for the model asked', async () => {
  const asked: string[] = []
  mock = await startMockServer((request) => {
    const url = new URL(request.url)
    asked.push(`${url.pathname}${url.search}`)
    // As llama-server says it: a slot's context in its generation settings, the model's trained
    // one in the listing, which is not what a request gets.
    if (url.pathname === '/props')
      return Response.json({ default_generation_settings: { n_ctx: 1_048_576 }, total_slots: 1 })
    if (url.pathname === '/v1/models')
      return Response.json({ data: [{ id: 'Big-Model', meta: { n_ctx_train: 262_144 } }] })
    return new Response('not found', { status: 404 })
  })
  const env = { LLAMACPP_URL: `${mock?.url}/v1` }
  const { model } = await createPiModel({ providerName: 'llamacpp', modelId: 'Big-Model', env })
  expect(model.contextWindow).toBe(1_048_576)
  expect(asked).toEqual(['/props?model=Big-Model'])
  // Setup asks a server of several models not to load one for the asking.
  expect((await localServerModel('llamacpp', 'Big-Model', env, { fresh: true })).window).toBe(
    1_048_576,
  )
  expect(asked.at(-1)).toBe('/props?model=Big-Model&autoload=false')
})

test('a llama.cpp server of several models loads the one a turn needs; the page loads none', async () => {
  let loaded = false
  mock = await startMockServer((request) => {
    const url = new URL(request.url)
    if (url.pathname === '/props') {
      if (url.searchParams.get('model') !== 'coder') return new Response('no', { status: 400 })
      // As the router does: it loads the model for the asking unless told not to.
      if (url.searchParams.get('autoload') !== 'false') loaded = true
      return loaded
        ? Response.json({ default_generation_settings: { n_ctx: 65_536 } })
        : Response.json({ error: { message: 'model is not loaded' } }, { status: 400 })
    }
    if (url.pathname === '/v1/models')
      return Response.json({
        data: [{ id: 'coder', status: { value: loaded ? 'loaded' : 'unloaded' } }],
      })
    return new Response('not found', { status: 404 })
  })
  const env = { LLAMACPP_URL: `${mock?.url}/v1` }
  expect((await localServerModel('llamacpp', 'coder', env, { fresh: true })).window).toBe(
    'not loaded',
  )
  expect(loaded).toBe(false)
  const { model } = await createPiModel({ providerName: 'llamacpp', modelId: 'coder', env })
  expect(loaded).toBe(true)
  expect(model.contextWindow).toBe(65_536)
})

test('work nobody waits for loads no model: it is read as its server has it, or not at all', async () => {
  let loaded = false
  const asked: string[] = []
  mock = await startMockServer((request) => {
    const url = new URL(request.url)
    asked.push(`${url.pathname}${url.search}`)
    if (url.pathname === '/props') {
      if (url.searchParams.get('autoload') !== 'false') loaded = true
      return loaded
        ? Response.json({ default_generation_settings: { n_ctx: 65_536 } })
        : Response.json({ error: { message: 'model is not loaded' } }, { status: 400 })
    }
    if (url.pathname === '/v1/models')
      return Response.json({
        data: [{ id: 'coder', status: { value: loaded ? 'loaded' : 'unloaded' } }],
      })
    return new Response('not found', { status: 404 })
  })
  const spec = {
    providerName: 'llamacpp',
    modelId: 'coder',
    env: { LLAMACPP_URL: `${mock?.url}/v1` },
  }
  // A summary made ahead of time: its model was put away since its turn ended, and stays so.
  await expect(createPiModels(spec, undefined, { load: false })).rejects.toThrow(/coder/)
  expect(loaded).toBe(false)
  expect(asked.filter((path) => path.startsWith('/props'))).toEqual([
    '/props?model=coder&autoload=false',
  ])

  // A turn loads it, as its first request would; then the same work reads it as it is.
  await createPiModels(spec)
  expect(loaded).toBe(true)
  const { model } = await createPiModels(spec, undefined, { load: false })
  expect(model.contextWindow).toBe(65_536)
})

test('llama-swap says each model’s window in its listing, loaded or not, by id or alias', async () => {
  const asked: string[] = []
  mock = await startMockServer((request) => {
    const url = new URL(request.url)
    asked.push(`${url.pathname}${url.search}`)
    if (url.pathname === '/v1/models')
      return Response.json({
        data: [
          {
            id: 'qwen4-35b',
            context_window: 524_288,
            meta: { n_ctx: 524_288, llamaswap: { aliases: ['chat', 'qwen4'] } },
            status: { value: 'loaded' },
          },
          {
            id: 'qwen4-35b-1m',
            context_window: 1_048_576,
            meta: { n_ctx: 1_048_576, llamaswap: { aliases: ['chat-1m'] } },
            status: { value: 'unloaded' },
          },
          // As a listing from before 0.4.1 lists it: no window, which /props then says.
          { id: 'older', meta: { llamaswap: { aliases: [] } }, status: { value: 'unloaded' } },
        ],
      })
    if (url.pathname === '/props' && url.searchParams.get('model') === 'older')
      return Response.json({ default_generation_settings: { n_ctx: 32_768 } })
    // llama-swap answers 409 for a model it has not loaded and is told not to load.
    return new Response('not loaded', { status: 409 })
  })
  const env = { LLAMA_SWAP_URL: `${mock?.url}/v1` }
  for (const [modelId, window] of [
    ['qwen4-35b', 524_288],
    ['chat', 524_288],
    ['qwen4-35b-1m', 1_048_576],
    ['chat-1m', 1_048_576],
  ] as const) {
    expect((await localServerModel('llama-swap', modelId, env, { fresh: true })).window).toBe(
      window,
    )
    // A turn knows it without loading the model.
    const { model } = await createPiModel({ providerName: 'llama-swap', modelId, env })
    expect(model.contextWindow).toBe(window)
  }
  expect(asked.every((path) => path === '/v1/models')).toBe(true)
  const { model } = await createPiModel({ providerName: 'llama-swap', modelId: 'older', env })
  expect(model.contextWindow).toBe(32_768)
  expect(asked.slice(-2)).toEqual(['/v1/models', '/props?model=older'])
})

test('a llama-swap selector is as large as its smallest model, and is sent only a level all its models have', async () => {
  const asked: string[] = []
  const sent: Record<string, unknown>[] = []
  const chat = (id: string, window: number | null, reads: string[], efforts: string[] | null) => ({
    id,
    architecture: { input_modalities: reads, output_modalities: ['text'] },
    ...(window ? { context_window: window } : {}),
    // llama-swap lists nothing of the reasoning of a model that says none.
    ...(efforts ? { reasoning: { mandatory: false, supported_efforts: efforts } } : {}),
    meta: { llamaswap: { type: 'model' } },
    status: { value: 'unloaded' },
  })
  mock = await startMockServer(async (request) => {
    const url = new URL(request.url)
    asked.push(`${url.pathname}${url.search}`)
    if (url.pathname === '/v1/models')
      return Response.json({
        data: [
          selector('apart', ['small', 'far']),
          selector('either', ['small', 'large']),
          chat('far', 524_288, ['text', 'image'], ['medium', 'max']),
          chat('large', 524_288, ['text', 'image'], ['low', 'high', 'max']),
          selector('mixed', ['large', 'plain']),
          chat('older', null, ['text'], ['low', 'high']),
          selector('pictures', ['large', 'far']),
          chat('plain', 65_536, ['text'], null),
          chat('small', 32_768, ['text'], ['none', 'low', 'high']),
          selector('unlisted', ['large', 'hidden']),
          selector('unsaid', ['large', 'older']),
        ],
      })
    if (url.pathname !== '/v1/chat/completions') return new Response('not loaded', { status: 409 })
    sent.push((await request.json()) as Record<string, unknown>)
    return new Response(
      `data: ${JSON.stringify({ id: 'r', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    )
  })
  const env = { LLAMA_SWAP_URL: `${mock.url}/v1` }
  // Any of them may answer the next request: the smallest window, pictures only when all read
  // them, the levels all of them have.
  expect(await localServerModel('llama-swap', 'either', env, { fresh: true })).toEqual({
    window: 32_768,
    images: false,
    reasoning: { levels: ['low', 'high'], each: true },
    selector: 'chat',
  })
  const either = await createPiModel({ providerName: 'llama-swap', modelId: 'either', env })
  expect(either.model).toMatchObject({ contextWindow: 32_768, input: ['text'], reasoning: true })
  const pictures = await createPiModel({ providerName: 'llama-swap', modelId: 'pictures', env })
  expect(pictures.model).toMatchObject({ contextWindow: 524_288, input: ['text', 'image'] })
  // The list says it all: nothing is asked of a model, and none is loaded to find out.
  expect(asked.every((path) => path === '/v1/models')).toBe(true)

  const efforted = async (modelId: string) => {
    const { runtime, model } = await createPiModel({ providerName: 'llama-swap', modelId, env })
    sent.length = 0
    for (const set of MODEL_REASONING_LEVELS) {
      const level = clampThinkingLevel(model, set)
      const reply = await runtime.completeSimple(
        model,
        { systemPrompt: 's', messages: [{ role: 'user', content: 'Hi', timestamp: 0 }] },
        level === 'off' ? {} : { reasoning: level },
      )
      expect(reply.errorMessage).toBeUndefined()
    }
    // The name asked is the selector's: which model answers is the server's to choose.
    for (const body of sent) expect(body.model).toBe(modelId)
    return sent.map((body) => body.reasoning_effort)
  }
  expect(await efforted('either')).toEqual(['low', 'low', 'low', 'high', 'high', 'high', 'high'])
  expect(await efforted('pictures')).toEqual(MODEL_REASONING_LEVELS.map(() => 'max'))
  // Models that share no level are sent none: each answers at its own default.
  expect(await localServerModel('llama-swap', 'apart', env, { fresh: true })).toMatchObject({
    reasoning: { levels: [], each: true },
  })
  expect(await efforted('apart')).toEqual(MODEL_REASONING_LEVELS.map(() => undefined))
  // So are models of which one does not say its levels.
  expect(await localServerModel('llama-swap', 'mixed', env, { fresh: true })).toMatchObject({
    window: 65_536,
    reasoning: { levels: [], each: true },
  })
  expect(await efforted('mixed')).toEqual(MODEL_REASONING_LEVELS.map(() => undefined))

  // One of its models states no window: the turn is refused in words that say so, and runs once
  // a window is set by hand. The model is not asked, which would load it.
  asked.length = 0
  await expect(
    createPiModel({ providerName: 'llama-swap', modelId: 'unsaid', env }),
  ).rejects.toThrow(
    'llama-swap does not say the context window of every model unsaid stands for, and none is set for it. Set it in Setup → Accounts and apps, or run `bazilion provider window llama-swap:unsaid <tokens>`.',
  )
  const set = await createPiModel({
    providerName: 'llama-swap',
    modelId: 'unsaid',
    env,
    contextWindow: 16_384,
  })
  expect(set.model.contextWindow).toBe(16_384)
  // One of its models is not in the list: nothing is known of it, and the words say that.
  await expect(
    createPiModel({ providerName: 'llama-swap', modelId: 'unlisted', env }),
  ).rejects.toThrow(
    'llama-swap does not list every model unlisted stands for as a chat model, so its context window is unknown, and none is set for it. Set it in Setup → Accounts and apps, or run `bazilion provider window llama-swap:unlisted <tokens>`.',
  )
  expect(asked.every((path) => path === '/v1/models')).toBe(true)
})

test('a llama-swap selector goes by its list, also when the list could not be read at first', async () => {
  const asked: string[] = []
  let lists = 0
  mock = await startMockServer((request) => {
    const url = new URL(request.url)
    asked.push(`${url.pathname}${url.search}`)
    if (url.pathname === '/v1/models') {
      lists += 1
      // The first read fails; the server answers from then on.
      if (lists === 1) return new Response('busy', { status: 503 })
      return Response.json({
        data: [
          selector('either', ['small', 'large']),
          { id: 'large', context_window: 1_048_576, meta: { llamaswap: { type: 'model' } } },
          { id: 'small', context_window: 32_768, meta: { llamaswap: { type: 'model' } } },
        ],
      })
    }
    // Asked for the selector's own window, llama-swap answers with the model it picks: the
    // large one here, which is not the one the next request may go to.
    if (url.pathname === '/props')
      return Response.json({ default_generation_settings: { n_ctx: 1_048_576 } })
    return new Response('not found', { status: 404 })
  })
  const env = { LLAMA_SWAP_URL: `${mock.url}/v1` }
  const { model } = await createPiModel({ providerName: 'llama-swap', modelId: 'either', env })
  expect(model.contextWindow).toBe(32_768)
  expect(asked).toEqual(['/v1/models', '/props?model=either', '/v1/models'])
  // A model read that way keeps the window its server said.
  lists = 0
  asked.length = 0
  const large = await createPiModel({ providerName: 'llama-swap', modelId: 'large', env })
  expect(large.model.contextWindow).toBe(1_048_576)
  expect(asked).toEqual(['/v1/models', '/props?model=large', '/v1/models'])
})

test('llama.cpp reads the listing of a model llama-swap names by an alias, and a /props that fails', async () => {
  mock = await startMockServer((request) => {
    const url = new URL(request.url)
    if (url.pathname === '/v1/models')
      return Response.json({
        data: [
          { id: 'coder', meta: { n_ctx: 65_536, llamaswap: { aliases: ['code'] } } },
          { id: 'other', meta: { n_ctx: 8_192 } },
        ],
      })
    // An answer that is not JSON: the listing is still read.
    if (url.pathname === '/props') return new Response('<html>busy</html>')
    return new Response('not found', { status: 404 })
  })
  const env = { LLAMACPP_URL: `${mock?.url}/v1` }
  const { model } = await createPiModel({ providerName: 'llamacpp', modelId: 'code', env })
  expect(model.contextWindow).toBe(65_536)
})

test('LM Studio says the window a model is loaded with', async () => {
  await serverListing('/api/v1/models', {
    models: [
      { key: 'idle-model', loaded_instances: [], max_context_length: 262_144 },
      {
        key: 'qwen/qwen3-8b',
        loaded_instances: [{ id: 'qwen/qwen3-8b', config: { context_length: 40_960 } }],
        max_context_length: 131_072,
      },
    ],
  })
  const env = { LMSTUDIO_URL: `${mock?.url}/v1` }
  const loaded = await createPiModel({ providerName: 'lmstudio', modelId: 'qwen/qwen3-8b', env })
  expect(loaded.model.contextWindow).toBe(40_960)
  // A model that is not loaded has no window yet; the most it could take is not it. This stand-in
  // does not load it when asked (as with loading on demand switched off).
  await expect(
    createPiModel({ providerName: 'lmstudio', modelId: 'idle-model', env }),
  ).rejects.toThrow(
    /LM Studio did not load idle-model when asked, so it did not say its context window, and none is set for it\. Set it in Setup → Accounts and apps, or run `bazilion provider window lmstudio:idle-model <tokens>`/,
  )
  const set = await createPiModel({
    providerName: 'lmstudio',
    modelId: 'idle-model',
    env,
    contextWindow: 16_384,
  })
  expect(set.model.contextWindow).toBe(16_384)
  // A fallback is not loaded for its window, which would take the memory of the model in use.
  const withFallback = await createPiModels(
    { providerName: 'lmstudio', modelId: 'qwen/qwen3-8b', env },
    { providerName: 'lmstudio', modelId: 'idle-model', env },
  )
  expect(withFallback.fallback).toBeUndefined()
  expect(withFallback.fallbackProblem).toMatch(
    /^LM Studio has not loaded idle-model, so it does not say its context window yet, and none is set for it/,
  )
})

test.each([
  ['lmstudio', 'LMSTUDIO_URL', '/api/v1/models'],
  ['ollama', 'OLLAMA_URL', '/api/ps'],
] as const)(
  '%s loads a model a turn needs as its first request would, and says the window it got',
  async (provider, setting, listing) => {
    const requests: unknown[] = []
    let loaded = false
    mock = await startMockServer(async (request) => {
      const url = new URL(request.url)
      if (request.method === 'POST' && url.pathname === '/v1/chat/completions') {
        requests.push(await request.json())
        // Loaded with its own settings: a context smaller than the most the model takes.
        loaded = true
        return Response.json({ choices: [{ message: { role: 'assistant', content: '' } }] })
      }
      if (url.pathname !== listing) return new Response('not found', { status: 404 })
      return provider === 'lmstudio'
        ? Response.json({
            models: [
              {
                key: 'gemma',
                loaded_instances: loaded
                  ? [{ id: 'gemma', config: { context_length: 8_192 } }]
                  : [],
                max_context_length: 262_144,
              },
            ],
          })
        : Response.json({
            models: loaded
              ? [{ name: 'gemma:latest', model: 'gemma:latest', context_length: 8_192 }]
              : [],
          })
    })
    const env = { [setting]: `${mock?.url}/v1` }
    // Setup loads nothing: it says the window comes once a turn loads the model.
    expect((await localServerModel(provider, 'gemma', env, { fresh: true })).window).toBe(
      'not loaded',
    )
    expect(requests).toEqual([])
    const { model } = await createPiModel({ providerName: provider, modelId: 'gemma', env })
    expect(model.contextWindow).toBe(8_192)
    // One request for the model, as the turn's first would be, for a reply of one token.
    expect(requests).toEqual([
      { model: 'gemma', messages: [{ role: 'user', content: 'Hi' }], max_tokens: 1, stream: false },
    ])
    // Loaded, it is read and not loaded again.
    await createPiModel({ providerName: provider, modelId: 'gemma', env })
    expect(requests).toHaveLength(1)
  },
)

test('Ollama says the window of a running model, with or without its tag', async () => {
  await serverListing('/api/ps', {
    models: [{ name: 'qwen3:latest', model: 'qwen3:latest', context_length: 32_768 }],
  })
  const env = { OLLAMA_URL: `${mock?.url}/v1` }
  for (const modelId of ['qwen3', 'qwen3:latest']) {
    const { model } = await createPiModel({ providerName: 'ollama', modelId, env })
    expect(model.contextWindow).toBe(32_768)
  }
  await expect(createPiModel({ providerName: 'ollama', modelId: 'llama4', env })).rejects.toThrow(
    /Ollama did not load llama4 when asked, so it did not say its context window/,
  )
})

/** A server of each kind that has loaded `m` and says of it what `images` says; or nothing. */
const readers = {
  'llama-swap': (images?: boolean) => ({
    '/v1/models': {
      data: [
        {
          id: 'm',
          context_window: 65_536,
          ...(images === undefined
            ? {}
            : { architecture: { input_modalities: images ? ['text', 'image'] : ['text'] } }),
        },
      ],
    },
  }),
  llamacpp: (images?: boolean) => ({
    '/props': {
      default_generation_settings: { n_ctx: 65_536 },
      ...(images === undefined ? {} : { modalities: { vision: images } }),
    },
  }),
  lmstudio: (images?: boolean) => ({
    '/api/v1/models': {
      models: [
        {
          key: 'm',
          loaded_instances: [{ id: 'm', config: { context_length: 65_536 } }],
          ...(images === undefined ? {} : { capabilities: { vision: images } }),
        },
      ],
    },
  }),
  ollama: (images?: boolean) => ({
    '/api/ps': { models: [{ name: 'm:latest', context_length: 65_536 }] },
    ...(images === undefined
      ? {}
      : { '/api/show': { capabilities: images ? ['completion', 'vision'] : ['completion'] } }),
  }),
}

test.each([
  ['llama-swap', 'LLAMA_SWAP_URL'],
  ['llamacpp', 'LLAMACPP_URL'],
  ['lmstudio', 'LMSTUDIO_URL'],
  ['ollama', 'OLLAMA_URL'],
] as const)(
  '%s says whether a model reads pictures; one it does not say reads text',
  async (provider, setting) => {
    let says: Record<string, unknown> = {}
    mock = await startMockServer(async (request) => {
      const path = new URL(request.url).pathname
      if (path === '/api/show')
        expect([request.method, await request.json()]).toEqual(['POST', { model: 'm' }])
      return path in says ? Response.json(says[path]) : new Response('not found', { status: 404 })
    })
    const env = { [setting]: `${mock.url}/v1` }
    for (const images of [true, false, undefined]) {
      says = readers[provider](images)
      const said = await localServerModel(provider, 'm', env, { fresh: true })
      expect(said).toMatchObject({ window: 65_536 })
      expect(said.images).toBe(images)
      const { model } = await createPiModel({ providerName: provider, modelId: 'm', env })
      expect(model.contextWindow).toBe(65_536)
      expect(model.input).toEqual(images ? ['text', 'image'] : ['text'])
    }
  },
)

test('llama-swap is sent the reasoning level of the Agent, or the nearest one the model has', async () => {
  const sent: Record<string, unknown>[] = []
  const efforts: Record<string, string[] | undefined> = {
    some: ['none', 'low', 'high', 'xhigh'],
    always: ['low', 'high', 'max'],
    never: ['none'],
    unsaid: undefined,
  }
  mock = await startMockServer(async (request) => {
    if (new URL(request.url).pathname === '/v1/models')
      return Response.json({
        data: Object.entries(efforts).map(([id, supported_efforts]) => ({
          id,
          context_window: 65_536,
          ...(supported_efforts ? { reasoning: { mandatory: false, supported_efforts } } : {}),
        })),
      })
    sent.push((await request.json()) as Record<string, unknown>)
    return new Response(
      `data: ${JSON.stringify({ id: 'r', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    )
  })
  const env = { LLAMA_SWAP_URL: `${mock.url}/v1` }
  const efforted = async (modelId: string) => {
    const { runtime, model } = await createPiModel({ providerName: 'llama-swap', modelId, env })
    sent.length = 0
    for (const set of MODEL_REASONING_LEVELS) {
      // As a session does with the Agent's level before its first request.
      const level = clampThinkingLevel(model, set)
      const reply = await runtime.completeSimple(
        model,
        { systemPrompt: 's', messages: [{ role: 'user', content: 'Hi', timestamp: 0 }] },
        level === 'off' ? {} : { reasoning: level },
      )
      expect(reply.errorMessage).toBeUndefined()
    }
    // The prompt stays a system message, which every server takes.
    for (const body of sent) expect(body.messages).toMatchObject([{ role: 'system' }, {}])
    return sent.map((body) => body.reasoning_effort)
  }
  expect(await efforted('some')).toEqual(['none', 'low', 'low', 'high', 'high', 'xhigh', 'xhigh'])
  expect(await efforted('always')).toEqual(['low', 'low', 'low', 'high', 'high', 'max', 'max'])
  const nothing = MODEL_REASONING_LEVELS.map(() => undefined)
  expect(await efforted('never')).toEqual(nothing)
  expect(await efforted('unsaid')).toEqual(nothing)
  // Left at the model's default, it is sent none, whatever levels it has.
  const left = await createPiModel({
    providerName: 'llama-swap',
    modelId: 'some',
    env,
    defaultReasoning: true,
  })
  sent.length = 0
  await left.runtime.completeSimple(
    left.model,
    { systemPrompt: 's', messages: [{ role: 'user', content: 'Hi', timestamp: 0 }] },
    { reasoning: 'medium' },
  )
  expect(sent).toHaveLength(1)
  expect(sent[0]).not.toHaveProperty('reasoning_effort')
  // What the menu says a level comes to is what is sent.
  expect(
    MODEL_REASONING_LEVELS.map((level) =>
      reasoningLevelUsed(level, ['off', 'low', 'high', 'xhigh']),
    ),
  ).toEqual(['off', 'low', 'low', 'high', 'high', 'xhigh', 'xhigh'])
  expect(MODEL_REASONING_LEVELS.map((level) => reasoningLevelUsed(level, ['low', 'high']))).toEqual(
    ['low', 'low', 'low', 'high', 'high', 'high', 'high'],
  )
})

test('a llama.cpp listing says what a model not loaded yet reads', async () => {
  await serverListing('/v1/models', {
    data: [
      {
        id: 'm',
        status: { value: 'unloaded' },
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
      },
    ],
  })
  const env = { LLAMACPP_URL: `${mock?.url}/v1` }
  expect(await localServerModel('llamacpp', 'm', env, { fresh: true })).toMatchObject({
    window: 'not loaded',
    images: true,
  })
})

test('what the server says wins over the window set by hand', async () => {
  await serverListing('/v1/models', { data: [{ id: 'm', meta: { n_ctx: 65_536 } }] })
  const { model } = await createPiModel({
    providerName: 'llamacpp',
    modelId: 'm',
    env: { LLAMACPP_URL: `${mock?.url}/v1` },
    contextWindow: 8_192,
  })
  expect(model.contextWindow).toBe(65_536)
})

test('a silent or unreachable server takes the window set by hand, or the turn is refused', async () => {
  await serverListing('/v1/models', { data: [{ id: 'bare-model' }] })
  const silent = {
    providerName: 'llamacpp',
    modelId: 'bare-model',
    env: { LLAMACPP_URL: `${mock?.url}/v1` },
  }
  await expect(createPiModel(silent)).rejects.toThrow(
    /llama\.cpp did not say the context window it was started with, and none is set for it/,
  )
  expect((await createPiModel({ ...silent, contextWindow: 24_576 })).model.contextWindow).toBe(
    24_576,
  )
  const unreachable = {
    providerName: 'lmstudio',
    modelId: 'never-reached-model',
    env: { LMSTUDIO_URL: 'http://127.0.0.1:1/v1' },
  }
  await expect(createPiModel(unreachable)).rejects.toThrow(/none is set for it/)
  expect((await createPiModel({ ...unreachable, contextWindow: 12_288 })).model.contextWindow).toBe(
    12_288,
  )
})

test('the daemon shows the window a turn had, else the server’s or the one set by hand', async () => {
  // Nothing known: no window, rather than a guess.
  expect(turnContextWindow('lmstudio:nothing-known', null)).toBeNull()
  expect(turnContextWindow('lmstudio:nothing-known', 20_000)).toBe(20_000)

  await serverListing('/v1/models', { data: [{ id: 'asked-model', meta: { n_ctx: 49_152 } }] })
  await localServerModel('llamacpp', 'asked-model', { LLAMACPP_URL: `${mock?.url}/v1` })
  expect(turnContextWindow('llamacpp:asked-model', 8_192)).toBe(49_152)

  rememberLocalModelWindow('lmstudio:remembered-model', 131_072)
  expect(turnContextWindow('lmstudio:remembered-model', 8_192)).toBe(131_072)
  // A hosted model keeps its catalog window; remembering one is a no-op.
  rememberLocalModelWindow('openai-codex:gpt-6.2-astra', 1)
  expect(turnContextWindow('openai-codex:gpt-6.2-astra', null)).toBe(272_000)
  expect(turnContextWindow('fireworks:accounts/x/models/uncatalogued', null)).toBeNull()
  expect(turnContextWindow('fireworks:accounts/x/models/uncatalogued', 65_536)).toBe(65_536)
})

test('the window a turn reported is still the one shown after a quiet while', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    rememberLocalModelWindow('lmstudio:quiet-model', 98_304)
    // The meter and chat-context read it long after the turn, until the next turn reports one.
    vi.setSystemTime(Date.now() + 60 * 60_000)
    expect(turnContextWindow('lmstudio:quiet-model', null)).toBe(98_304)
  } finally {
    vi.useRealTimers()
  }
})

test('compaction is sized to the window: a quarter of a small one, Pi’s defaults for a large one', () => {
  expect(compactionFor(32_768)).toEqual({
    enabled: true,
    reserveTokens: 8_192,
    keepRecentTokens: 8_192,
  })
  expect(compactionFor(196_608)).toEqual({
    enabled: true,
    reserveTokens: 16_384,
    keepRecentTokens: 20_000,
  })
})
