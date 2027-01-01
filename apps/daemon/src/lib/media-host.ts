// The daemon side of the media tools (BAZ-095, BAZ-096, BAZ-167): it calls the chosen model with
// the keys it holds, saves what the model made as a result in the turn's conversation, and wakes
// the Agent when something made in the background is ready.

import type { MediaAbility } from '@bazilion/api-types'
import { agentAbility, voiceFor } from '../core/ability-models.ts'
import type { BazilionDb } from '../core/db/client.ts'
import {
  audioRoute,
  type ChosenRoute,
  decisionRoute,
  type MediaRouteDef,
  moderationRoute,
  speechRoute,
  svgRoute,
  videoRoute,
  voiceCloningRoute,
  voiceDesignRoute,
} from '../core/media-routes.ts'
import type { Paths } from '../core/paths.ts'
import * as results from '../core/repos/results.ts'
import { transcriptionRoute } from '../core/transcription-config.ts'
import { ContainedFileError } from '../runtime/safe-files.ts'
import type {
  AudioHost,
  DecisionHost,
  MediaHosts,
  MediaOutput,
  ModerationHost,
  SpeechHost,
  SvgHost,
  TranscriptionHost,
  VideoHost,
  VoiceCloningHost,
  VoiceDesignHost,
} from '../runtime/worker/ipc-protocol.ts'
import { askedOf, askingModel, type SaysCallModel } from './call-model.ts'
import { loadingNote } from './llama-swap.ts'
import { checkAudioRequest, generateAudio } from './media/audio.ts'
import { makeInBackground } from './media/background.ts'
import { decide, moderate } from './media/decisions.ts'
import {
  abilityReady,
  CannotTake,
  insteadNote,
  inTurn,
  type Pair,
  routePair,
} from './media/fallback.ts'
import { type Fetch, MEDIA_TYPE_BYTES, mediaType } from './media/http.ts'
import { modelPicture } from './media/pictures.ts'
import { isWav, type Spoken, speakDescribed, speakLike, synthesize } from './media/speech.ts'
import { pictureToSvg } from './media/svg.ts'
import { checkVideoRequest, generateVideo } from './media/video.ts'
import { timedText, transcribeAudio } from './transcription.ts'

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,119}$/
const MAX_PROMPT_BYTES = 8192

export interface MediaHostOptions {
  db: BazilionDb
  /** The home: what is made in the background is recorded in the Agent's folder until told. */
  paths: Paths
  agentId: string
  teamId: string
  /** The turn's conversation; what is saved is delivered in it. */
  conversationId: string
  /** The turn is one of a conversation with the owner (`Wake.forOwner`). */
  forOwner?: boolean
  signal: AbortSignal
  env: () => NodeJS.ProcessEnv
  /**
   * A file the Agent names, read as its file tools would (container paths in Docker), up to
   * `maxBytes` when given; throws when it is not one the Agent may read.
   */
  readFile: (path: string, maxBytes?: number) => Buffer
  /** The same file's first `bytes` alone, which say what kind of file it is. */
  readStart: (path: string, bytes: number) => Buffer
  /** Tests replace the network, and the wait between looks at a video job. */
  fetch?: Fetch
  pause?: (ms: number, signal?: AbortSignal) => Promise<void>
  /**
   * Says which model a call of the turn asks while it waits for it (BAZ-164); absent for a
   * helper, whose calls nothing shows.
   */
  asks?: SaysCallModel
}

function checkPrompt(prompt: unknown, tool: string): string {
  const text = typeof prompt === 'string' ? prompt.trim() : ''
  if (!text || Buffer.byteLength(text) > MAX_PROMPT_BYTES)
    throw new Error(`${tool} needs a prompt of at most 8 KiB`)
  return text
}

function checkName(name: unknown): string | undefined {
  if (name === undefined || name === '') return undefined
  if (typeof name !== 'string' || !SAFE_NAME.test(name))
    throw new Error(
      'The name must be a plain file name (letters, digits, space, _ . -; at most 120 characters)',
    )
  return name
}

/** Save one made file as a result of the tool call. */
function save(
  opts: MediaHostOptions,
  made: { bytes: Buffer; mimeType: string; extension: string },
  input: { toolCallId: string; name?: string | undefined },
  model: string,
  stem: string,
): MediaOutput['files'][number] {
  const base = (input.name ?? stem).replace(/\.[a-z0-9]{2,4}$/i, '')
  const saved = results.publish(opts.db, {
    teamId: opts.teamId,
    agentId: opts.agentId,
    conversationId: opts.conversationId,
    toolCallId: input.toolCallId,
    model: model,
    name: `${base}.${made.extension}`,
    mimeType: made.mimeType,
    bytes: made.bytes,
  })
  return { name: saved.name, mimeType: saved.mimeType, result: { resultId: saved.id } }
}

/** Make `what` past the end of the turn; the Agent is woken in the conversation when it ends. */
function inBackground(
  opts: MediaHostOptions,
  input: { toolCallId: string; what: string; model: string },
  make: (signal: AbortSignal) => Promise<{ files: MediaOutput['files']; note?: string }>,
): void {
  const { what, model } = input
  makeInBackground({
    paths: opts.paths,
    wake: `${what === 'video' ? 'video' : 'audio'}:${input.toolCallId}`,
    agentId: opts.agentId,
    conversationId: opts.conversationId,
    forOwner: opts.forOwner === true,
    what,
    model,
    make,
    done: ({ files, note }) => ({
      summary: `The ${what} you asked for is ready`,
      text: [
        `The ${what} is saved: ${files.map((file) => `"${file.name}" as result ${file.result.resultId}`).join(', ')}.${note ? ` ${note}` : ''}`,
        `Show it to the user with deliver_file and result set to ${files.map((file) => file.result.resultId).join(', then ')}, and say what it is.`,
      ].join('\n\n'),
    }),
    failed: (error) => ({
      summary: `The ${what} you asked for could not be made`,
      text: `${model} failed: ${(error instanceof Error ? error.message : String(error)).replace(/\.$/, '')}. Tell the user, and try again only if it is worth it.`,
    }),
  })
}

function readPicture(opts: MediaHostOptions, path: string): { bytes: Buffer; mimeType: string } {
  const { bytes, type } = modelPicture(path, (maxBytes) => opts.readFile(path, maxBytes))
  return { bytes, mimeType: type.mimeType }
}

/** The Agent's models for an ability as they are at this call (`agentAbility`). */
const modelsFor = (opts: MediaHostOptions, ability: MediaAbility, env = opts.env()) =>
  agentAbility(opts.db, opts.agentId, ability, env)

const noted = (instead: string | undefined) => {
  const note = insteadNote(instead)
  return note ? { note } : {}
}

/** What a tool says while the chosen model loads first (llama-swap's, BAZ-148); else null. */
function loading(opts: MediaHostOptions, ability: MediaAbility, signal?: AbortSignal) {
  const env = opts.env()
  return loadingNote(modelsFor(opts, ability, env).model, env, {
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    signal: signal ? AbortSignal.any([opts.signal, signal]) : opts.signal,
  })
}

export function createVideoHost(opts: MediaHostOptions): VideoHost {
  return {
    async generate(input) {
      const prompt = checkPrompt(input.prompt, 'video_generate')
      const name = checkName(input.name)
      const env = opts.env()
      const pair = routePair(modelsFor(opts, 'video', env), (model) => videoRoute(env, model))
      if ('reason' in pair) throw new Error(pair.reason)
      const image = input.image ? readPicture(opts, input.image) : undefined
      const request = {
        prompt,
        seconds: input.seconds,
        shape: input.shape,
        ...(image ? { image } : {}),
      }
      // Checked now, so a length or shape the model does not take is refused while the Agent
      // is still there to choose again.
      checkVideoRequest(pair.first.route, request)
      // A video takes minutes: always in the background, past the end of the turn.
      const model = pair.first.route.model
      inBackground(opts, { toolCallId: input.toolCallId, what: 'video', model }, async (signal) => {
        const { made, route, instead } = await inTurn(pair, (chosen) =>
          generateVideo(chosen, request, {
            signal,
            ...(opts.fetch ? { fetch: opts.fetch } : {}),
            ...(opts.pause ? { pause: opts.pause } : {}),
          }),
        )
        const named = { toolCallId: input.toolCallId, name }
        return {
          files: [save(opts, made, named, route.route.model, 'video')],
          ...noted(instead),
        }
      })
      return { model, files: [], pending: true }
    },
  }
}

export function createAudioHost(opts: MediaHostOptions): AudioHost {
  return {
    loading: (signal) => loading(opts, 'audio', signal),
    async generate(input, signal) {
      const prompt = checkPrompt(input.prompt, 'audio_generate')
      const name = checkName(input.name)
      const env = opts.env()
      const pair = routePair(modelsFor(opts, 'audio', env), (model) => audioRoute(env, model))
      if ('reason' in pair) throw new Error(pair.reason)
      const request = {
        kind: input.kind,
        prompt,
        ...(input.lyrics ? { lyrics: input.lyrics } : {}),
        ...(input.instrumental ? { instrumental: true } : {}),
        ...(input.seconds !== undefined ? { seconds: input.seconds } : {}),
        ...(input.loop ? { loop: true } : {}),
      }
      checkAudioRequest(pair.first.route, request)
      const what = input.kind === 'sound' ? 'sound' : 'music'
      // `says`: the turn waits for it, so its line names the model meanwhile.
      const make = async (callSignal?: AbortSignal, says?: SaysCallModel) => {
        const { made, route, instead } = await inTurn(pair, (chosen) =>
          askingModel(
            says,
            input.toolCallId,
            askedOf(chosen.route.model, chosen),
            () =>
              generateAudio(chosen, request, {
                ...(opts.fetch ? { fetch: opts.fetch } : {}),
                ...(callSignal ? { signal: callSignal } : {}),
                ...(opts.pause ? { pause: opts.pause } : {}),
              }),
            opts.fetch,
          ),
        )
        const { model } = route.route
        return {
          model,
          files: [save(opts, made, { toolCallId: input.toolCallId, name }, model, what)],
          ...(made.words ? { words: made.words } : {}),
          ...noted(instead),
        }
      }
      if (!input.background) {
        return make(signal ? AbortSignal.any([opts.signal, signal]) : opts.signal, opts.asks)
      }
      // In the background: the turn goes on, and the end of the turn does not stop it.
      const { model } = pair.first.route
      inBackground(opts, { toolCallId: input.toolCallId, what, model }, (stop) => make(stop))
      return { model, files: [], pending: true }
    },
  }
}

/** What a turn's call and the turn itself stop: either ends the request. */
const stops = (opts: MediaHostOptions, signal?: AbortSignal) =>
  signal ? AbortSignal.any([opts.signal, signal]) : opts.signal

/** What a call to a provider takes besides what it asks: the turn's stop, a test's network. */
const asking = (opts: MediaHostOptions, signal?: AbortSignal) => ({
  ...(opts.fetch ? { fetch: opts.fetch } : {}),
  signal: stops(opts, signal),
})

type ReadyRoute = Extract<ChosenRoute<MediaRouteDef>, { ready: true }>

/**
 * What one `speak` call saves, whichever way it was told its voice: the text said by the model of
 * `pair` or its fallback, as a result of the call.
 */
async function spoken<R extends ReadyRoute>(
  opts: MediaHostOptions,
  pair: Pair<R | { ready: false; reason: string }> | { reason: string },
  input: { toolCallId: string; text: string; name?: string },
  say: (chosen: R, text: string, isFallback: boolean) => Promise<Spoken>,
): Promise<MediaOutput> {
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  if (!text) throw new Error('speak needs text to say')
  const name = checkName(input.name)
  if ('reason' in pair) throw new Error(pair.reason)
  const { made, route, instead } = await inTurn(pair, (chosen, isFallback) =>
    askingModel(
      opts.asks,
      input.toolCallId,
      askedOf(chosen.route.model, chosen),
      () => say(chosen as R, text, isFallback),
      opts.fetch,
    ),
  )
  const { model } = route.route
  return {
    model,
    files: [save(opts, made, { toolCallId: input.toolCallId, name }, model, 'speech')],
    ...noted(instead),
  }
}

export function createSpeechHost(opts: MediaHostOptions): SpeechHost {
  return {
    loading: (signal) => loading(opts, 'speech', signal),
    async speak(input, signal) {
      const env = opts.env()
      return spoken(
        opts,
        routePair(modelsFor(opts, 'speech', env), (model) => speechRoute(env, model)),
        input,
        // A voice named for the chosen model is none of its fallback's.
        (chosen, text, isFallback) =>
          synthesize(
            chosen,
            text,
            (isFallback ? undefined : input.voice) ?? voiceFor(chosen.route.id, env),
            asking(opts, signal),
          ),
      )
    },
  }
}

/** `speak` in a voice the Agent describes (BAZ-167). */
export function createVoiceDesignHost(opts: MediaHostOptions): VoiceDesignHost {
  return {
    loading: (signal) => loading(opts, 'voice-design', signal),
    async speak(input, signal) {
      const describe = typeof input.describe === 'string' ? input.describe.trim() : ''
      if (!describe) throw new Error('speak needs the voice described in words')
      const env = opts.env()
      return spoken(
        opts,
        routePair(modelsFor(opts, 'voice-design', env), (model) => voiceDesignRoute(env, model)),
        input,
        (chosen, text) => speakDescribed(chosen, text, describe, asking(opts, signal)),
      )
    },
  }
}

/** `speak` in the voice of a recording the Agent has (BAZ-167). */
export function createVoiceCloningHost(opts: MediaHostOptions): VoiceCloningHost {
  return {
    loading: (signal) => loading(opts, 'voice-cloning', signal),
    async speak(input, signal) {
      const path = typeof input.like === 'string' ? input.like.trim() : ''
      if (!path) throw new Error('speak needs the recording of the voice')
      const env = opts.env()
      const pair = routePair(modelsFor(opts, 'voice-cloning', env), (model) =>
        voiceCloningRoute(env, model),
      )
      if ('reason' in pair) throw new Error(pair.reason)
      // Before any model is asked or loaded, and by its first bytes before the rest is read: a
      // file that is no recording a model takes is said at once, whatever its size.
      const notWav = () =>
        new Error(
          `${path} is not a WAV file, which is the only form a voice is cloned from. Convert the recording to WAV first (with ffmpeg, for one) and call again`,
        )
      if (!isWav(opts.readStart(path, MEDIA_TYPE_BYTES))) throw notWav()
      const wav = opts.readFile(path)
      if (!isWav(wav)) throw notWav()
      const words = typeof input.likeText === 'string' ? input.likeText.trim() : ''
      return spoken(opts, pair, input, (chosen, text) =>
        speakLike(chosen, text, { wav, ...(words ? { words } : {}) }, asking(opts, signal)),
      )
    },
  }
}

export function createTranscriptionHost(opts: MediaHostOptions): TranscriptionHost {
  return {
    loading: (signal) => loading(opts, 'transcription', signal),
    async transcribe(input, signal) {
      const env = opts.env()
      const pair = routePair(modelsFor(opts, 'transcription', env), (model) =>
        transcriptionRoute(env, model),
      )
      if ('reason' in pair) throw new Error(pair.reason)
      const { made, route, instead } = await inTurn(pair, async (chosen) => {
        // Too large for this one is not too large for a fallback that takes more.
        const tooLarge = (maxBytes: number) =>
          new CannotTake(
            `${input.path} is larger than the ${Math.round(maxBytes / 1_000_000)} MB ${chosen.label} takes`,
          )
        let bytes: Buffer
        try {
          bytes = opts.readFile(input.path, chosen.maxBytes)
        } catch (error) {
          if (
            error instanceof ContainedFileError &&
            error.reason === 'too_large' &&
            chosen.maxBytes !== undefined
          )
            throw tooLarge(chosen.maxBytes)
          throw error
        }
        if (chosen.maxBytes !== undefined && bytes.length > chosen.maxBytes)
          throw tooLarge(chosen.maxBytes)
        const type = mediaType(bytes)
        if (!type) throw new Error(`${input.path} is not an audio or video file this can read`)
        return askingModel(
          opts.asks,
          input.toolCallId,
          askedOf(chosen.server ? chosen.modelId : chosen.label, chosen),
          () =>
            transcribeAudio(
              chosen,
              { bytes, mimeType: type.mimeType, name: `audio.${type.extension}` },
              {
                timed: true,
                signal: signal ? AbortSignal.any([opts.signal, signal]) : opts.signal,
                ...(opts.fetch ? { fetchImpl: opts.fetch } : {}),
              },
            ),
          opts.fetch,
        )
      })
      return {
        model: route.label,
        text: made.text,
        ...(made.lines?.length ? { timed: timedText(made) } : {}),
        ...noted(instead),
      }
    },
  }
}

/** A name for the drawing of a picture: the picture's own, when it is a plain file name. */
function drawingName(path: string): string {
  const stem = (path.split(/[\\/]/).pop() ?? '').replace(/\.[a-z0-9]{2,4}$/i, '')
  return SAFE_NAME.test(stem) ? stem : 'drawing'
}

/** `picture_to_svg` (BAZ-167): the drawing is saved as a result, shown as an SVG is. */
export function createSvgHost(opts: MediaHostOptions): SvgHost {
  return {
    loading: (signal) => loading(opts, 'svg', signal),
    async trace(input, signal) {
      const path = typeof input.path === 'string' ? input.path.trim() : ''
      if (!path) throw new Error('picture_to_svg needs a picture')
      const name = checkName(input.name)
      const env = opts.env()
      const pair = routePair(modelsFor(opts, 'svg', env), (model) => svgRoute(env, model))
      if ('reason' in pair) throw new Error(pair.reason)
      const picture = readPicture(opts, path)
      const { made, route, instead } = await inTurn(pair, (chosen) =>
        askingModel(
          opts.asks,
          input.toolCallId,
          askedOf(chosen.route.model, chosen),
          () => pictureToSvg(chosen, picture, asking(opts, signal)),
          opts.fetch,
        ),
      )
      const { model } = route.route
      const file = { bytes: Buffer.from(made, 'utf8'), mimeType: 'image/svg+xml', extension: 'svg' }
      return {
        model,
        files: [save(opts, file, { toolCallId: input.toolCallId, name }, model, drawingName(path))],
        ...noted(instead),
      }
    },
  }
}

/** `decide` (BAZ-167): the chosen decision model's answers, as it gives them. */
export function createDecisionHost(opts: MediaHostOptions): DecisionHost {
  return {
    loading: (signal) => loading(opts, 'decisions', signal),
    async decide(input, signal) {
      const questions = Array.isArray(input.questions) ? input.questions : []
      if (
        questions.length === 0 ||
        questions.some(
          (each) =>
            typeof each?.id !== 'string' ||
            typeof each.type !== 'string' ||
            typeof each.question !== 'string',
        )
      )
        throw new Error('decide needs questions, each with an id, a type and a question')
      const env = opts.env()
      const pair = routePair(modelsFor(opts, 'decisions', env), (model) =>
        decisionRoute(env, model),
      )
      if ('reason' in pair) throw new Error(pair.reason)
      const request = {
        about: typeof input.about === 'string' ? input.about : '',
        questions,
        pictures: (input.images ?? []).map((path) => readPicture(opts, path)),
      }
      const { made, route, instead } = await inTurn(pair, (chosen) =>
        askingModel(
          opts.asks,
          input.toolCallId,
          askedOf(chosen.route.model, chosen),
          () => decide(chosen, request, asking(opts, signal)),
          opts.fetch,
        ),
      )
      return { model: route.route.model, answers: made, ...noted(instead) }
    },
  }
}

/** `moderate` (BAZ-167): the chosen safety model's verdict on a text. */
export function createModerationHost(opts: MediaHostOptions): ModerationHost {
  return {
    loading: (signal) => loading(opts, 'moderation', signal),
    async moderate(input, signal) {
      const text = typeof input.text === 'string' ? input.text : ''
      if (!text.trim()) throw new Error('moderate needs a text to rate')
      const replyTo = typeof input.replyTo === 'string' ? input.replyTo.trim() : ''
      const env = opts.env()
      const pair = routePair(modelsFor(opts, 'moderation', env), (model) =>
        moderationRoute(env, model),
      )
      if ('reason' in pair) throw new Error(pair.reason)
      const { made, route, instead } = await inTurn(pair, (chosen) =>
        askingModel(
          opts.asks,
          input.toolCallId,
          askedOf(chosen.route.model, chosen),
          () => moderate(chosen, { text, ...(replyTo ? { replyTo } : {}) }, asking(opts, signal)),
          opts.fetch,
        ),
      )
      return { model: route.route.model, ...made, ...noted(instead) }
    },
  }
}

/** The media hosts a turn gets: each only while its model, or its fallback, can work. */
export function mediaHosts(opts: MediaHostOptions): MediaHosts {
  const env = opts.env()
  // None of these runs on the ChatGPT sign-in.
  const ready = (ability: MediaAbility) =>
    abilityReady(ability, modelsFor(opts, ability, env), env, false)
  return {
    ...(ready('video') ? { videoHost: createVideoHost(opts) } : {}),
    ...(ready('audio') ? { audioHost: createAudioHost(opts) } : {}),
    ...(ready('speech') ? { speechHost: createSpeechHost(opts) } : {}),
    ...(ready('voice-design') ? { voiceDesignHost: createVoiceDesignHost(opts) } : {}),
    ...(ready('voice-cloning') ? { voiceCloningHost: createVoiceCloningHost(opts) } : {}),
    ...(ready('transcription') ? { transcriptionHost: createTranscriptionHost(opts) } : {}),
    ...(ready('svg') ? { svgHost: createSvgHost(opts) } : {}),
    ...(ready('decisions') ? { decisionHost: createDecisionHost(opts) } : {}),
    ...(ready('moderation') ? { moderationHost: createModerationHost(opts) } : {}),
  }
}
