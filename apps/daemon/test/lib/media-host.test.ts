// BAZ-095 and BAZ-096: the daemon side of the media tools saves what the model made in the turn's
// conversation, wakes the Agent for a video made in the background, and reads the Agent's files
// only up to what the transcription model takes.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as results from '../../src/core/repos/results.ts'
import { resolveConversationTarget } from '../../src/lib/conversation-target.ts'
import { recoverMedia, runningMediaTotal, stopAllMedia } from '../../src/lib/media/background.ts'
import {
  createAudioHost,
  createSpeechHost,
  createTranscriptionHost,
  createVideoHost,
  mediaHosts,
} from '../../src/lib/media-host.ts'
import { _resetWakesForTest, takeWakes } from '../../src/lib/wakes.ts'
import { speakTool } from '../../src/runtime/tools/media.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { listing } from './llama-swap-server.ts'

const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(16)])
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(16)])

let env: TestEnv
let agentId: string
let conversationId: string
let config: NodeJS.ProcessEnv
let files: Record<string, Buffer>
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>
beforeEach(() => {
  env = makeTestEnv()
  _resetWakesForTest()
  createProfile(env.db, env.paths, { id: 'maker', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'maker', teamId: env.teamId }).id
  conversationId = resolveConversationTarget(env.db, env.paths, agentId).id
  config = {}
  files = {}
  fetcher = vi.fn<typeof fetch>()
})
afterEach(() => env.cleanup())

function options() {
  return {
    db: env.db,
    paths: env.paths,
    agentId,
    teamId: env.teamId,
    conversationId,
    signal: new AbortController().signal,
    env: () => config,
    readFile: (path: string, maxBytes?: number) => {
      const bytes = files[path]
      if (!bytes) throw new Error(`${path} is not in your workspace or uploads`)
      if (maxBytes !== undefined && bytes.length > maxBytes) throw new Error('too large')
      return bytes
    },
    readStart: (path: string, bytes: number) => (files[path] ?? Buffer.alloc(0)).subarray(0, bytes),
    fetch: fetcher,
    // No wait between looks at a job, but a turn of the event loop, and a stop ends it.
    pause: (_ms: number, signal?: AbortSignal) =>
      new Promise<void>((resolve, reject) =>
        setImmediate(() => (signal?.aborted ? reject(signal.reason) : resolve())),
      ),
  }
}

test('a turn gets only the media tools whose models are chosen and ready', () => {
  expect(Object.keys(mediaHosts(options()))).toEqual([])
  config = {
    BAZILION_VIDEO_MODEL: 'xai:grok-imagine-video-1.5',
    BAZILION_SPEECH_MODEL: 'xai:tts',
    BAZILION_AUDIO_MODEL: 'elevenlabs:music_v2_5',
    XAI_API_KEY: 'xk',
  }
  expect(Object.keys(mediaHosts(options()))).toEqual(['videoHost', 'speechHost'])
})

test('a video answers at once, is saved and wakes the Agent', async () => {
  config = { BAZILION_VIDEO_MODEL: 'xai:grok-imagine-video-1.5', XAI_API_KEY: 'xk' }
  const big = Buffer.concat([MP4, Buffer.alloc(4 * 1024 * 1024)])
  fetcher
    .mockResolvedValueOnce(Response.json({ request_id: 'r1' }))
    .mockResolvedValueOnce(
      Response.json({ status: 'done', video: { url: 'https://vidgen.x.ai/a' } }),
    )
    .mockResolvedValueOnce(new Response(new Uint8Array(big)))
  // Asked for in a turn of a conversation with the owner.
  const output = await createVideoHost({ ...options(), forOwner: true }).generate({
    toolCallId: 'call_video',
    prompt: 'Waves at dawn',
    seconds: 8,
    shape: 'landscape',
    name: 'dawn',
  })
  expect(output).toEqual({ model: 'Grok Imagine Video 1.5', files: [], pending: true })
  let woke: ReturnType<typeof takeWakes> = []
  await vi.waitFor(
    () => {
      woke = takeWakes(agentId)
      expect(woke).toHaveLength(1)
    },
    { timeout: 2_000 },
  )
  expect(woke[0]?.text).toMatch(/^The video is saved: "dawn.mp4" as result /)
  // Its end is then news for the owner's devices.
  expect(woke[0]?.forOwner).toBe(true)
  const [saved] = results.list(env.db, { teamId: env.teamId }).results
  expect(saved).toMatchObject({
    name: 'dawn.mp4',
    mimeType: 'video/mp4',
    model: 'Grok Imagine Video 1.5',
    byteLength: big.length,
  })
  // A length the model does not take is refused while the Agent can still choose again.
  await expect(
    createVideoHost(options()).generate({
      toolCallId: 'call_long',
      prompt: 'x',
      seconds: 60,
      shape: 'landscape',
    }),
  ).rejects.toThrow('1 to 15 whole seconds')
})

test('a video goes on through a network that drops, and only the provider ends it', async () => {
  config = { BAZILION_VIDEO_MODEL: 'xai:grok-imagine-video-1.5', XAI_API_KEY: 'xk' }
  fetcher
    .mockResolvedValueOnce(Response.json({ request_id: 'r1' }))
    // The computer slept: the first looks after it fail on the network, then one is cut short.
    .mockRejectedValueOnce(new TypeError('fetch failed'))
    .mockRejectedValueOnce(new TypeError('fetch failed'))
    .mockResolvedValueOnce(Response.json({ status: 'pending' }))
    .mockResolvedValueOnce(
      Response.json({ status: 'done', video: { url: 'https://vidgen.x.ai/a' } }),
    )
    .mockRejectedValueOnce(new TypeError('fetch failed'))
    .mockResolvedValueOnce(new Response(new Uint8Array(MP4)))
  await createVideoHost(options()).generate({
    toolCallId: 'call_slept',
    prompt: 'Waves',
    seconds: 4,
    shape: 'landscape',
  })
  let woke: ReturnType<typeof takeWakes> = []
  await vi.waitFor(() => {
    woke = takeWakes(agentId)
    expect(woke).toHaveLength(1)
  })
  expect(woke[0]?.text).toMatch(/^The video is saved: "video.mp4"/)
  expect(fetcher).toHaveBeenCalledTimes(7)

  // An unknown job is the provider's answer: that ends it, with its reason.
  fetcher
    .mockResolvedValueOnce(Response.json({ request_id: 'r2' }))
    .mockResolvedValueOnce(Response.json({ error: 'no such request' }, { status: 404 }))
  await createVideoHost(options()).generate({
    toolCallId: 'call_gone',
    prompt: 'Waves',
    seconds: 4,
    shape: 'landscape',
  })
  await vi.waitFor(() => {
    woke = takeWakes(agentId)
    expect(woke).toHaveLength(1)
  })
  expect(woke[0]?.summary).toBe('The video you asked for could not be made')
  expect(woke[0]?.text).toContain('answered 404: no such request')
  expect(runningMediaTotal()).toBe(0)
})

test('the daemon stopping ends a video being made, and the next start tells the Agent', async () => {
  config = { BAZILION_VIDEO_MODEL: 'xai:grok-imagine-video-1.5', XAI_API_KEY: 'xk' }
  // The job stays pending for as long as it is asked about.
  fetcher.mockImplementation(async (input) =>
    String(input).endsWith('/generations')
      ? Response.json({ request_id: 'r1' })
      : Response.json({ status: 'pending' }),
  )
  await createVideoHost({ ...options(), forOwner: true }).generate({
    toolCallId: 'call_long',
    prompt: 'Waves',
    seconds: 4,
    shape: 'landscape',
  })
  await vi.waitFor(() => expect(fetcher.mock.calls.length).toBeGreaterThan(3))
  expect(runningMediaTotal()).toBe(1)
  stopAllMedia()
  await vi.waitFor(() => expect(runningMediaTotal()).toBe(0))
  const asked = fetcher.mock.calls.length
  await new Promise((resolve) => setTimeout(resolve, 20))
  // No more looks, and no wake from this daemon: it is stopping.
  expect(fetcher.mock.calls.length).toBe(asked)
  expect(takeWakes(agentId)).toEqual([])

  // The next start.
  _resetWakesForTest()
  recoverMedia(env.paths)
  const [told] = takeWakes(agentId)
  expect(told).toMatchObject({
    id: 'video:call_long',
    conversationId,
    forOwner: true,
    summary: 'The video you asked for was not made',
  })
  expect(told?.text).toContain('Bazilion stopped while Grok Imagine Video 1.5 was still making')
  // Its turn has started: the record is gone, and a later start says nothing more.
  told?.onFired?.()
  recoverMedia(env.paths)
  expect(takeWakes(agentId)).toEqual([])
})

test('a sound saved just before a stop is still told at the next start', async () => {
  config = { BAZILION_AUDIO_MODEL: 'elevenlabs:music_v2_5', ELEVENLABS_API_KEY: 'el' }
  fetcher.mockImplementation(async () => new Response(new Uint8Array(MP3)))
  const output = await createAudioHost(options()).generate({
    toolCallId: 'call_jingle',
    kind: 'music',
    prompt: 'A jingle',
    background: true,
  })
  expect(output).toMatchObject({ files: [], pending: true })
  await vi.waitFor(() => expect(runningMediaTotal()).toBe(0))
  // The daemon stopped before the wake's turn started: it is in memory only, and lost.
  _resetWakesForTest()
  recoverMedia(env.paths)
  const [told] = takeWakes(agentId)
  expect(told?.id).toBe('audio:call_jingle')
  expect(told?.text).toMatch(/^The music is saved: "music.mp3" as result /)
})

test('music is saved and shown at once; speech in the voice chosen under Setup', async () => {
  config = {
    BAZILION_AUDIO_MODEL: 'elevenlabs:music_v2_5',
    BAZILION_SPEECH_MODEL: 'elevenlabs:eleven_v4',
    BAZILION_SPEECH_VOICE: 'voice-42',
    ELEVENLABS_API_KEY: 'el',
  }
  fetcher.mockImplementation(async () => new Response(new Uint8Array(MP3)))
  const music = await createAudioHost(options()).generate({
    toolCallId: 'call_music',
    kind: 'music',
    prompt: 'A calm piano loop',
  })
  expect(music.files.map((file) => file.name)).toEqual(['music.mp3'])
  const speech = await createSpeechHost(options()).speak({
    toolCallId: 'call_speech',
    text: 'Good morning',
  })
  expect(speech.files[0]).toMatchObject({ name: 'speech.mp3', mimeType: 'audio/mpeg' })
  expect(String(fetcher.mock.calls.at(-1)?.[0])).toContain('/v1/text-to-speech/voice-42?')
})

test('a call the turn waits for says which model it asks, and its fallback once that steps in (BAZ-164)', async () => {
  config = {
    BAZILION_SPEECH_MODEL: 'elevenlabs:eleven_v4',
    BAZILION_SPEECH_VOICE: 'voice-42',
    BAZILION_SPEECH_FALLBACK_MODEL: 'xai:tts',
    BAZILION_AUDIO_MODEL: 'elevenlabs:music_v2_5',
    XAI_API_KEY: 'xk',
    ELEVENLABS_API_KEY: 'el',
  }
  const said: unknown[] = []
  const asks = (callId: string, model: unknown) => said.push([callId, model])
  const audio = async (input: Parameters<typeof fetch>[0]) =>
    String(input).includes('/voices')
      ? Response.json({ voices: [{ voice_id: 'ara', name: 'Ara' }] })
      : new Response(new Uint8Array(MP3))
  fetcher.mockImplementation(audio)
  await createSpeechHost({ ...options(), asks }).speak({ toolCallId: 'call_a', text: 'Hello' })
  // By the name Setup shows the model under.
  expect(said).toEqual([
    ['call_a', { model: 'Eleven v4' }],
    ['call_a', null],
  ])
  // The first model cannot take it: the fallback is the one asked then.
  said.length = 0
  fetcher.mockImplementation(async (input) =>
    String(input).includes('elevenlabs')
      ? Response.json({ detail: 'quota exceeded' }, { status: 429 })
      : audio(input),
  )
  await createSpeechHost({ ...options(), asks }).speak({ toolCallId: 'call_b', text: 'Hello' })
  expect(said).toEqual([
    ['call_b', { model: 'Eleven v4' }],
    ['call_b', null],
    ['call_b', { model: 'Grok Voice' }],
    ['call_b', null],
  ])
  // Music the turn waits for says its model; made in the background, the turn goes on and
  // nothing is said.
  said.length = 0
  fetcher.mockImplementation(audio)
  await createAudioHost({ ...options(), asks }).generate({
    toolCallId: 'call_c',
    kind: 'music',
    prompt: 'A calm piano loop',
  })
  expect(said).toEqual([
    ['call_c', { model: 'ElevenLabs Music and Sound Effects' }],
    ['call_c', null],
  ])
  said.length = 0
  const pending = await createAudioHost({ ...options(), asks }).generate({
    toolCallId: 'call_d',
    kind: 'music',
    prompt: 'A calm piano loop',
    background: true,
  })
  expect(pending.pending).toBe(true)
  await vi.waitFor(() => expect(takeWakes(agentId)).toHaveLength(1), { timeout: 2_000 })
  expect(said).toEqual([])
})

test('a recording is transcribed with its times, up to what the model takes', async () => {
  config = { BAZILION_TRANSCRIPTION_MODEL: 'groq:whisper-large-v3-turbo', GROQ_API_KEY: 'gq' }
  files['talk.mp3'] = MP3
  files['huge.mp3'] = Buffer.concat([MP3, Buffer.alloc(26_000_000)])
  files['notes.txt'] = Buffer.from('plain text')
  fetcher.mockResolvedValue(
    Response.json({ text: 'Hello.', segments: [{ start: 12, text: ' Hello.' }] }),
  )
  const host = createTranscriptionHost(options())
  expect(await host.transcribe({ path: 'talk.mp3' })).toEqual({
    model: 'Whisper Large v3 Turbo',
    text: 'Hello.',
    timed: '[0:12] Hello.',
  })
  await expect(host.transcribe({ path: 'huge.mp3' })).rejects.toThrow('too large')
  await expect(host.transcribe({ path: 'notes.txt' })).rejects.toThrow('not an audio or video')
})

test('a recording for a model that states no limit is read whole (BAZ-148)', async () => {
  config = {
    BAZILION_TRANSCRIPTION_MODEL: 'llama-swap:transcribe',
    LLAMA_SWAP_URL: 'http://swap.test/v1',
  }
  files['meeting.mp3'] = Buffer.concat([MP3, Buffer.alloc(40_000_000)])
  const asked: Array<number | undefined> = []
  const read = options().readFile
  fetcher.mockImplementation(async (input) =>
    String(input).endsWith('/models')
      ? Response.json(listing())
      : Response.json({ text: 'Hello.', segments: [{ start: 1, text: 'Hello.' }] }),
  )
  const host = createTranscriptionHost({
    ...options(),
    readFile: (path, maxBytes) => {
      asked.push(maxBytes)
      return read(path, maxBytes)
    },
  })
  expect(await host.transcribe({ path: 'meeting.mp3' })).toMatchObject({ text: 'Hello.' })
  expect(asked).toEqual([undefined])
})

test('a llama-swap model not loaded yet is said under the tool before it is called (BAZ-148)', async () => {
  config = { BAZILION_SPEECH_MODEL: 'llama-swap:speech', LLAMA_SWAP_URL: 'http://swap.test/v1' }
  fetcher.mockImplementation(async (input) => {
    if (String(input) === 'http://swap.test/v1/models') return Response.json(listing())
    expect(String(input)).toBe('http://swap.test/running')
    return Response.json({ running: [{ model: 'chat', state: 'ready' }] })
  })
  const host = createSpeechHost(options())
  const note = 'llama-swap is loading speech first, which takes from seconds to a few minutes.'
  expect(await host.loading?.()).toBe(note)
  // The tool shows it as the call's live output, then makes the call.
  const shown: string[] = []
  const speak = vi.fn(async () => ({ model: 'speech', files: [] }))
  await speakTool({ speech: { ...host, speak } }).invoke(
    { text: 'Hello' },
    { toolCallId: 'call-1', progress: (text) => shown.push(text) },
  )
  expect(shown).toEqual([`${note}\n`])
  expect(speak).toHaveBeenCalledOnce()
  // A hosted model is never asked about.
  config = { BAZILION_SPEECH_MODEL: 'xai:tts', XAI_API_KEY: 'xai-key' }
  fetcher.mockClear()
  expect(await createSpeechHost(options()).loading?.()).toBeNull()
  expect(fetcher).not.toHaveBeenCalled()
})
