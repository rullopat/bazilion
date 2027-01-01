// The daemon side of the media tools (BAZ-095, BAZ-096): it calls the chosen model with the keys
// it holds, saves what the model made as a result in the turn's conversation, and wakes the Agent
// when something made in the background is ready.

import type { MediaAbility } from '@bazilion/api-types'
import { agentAbility, voiceFor } from '../core/ability-models.ts'
import type { BazilionDb } from '../core/db/client.ts'
import { audioRoute, speechRoute, videoRoute } from '../core/media-routes.ts'
import type { Paths } from '../core/paths.ts'
import * as results from '../core/repos/results.ts'
import { transcriptionRoute } from '../core/transcription-config.ts'
import { ContainedFileError } from '../runtime/safe-files.ts'
import { MAX_PICTURE_BYTES, pictureType } from '../runtime/tools/pictures.ts'
import type {
  AudioHost,
  MediaOutput,
  SpeechHost,
  TranscriptionHost,
  VideoHost,
  WorkerHosts,
} from '../runtime/worker/ipc-protocol.ts'
import { askedOf, askingModel, type SaysCallModel } from './call-model.ts'
import { loadingNote } from './llama-swap.ts'
import { checkAudioRequest, generateAudio } from './media/audio.ts'
import { makeInBackground } from './media/background.ts'
import { abilityReady, CannotTake, insteadNote, inTurn, routePair } from './media/fallback.ts'
import { type Fetch, mediaType } from './media/http.ts'
import { synthesize } from './media/speech.ts'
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
  const bytes = opts.readFile(path, MAX_PICTURE_BYTES)
  const type = pictureType(bytes)
  if (!type || type.mimeType === 'image/gif')
    throw new Error(`${path} is not a PNG, JPEG or WebP picture`)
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

export function createSpeechHost(opts: MediaHostOptions): SpeechHost {
  return {
    loading: (signal) => loading(opts, 'speech', signal),
    async speak(input, signal) {
      const text = typeof input.text === 'string' ? input.text.trim() : ''
      if (!text) throw new Error('speak needs text to say')
      const name = checkName(input.name)
      const env = opts.env()
      const pair = routePair(modelsFor(opts, 'speech', env), (model) => speechRoute(env, model))
      if ('reason' in pair) throw new Error(pair.reason)
      const { made, route, instead } = await inTurn(pair, (chosen, isFallback) =>
        askingModel(
          opts.asks,
          input.toolCallId,
          askedOf(chosen.route.model, chosen),
          () =>
            // A voice named for the chosen model is none of its fallback's.
            synthesize(
              chosen,
              text,
              (isFallback ? undefined : input.voice) ?? voiceFor(chosen.route.id, env),
              {
                ...(opts.fetch ? { fetch: opts.fetch } : {}),
                signal: signal ? AbortSignal.any([opts.signal, signal]) : opts.signal,
              },
            ),
          opts.fetch,
        ),
      )
      const { model } = route.route
      return {
        model,
        files: [save(opts, made, { toolCallId: input.toolCallId, name }, model, 'speech')],
        ...noted(instead),
      }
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

/** The media hosts a turn gets: each only while its model, or its fallback, can work. */
export function mediaHosts(
  opts: MediaHostOptions,
): Pick<WorkerHosts, 'videoHost' | 'audioHost' | 'speechHost' | 'transcriptionHost'> {
  const env = opts.env()
  // None of these runs on the ChatGPT sign-in.
  const ready = (ability: MediaAbility) =>
    abilityReady(ability, modelsFor(opts, ability, env), env, false)
  return {
    ...(ready('video') ? { videoHost: createVideoHost(opts) } : {}),
    ...(ready('audio') ? { audioHost: createAudioHost(opts) } : {}),
    ...(ready('speech') ? { speechHost: createSpeechHost(opts) } : {}),
    ...(ready('transcription') ? { transcriptionHost: createTranscriptionHost(opts) } : {}),
  }
}
