// Music and sound (BAZ-095): a song, a jingle or background music from a prompt (and lyrics), or a
// sound effect, through the chosen route. ElevenLabs makes both; Lyria makes music. Endpoints and
// fields as each provider documented them on 2026-11-27.

import type { AudioRouteDef, ChosenRoute, GufoRouteDef } from '../../core/media-routes.ts'
import { gufoFetch, gufoJob, gufoModel, routeOf } from '../multi-gufo.ts'
import { type Fetch, mediaType, okBytes, okJson, type Pause } from './http.ts'

export type AudioKind = 'music' | 'sound'

export interface AudioRequest {
  kind: AudioKind
  prompt: string
  /** Words to sing, for music. */
  lyrics?: string
  /** Music without voices. */
  instrumental?: boolean
  /** How long, when the model takes a length. */
  seconds?: number
  /** A sound effect that loops seamlessly. */
  loop?: boolean
}

/** The lengths each route takes, in seconds, from its provider's documentation. */
export const AUDIO_LENGTHS: Record<
  AudioRouteDef['id'],
  Partial<Record<AudioKind, { least: number; most: number }>>
> = {
  'elevenlabs:music_v2_5': { music: { least: 3, most: 600 }, sound: { least: 0.5, most: 30 } },
  // Lyria takes its length from the prompt, not from a field.
  'google:lyria-3.5': {},
}

type Ready = Extract<ChosenRoute<AudioRouteDef>, { ready: true }>

export interface MadeAudio {
  bytes: Buffer
  mimeType: string
  extension: string
  /** What the model wrote beside the sound (Lyria's lyrics), if anything. */
  words?: string
}

/**
 * Check a request against what the route makes and the lengths it takes. A multi-gufo server says
 * what its model makes when it is asked.
 */
export function checkAudioRequest(
  route: AudioRouteDef | GufoRouteDef,
  request: AudioRequest,
): void {
  if (route.provider === 'multi-gufo') return
  if (!(route.makes as readonly AudioKind[]).includes(request.kind))
    throw new Error(`${route.model} makes ${route.makes.join(' and ')}, not ${request.kind}`)
  const range = AUDIO_LENGTHS[route.id][request.kind]
  if (request.seconds !== undefined && range) {
    if (!(request.seconds >= range.least && request.seconds <= range.most))
      throw new Error(
        `${route.model} makes ${request.kind} of ${range.least} to ${range.most} seconds`,
      )
  }
}

function asAudio(bytes: Buffer, model: string, words?: string): MadeAudio {
  const type = mediaType(bytes)
  if (!type?.mimeType.startsWith('audio/')) throw new Error(`${model} returned no audio`)
  return { bytes, ...type, ...(words ? { words } : {}) }
}

/** The prompt with what Lyria takes in words: the length, no voices, the lyrics. */
function lyriaPrompt(request: AudioRequest): string {
  return [
    request.prompt,
    request.seconds !== undefined ? `Length: about ${request.seconds} seconds.` : '',
    request.instrumental ? 'Instrumental only, no vocals.' : '',
    request.lyrics ? `Lyrics:\n${request.lyrics}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

export async function generateAudio(
  chosen: Ready,
  request: AudioRequest,
  options: { fetch?: Fetch; signal?: AbortSignal; pause?: Pause } = {},
): Promise<MadeAudio> {
  checkAudioRequest(chosen.route, request)
  const fetchImpl = options.fetch ?? fetch
  const { signal } = options
  const model = chosen.route.model
  switch (chosen.route.provider) {
    case 'multi-gufo': {
      // Gufo's music server makes a song, and sounds where its listing names a route for them;
      // each is a job of minutes. No lyrics is an instrumental; `duration` is the longest it
      // may be.
      const { server } = chosen
      if (!server) throw new Error('multi-gufo has no address')
      const gufo = options.fetch ?? gufoFetch
      const listed = await gufoModel(server, chosen.modelId, 'audio', {
        fetch: gufo,
        ...(signal ? { signal } : {}),
      })
      const music = request.kind === 'music'
      const route = music
        ? (listed.route ?? `/upstream/${listed.id}/v1/audio/music`)
        : listed.also.find((path) => /\/audio\/sound-effects$/.test(path))
      if (!route) throw new Error(`multi-gufo's ${listed.id} makes music, not sounds`)
      if (request.loop) throw new Error(`multi-gufo's ${listed.id} makes no sounds that loop`)
      const body = {
        model: listed.id,
        prompt: request.prompt,
        ...(music && request.lyrics && !request.instrumental ? { lyrics: request.lyrics } : {}),
        ...(request.seconds !== undefined ? { duration: request.seconds } : {}),
        response_format: 'wav',
      }
      return asAudio(
        await gufoJob(server, routeOf(server, route), body, `multi-gufo's ${listed.id}`, {
          fetch: gufo,
          ...(signal ? { signal } : {}),
          ...(options.pause ? { wait: options.pause } : {}),
        }),
        model,
      )
    }
    case 'elevenlabs': {
      const headers = { 'xi-api-key': chosen.apiKey, 'content-type': 'application/json' }
      const music = request.kind === 'music'
      const url = music
        ? 'https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128'
        : 'https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128'
      const body = music
        ? {
            prompt: request.lyrics
              ? `${request.prompt}\n\nLyrics:\n${request.lyrics}`
              : request.prompt,
            model_id: chosen.modelId,
            force_instrumental: request.instrumental === true,
            ...(request.seconds !== undefined
              ? { music_length_ms: Math.round(request.seconds * 1000) }
              : {}),
          }
        : {
            text: request.prompt,
            model_id: 'eleven_text_to_sound_v3',
            duration_seconds: request.seconds ?? null,
            loop: request.loop === true,
          }
      return asAudio(
        await okBytes(
          await fetchImpl(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            ...(signal ? { signal } : {}),
          }),
          model,
        ),
        model,
      )
    }
    case 'google': {
      const body = await okJson<{
        candidates?: {
          content?: { parts?: { text?: string; inlineData?: { data?: string } }[] }
        }[]
      }>(
        await fetchImpl(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chosen.modelId)}:generateContent`,
          {
            method: 'POST',
            headers: { 'x-goog-api-key': chosen.apiKey, 'content-type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: lyriaPrompt(request) }] }],
              generationConfig: { responseModalities: ['AUDIO', 'TEXT'] },
            }),
            ...(signal ? { signal } : {}),
          },
        ),
        model,
      )
      const parts = body.candidates?.[0]?.content?.parts ?? []
      const audio = parts.find((part) => part.inlineData?.data)?.inlineData?.data
      if (!audio) throw new Error(`${model} returned no audio`)
      const words = parts
        .map((part) => part.text?.trim())
        .filter(Boolean)
        .join('\n')
      return asAudio(Buffer.from(audio, 'base64'), model, words)
    }
  }
}
