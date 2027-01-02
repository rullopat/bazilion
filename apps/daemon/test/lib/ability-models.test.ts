// Models per ability: an Agent's choice, else its template's, else Setup's; and the fallback, which
// steps in when the provider cannot take a request, never when it refuses one or once it started.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { abilityChoices, agentAbility } from '../../src/core/ability-models.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import { agentAsTemplate } from '../../src/core/profile/from-agent.ts'
import { updateProfile } from '../../src/core/profile/update.ts'
import * as abilityModelRepo from '../../src/core/repos/abilityModels.ts'
import * as results from '../../src/core/repos/results.ts'
import { resolveConversationTarget } from '../../src/lib/conversation-target.ts'
import { createImageGenerationHost } from '../../src/lib/image-generation.ts'
import { cannotTake, refusal } from '../../src/lib/media/fallback.ts'
import { createSpeechHost, createVideoHost, mediaHosts } from '../../src/lib/media-host.ts'
import { _resetWakesForTest, takeWakes } from '../../src/lib/wakes.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(16)])

let env: TestEnv
let agentId: string
let config: NodeJS.ProcessEnv
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>
beforeEach(() => {
  env = makeTestEnv()
  _resetWakesForTest()
  createProfile(env.db, env.paths, { id: 'designer', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'designer', teamId: env.teamId }).id
  config = {}
  fetcher = vi.fn<typeof fetch>()
})
afterEach(() => env.cleanup())

function options() {
  return {
    db: env.db,
    paths: env.paths,
    agentId,
    teamId: env.teamId,
    conversationId: resolveConversationTarget(env.db, env.paths, agentId).id,
    signal: new AbortController().signal,
    env: () => config,
    readFile: () => Buffer.alloc(0),
    readStart: () => Buffer.alloc(0),
    fetch: fetcher,
    pause: () => new Promise<void>((resolve) => setImmediate(resolve)),
  }
}
const images = () =>
  createImageGenerationHost({
    ...options(),
    codex: { connected: () => false, accessToken: async () => '' },
  })

test('an Agent follows its template, which follows Setup, part by part', () => {
  config = {
    BAZILION_IMAGE_MODEL: 'openai:gpt-image-2',
    BAZILION_IMAGE_FALLBACK_MODEL: 'openrouter:openai/gpt-image-2',
  }
  const now = () => agentAbility(env.db, agentId, 'images', config)
  expect(now()).toEqual({
    model: 'openai:gpt-image-2',
    fallback: 'openrouter:openai/gpt-image-2',
  })
  // The template's choice reaches the Agents it made already, and leaves the other part alone.
  updateProfile(env.db, 'designer', { abilityModels: { images: { model: 'llama-swap:qwen' } } })
  expect(now()).toEqual({ model: 'llama-swap:qwen', fallback: 'openrouter:openai/gpt-image-2' })
  abilityModelRepo.set(env.db, 'agent', agentId, { images: { fallback: 'off' } })
  expect(now()).toEqual({ model: 'llama-swap:qwen', fallback: 'off' })
  // Saved as a template, the Agent keeps what it works with; Setup's stay Setup's.
  expect(agentAsTemplate(env.db, env.paths, agentId).abilityModels).toEqual({
    images: { model: 'llama-swap:qwen', fallback: 'off' },
  })
  // None, and nothing stands in for none.
  abilityModelRepo.set(env.db, 'agent', agentId, {
    images: { model: 'off', fallback: 'openai:gpt-image-2' },
  })
  expect(now()).toEqual({ model: 'off', fallback: 'off' })
  // Following again removes the row; the same model twice is no fallback.
  abilityModelRepo.set(env.db, 'agent', agentId, { images: { model: null, fallback: null } })
  expect(abilityModelRepo.get(env.db, 'agent', agentId)).toEqual({})
  updateProfile(env.db, 'designer', {
    abilityModels: { images: { model: 'openrouter:openai/gpt-image-2' } },
  })
  expect(now().fallback).toBe('off')
})

test('a choice is checked against the models of its ability', () => {
  expect(abilityChoices({ video: { model: ' llama-swap:h3 ', fallback: '' } })).toEqual({
    video: { model: 'llama-swap:h3', fallback: null },
  })
  expect(() => abilityChoices({ video: { model: 'openai:gpt-image-2' } })).toThrow('for video')
  expect(() => abilityChoices({ dance: { model: 'off' } })).toThrow('unknown ability')
  expect(() => abilityChoices({ video: 'off' })).toThrow('must be')
})

test('a turn has the tools of the models its own Agent works with', () => {
  config = { XAI_API_KEY: 'xk' }
  expect(Object.keys(mediaHosts(options()))).toEqual([])
  abilityModelRepo.set(env.db, 'agent', agentId, { speech: { model: 'xai:tts' } })
  expect(Object.keys(mediaHosts(options()))).toEqual(['speechHost'])
})

test('a picture the first cannot take is drawn by the fallback, which is said', async () => {
  config = {
    BAZILION_IMAGE_MODEL: 'openai:gpt-image-2',
    BAZILION_IMAGE_FALLBACK_MODEL: 'llama-swap:qwen-image',
    BAZILION_WEB_SEARCH: 'off',
    OPENAI_API_KEY: 'sk',
  }
  const listing = {
    data: [
      {
        id: 'qwen-image',
        architecture: { input_modalities: ['text'], output_modalities: ['image'] },
        meta: { llamaswap: { multi_gufo: { route: '/v1/images/generations' } } },
      },
    ],
  }
  let status = 429
  let reason = 'You exceeded your current quota'
  fetcher.mockImplementation(async (input) => {
    const url = String(input)
    if (url.startsWith('https://api.openai.com'))
      return Response.json({ error: { message: reason } }, { status })
    if (url.endsWith('/models')) return Response.json(listing)
    return Response.json({ data: [{ b64_json: PNG.toString('base64') }] })
  })
  const drawn = await images().generate({ toolCallId: 'one', prompt: 'A boat' })
  expect(drawn.model).toBe('llama-swap:qwen-image')
  expect(drawn.note).toMatch(/could not take it \(HTTP 429.*its fallback did/)
  expect(results.list(env.db, { teamId: env.teamId }).results[0]?.model).toBe(
    'llama-swap:qwen-image',
  )
  // What was asked for is refused: another model is not asked to get around it.
  status = 400
  reason = 'Your request was rejected by our safety system'
  fetcher.mockClear()
  await expect(images().generate({ toolCallId: 'two', prompt: 'x' })).rejects.toThrow('safety')
  expect(fetcher).toHaveBeenCalledOnce()
  // Without its key the first is not asked at all.
  config = { ...config, OPENAI_API_KEY: '' }
  fetcher.mockClear()
  const without = await images().generate({ toolCallId: 'three', prompt: 'x' })
  expect(without.note).toContain('OPENAI_API_KEY')
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('openai.com'))).toBe(false)
})

test('a video that was started is never asked for twice', async () => {
  config = {
    BAZILION_VIDEO_MODEL: 'xai:grok-imagine-video-1.5',
    BAZILION_VIDEO_FALLBACK_MODEL: 'minimax:MiniMax-H3',
    XAI_API_KEY: 'xk',
    MINIMAX_API_KEY: 'mk',
  }
  // Started, then the key is refused while it is looked at.
  fetcher
    .mockResolvedValueOnce(Response.json({ request_id: 'r1' }))
    .mockResolvedValueOnce(Response.json({ error: 'Invalid API key' }, { status: 401 }))
  await createVideoHost(options()).generate({
    toolCallId: 'video',
    prompt: 'Waves',
    seconds: 5,
    shape: 'landscape',
  })
  await vi.waitFor(() => {
    const [woke] = takeWakes(agentId)
    expect(woke?.text).toContain('Invalid API key')
  })
  expect(fetcher.mock.calls.map(([url]) => String(url)).join()).not.toContain('minimax')
})

test('the fallback speaks in a voice of its own', async () => {
  config = {
    BAZILION_SPEECH_MODEL: 'elevenlabs:eleven_v4',
    BAZILION_SPEECH_FALLBACK_MODEL: 'xai:tts',
    BAZILION_SPEECH_VOICE: 'eleven-voice',
    ELEVENLABS_API_KEY: 'ek',
    XAI_API_KEY: 'xk',
  }
  const asked: string[] = []
  fetcher.mockImplementation(async (input, init) => {
    const url = String(input)
    if (url.includes('elevenlabs')) {
      asked.push(url)
      return Response.json({ detail: { message: 'Quota exceeded' } }, { status: 401 })
    }
    if (url.endsWith('/voices')) return Response.json({ voices: [{ voice_id: 'eve' }] })
    asked.push(JSON.parse(String(init?.body)).voice_id)
    return new Response(new Uint8Array(MP3))
  })
  const spoken = await createSpeechHost(options()).speak({ toolCallId: 'say', text: 'Hello' })
  expect(spoken.model).toBe('Grok Voice')
  expect(asked).toEqual([expect.stringContaining('/eleven-voice'), 'eve'])
})

test('what counts as a request the provider could not take', () => {
  const stands = (status: number | undefined, reason: string) =>
    cannotTake(refusal(`answered ${status}: ${reason}`, status, reason))
  expect(stands(402, 'no credit left')).toBe(true)
  expect(stands(503, 'overloaded')).toBe(true)
  expect(stands(403, 'Key is disabled')).toBe(true)
  expect(stands(undefined, 'usage_limit_reached: rate limit')).toBe(true)
  expect(stands(400, 'prompt is too long')).toBe(false)
  expect(stands(403, 'Blocked by the content policy')).toBe(false)
  expect(stands(403, 'Your prompt violates our Terms of Service')).toBe(false)
  // Passed on by the gateway, so it may be made and paid for.
  expect(stands(524, 'a timeout occurred')).toBe(false)
  expect(stands(504, 'gateway timeout')).toBe(false)
  const refused = Object.assign(new Error('connect'), { code: 'ECONNREFUSED' })
  expect(cannotTake(new TypeError('fetch failed', { cause: refused }))).toBe(true)
  const cut = Object.assign(new Error('read'), { code: 'ECONNRESET' })
  expect(cannotTake(new TypeError('fetch failed', { cause: cut }))).toBe(false)
})
