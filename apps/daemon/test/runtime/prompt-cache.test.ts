import type { Api, AssistantMessage, Message, Model } from '@earendil-works/pi-ai'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { PROVIDERS, parseModelString, piProviderName } from '../../src/core/providers.ts'
import { asksForAnHour, cacheForAnHour } from '../../src/runtime/pi/prompt-cache.ts'
import { listCatalogModelsSync } from '../../src/runtime/providers/catalog.ts'
import { createPiModels } from '../../src/runtime/providers/pi-runtime.ts'

// BAZ-145: how long each request asks its provider to keep the conversation cached.

afterEach(() => {
  vi.unstubAllGlobals()
})

const MINUTE = 60_000
const NOW = new Date(2026, 11, 17, 9, 0).getTime()
const CONVERSATION = '0b8c7a52-5d0e-4c55-9a0e-7a1d3c1b2e01'

describe('when a request asks for an hour', () => {
  /** After a request `minutes` ago that asked for an hour, or not. */
  const asks = (minutes: number, hour: boolean, forOwner: boolean) =>
    asksForAnHour({ at: NOW - minutes * MINUTE, hour }, NOW, forOwner)

  test('the first one does for the owner, and not for what runs by itself', () => {
    expect(asksForAnHour(undefined, NOW, true)).toBe(true)
    expect(asksForAnHour(undefined, NOW, false)).toBe(false)
  })

  test('while the conversation is still cached it asks for the same again, whoever it is for', () => {
    for (const forOwner of [true, false]) {
      expect(asks(4, false, forOwner)).toBe(false)
      expect(asks(59, true, forOwner)).toBe(true)
    }
  })

  test('one that comes back within the hour to nothing asks for an hour', () => {
    // A schedule of every half hour, or a command that took ten minutes.
    expect(asks(30, false, false)).toBe(true)
    expect(asks(5, false, false)).toBe(true)
    expect(asks(10, false, true)).toBe(true)
  })

  test('after an hour, only the owner’s does', () => {
    for (const hour of [true, false]) {
      expect(asks(60, hour, false)).toBe(false)
      expect(asks(24 * 60, hour, false)).toBe(false)
      expect(asks(24 * 60, hour, true)).toBe(true)
    }
  })
})

describe('what a provider is sent', () => {
  test.each([
    // Claude, by Pi's marks on the request: five minutes is what a mark without a time means.
    ['anthropic:claude-opus-5-5', { marked: '1h' }, { marked: '5m' }],
    ['openrouter:anthropic/claude-opus-5.5', { marked: '1h' }, { marked: '5m' }],
    [
      'vercel-ai-gateway:anthropic/claude-opus-5.5',
      { marked: '1h', affinity: CONVERSATION },
      { marked: '5m', affinity: CONVERSATION },
    ],
    [
      'cloudflare-ai-gateway:claude-opus-5-5',
      { marked: '1h', affinity: CONVERSATION },
      { marked: '5m', affinity: CONVERSATION },
    ],
    ['radius:claude-opus-5-5', { retention: 'long' }, {}],
    // Kimi K3, by a field of Moonshot's.
    [
      'moonshotai:kimi-k3.1-pro',
      { key: CONVERSATION, options: { mode: 'implicit', ttl: '1h' } },
      { key: CONVERSATION },
    ],
    [
      'moonshotai-cn:kimi-k3',
      { key: CONVERSATION, options: { mode: 'implicit', ttl: '1h' } },
      { key: CONVERSATION },
    ],
  ])('%s', async (model, forOwner, byItself) => {
    expect(await sent(model, { forOwner: true })).toEqual(forOwner)
    expect(await sent(model, { forOwner: false })).toEqual(byItself)
  })

  test.each([
    ['moonshotai:kimi-k2.7-code', { key: CONVERSATION }],
    ['kimi-coding:k3', { key: CONVERSATION }],
    ['together:moonshotai/Kimi-K3', { key: CONVERSATION }],
    ['cerebras:gpt-oss-120b', { key: CONVERSATION }],
    ['vercel-ai-gateway:zai/glm-5.3', { marked: '5m', affinity: CONVERSATION }],
    ['openrouter:moonshotai/kimi-k3', {}],
    ['deepseek:deepseek-v4-pro', {}],
    ['groq:openai/gpt-oss-120b', {}],
  ])('%s has no hour to ask for', async (model, expected) => {
    expect(await sent(model, { forOwner: true })).toEqual(expected)
  })

  test('a summary, which wants nothing cached, is sent as it is', async () => {
    const summary = { forOwner: true, cacheRetention: 'none' } as const
    expect(await sent('anthropic:claude-opus-5-5', summary)).toEqual({})
    expect(await sent('moonshotai:kimi-k3', summary)).toEqual({})
  })

  test('only an answer of the same model says what is still cached', async () => {
    const opus = 'anthropic:claude-opus-5-5'
    const after = (...messages: Message[]) => sent(opus, { forOwner: true, messages })
    const at = Date.now() - 2 * MINUTE
    // Two minutes ago it was asked for five: they go on, also after another model's answer.
    expect(await after(reply(opus, { at }))).toEqual({ marked: '5m' })
    const chatgpt = reply('openai-codex:gpt-6.1-sol', { at })
    expect(await after(reply(opus, { at }), chatgpt)).toEqual({ marked: '5m' })
    // Nothing of its own is cached yet: another provider answered, another of Claude's models, or
    // its request was refused.
    const sonnet = reply('anthropic:claude-sonnet-5-5', { at })
    for (const other of [chatgpt, sonnet, reply(opus, { at, tokens: 0 })])
      expect(await after(other)).toEqual({ marked: '1h' })
  })
})

test('what Bazilion keeps on a reply is not sent, also where messages go whole', async () => {
  const opus = 'radius:claude-opus-5-5'
  const at = Date.now() - 2 * MINUTE
  const kept = { ...reply(opus, { at }), bazilionCachedForAnHour: true, bazilionFallback: true }
  // It is read first: what that reply's request cached for an hour goes on for an hour.
  expect(await sent(opus, { forOwner: false, messages: [kept] })).toEqual({ retention: 'long' })
  expect(kept).toMatchObject({ bazilionCachedForAnHour: true, bazilionFallback: true })
})

test('the models asked for an hour are those whose provider documents it', () => {
  const left: Record<string, string[]> = {}
  for (const { id, hourCache } of PROVIDERS) {
    if (!hourCache) continue
    const ids = listCatalogModelsSync(id)
    const asked = ids.filter((model) => hourCache.models.test(model))
    expect(asked.length, id).toBeGreaterThan(0)
    for (const model of asked) expect(model, id).toMatch(/claude-|^kimi-k3/)
    left[id] = ids.filter((model) => model.includes('claude') && !hourCache.models.test(model))
  }
  expect(left).toEqual({
    anthropic: [],
    // AWS keeps these two for five minutes, and refuses a request that asks for more.
    bedrock: expect.arrayContaining(['us.anthropic.claude-sonnet-4-5-20250929-v1:0']),
    openrouter: expect.arrayContaining(['anthropic/claude-opus-5.5:batch']),
    'vercel-ai-gateway': [],
    'cloudflare-ai-gateway': [],
    radius: [],
    moonshotai: [],
    'moonshotai-cn': [],
  })
  for (const model of left.bedrock ?? []) expect(model).toMatch(/claude-(opus-4-1|sonnet-4-5)-/)
  for (const model of left.openrouter ?? []) expect(model).toMatch(/:batch$/)
})

/**
 * What a request says about caching, as it is sent: a stand-in for `fetch` keeps it, and refuses
 * it. Nothing leaves this computer.
 */
async function sent(
  name: string,
  options: { forOwner: boolean; messages?: Message[]; cacheRetention?: 'none' },
): Promise<Record<string, unknown>> {
  const requests: { headers: Headers; body: string }[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    requests.push({ headers: request.headers, body: await request.text() })
    return Response.json({ error: { message: 'kept by the test' } }, { status: 400 })
  })
  const { providerName, modelId } = parseModelString(name)
  const env = Object.fromEntries(
    PROVIDERS.flatMap(({ keyEnv = [], credentialEnv = [] }) => [...keyEnv, ...credentialEnv])
      .filter((key) => key !== 'ANTHROPIC_OAUTH_TOKEN')
      .map((key) => [key, 'fixture']),
  )
  const { runtime, model } = await createPiModels({ providerName, modelId, env })
  cacheForAnHour(runtime, options.forOwner)
  const context = {
    systemPrompt: 'You help.',
    messages: [
      ...(options.messages ?? []),
      { role: 'user' as const, content: 'Good morning.', timestamp: Date.now() },
    ],
  }
  await runtime
    .streamSimple(model as Model<Api>, context, {
      sessionId: CONVERSATION,
      maxRetries: 0,
      ...(options.cacheRetention ? { cacheRetention: options.cacheRetention } : {}),
    })
    .result()
  expect(requests).toHaveLength(1)
  const [request] = requests as [(typeof requests)[0]]
  const body = JSON.parse(request.body)
  const marks = [...request.body.matchAll(/"cache_control":\{"type":"ephemeral"(,"ttl":"1h")?\}/g)]
  const marked = new Set(marks.map(([, hour]) => (hour ? '1h' : '5m')))
  // Every mark of a request says the same.
  expect(marked.size).toBeLessThanOrEqual(1)
  const said = {
    marked: [...marked][0],
    key: body.prompt_cache_key,
    options: body.prompt_cache_options,
    affinity: request.headers.get('x-session-affinity') ?? undefined,
    retention: body.options?.cacheRetention ?? body.prompt_cache_retention,
    ours: request.body.match(/"bazilion\w*"/)?.[0],
  }
  return Object.fromEntries(Object.entries(said).filter(([, value]) => value !== undefined))
}

function reply(name: string, options: { at: number; tokens?: number }): AssistantMessage {
  const { providerName, modelId } = parseModelString(name)
  return {
    role: 'assistant',
    content: [{ type: 'text', text: 'Good morning.' }],
    api: 'anthropic-messages',
    provider: piProviderName(providerName),
    model: modelId,
    usage: {
      input: options.tokens ?? 10,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: options.tokens ?? 10,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: options.at,
  }
}
