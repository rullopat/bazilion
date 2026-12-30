// BAZ-148: a multi-gufo server's models sorted by what its listing says each makes, and each media
// call sent to the route the listing gives, against a stand-in server that answers as Gufo does.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { imageRoute } from '../../src/core/image-generation-config.ts'
import { audioRoute, speechRoute, videoRoute } from '../../src/core/media-routes.ts'
import {
  firstChatModel,
  listedReasoning,
  modelKind,
  offeredFor,
  settingFor,
  sortListing,
} from '../../src/core/multi-gufo.ts'
import { transcriptionRoute } from '../../src/core/transcription-config.ts'
import { requestImages } from '../../src/lib/image-generation.ts'
import { generateAudio } from '../../src/lib/media/audio.ts'
import { listVoices, synthesize } from '../../src/lib/media/speech.ts'
import { checkVideoRequest, generateVideo } from '../../src/lib/media/video.ts'
import { loadingNote } from '../../src/lib/multi-gufo.ts'
import { transcribeAudio } from '../../src/lib/transcription.ts'
import { type GufoStandIn, listing, MP4, PNG, startGufo, WAV } from './multi-gufo-server.ts'

let gufo: GufoStandIn
let env: Record<string, string>
const noWait = async () => {}

beforeEach(async () => {
  gufo = await startGufo()
  env = { MULTI_GUFO_URL: gufo.url }
})
afterEach(async () => {
  await gufo.stop()
})

function ready<T extends { ready: boolean }>(chosen: T): Extract<T, { ready: true }> {
  if (!chosen.ready) throw new Error('route not ready')
  return chosen as Extract<T, { ready: true }>
}

const sent = (path: string) => gufo.received.filter((request) => request.path === path)

test('each model goes to what its listing says it makes, never by its name', () => {
  const sorted = sortListing(listing())
  expect(sorted.map((model) => [model.id, model.kind ?? null])).toEqual([
    ['qwen4-35b', 'chat'],
    ['qwen4-35b-1m', 'chat'],
    ['qwen-image-2.1-turbo', 'images'],
    ['qwen3-tts-customvoice', 'speech'],
    ['qwen3-tts-voicedesign', 'speech'],
    ['qwen3-asr', 'transcription'],
    ['minimax-h3', 'video'],
    ['yue2-3b', 'audio'],
    ['embeddinggemma-2', 'embeddings'],
    ['qwen3-reranker-0.6b', 'reranking'],
    // Safety verdicts are none of Bazilion's kinds.
    ['qwen3guard-gen-4b', null],
  ])
  // A chat model's window is in the listing, loaded or not; its other names are its aliases.
  expect(sorted.slice(0, 2).map((model) => [model.window, model.aliases])).toEqual([
    [524_288, ['chat', 'qwen4']],
    [1_048_576, ['chat-1m']],
  ])
  // A speech model is offered under Speech only with a voice it names; one described in words or
  // cloned from a recording needs more.
  const speech = sorted.filter((model) => offeredFor(model, 'speech')).map((model) => model.id)
  expect(speech).toEqual(['qwen3-tts-customvoice'])
  expect(sorted.find((model) => model.id === 'qwen3-tts-voicedesign')?.voices).toEqual([])
  expect(sorted.map((model) => settingFor(model) ?? null)).toEqual([
    null,
    null,
    'BAZILION_IMAGE_MODEL',
    'BAZILION_SPEECH_MODEL',
    null,
    'BAZILION_TRANSCRIPTION_MODEL',
    'BAZILION_VIDEO_MODEL',
    'BAZILION_AUDIO_MODEL',
    'BAZILION_MEMORY_EMBEDDINGS',
    'BAZILION_MEMORY_RERANKER',
    null,
  ])
  // The chat model a new connection starts with: `chat`, which follows the model the stack gives
  // that name; else the first chat model.
  expect(firstChatModel(sorted)).toBe('chat')
  expect(
    firstChatModel(
      sortListing({
        data: [
          {
            id: 'small',
            architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          },
          {
            id: 'qwen4-35b',
            architecture: { input_modalities: ['text'], output_modalities: ['text'] },
            meta: { llamaswap: { aliases: ['chat'] } },
          },
        ],
      }),
    ),
  ).toBe('chat')
  expect(
    firstChatModel(
      sortListing({
        data: [
          {
            id: 'small',
            architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          },
        ],
      }),
    ),
  ).toBe('small')
  // A listing that says nothing of its models lists chat models, as any local server's does.
  expect(modelKind({ id: 'anything' } as never)).toBe('chat')
  // A chat model that also reads audio stays a chat model; one that only hears transcribes.
  expect(
    modelKind({
      architecture: { input_modalities: ['text', 'audio', 'image'], output_modalities: ['text'] },
    }),
  ).toBe('chat')
  expect(
    modelKind({
      architecture: { input_modalities: ['text', 'audio'], output_modalities: ['text'] },
      capabilities: { audio_transcriptions: true },
      meta: { llamaswap: { multi_gufo: { modality: 'asr' } } },
    }),
  ).toBe('transcription')
  expect(
    modelKind({ architecture: { input_modalities: ['audio'], output_modalities: ['text'] } }),
  ).toBe('transcription')
  // An image model that reads no text (an upscaler) is not one that draws from a prompt.
  expect(
    modelKind({
      architecture: { input_modalities: ['image', 'video'], output_modalities: ['image', 'video'] },
    }),
  ).toBeUndefined()
})

test('a setting chooses a multi-gufo model by name, ready with no key, at the server it names', () => {
  expect(videoRoute({ ...env, BAZILION_VIDEO_MODEL: 'multi-gufo:minimax-h3' })).toMatchObject({
    ready: true,
    modelId: 'minimax-h3',
    route: { id: 'multi-gufo:minimax-h3', provider: 'multi-gufo', model: 'minimax-h3' },
    server: { url: gufo.url, root: gufo.url.replace(/\/v1$/, ''), headers: {} },
  })
  // A key, when llama-swap asks for one, goes with every request.
  expect(
    speechRoute({ ...env, MULTI_GUFO_API_KEY: 'k-1', BAZILION_SPEECH_MODEL: 'multi-gufo:speech' }),
  ).toMatchObject({ ready: true, server: { headers: { authorization: 'Bearer k-1' } } })
  expect(imageRoute({ BAZILION_IMAGE_MODEL: 'multi-gufo:image' }, false)).toMatchObject({
    ready: true,
    provider: 'multi-gufo',
    modelId: 'image',
    server: { url: 'http://127.0.0.1:9931/v1' },
  })
  expect(transcriptionRoute({ BAZILION_TRANSCRIPTION_MODEL: 'multi-gufo:' })).toMatchObject({
    ready: false,
  })
})

test('a picture is drawn at the listed route, and pictures to start from go to its edits route', async () => {
  const route = ready(imageRoute({ ...env, BAZILION_IMAGE_MODEL: 'multi-gufo:image' }, false))
  const signal = new AbortController().signal
  const codex = { connected: () => false, accessToken: async () => '' }
  const [drawn] = await requestImages(route, 'A paper boat on a pond', [], signal, { codex })
  expect(Buffer.from(drawn as string, 'base64')).toEqual(PNG)
  // A setting that names a model by an alias goes to the model the alias names now.
  expect(sent('/v1/images/generations')[0]?.json).toEqual({
    model: 'qwen-image-2.1-turbo',
    prompt: 'A paper boat on a pond',
    n: 1,
  })
  const reference = { bytes: PNG, mimeType: 'image/png', name: 'boat.png' }
  await requestImages(route, 'The same boat at night', [reference], signal, { codex })
  const form = sent('/v1/images/edits')[0]?.form
  expect(form?.get('model')).toBe('qwen-image-2.1-turbo')
  expect(form?.get('prompt')).toBe('The same boat at night')
  expect(form?.getAll('image[]')).toHaveLength(1)
})

test('a model the server no longer lists, or lists as another kind, is said in words', async () => {
  const signal = new AbortController().signal
  const codex = { connected: () => false, accessToken: async () => '' }
  const gone = ready(imageRoute({ ...env, BAZILION_IMAGE_MODEL: 'multi-gufo:sketch' }, false))
  await expect(requestImages(gone, 'A boat', [], signal, { codex })).rejects.toThrow(
    'multi-gufo does not list sketch now',
  )
  const chat = ready(imageRoute({ ...env, BAZILION_IMAGE_MODEL: 'multi-gufo:chat' }, false))
  await expect(requestImages(chat, 'A boat', [], signal, { codex })).rejects.toThrow(
    'multi-gufo lists chat, but not as a model that draws pictures',
  )
})

test('speech has the named voices of its model, and is read out as WAV', async () => {
  const chosen = ready(speechRoute({ ...env, BAZILION_SPEECH_MODEL: 'multi-gufo:speech' }))
  // The server's own list, without the voices made from a recording.
  expect((await listVoices(chosen)).map((voice) => voice.id)).toEqual(['aiden', 'serena', 'vivian'])
  expect(sent('/v1/audio/voices')[0]?.search).toBe('?model=qwen3-tts-customvoice')
  const spoken = await synthesize(chosen, 'Good morning.', undefined)
  expect(spoken).toMatchObject({ mimeType: 'audio/wav', extension: 'wav' })
  expect(sent('/v1/audio/speech')[0]?.json).toEqual({
    model: 'qwen3-tts-customvoice',
    input: 'Good morning.',
    voice: 'aiden',
    response_format: 'wav',
  })
})

test('a recording is transcribed with its times, as OpenAI asks for them', async () => {
  const route = ready(
    transcriptionRoute({ ...env, BAZILION_TRANSCRIPTION_MODEL: 'multi-gufo:transcribe' }),
  )
  const transcript = await transcribeAudio(
    route,
    { bytes: WAV, mimeType: 'audio/wav', name: 'note.wav' },
    { timed: true },
  )
  expect(transcript).toEqual({
    text: 'Hello there. See you soon.',
    lines: [
      { start: 0, text: 'Hello there.' },
      { start: 1.2, text: 'See you soon.' },
    ],
  })
  const form = sent('/v1/audio/transcriptions')[0]?.form
  expect(form?.get('model')).toBe('qwen3-asr')
  expect(form?.get('response_format')).toBe('verbose_json')
  expect(form?.get('timestamp_granularities[]')).toBe('segment')
  expect(form?.get('file')).toBeInstanceOf(Blob)
})

test('a video is a job at llama-swap’s video route, asked about until it is done', async () => {
  // A listing from before multi-gufo 0.3.0 names the old route, which llama-swap does not follow:
  // another request could unload the model there and lose the video.
  const video = gufo.listed.data.find((model) => model.id === 'minimax-h3')
  if (video) video.meta.llamaswap.multi_gufo.route = '/upstream/minimax-h3/v1/videos'
  const chosen = ready(videoRoute({ ...env, BAZILION_VIDEO_MODEL: 'multi-gufo:video' }))
  // The server says what its model takes: nothing is refused here.
  expect(() =>
    checkVideoRequest(chosen.route, { prompt: 'x', seconds: 99, shape: 'square' }),
  ).not.toThrow()
  gufo.looks = 2
  const made = await generateVideo(
    chosen,
    { prompt: 'A paper boat drifting', seconds: 5, shape: 'landscape' },
    { pause: noWait },
  )
  expect(made).toEqual({ bytes: MP4, mimeType: 'video/mp4', extension: 'mp4' })
  expect(sent('/v1/videos')[0]?.json).toEqual({
    model: 'minimax-h3',
    prompt: 'A paper boat drifting',
    seconds: 5,
    size: '1344x768',
  })
  expect(sent('/v1/videos/job-1')).toHaveLength(3)
  expect(sent('/v1/videos/job-1/content')).toHaveLength(1)
})

test('music and sounds are jobs at the routes the listing gives; what it has no route for is refused', async () => {
  const chosen = ready(audioRoute({ ...env, BAZILION_AUDIO_MODEL: 'multi-gufo:music' }))
  const song = await generateAudio(
    chosen,
    { kind: 'music', prompt: 'Warm piano pop', lyrics: '[Verse]\nLa la', seconds: 60 },
    { pause: noWait },
  )
  expect(song).toMatchObject({ mimeType: 'audio/wav' })
  expect(sent('/upstream/yue2-3b/v1/audio/music')[0]?.json).toEqual({
    model: 'yue2-3b',
    prompt: 'Warm piano pop',
    lyrics: '[Verse]\nLa la',
    duration: 60,
    response_format: 'wav',
  })
  // An instrumental is a song without its lyrics.
  await generateAudio(
    chosen,
    { kind: 'music', prompt: 'Calm guitar', lyrics: 'Words', instrumental: true },
    { pause: noWait },
  )
  expect(sent('/upstream/yue2-3b/v1/audio/music')[1]?.json).not.toHaveProperty('lyrics')
  await generateAudio(chosen, { kind: 'sound', prompt: 'A door knock' }, { pause: noWait })
  expect(sent('/upstream/yue2-3b/v1/audio/sound-effects')).toHaveLength(1)
  await expect(
    generateAudio(chosen, { kind: 'sound', prompt: 'Rain', loop: true }, { pause: noWait }),
  ).rejects.toThrow("multi-gufo's yue2-3b makes no sounds that loop")
})

test('a tool says the model is loading first only when llama-swap says it is not loaded', async () => {
  const value = 'multi-gufo:speech'
  gufo.running = ['qwen4-35b']
  expect(await loadingNote(value, env)).toBe(
    'multi-gufo is loading speech first, which takes from seconds to a few minutes.',
  )
  gufo.running = ['qwen4-35b', 'qwen3-tts-customvoice']
  expect(await loadingNote(value, env)).toBeNull()
  // llama-swap names running models by their ids; a setting may name one by an alias.
  expect(await loadingNote('multi-gufo:tts-1', env)).toBeNull()
  gufo.running = []
  expect(await loadingNote('multi-gufo:tts-1', env)).toBe(
    'multi-gufo is loading tts-1 first, which takes from seconds to a few minutes.',
  )
  // A model it does not list is said when it is called, not here.
  expect(await loadingNote('multi-gufo:sketch', env)).toBeNull()
  // A server that does not say, or a model that is not multi-gufo's: nothing is said.
  gufo.running = null
  expect(await loadingNote(value, env)).toBeNull()
  expect(await loadingNote('elevenlabs:eleven_v4', env)).toBeNull()
})

test('a default reasoning is one of the levels the model has, or it is not known', () => {
  const said = (supported_efforts: unknown, reasoning_default?: unknown) =>
    listedReasoning({
      reasoning: { mandatory: false, supported_efforts },
      meta: { llamaswap: { multi_gufo: { reasoning_default } } },
    })
  expect(said(['low', 'high', 'max'], 'high')).toEqual({
    levels: ['low', 'high', 'max'],
    standard: 'high',
  })
  expect(said(['none', 'low'], 'none')).toEqual({ levels: ['off', 'low'], standard: 'off' })
  expect(said(['none', 'low'])).toEqual({ levels: ['off', 'low'] })
  expect(said(['none', 'low'], 'high')).toEqual({ levels: ['off', 'low'] })
  expect(said(undefined, 'high')).toBeUndefined()
  expect(listedReasoning(undefined)).toBeUndefined()
})
