// Speech and dictation for the clients (BAZ-096): the chosen speech model's voices, text read out
// (Read aloud in the web chat, a voice sample, `bazilion speech say`), and a recording turned into
// words (dictation in the web chat). The keys stay in the daemon.

import type {
  SpeakRequest,
  SpeechStatusResponse,
  SpeechVoicesResponse,
  TranscribeRequest,
  TranscribeResponse,
} from '@bazilion/api-types'
import { agentAbility, voiceFor } from '../core/ability-models.ts'
import { mergeSecretsIntoEnv } from '../core/index.ts'
import { speechRoute } from '../core/media-routes.ts'
import { transcriptionRoute } from '../core/transcription-config.ts'
import { getCtx } from '../lib/ctx.ts'
import { CannotTake, inTurn, routePair } from '../lib/media/fallback.ts'
import { mediaType } from '../lib/media/http.ts'
import { listVoices, speakableText, synthesize } from '../lib/media/speech.ts'
import { transcribeAudio } from '../lib/transcription.ts'
import { jsonBody, newRouter } from './http.ts'

/** Settings in effect: process env over secrets over config, as for a turn. */
function settings(): NodeJS.ProcessEnv {
  const { db, authToken } = getCtx()
  return mergeSecretsIntoEnv(db, authToken)
}

/** The speech models of an Agent (`agentId`, the one whose conversation asks), or Setup's. */
const speechPair = (env: NodeJS.ProcessEnv, agentId: string | undefined) =>
  routePair(agentAbility(getCtx().db, agentId, 'speech', env), (model) => speechRoute(env, model))

const transcriptionPair = (env: NodeJS.ProcessEnv, agentId: string | undefined) =>
  routePair(agentAbility(getCtx().db, agentId, 'transcription', env), (model) =>
    transcriptionRoute(env, model),
  )

const failure = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const speechRouter = newRouter()

// Whether the web offers Read aloud and dictation: a speech model and a transcription model chosen
// and ready, for the Agent whose conversation is open.
speechRouter.get('/status', (c) => {
  const env = settings()
  const agentId = c.req.query('agentId')
  return c.json({
    speech: 'first' in speechPair(env, agentId),
    transcription: 'first' in transcriptionPair(env, agentId),
  } satisfies SpeechStatusResponse)
})

speechRouter.get('/voices', async (c) => {
  // The chosen model's, or those of another the owner is about to choose.
  const env = settings()
  const chosen = speechRoute(env, c.req.query('model') || env.BAZILION_SPEECH_MODEL)
  if (!chosen.ready) return c.json({ error: chosen.reason }, 409)
  try {
    const voices = await listVoices(chosen, { signal: c.req.raw.signal })
    return c.json({ model: chosen.route.model, voices } satisfies SpeechVoicesResponse)
  } catch (error) {
    return c.json({ error: failure(error) }, 502)
  }
})

speechRouter.post('/', async (c) => {
  const body = await jsonBody<SpeakRequest>(c)
  const raw = typeof body?.text === 'string' ? body.text : ''
  const text = body?.markdown ? speakableText(raw) : raw.trim()
  if (!text) return c.json({ error: 'There is nothing to read out' }, 400)
  const env = settings()
  const pair = speechPair(env, typeof body?.agentId === 'string' ? body.agentId : undefined)
  if ('reason' in pair) return c.json({ error: pair.reason }, 409)
  const voice = typeof body?.voice === 'string' ? body.voice.trim() : ''
  try {
    const { made: spoken } = await inTurn(pair, (chosen, isFallback) =>
      synthesize(chosen, text, (!isFallback && voice) || voiceFor(chosen.route.id, env), {
        signal: c.req.raw.signal,
      }),
    )
    c.header('Content-Type', spoken.mimeType)
    c.header('Content-Length', String(spoken.bytes.byteLength))
    c.header('Content-Security-Policy', "default-src 'none'; sandbox")
    return c.body(new Uint8Array(spoken.bytes))
  } catch (error) {
    return c.json({ error: failure(error) }, 502)
  }
})

export const transcriptionRouter = newRouter()

transcriptionRouter.post('/', async (c) => {
  const body = await jsonBody<TranscribeRequest>(c)
  if (typeof body?.data !== 'string' || !body.data)
    return c.json({ error: 'data (the recording, base64) is required' }, 400)
  const pair = transcriptionPair(
    settings(),
    typeof body.agentId === 'string' ? body.agentId : undefined,
  )
  if ('reason' in pair) return c.json({ error: pair.reason }, 409)
  const bytes = Buffer.from(body.data, 'base64')
  // The browser's recorder says what it made; the bytes say it when it does not.
  const sniffed = mediaType(bytes)
  const given = typeof body.mimeType === 'string' ? body.mimeType.split(';')[0]?.trim() : ''
  const mimeType =
    given?.startsWith('audio/') || given?.startsWith('video/') ? given : sniffed?.mimeType
  if (!mimeType) return c.json({ error: 'The recording is not audio' }, 415)
  const extension =
    sniffed?.extension ?? (mimeType.includes('webm') ? 'webm' : mimeType.split('/')[1])
  try {
    const { made, route } = await inTurn(pair, async (chosen) => {
      if (chosen.maxBytes !== undefined && bytes.length > chosen.maxBytes)
        throw new CannotTake(`The recording is larger than ${chosen.label} takes`)
      return transcribeAudio(
        chosen,
        { bytes, mimeType, name: `dictation.${extension}` },
        { signal: c.req.raw.signal },
      )
    })
    return c.json({ text: made.text, model: route.label } satisfies TranscribeResponse)
  } catch (error) {
    return c.json({ error: failure(error) }, 502)
  }
})
