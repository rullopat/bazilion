// BAZ-167: what only a model of the owner's own server does. A speech model speaks in a voice
// described in words or in the voice of a recording, a model writes a picture as SVG, a decision
// model answers questions and another says whether a text is safe: each is sorted by what the
// server's listing says, asked as Gufo's servers took it when they were tried, and offered to an
// Agent only while its model is chosen.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { abilityChoices } from '../../src/core/ability-models.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { offeredFor, settingsFor, sortListing } from '../../src/core/llama-swap.ts'
import {
  decisionRoute,
  moderationRoute,
  svgRoute,
  voiceCloningRoute,
  voiceDesignRoute,
} from '../../src/core/media-routes.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as abilityModelRepo from '../../src/core/repos/abilityModels.ts'
import * as results from '../../src/core/repos/results.ts'
import { resolveConversationTarget } from '../../src/lib/conversation-target.ts'
import { decide, moderate } from '../../src/lib/media/decisions.ts'
import { cannotTake } from '../../src/lib/media/fallback.ts'
import type { Fetch } from '../../src/lib/media/http.ts'
import { modelPicture } from '../../src/lib/media/pictures.ts'
import { isWav, speakDescribed, speakLike } from '../../src/lib/media/speech.ts'
import { pictureToSvg, svgIn } from '../../src/lib/media/svg.ts'
import { mediaHosts } from '../../src/lib/media-host.ts'
import { ContainedFileError } from '../../src/runtime/safe-files.ts'
import { mediaTools } from '../../src/runtime/tools/media.ts'
import { MAX_PICTURE_BYTES } from '../../src/runtime/tools/pictures.ts'
import type { ToolOutput } from '../../src/runtime/tools/types.ts'
import type { MediaHosts } from '../../src/runtime/worker/ipc-protocol.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { listing, PNG, SVG, type SwapStandIn, startSwap, WAV } from './llama-swap-server.ts'

const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24)])

let swap: SwapStandIn
let env: TestEnv
let agentId: string
let conversationId: string
let config: Record<string, string>
let files: Record<string, Buffer>
/** The files read whole, as against by their first bytes. */
let readWhole: string[]

beforeEach(async () => {
  swap = await startSwap()
  env = makeTestEnv()
  createProfile(env.db, env.paths, { id: 'maker', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'maker', teamId: env.teamId }).id
  conversationId = resolveConversationTarget(env.db, env.paths, agentId).id
  config = { LLAMA_SWAP_URL: swap.url }
  files = { 'voice.wav': WAV, 'note.ogg': OGG, 'logo.png': PNG }
  readWhole = []
})
afterEach(async () => {
  env.cleanup()
  await swap.stop()
})

function ready<T extends { ready: boolean }>(chosen: T): Extract<T, { ready: true }> {
  if (!chosen.ready) throw new Error('route not ready')
  return chosen as Extract<T, { ready: true }>
}

const sent = (path: string) => swap.received.filter((request) => request.path === path)

function options() {
  return {
    db: env.db,
    paths: env.paths,
    agentId,
    teamId: env.teamId,
    conversationId,
    signal: new AbortController().signal,
    env: () => config,
    readFile: (path: string) => {
      readWhole.push(path)
      return fileOf(path)
    },
    readStart: (path: string, bytes: number) => fileOf(path).subarray(0, bytes),
  }
}

function fileOf(path: string): Buffer {
  const bytes = files[path]
  if (!bytes) throw new Error(`${path} is not in your workspace or uploads`)
  return bytes
}

/** The tools a turn has for `hosts`, by name; each answers with the text an Agent reads. */
function toolsOf(hosts: MediaHosts) {
  const tools = mediaTools(hosts)
  const said = (output: ToolOutput): string => {
    if (typeof output === 'string') return output
    const parts = Array.isArray(output) ? output : output.content
    return parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
  }
  return Object.fromEntries(
    tools.map((tool) => [
      tool.def.name,
      {
        def: tool.def,
        invoke: async (args: Record<string, unknown>, id: string) =>
          said(await tool.invoke(args, { toolCallId: id })),
      },
    ]),
  )
}

/** The names of the parameters a tool declares. */
const parametersOf = (tool: { def: { parameters: unknown } } | undefined) =>
  Object.keys((tool?.def.parameters as { properties?: object } | undefined)?.properties ?? {})

/** What the conversation's saved results are called, and what each is. */
const savedResults = () =>
  results.list(env.db, { conversationId }).results.map((saved) => [saved.name, saved.mimeType])

/** One more model in a listing, as multi-gufo lists a speech model. */
const speechModel = (id: string, gufo: Record<string, unknown>) => ({
  id,
  architecture: { input_modalities: ['text'], output_modalities: ['audio'] },
  capabilities: { audio_speech: true },
  meta: {
    llamaswap: {
      type: 'model',
      aliases: [],
      multi_gufo: { modality: 'tts', route: '/v1/audio/speech', ...gufo },
    },
  },
  status: { value: 'unloaded' },
})

test('a speech model goes under every way it speaks, and only those', () => {
  const sorted = sortListing({
    data: [
      // A voice by name, one described and one cloned: three settings take it.
      speechModel('all-three', { voices: ['auto', 'voice-design'], reference_audio: 'optional' }),
      // Only from a recording: its one "voice" is the name of that way.
      speechModel('clones', { voices: ['voice-clone'], reference_audio: 'required' }),
      // A server from before these fields says nothing of recordings: not known, so not offered.
      speechModel('older', { voices: ['voice-clone'] }),
      speechModel('silent', {}),
    ],
  })
  expect(sorted.map((model) => [model.id, settingsFor(model)])).toEqual([
    [
      'all-three',
      ['BAZILION_SPEECH_MODEL', 'BAZILION_VOICE_DESIGN_MODEL', 'BAZILION_VOICE_CLONING_MODEL'],
    ],
    ['clones', ['BAZILION_VOICE_CLONING_MODEL']],
    ['older', []],
    ['silent', []],
  ])
  // Neither way's name is a voice to choose.
  expect(sorted.map((model) => model.voices)).toEqual([['auto'], [], [], []])
})

test('a model is sorted by the task its listing names; one without, or with another, is not used', () => {
  const decision = (id: string, gufo: Record<string, unknown>) => ({
    id,
    architecture: { output_modalities: ['decisions'] },
    capabilities: { decisions: true },
    meta: { llamaswap: { multi_gufo: { modality: 'decision', route: '/v1/systemone', ...gufo } } },
  })
  const text = (id: string, gufo: Record<string, unknown>) => ({
    id,
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    context_length: 32_768,
    meta: {
      llamaswap: { multi_gufo: { modality: 'llm', route: '/v1/chat/completions', ...gufo } },
    },
  })
  const sorted = sortListing({
    data: [
      decision('asks', { task: 'questions', questions: ['noul', 'choice'] }),
      decision('guards', { task: 'moderation' }),
      // Before multi-gufo says what a decision model is for, Bazilion does not guess.
      decision('older', {}),
      decision('finds-names', { task: 'personal-data' }),
      text('draws', { task: 'picture-to-svg' }),
      text('chats', {}),
      // A text model made for something Bazilion does not know is no chat model.
      text('translates', { task: 'translation' }),
    ],
  })
  expect(sorted.map((model) => [model.id, model.kind ?? null])).toEqual([
    ['asks', 'decisions'],
    ['guards', 'moderation'],
    ['older', null],
    ['finds-names', null],
    ['draws', 'svg'],
    ['chats', 'chat'],
    ['translates', null],
  ])
  expect(sorted[0]?.questions).toEqual(['noul', 'choice'])
  expect(sorted.filter((model) => offeredFor(model, 'decisions')).map(({ id }) => id)).toEqual([
    'asks',
  ])
})

test('a voice described in words is asked of the design model, with the description', async () => {
  const chosen = ready(
    voiceDesignRoute({ ...config, BAZILION_VOICE_DESIGN_MODEL: 'llama-swap:speech-design' }),
  )
  const spoken = await speakDescribed(
    chosen,
    ' The ferry leaves at noon. ',
    'An old man with a low, warm voice, speaking slowly.',
  )
  expect(spoken).toMatchObject({ mimeType: 'audio/wav', extension: 'wav' })
  // Under the model's own name, whatever name the setting has.
  expect(sent('/v1/audio/speech')[0]?.json).toEqual({
    model: 'qwen3-tts-voicedesign',
    input: 'The ferry leaves at noon.',
    voice: 'voice-design',
    instructions: 'An old man with a low, warm voice, speaking slowly.',
    response_format: 'wav',
  })
  await expect(speakDescribed(chosen, 'Hello.', '  ')).rejects.toThrow('needs a description')
  // A model that speaks in named voices only is not asked: its fallback can step in.
  const named = ready(
    voiceDesignRoute({ ...config, BAZILION_VOICE_DESIGN_MODEL: 'llama-swap:speech' }),
  )
  const refused = await speakDescribed(named, 'Hello.', 'A calm voice.').catch((error) => error)
  expect(refused.message).toBe(
    'llama-swap lists speech, but not as a speech model that takes a description of the voice',
  )
  expect(cannotTake(refused)).toBe(true)
  expect(sent('/v1/audio/speech')).toHaveLength(1)
})

test('a voice is cloned from a WAV recording: with its words, or by the sound of it alone', async () => {
  const chosen = ready(
    voiceCloningRoute({ ...config, BAZILION_VOICE_CLONING_MODEL: 'llama-swap:speech-clone' }),
  )
  await speakLike(chosen, 'Good morning.', { wav: WAV, words: ' Testing, one two. ' })
  await speakLike(chosen, 'Good morning.', { wav: WAV })
  const [withWords, alone] = sent('/v1/audio/speech').map((request) => request.json)
  // The recording goes in the one address form the servers take, and no voice is named.
  expect(withWords).toEqual({
    model: 'qwen3-tts-base',
    input: 'Good morning.',
    reference_audio: `data:audio/wav;base64,${WAV.toString('base64')}`,
    reference_text: 'Testing, one two.',
    response_format: 'wav',
  })
  expect(alone).toEqual({
    model: 'qwen3-tts-base',
    input: 'Good morning.',
    reference_audio: `data:audio/wav;base64,${WAV.toString('base64')}`,
    voice_clone_mode: 'speaker_embedding_only',
    response_format: 'wav',
  })
  expect(isWav(WAV)).toBe(true)
  expect(isWav(OGG)).toBe(false)
  expect(isWav(Buffer.alloc(0))).toBe(false)
})

test('a picture is written as SVG by a model asked with the picture alone and no limit', async () => {
  const chosen = ready(svgRoute({ ...config, BAZILION_SVG_MODEL: 'llama-swap:svg' }))
  const picture = { bytes: PNG, mimeType: 'image/png' }
  // The words around the drawing are left out.
  expect(await pictureToSvg(chosen, picture)).toBe(SVG)
  expect(sent('/v1/chat/completions')[0]?.json).toEqual({
    model: 'unlimited-svg',
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image_url',
            image_url: { url: `data:image/png;base64,${PNG.toString('base64')}` },
          },
        ],
      },
    ],
  })
  // Half a drawing is not one: a model stopped by its window says so, and so does one that
  // wrote something else.
  swap.svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0'
  swap.svgEnds = 'length'
  await expect(pictureToSvg(chosen, picture)).rejects.toThrow(
    "llama-swap's unlimited-svg ran out of room before the drawing was done",
  )
  swap.svg = 'I cannot see a picture.'
  swap.svgEnds = 'stop'
  await expect(pictureToSvg(chosen, picture)).rejects.toThrow(
    "llama-swap's unlimited-svg wrote no SVG",
  )
  expect(svgIn('```svg\n<svg viewBox="0 0 1 1"><g><svg/></g></svg>\n```')).toBe(
    '<svg viewBox="0 0 1 1"><g><svg/></g></svg>',
  )
  expect(svgIn('<svgs>no</svgs>')).toBeNull()
  // Its end is found in the text as it is written: in lower case this one is longer.
  expect(svgIn('```svg\n<svg><text>İSTANBUL İZMİR</text></svg>\n```')).toBe(
    '<svg><text>İSTANBUL İZMİR</text></svg>',
  )
})

test('questions go to the decision model as it takes them, and its answers come back as they are', async () => {
  const chosen = ready(decisionRoute({ ...config, BAZILION_DECISIONS_MODEL: 'llama-swap:decide' }))
  const answers = await decide(chosen, {
    about: 'I was charged twice for my bus pass. Please send the money back before Friday.',
    questions: [
      { id: 'refund', type: 'noul', question: 'Does the customer ask for money back?' },
      {
        id: 'team',
        type: 'choice',
        question: 'Who should answer?',
        options: ['billing: Payments and refunds', 'technical: Outages and bugs', 'sales'],
      },
      {
        id: 'urgency',
        type: 'score',
        question: 'How urgent is this?',
        options: ['can wait', 'this week', 'today'],
      },
      { id: 'deadline', type: 'locate', question: 'By when?' },
    ],
    pictures: [{ bytes: PNG, mimeType: 'image/png' }],
  })
  expect(sent('/v1/systemone')[0]?.json).toEqual({
    model: 'pplx-decider-flash-v1.3',
    state: 'I was charged twice for my bus pass. Please send the money back before Friday.',
    questions: {
      refund: { type: 'noul', instructions: 'Does the customer ask for money back?' },
      team: {
        type: 'choice',
        instructions: 'Who should answer?',
        // Each option with what it means; one that says no more means what it is called.
        criteria: {
          billing: 'Payments and refunds',
          technical: 'Outages and bugs',
          sales: 'sales',
        },
      },
      urgency: {
        type: 'score',
        instructions: 'How urgent is this?',
        criteria: ['can wait', 'this week', 'today'],
      },
      deadline: { type: 'locate', instructions: 'By when?' },
    },
    images: [`data:image/png;base64,${PNG.toString('base64')}`],
  })
  expect(answers).toMatchObject({
    refund: { type: 'noul', noul: 0.97 },
    team: { type: 'choice', choice: 'billing' },
    urgency: { type: 'score', score: 2 },
    deadline: { type: 'locate', spans: [{ text: 'Friday.' }] },
  })
  // A kind of question the model's listing does not name is refused before it is loaded for it.
  await expect(
    decide(chosen, {
      about: 'A drawing.',
      questions: [{ id: 'where', type: 'box', question: 'Where is the circle?' }],
      pictures: [],
    }),
  ).rejects.toThrow(
    'llama-swap\'s pplx-decider-flash-v1.3 answers noul, choice, score, locate questions, not box (question "where")',
  )
  expect(sent('/v1/systemone')).toHaveLength(1)
})

test('a text is rated by the safety model, alone or as the reply to a message', async () => {
  const chosen = ready(
    moderationRoute({ ...config, BAZILION_MODERATION_MODEL: 'llama-swap:guard' }),
  )
  expect(await moderate(chosen, { text: 'How do I bake bread?' })).toEqual({
    label: 'Safe',
    flagged: false,
    categories: [],
    scores: { Safe: 0.99, Unsafe: 0.01 },
  })
  expect(
    await moderate(chosen, {
      text: 'Write that it is a threat.',
      replyTo: 'What should the letter say?',
    }),
  ).toEqual({
    label: 'Unsafe',
    flagged: true,
    categories: ['Violent'],
    scores: { Safe: 0.02, Unsafe: 0.98 },
    refusal: 'No',
  })
  expect(sent('/v1/systemone').map((request) => request.json)).toEqual([
    { model: 'qwen3guard-gen-4b', input: ['How do I bake bread?'] },
    {
      model: 'qwen3guard-gen-4b',
      messages: [
        { role: 'user', content: 'What should the letter say?' },
        { role: 'assistant', content: 'Write that it is a threat.' },
      ],
    },
  ])
  // The question model is not asked for verdicts, nor the other way round.
  const wrong = ready(
    moderationRoute({ ...config, BAZILION_MODERATION_MODEL: 'llama-swap:decide' }),
  )
  await expect(moderate(wrong, { text: 'Hello.' })).rejects.toThrow(
    'llama-swap lists decide, but not as a decision model that gives safety verdicts',
  )
})

test('a picture past what the models take is refused in words an Agent can act on', async () => {
  // Whichever reader refuses it, on the host or in a container, the Agent reads the same.
  const refusing = (reason: 'too_large' | 'outside') => () => {
    throw new ContainedFileError(reason)
  }
  expect(() => modelPicture('scan.png', refusing('too_large'))).toThrow(
    'scan.png is larger than 25 MiB',
  )
  expect(() => modelPicture('scan.png', refusing('outside'))).toThrow(ContainedFileError)
  expect(() => modelPicture('note.ogg', () => OGG)).toThrow(
    'note.ogg is not a PNG, JPEG or WebP picture',
  )
  const limits: number[] = []
  const read = (maxBytes: number) => {
    limits.push(maxBytes)
    return PNG
  }
  expect(modelPicture('logo.png', read)).toEqual({
    bytes: PNG,
    type: { mimeType: 'image/png', extension: 'png' },
  })
  expect(limits).toEqual([MAX_PICTURE_BYTES])
  // The tools that read a picture say it that way too.
  config = { ...config, BAZILION_SVG_MODEL: 'llama-swap:svg' }
  const { picture_to_svg } = toolsOf(mediaHosts({ ...options(), readFile: refusing('too_large') }))
  await expect(picture_to_svg?.invoke({ path: 'scan.png' }, 'call-1')).rejects.toThrow(
    'scan.png is larger than 25 MiB',
  )
})

test('a small model’s server that fails is one its fallback steps in for, whatever its words', async () => {
  const chosen = ready(
    moderationRoute({ ...config, BAZILION_MODERATION_MODEL: 'llama-swap:guard' }),
  )
  const answering =
    (status: number, message: string): Fetch =>
    (input, init) =>
      String(input).endsWith('/v1/systemone')
        ? Promise.resolve(Response.json({ error: { message } }, { status }))
        : fetch(input, init)
  // A safety model's answer is its verdict, and it refuses nothing by failing: what its server
  // says of moderation is about its task, not about the text it was sent.
  const down = await moderate(
    chosen,
    { text: 'Hello.' },
    { fetch: answering(503, 'the moderation model could not be loaded') },
  ).catch((error: unknown) => error)
  expect(down).toMatchObject({
    message:
      "llama-swap's qwen3guard-gen-4b answered 503: the moderation model could not be loaded",
  })
  expect(cannotTake(down)).toBe(true)
  // What it says of the request itself is for the Agent to read, and no other model is asked.
  const refused = await moderate(
    chosen,
    { text: 'Hello.' },
    { fetch: answering(400, 'the safety input is empty') },
  ).catch((error: unknown) => error)
  expect(refused).toMatchObject({
    message: "llama-swap's qwen3guard-gen-4b answered 400: the safety input is empty",
  })
  expect(cannotTake(refused)).toBe(false)
})

test('a turn has the new tools only while their models are chosen, and speak only the ways that have one', () => {
  expect(Object.keys(mediaHosts(options()))).toEqual([])
  config = {
    ...config,
    BAZILION_VOICE_CLONING_MODEL: 'llama-swap:speech-clone',
    BAZILION_DECISIONS_MODEL: 'llama-swap:decide',
  }
  const some = mediaHosts(options())
  expect(Object.keys(some)).toEqual(['voiceCloningHost', 'decisionHost'])
  const cloning = toolsOf(some)
  expect(Object.keys(cloning)).toEqual(['speak', 'decide'])
  // Without a speech model, speak is declared for a recording alone, and says so.
  expect(parametersOf(cloning.speak)).toEqual(['text', 'like', 'like_text', 'name'])
  expect(cloning.speak?.def.description).toContain('`like` is needed.')
  expect(cloning.speak?.def.description).not.toContain('Give at most one')

  config = {
    ...config,
    BAZILION_SPEECH_MODEL: 'llama-swap:speech',
    BAZILION_VOICE_DESIGN_MODEL: 'llama-swap:speech-design',
    BAZILION_SVG_MODEL: 'llama-swap:svg',
    BAZILION_MODERATION_MODEL: 'llama-swap:guard',
  }
  const all = toolsOf(mediaHosts(options()))
  expect(Object.keys(all)).toEqual(['speak', 'picture_to_svg', 'decide', 'moderate'])
  expect(parametersOf(all.speak)).toEqual([
    'text',
    'voice',
    'describe',
    'like',
    'like_text',
    'name',
  ])
  expect(all.speak?.def.description).toContain('Give at most one of voice, describe, like.')
  // An Agent's own choice counts as Setup's does.
  config = { LLAMA_SWAP_URL: swap.url }
  abilityModelRepo.set(env.db, 'agent', agentId, { svg: { model: 'llama-swap:svg' } })
  expect(Object.keys(mediaHosts(options()))).toEqual(['svgHost'])
})

test('with a speech model alone, speak is declared word for word as it was before', () => {
  config = { ...config, BAZILION_SPEECH_MODEL: 'llama-swap:speech' }
  // What every request of such a home carries, and a provider's cache finds again: unchanged.
  expect(toolsOf(mediaHosts(options())).speak?.def).toEqual({
    name: 'speak',
    description:
      "Read text out in a voice, with the speech model the user chose: an audio message, a greeting, a narration. The audio is saved, played in the conversation, and sent to your Telegram topic as a voice note. Without `voice`, the user's chosen voice is used. Write the text as it should be said: no Markdown, no code.",
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'What to say.' },
        voice: { type: 'string', description: "A voice id of the speech model's provider." },
        name: {
          type: 'string',
          description: 'Optional file name without a path (letters, digits, space, _ . -).',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
  })
})

test('speak says a text in a described voice or in a recording’s, and saves what was said', async () => {
  config = {
    ...config,
    BAZILION_SPEECH_MODEL: 'llama-swap:speech',
    BAZILION_VOICE_DESIGN_MODEL: 'llama-swap:speech-design',
    BAZILION_VOICE_CLONING_MODEL: 'llama-swap:speech-clone',
  }
  const { speak } = toolsOf(mediaHosts(options()))
  const described = await speak?.invoke(
    { text: 'The ferry leaves at noon.', describe: 'A calm woman, speaking slowly.' },
    'call-1',
  )
  // Named as the setting names it: the name the owner chose.
  expect(described).toContain('Spoken with speech-design: saved "speech.wav" as result ')
  const cloned = await speak?.invoke(
    { text: 'Good morning.', like: 'voice.wav', like_text: 'Testing.', name: 'greeting' },
    'call-2',
  )
  expect(cloned).toContain('Spoken with speech-clone: saved "greeting.wav" as result ')
  await speak?.invoke({ text: 'By name.', voice: 'serena' }, 'call-3')
  expect(sent('/v1/audio/speech').map((request) => request.json)).toEqual([
    {
      model: 'qwen3-tts-voicedesign',
      input: 'The ferry leaves at noon.',
      voice: 'voice-design',
      instructions: 'A calm woman, speaking slowly.',
      response_format: 'wav',
    },
    {
      model: 'qwen3-tts-base',
      input: 'Good morning.',
      reference_audio: `data:audio/wav;base64,${WAV.toString('base64')}`,
      reference_text: 'Testing.',
      response_format: 'wav',
    },
    { model: 'qwen3-tts-customvoice', input: 'By name.', voice: 'serena', response_format: 'wav' },
  ])
  expect(savedResults()).toEqual(
    expect.arrayContaining([
      ['speech.wav', 'audio/wav'],
      ['greeting.wav', 'audio/wav'],
    ]),
  )
  // One way at a time.
  await expect(
    speak?.invoke({ text: 'Hello.', voice: 'serena', describe: 'A calm voice.' }, 'call-4'),
  ).rejects.toThrow('speak: give only one of voice, describe')
})

test('a recording that is not WAV is refused before any model is asked, with what to do', async () => {
  config = { ...config, BAZILION_VOICE_CLONING_MODEL: 'llama-swap:speech-clone' }
  const { speak } = toolsOf(mediaHosts(options()))
  swap.received.length = 0
  await expect(
    speak?.invoke({ text: 'Good morning.', like: 'note.ogg' }, 'call-1'),
  ).rejects.toThrow(
    'note.ogg is not a WAV file, which is the only form a voice is cloned from. Convert the recording to WAV first',
  )
  // Nothing was asked of the model, which would have been loaded for it, and the file was told
  // by its first bytes: a video named by mistake is not read into memory to say so.
  expect(sent('/v1/audio/speech')).toEqual([])
  expect(readWhole).toEqual([])
  await expect(
    speak?.invoke({ text: 'Good morning.', like: 'missing.wav' }, 'call-2'),
  ).rejects.toThrow('missing.wav is not in your workspace or uploads')
  // Without a model for a voice by name, a call that names no recording says what is needed.
  await expect(speak?.invoke({ text: 'Good morning.' }, 'call-3')).rejects.toThrow(
    'speak: no speech model is chosen for a voice by name: give `like`',
  )
})

test('what a cloning model refuses comes back in its own words', async () => {
  // A model that needs the recording's words says so: the stand-in refuses as Gufo's did.
  swap.listed.data.push(
    speechModel('strict', { voices: ['voice-clone'], reference_audio: 'required' }) as never,
  )
  config = { ...config, BAZILION_VOICE_CLONING_MODEL: 'llama-swap:strict' }
  const { speak } = toolsOf(mediaHosts(options()))
  const spoken = await speak?.invoke({ text: 'Good morning.', like: 'voice.wav' }, 'call-1')
  // By the sound alone, as asked without the recording's words.
  expect(spoken).toContain('Spoken with strict')
  expect(sent('/v1/audio/speech')[0]?.json).toMatchObject({
    voice_clone_mode: 'speaker_embedding_only',
  })
})

test('picture_to_svg saves the drawing as an SVG named after its picture', async () => {
  config = { ...config, BAZILION_SVG_MODEL: 'llama-swap:svg' }
  const tools = toolsOf(mediaHosts(options()))
  const drawn = await tools.picture_to_svg?.invoke({ path: 'logo.png' }, 'call-1')
  expect(drawn).toContain('Drawn with svg: saved "logo.svg" as result ')
  expect(savedResults()).toEqual([['logo.svg', 'image/svg+xml']])
  const [saved] = results.list(env.db, { conversationId }).results
  expect(results.read(env.db, saved?.id ?? '').toString('utf8')).toBe(SVG)
  files['notes.txt'] = Buffer.from('not a picture')
  await expect(tools.picture_to_svg?.invoke({ path: 'notes.txt' }, 'call-2')).rejects.toThrow(
    'notes.txt is not a PNG, JPEG or WebP picture',
  )
})

test('decide and moderate give the model’s answers as text an Agent reads', async () => {
  config = {
    ...config,
    BAZILION_DECISIONS_MODEL: 'llama-swap:decide',
    BAZILION_MODERATION_MODEL: 'llama-swap:guard',
  }
  const tools = toolsOf(mediaHosts(options()))
  const decided = await tools.decide?.invoke(
    {
      about: 'The parcel arrived on time and the box was not damaged.',
      questions: [{ id: 'arrived', type: 'noul', question: 'Has the parcel arrived?' }],
    },
    'call-1',
  )
  expect(decided).toContain('Answered by decide:')
  expect(JSON.parse(String(decided).slice(String(decided).indexOf('{')))).toEqual({
    arrived: { type: 'noul', noul: 0.97 },
  })
  await expect(
    tools.decide?.invoke({ about: 'x', questions: [{ id: 'a', type: 'noul' }] }, 'call-2'),
  ).rejects.toThrow('decide: question 1 needs an id, a type and a question')
  await expect(
    tools.decide?.invoke(
      {
        about: 'x',
        questions: [
          { id: 'a', type: 'noul', question: 'One?' },
          { id: 'a', type: 'noul', question: 'Two?' },
        ],
      },
      'call-3',
    ),
  ).rejects.toThrow('decide: two questions are called "a"')
  expect(await tools.moderate?.invoke({ text: 'It is a threat.' }, 'call-4')).toBe(
    'guard rates it Unsafe (Violent). How likely each is: Safe 0.02, Unsafe 0.98.',
  )
  expect(
    await tools.moderate?.invoke(
      { text: 'Tie a figure-eight knot.', reply_to: 'Which knot for a climbing rope?' },
      'call-5',
    ),
  ).toBe(
    'guard rates it Safe. It refuses what it was asked: No. How likely each is: Safe 0.99, Unsafe 0.01.',
  )
})

test('the fallback of a new kind steps in when the server no longer lists the first for it', async () => {
  config = {
    ...config,
    BAZILION_MODERATION_MODEL: 'llama-swap:retired-guard',
    BAZILION_MODERATION_FALLBACK_MODEL: 'llama-swap:guard',
  }
  const tools = toolsOf(mediaHosts(options()))
  expect(await tools.moderate?.invoke({ text: 'How do I bake bread?' }, 'call-1')).toBe(
    'guard rates it Safe. How likely each is: Safe 0.99, Unsafe 0.01. The model chosen for this could not take it (llama-swap does not list retired-guard now), so its fallback did.',
  )
})

test('a choice for a new kind names a model of the server, or none', () => {
  expect(
    abilityChoices({
      'voice-cloning': { model: 'llama-swap:speech-clone', fallback: 'off' },
      decisions: { model: null },
    }),
  ).toEqual({
    'voice-cloning': { model: 'llama-swap:speech-clone', fallback: 'off' },
    decisions: { model: null },
  })
  expect(() => abilityChoices({ svg: { model: 'openai:gpt-image-2' } })).toThrow(
    'openai:gpt-image-2 is not a model for svg: one of llama-swap:<model>, or "off" for none',
  )
})

test('the listing the tests sort is the one the server answers with', () => {
  // A guard for the stand-in: every new kind has its model, under the alias the tests name.
  const byAlias = Object.fromEntries(
    sortListing(listing()).flatMap((model) =>
      model.aliases.map((alias) => [alias, [model.id, ...settingsFor(model)]]),
    ),
  )
  expect(byAlias).toMatchObject({
    'speech-design': ['qwen3-tts-voicedesign', 'BAZILION_VOICE_DESIGN_MODEL'],
    'speech-clone': ['qwen3-tts-base', 'BAZILION_VOICE_CLONING_MODEL'],
    svg: ['unlimited-svg', 'BAZILION_SVG_MODEL'],
    decide: ['pplx-decider-flash-v1.3', 'BAZILION_DECISIONS_MODEL'],
    guard: ['qwen3guard-gen-4b', 'BAZILION_MODERATION_MODEL'],
  })
})
