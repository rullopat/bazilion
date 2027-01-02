// BAZ-148: a llama-swap server's models sorted by what its listing says each makes, and each media
// call sent to the route the listing gives, against a stand-in server that answers as Gufo does.
// BAZ-158: its selectors, each a chat model that is what all the models behind it are.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { imageRoute } from '../../src/core/image-generation-config.ts'
import {
  chatNames,
  describesModels,
  firstChatModel,
  firstModelFor,
  isSwapListing,
  listedReasoning,
  listedSelector,
  modelKind,
  offeredFor,
  reasoningFacts,
  settingOf,
  settingsFor,
  sortListing,
} from '../../src/core/llama-swap.ts'
import { audioRoute, speechRoute, videoRoute } from '../../src/core/media-routes.ts'
import { transcriptionRoute } from '../../src/core/transcription-config.ts'
import { requestImages } from '../../src/lib/image-generation.ts'
import { answersLoaded, loadingNote } from '../../src/lib/llama-swap.ts'
import { generateAudio } from '../../src/lib/media/audio.ts'
import { listVoices, synthesize } from '../../src/lib/media/speech.ts'
import { checkVideoRequest, generateVideo } from '../../src/lib/media/video.ts'
import { transcribeAudio } from '../../src/lib/transcription.ts'
import {
  listing,
  MP4,
  PNG,
  type SwapStandIn,
  selector,
  startSwap,
  WAV,
} from './llama-swap-server.ts'

let swap: SwapStandIn
let env: Record<string, string>
const noWait = async () => {}

beforeEach(async () => {
  swap = await startSwap()
  env = { LLAMA_SWAP_URL: swap.url }
})
afterEach(async () => {
  await swap.stop()
})

function ready<T extends { ready: boolean }>(chosen: T): Extract<T, { ready: true }> {
  if (!chosen.ready) throw new Error('route not ready')
  return chosen as Extract<T, { ready: true }>
}

const sent = (path: string) => swap.received.filter((request) => request.path === path)

test('each model goes to what its listing says it makes, never by its name', () => {
  const sorted = sortListing(listing())
  expect(sorted.map((model) => [model.id, model.kind ?? null])).toEqual([
    ['qwen4-35b', 'chat'],
    ['qwen4-35b-1m', 'chat'],
    ['qwen-image-2.1-turbo', 'images'],
    ['qwen3-tts-customvoice', 'speech'],
    ['qwen3-tts-voicedesign', 'speech'],
    ['qwen3-tts-base', 'speech'],
    ['qwen3-asr', 'transcription'],
    ['minimax-h3', 'video'],
    ['yue2-3b', 'audio'],
    ['embeddinggemma-2', 'embeddings'],
    ['qwen3-reranker-0.6b', 'reranking'],
    // A decision model is sorted by what its listing says it is for (BAZ-167).
    ['qwen3guard-gen-4b', 'moderation'],
    ['pplx-decider-flash-v1.3', 'decisions'],
    // A text model with a task of its own is no chat model.
    ['unlimited-svg', 'svg'],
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
  // Those go where their way of speaking is asked for: Voice design, Voice cloning (BAZ-167).
  expect(sorted.map((model) => settingsFor(model))).toEqual([
    [],
    [],
    ['BAZILION_IMAGE_MODEL'],
    ['BAZILION_SPEECH_MODEL'],
    ['BAZILION_VOICE_DESIGN_MODEL'],
    ['BAZILION_VOICE_CLONING_MODEL'],
    ['BAZILION_TRANSCRIPTION_MODEL'],
    ['BAZILION_VIDEO_MODEL'],
    ['BAZILION_AUDIO_MODEL'],
    ['BAZILION_MEMORY_EMBEDDINGS'],
    ['BAZILION_MEMORY_RERANKER'],
    ['BAZILION_MODERATION_MODEL'],
    ['BAZILION_DECISIONS_MODEL'],
    ['BAZILION_SVG_MODEL'],
  ])
  expect(sorted.find((model) => model.id === 'pplx-decider-flash-v1.3')?.questions).toEqual([
    'noul',
    'choice',
    'score',
    'locate',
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

test('each use starts with the model its stack names for it, else with the first listed for it (BAZ-168)', () => {
  const sorted = sortListing(listing())
  expect(firstModelFor(sorted, 'images')).toEqual({ name: 'image', model: 'qwen-image-2.1-turbo' })
  expect(firstModelFor(sorted, 'audio')).toEqual({ name: 'music', model: 'yue2-3b' })
  expect(firstModelFor(sorted, 'voice-cloning')).toEqual({
    name: 'speech-clone',
    model: 'qwen3-tts-base',
  })
  // The second of the names a stack may give its safety model, where it gives that one.
  expect(firstModelFor(sorted, 'moderation')).toEqual({
    name: 'guard',
    model: 'qwen3guard-gen-4b',
  })
  expect(firstModelFor(sorted, 'embeddings')).toEqual({
    name: 'embed',
    model: 'embeddinggemma-2',
  })
  expect(firstModelFor(sorted, 'reranking')).toEqual({
    name: 'rerank',
    model: 'qwen3-reranker-0.6b',
  })
  expect(settingOf('reranking')).toBe('BAZILION_MEMORY_RERANKER')
  expect(settingOf('voice-design')).toBe('BAZILION_VOICE_DESIGN_MODEL')

  const speech = (id: string, aliases: string[], voices: string[]) => ({
    id,
    architecture: { input_modalities: ['text'], output_modalities: ['audio'] },
    meta: { llamaswap: { type: 'model', aliases, multi_gufo: { modality: 'tts', voices } } },
  })
  const plain = sortListing({
    data: [
      // Named `speech` by its stack, and it speaks in no voice that has a name: the name is
      // taken only for a model the listing says is for that use.
      speech('describes', ['speech'], ['voice-design']),
      speech('first-voices', [], ['ada']),
      speech('second-voices', [], ['ben']),
    ],
  })
  expect(firstModelFor(plain, 'speech')).toEqual({ name: 'first-voices', model: 'first-voices' })
  expect(firstModelFor(plain, 'voice-design')).toEqual({ name: 'describes', model: 'describes' })
  // Nothing the listing has is for it.
  expect(firstModelFor(plain, 'video')).toBeUndefined()
  expect(firstModelFor(plain, 'embeddings')).toBeUndefined()

  // A name the use's setting does not take is no model to start with: the next listed is, and
  // with no other there is none.
  const oneWord = (name: string) => !/\s/.test(name)
  const spaced = [speech('first voices', [], ['ada']), speech('second-voices', [], ['ben'])]
  expect(firstModelFor(sortListing({ data: spaced }), 'speech', oneWord)).toEqual({
    name: 'second-voices',
    model: 'second-voices',
  })
  expect(
    firstModelFor(sortListing({ data: spaced.slice(0, 1) }), 'speech', oneWord),
  ).toBeUndefined()
  expect(firstModelFor(sorted, 'images', (name) => name !== 'image')).toEqual({
    name: 'qwen-image-2.1-turbo',
    model: 'qwen-image-2.1-turbo',
  })
})

test('a setting chooses a llama-swap model by name, ready with no key, at the server it names', () => {
  expect(videoRoute({ ...env, BAZILION_VIDEO_MODEL: 'llama-swap:minimax-h3' })).toMatchObject({
    ready: true,
    modelId: 'minimax-h3',
    route: { id: 'llama-swap:minimax-h3', provider: 'llama-swap', model: 'minimax-h3' },
    server: { url: swap.url, root: swap.url.replace(/\/v1$/, ''), headers: {} },
  })
  // A key, when llama-swap asks for one, goes with every request.
  expect(
    speechRoute({ ...env, LLAMA_SWAP_API_KEY: 'k-1', BAZILION_SPEECH_MODEL: 'llama-swap:speech' }),
  ).toMatchObject({ ready: true, server: { headers: { authorization: 'Bearer k-1' } } })
  expect(imageRoute({ BAZILION_IMAGE_MODEL: 'llama-swap:image' }, false)).toMatchObject({
    ready: true,
    provider: 'llama-swap',
    modelId: 'image',
    server: { url: 'http://127.0.0.1:9931/v1' },
  })
  expect(transcriptionRoute({ BAZILION_TRANSCRIPTION_MODEL: 'llama-swap:' })).toMatchObject({
    ready: false,
  })
})

test('a picture is drawn at the listed route, and pictures to start from go to its edits route', async () => {
  const route = ready(imageRoute({ ...env, BAZILION_IMAGE_MODEL: 'llama-swap:image' }, false))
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
  const gone = ready(imageRoute({ ...env, BAZILION_IMAGE_MODEL: 'llama-swap:sketch' }, false))
  await expect(requestImages(gone, 'A boat', [], signal, { codex })).rejects.toThrow(
    'llama-swap does not list sketch now',
  )
  const chat = ready(imageRoute({ ...env, BAZILION_IMAGE_MODEL: 'llama-swap:chat' }, false))
  await expect(requestImages(chat, 'A boat', [], signal, { codex })).rejects.toThrow(
    'llama-swap lists chat, but not as a model that draws pictures',
  )
})

test('speech has the named voices of its model, and is read out as WAV', async () => {
  const chosen = ready(speechRoute({ ...env, BAZILION_SPEECH_MODEL: 'llama-swap:speech' }))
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

test('a speech model set from a terminal whose listing names no voice is asked as before', async () => {
  // A server that says which of its models speak and not in which voices: Setup offers none of
  // them for Speech, and one chosen by hand is asked all the same, with the voices its server
  // answers with. A voice described or cloned has a setting of its own, which goes by the
  // listing (BAZ-167).
  const models: unknown[] = swap.listed.data
  models.push({
    id: 'older-speech',
    architecture: { input_modalities: ['text'], output_modalities: ['audio'] },
    capabilities: { audio_speech: true },
    meta: {
      llamaswap: {
        type: 'model',
        aliases: [],
        multi_gufo: { modality: 'tts', kind: 'Text to speech', route: '/v1/audio/speech' },
      },
    },
    status: { value: 'unloaded' },
  })
  const offered = sortListing(swap.listed).filter((model) => offeredFor(model, 'speech'))
  expect(offered.map((model) => model.id)).toEqual(['qwen3-tts-customvoice'])
  const chosen = ready(speechRoute({ ...env, BAZILION_SPEECH_MODEL: 'llama-swap:older-speech' }))
  expect((await listVoices(chosen)).map((voice) => voice.id)).toEqual(['aiden', 'serena', 'vivian'])
  expect(sent('/v1/audio/voices').at(-1)?.search).toBe('?model=older-speech')
  expect(await synthesize(chosen, 'Good morning.', undefined)).toMatchObject({
    mimeType: 'audio/wav',
  })
  expect(sent('/v1/audio/speech').at(-1)?.json).toEqual({
    model: 'older-speech',
    input: 'Good morning.',
    voice: 'aiden',
    response_format: 'wav',
  })
})

test('a recording is transcribed with its times, as OpenAI asks for them', async () => {
  const route = ready(
    transcriptionRoute({ ...env, BAZILION_TRANSCRIPTION_MODEL: 'llama-swap:transcribe' }),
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
  const video = swap.listed.data.find((model) => model.id === 'minimax-h3')
  if (video) video.meta.llamaswap.multi_gufo.route = '/upstream/minimax-h3/v1/videos'
  const chosen = ready(videoRoute({ ...env, BAZILION_VIDEO_MODEL: 'llama-swap:video' }))
  // The server says what its model takes: nothing is refused here.
  expect(() =>
    checkVideoRequest(chosen.route, { prompt: 'x', seconds: 99, shape: 'square' }),
  ).not.toThrow()
  swap.looks = 2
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
  const chosen = ready(audioRoute({ ...env, BAZILION_AUDIO_MODEL: 'llama-swap:music' }))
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
  ).rejects.toThrow("llama-swap's yue2-3b makes no sounds that loop")
})

test('a tool says the model is loading first only when llama-swap says it is not loaded', async () => {
  const value = 'llama-swap:speech'
  swap.running = ['qwen4-35b']
  expect(await loadingNote(value, env)).toBe(
    'llama-swap is loading speech first, which takes from seconds to a few minutes.',
  )
  swap.running = ['qwen4-35b', 'qwen3-tts-customvoice']
  expect(await loadingNote(value, env)).toBeNull()
  // llama-swap names running models by their ids; a setting may name one by an alias.
  expect(await loadingNote('llama-swap:tts-1', env)).toBeNull()
  swap.running = []
  expect(await loadingNote('llama-swap:tts-1', env)).toBe(
    'llama-swap is loading tts-1 first, which takes from seconds to a few minutes.',
  )
  // A model it does not list is said when it is called, not here.
  expect(await loadingNote('llama-swap:sketch', env)).toBeNull()
  // A server that does not say, or a model that is not llama-swap's: nothing is said.
  swap.running = null
  expect(await loadingNote(value, env)).toBeNull()
  expect(await loadingNote('elevenlabs:eleven_v4', env)).toBeNull()
})

test('a request loads nothing only when llama-swap says a model the name stands for is loaded', async () => {
  // The listing states every model's window, loaded or not: which run is what `/running` says.
  swap.running = ['qwen4-35b']
  expect(await answersLoaded('qwen4-35b', env)).toBe(true)
  // By an alias too: llama-swap names running models by their ids.
  expect(await answersLoaded('chat', env)).toBe(true)
  expect(await answersLoaded('qwen4-35b-1m', env)).toBe(false)
  expect(await answersLoaded('chat-1m', env)).toBe(false)

  // A selector is answered by the model its strategy takes: `fit` and `warm` take one that is
  // loaded before one they would load, `pin` always the first.
  swap.selectors = [
    selector('at-least-small', ['chat', 'qwen4-35b-1m']),
    selector('at-least-large', ['qwen4-35b-1m']),
    selector('warm', ['qwen4-35b-1m', 'chat'], {}, 'warm'),
    selector('first', ['qwen4-35b-1m', 'chat'], {}, 'pin'),
    // By how busy each is, which nothing here says, and a strategy Bazilion does not know.
    selector('by-load', ['chat', 'qwen4-35b-1m'], {}, 'spillover'),
    selector('newer', ['chat'], {}, 'a-later-strategy'),
    // Not of chat models alone: nothing says which model would answer.
    selector('with-embedder', ['chat', 'embed']),
  ]
  expect(await answersLoaded('at-least-small', env)).toBe(true)
  expect(await answersLoaded('at-least-large', env)).toBe(false)
  expect(await answersLoaded('warm', env)).toBe(true)
  expect(await answersLoaded('first', env)).toBe(false)
  expect(await answersLoaded('by-load', env)).toBe(false)
  expect(await answersLoaded('newer', env)).toBe(false)
  expect(await answersLoaded('with-embedder', env)).toBe(false)
  swap.running = ['qwen4-35b-1m']
  expect(await answersLoaded('at-least-small', env)).toBe(true)
  expect(await answersLoaded('at-least-large', env)).toBe(true)
  expect(await answersLoaded('first', env)).toBe(true)
  expect(await answersLoaded('by-load', env)).toBe(false)
  expect(await answersLoaded('chat', env)).toBe(false)

  // A name the server does not list is asked for as it is.
  swap.running = ['a-model-of-its-own']
  expect(await answersLoaded('a-model-of-its-own', env)).toBe(true)
  expect(await answersLoaded('another', env)).toBe(false)

  // A server that does not say which models run, or does not answer: nothing is loaded on a guess.
  swap.running = null
  expect(await answersLoaded('qwen4-35b', env)).toBe(false)
  expect(await answersLoaded('qwen4-35b', { LLAMA_SWAP_URL: 'http://127.0.0.1:9/v1' })).toBe(false)
  const gone = new AbortController()
  gone.abort()
  swap.running = ['qwen4-35b']
  expect(await answersLoaded('qwen4-35b', env, { signal: gone.signal })).toBe(false)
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

/** A chat model as llama-swap lists one: what it reads, its window, its levels and its default. */
const chatModel = (
  id: string,
  said: { window?: number; reads?: string[]; efforts?: string[]; standard?: string } = {},
  aliases: string[] = [],
) => ({
  id,
  // One whose configuration states nothing is listed with nothing: a chat model, as any server's.
  ...(said.reads
    ? { architecture: { input_modalities: said.reads, output_modalities: ['text'] } }
    : {}),
  ...(said.window ? { context_window: said.window } : {}),
  ...(said.efforts ? { reasoning: { supported_efforts: said.efforts } } : {}),
  meta: {
    llamaswap: {
      type: 'model',
      ...(aliases.length > 0 ? { aliases } : {}),
      ...(said.standard ? { multi_gufo: { reasoning_default: said.standard } } : {}),
    },
  },
})

const small = chatModel('small', {
  window: 32_768,
  reads: ['text'],
  efforts: ['none', 'low', 'high'],
  standard: 'high',
})
const middle = chatModel(
  'middle',
  {
    window: 262_144,
    reads: ['text', 'image'],
    efforts: ['none', 'low', 'medium', 'high'],
    standard: 'high',
  },
  ['chat'],
)
const large = chatModel('large', {
  window: 524_288,
  reads: ['text', 'image'],
  efforts: ['low', 'high', 'max'],
  standard: 'high',
})
const embedder = {
  id: 'embedder',
  architecture: { input_modalities: ['text'] },
  capabilities: { embeddings: true },
  meta: { llamaswap: { type: 'model' } },
}

const sortedAs = (body: { data: unknown[] }, id: string) =>
  sortListing(body).find((model) => model.id === id)

test('a selector is a chat model: as small as its smallest model, with what all of them share', () => {
  const body = {
    data: [
      // llama-swap lists by name: a selector can come before the models it stands for.
      selector('at-least-middle', ['chat', 'large'], { name: 'Middle or larger' }),
      selector('at-least-small', ['small', 'middle', 'large'], {
        name: 'Small or larger',
        description: 'A small model, or a larger one that is loaded.',
      }),
      embedder,
      large,
      middle,
      small,
    ],
  }
  const sorted = sortListing(body)
  // The models first, then the selectors: a new connection never starts with one.
  expect(sorted.map((model) => [model.id, model.kind ?? null])).toEqual([
    ['embedder', 'embeddings'],
    ['large', 'chat'],
    ['middle', 'chat'],
    ['small', 'chat'],
    ['at-least-middle', 'chat'],
    ['at-least-small', 'chat'],
  ])
  expect(firstChatModel(sorted)).toBe('chat')
  expect(firstChatModel(sorted.filter((model) => model.id !== 'middle'))).toBe('large')
  // The next request may go to any of them: the smallest window, pictures only when all read
  // them, the levels all of them have, and their default where it is the same and one of those.
  expect(sortedAs(body, 'at-least-small')).toEqual({
    id: 'at-least-small',
    selector: true,
    kind: 'chat',
    aliases: [],
    also: [],
    voices: [],
    name: 'Small or larger',
    description: 'A small model, or a larger one that is loaded.',
    oneOf: ['small', 'middle', 'large'],
    strategy: 'fit',
    window: 32_768,
    images: false,
    reasoning: { levels: ['low', 'high'], standard: 'high', each: true },
  })
  // A model named by another name it has is that model, by its own name.
  expect(sortedAs(body, 'at-least-middle')).toMatchObject({
    name: 'Middle or larger',
    oneOf: ['middle', 'large'],
    window: 262_144,
    images: true,
    reasoning: { levels: ['low', 'high'], standard: 'high', each: true },
  })
  expect(sortedAs(body, 'at-least-middle')).not.toHaveProperty('description')
  // Asked by its name, a selector is found; a model is none.
  expect(listedSelector(body, 'at-least-small')?.oneOf).toEqual(['small', 'middle', 'large'])
  expect(listedSelector(body, 'small')).toBeUndefined()
  expect(listedSelector(body, 'chat')).toBeUndefined()
  expect(listedSelector(body, 'nobody')).toBeUndefined()
  expect(listedSelector(null, 'at-least-small')).toBeUndefined()
})

test('the reasoning levels of a selector are the ones every model behind it has', () => {
  const thinks = (id: string, efforts: string[], standard?: string) =>
    chatModel(id, { window: 8_192, reads: ['text'], efforts, ...(standard ? { standard } : {}) })
  const shared = (...models: ReturnType<typeof chatModel>[]) =>
    sortedAs(
      {
        data: [
          ...models,
          selector(
            'any',
            models.map((model) => model.id),
          ),
        ],
      },
      'any',
    )?.reasoning
  // Defaults that differ are nobody's default; one that not all of them have neither.
  expect(shared(thinks('a', ['low', 'high'], 'low'), thinks('b', ['low', 'high'], 'high'))).toEqual(
    { levels: ['low', 'high'], each: true },
  )
  expect(shared(thinks('a', ['low', 'max'], 'max'), thinks('b', ['low', 'max'], 'max'))).toEqual({
    levels: ['low', 'max'],
    standard: 'max',
    each: true,
  })
  // Sharing `off` alone is sharing none: a level an Agent is set to would be `off` on each of
  // them. Each then answers at its own default, and Setup says that they reason.
  const none = shared(thinks('a', ['none', 'low'], 'low'), thinks('b', ['none', 'high'], 'high'))
  expect(none).toEqual({ levels: [], each: true })
  expect(reasoningFacts(none)).toEqual({ reasoning: true, reasoningLevels: [] })
  expect(shared(thinks('a', ['low']), thinks('b', ['high']))).toEqual({ levels: [], each: true })
  // Models that do not reason share that.
  const plain = shared(thinks('a', ['none']), thinks('b', []))
  expect(plain).toEqual({ levels: [] })
  expect(reasoningFacts(plain)).toEqual({ reasoning: false, reasoningLevels: [] })
  // One that does not say its levels shares none with the others: no level is sent, and the menu
  // says so. Where none of them says, nothing is known, as of a model that does not say.
  const silent = (id: string) => chatModel(id, { window: 8_192 })
  expect(shared(thinks('a', ['low', 'high']), silent('b'))).toEqual({ levels: [], each: true })
  expect(shared(silent('a'), thinks('b', ['low', 'high']))).toEqual({ levels: [], each: true })
  expect(shared(silent('a'), silent('b'))).toBeUndefined()
  expect(reasoningFacts(undefined)).toEqual({})
})

test('a selector says only what every model behind it says', () => {
  const body = {
    data: [
      small,
      large,
      embedder,
      chatModel('silent'),
      chatModel('no-window', { reads: ['text', 'image'], efforts: ['low'] }),
      selector('with-silent', ['small', 'silent']),
      selector('with-no-window', ['large', 'no-window']),
      selector('twice', ['small', 'small']),
      selector('with-embedder', ['small', 'embedder']),
      selector('with-missing', ['small', 'gone']),
      selector('of-selectors', ['with-silent', 'small']),
      selector('of-nothing', []),
      { id: 'no-targets', meta: { llamaswap: { type: 'selector' } } },
    ],
  }
  // A model that states nothing: no window and no pictures are said for the two, and no level
  // is shared with it.
  expect(sortedAs(body, 'with-silent')).toEqual({
    id: 'with-silent',
    selector: true,
    kind: 'chat',
    // A chat model on no word of the listing, and so is a name that may answer with it.
    assumed: true,
    aliases: [],
    also: [],
    voices: [],
    oneOf: ['small', 'silent'],
    strategy: 'fit',
    reasoning: { levels: [], each: true },
  })
  expect(sortedAs(body, 'with-no-window')).toMatchObject({
    oneOf: ['large', 'no-window'],
    images: true,
    reasoning: { levels: ['low'], each: true },
  })
  expect(sortedAs(body, 'with-no-window')).not.toHaveProperty('window')
  expect(sortedAs(body, 'with-no-window')).not.toHaveProperty('assumed')
  expect(sortedAs(body, 'silent')).toMatchObject({ kind: 'chat', assumed: true })
  expect(sortedAs(body, 'small')).not.toHaveProperty('assumed')
  // The names the listing says are for chat: none that it says nothing of.
  const said = chatNames(sortListing(body))
  expect(said).toEqual(expect.arrayContaining(['small', 'large', 'no-window', 'with-no-window']))
  expect(said).not.toContain('silent')
  expect(said).not.toContain('with-silent')
  expect(said).not.toContain('embedder')
  // A connection starts with one the listing says is a chat model, wherever it is listed.
  expect(firstChatModel(sortListing({ data: [chatModel('silent'), small] }))).toBe(small.id)
  expect(firstChatModel(sortListing({ data: [chatModel('silent')] }))).toBe('silent')
  expect(sortedAs(body, 'twice')).toMatchObject({ oneOf: ['small'], window: 32_768 })
  // One that stands for a model that does not chat, for one the server does not list, for another
  // selector or for nothing is none of Bazilion's kinds: it is not offered, and stays a selector.
  for (const id of ['with-embedder', 'with-missing', 'of-selectors', 'of-nothing', 'no-targets']) {
    const none = { id, selector: true, aliases: [], also: [], voices: [] }
    expect(sortedAs(body, id)).toEqual(none)
    expect(listedSelector(body, id)).toEqual(none)
  }
})

test('another name llama-swap lists beside its model is that model, not one more', () => {
  const alias = (id: string, modelID: string) => ({
    ...chatModel(id, { window: 262_144, reads: ['text', 'image'] }),
    meta: { llamaswap: { type: 'alias', modelID } },
  })
  // Listed with its model (`includeAliasesInList`): the model's own entry names it already.
  expect(
    sortListing({ data: [alias('chat', 'middle'), middle] }).map((model) => [
      model.id,
      model.aliases,
    ]),
  ).toEqual([['middle', ['chat']]])
  // Listed without its model, which the stack keeps out of the list: it is what there is.
  expect(
    sortListing({ data: [alias('chat', 'hidden'), small] }).map((model) => [
      model.id,
      model.kind,
      model.window,
    ]),
  ).toEqual([
    ['chat', 'chat', 262_144],
    ['small', 'chat', 32_768],
  ])
})

test('a model that calls tools or reasons is a chat model on the listing’s own word, and only one it says nothing of is assumed', () => {
  const entry = (id: string, said: Record<string, unknown> = {}) => ({
    id,
    meta: { llamaswap: { type: 'model', aliases: [] } },
    ...said,
  })
  // As llama-swap lists a model whose configuration states that much and no modality, before it
  // has loaded it: `capabilities` without `architecture`, or a `reasoning` block alone.
  const body = {
    data: [
      entry('calls-tools', { capabilities: { function_calling: true } }),
      entry('reasons', { reasoning: { mandatory: false, supported_efforts: ['low', 'high'] } }),
      entry('reasons-plainly', { reasoning: { mandatory: true } }),
      entry('silent'),
      entry('embedder', { capabilities: { embeddings: true } }),
      entry('reranker', { capabilities: { reranker: true } }),
      // What it makes is said, and is nothing Bazilion has a use for: tools do not make it chat.
      entry('shapes', {
        architecture: { input_modalities: ['text'], output_modalities: ['mesh'] },
        capabilities: { function_calling: true },
      }),
      // A flag of something else alone says no kind.
      entry('flagged', { capabilities: { vision: true } }),
    ],
  }
  const sorted = sortListing(body)
  const of = (id: string) => sorted.find((model) => model.id === id)
  for (const id of ['calls-tools', 'reasons', 'reasons-plainly']) {
    expect(of(id)).toMatchObject({ kind: 'chat' })
    expect(of(id)).not.toHaveProperty('assumed')
  }
  expect(of('reasons')).toMatchObject({ reasoning: { levels: ['low', 'high'] } })
  expect(of('silent')).toMatchObject({ kind: 'chat', assumed: true })
  expect(of('embedder')).toMatchObject({ kind: 'embeddings' })
  expect(of('reranker')).toMatchObject({ kind: 'reranking' })
  expect(of('shapes')).not.toHaveProperty('kind')
  expect(of('flagged')).not.toHaveProperty('kind')
  // Ticked with the rest: what the listing says is a chat model, and not the one it is silent on.
  expect(chatNames(sorted)).toEqual(['calls-tools', 'reasons', 'reasons-plainly'])
  expect(firstChatModel(sorted)).toBe('calls-tools')
})

test('a name with blanks around it is none of what the server offers: it could not be asked for as it is', () => {
  const chat = (id: string, aliases: string[] = []) => ({
    id,
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    meta: { llamaswap: { type: 'model', aliases } },
  })
  const sorted = sortListing({
    data: [
      chat('first ', ['one']),
      chat(' second'),
      chat('third', ['chat ', 'three', ' ', '']),
      {
        id: 'sd-xl-turbo ',
        architecture: { input_modalities: ['text'], output_modalities: ['image'] },
        meta: { llamaswap: { type: 'model', aliases: [] } },
      },
      selector('either', ['first ', 'third']),
    ],
  })
  expect(sorted.map((model) => [model.id, model.aliases])).toEqual([
    ['third', ['three']],
    ['either', []],
  ])
  // A selector of a model that is not offered stands for one the server does not list: no kind.
  expect(sorted.find((model) => model.id === 'either')).not.toHaveProperty('kind')
  expect(chatNames(sorted)).toEqual(['third', 'three'])
  expect(firstModelFor(sorted, 'images')).toBeUndefined()
  // A blank inside a name is another matter: the model is listed, and a setting refuses it.
  expect(sortListing({ data: [chat('two words')] }).map((model) => model.id)).toEqual(['two words'])
})

test('a list is llama-swap’s by its own details, whether or not it says what its models are for', () => {
  // A stack that describes nothing: llama-swap's all the same, with every model a chat model.
  const bare = {
    data: [
      {
        id: 'one',
        object: 'model',
        owned_by: 'llama-swap',
        meta: { llamaswap: { type: 'model' } },
      },
      selector('either', ['one', 'two']),
      {
        id: 'two',
        object: 'model',
        owned_by: 'llama-swap',
        meta: { llamaswap: { type: 'model' } },
      },
    ],
  }
  expect(isSwapListing(bare)).toBe(true)
  expect(describesModels(bare)).toBe(false)
  expect(sortListing(bare).map((model) => [model.id, model.kind, model.oneOf])).toEqual([
    ['one', 'chat', undefined],
    ['two', 'chat', undefined],
    ['either', 'chat', ['one', 'two']],
  ])
  expect(isSwapListing(listing())).toBe(true)
  expect(describesModels(listing())).toBe(true)
  // llama.cpp's own list, and any other server's, has none of them.
  const llamaCpp = {
    data: [{ id: 'one', object: 'model', owned_by: 'llamacpp', meta: { n_ctx: 8_192 } }],
  }
  expect(isSwapListing(llamaCpp)).toBe(false)
  expect(isSwapListing({ data: [{ id: 'one', meta: { llamaswap: null } }] })).toBe(false)
  expect(isSwapListing({ data: [] })).toBe(false)
  expect(isSwapListing(null)).toBe(false)
})
