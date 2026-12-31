// The paid tools of `pnpm check:real`: each one called once through Bazilion's own adapter, as the
// daemon calls it for a turn, without a turn around it. What they make stays in memory.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { imageRoute } from '../../apps/daemon/src/core/image-generation-config.ts'
import {
  audioRoute,
  providerKey,
  speechRoute,
  videoRoute,
} from '../../apps/daemon/src/core/media-routes.ts'
import { transcriptionRoute } from '../../apps/daemon/src/core/transcription-config.ts'
import { requestImages } from '../../apps/daemon/src/lib/image-generation.ts'
import { AUDIO_LENGTHS, generateAudio } from '../../apps/daemon/src/lib/media/audio.ts'
import { wavFromPcm } from '../../apps/daemon/src/lib/media/http.ts'
import { synthesize } from '../../apps/daemon/src/lib/media/speech.ts'
import { generateVideo, VIDEO_CHOICES } from '../../apps/daemon/src/lib/media/video.ts'
import { modelNamed } from '../../apps/daemon/src/lib/memory/settings.ts'
import { transcribeAudio } from '../../apps/daemon/src/lib/transcription.ts'
import { createWebSearchHost, type SearchBackend } from '../../apps/daemon/src/lib/web-search.ts'
import { createXSearchHost, X_SEARCH_DEFAULT_MODEL } from '../../apps/daemon/src/lib/x-search.ts'
import { openMemoryIndex } from '../../apps/daemon/src/runtime/memory/memory-index.ts'
import { providerEmbedder } from '../../apps/daemon/src/runtime/memory/models.ts'
import { pictureType } from '../../apps/daemon/src/runtime/tools/pictures.ts'
import { firecrawlScrape } from '../../apps/daemon/src/runtime/tools/web.ts'
import { type Check, FETCH_URL, oneLine, SEARCH_QUERY, SPOKEN_WORD } from './plan.ts'

/**
 * A scratch memory index on the provider's embedding model, as the daemon opens one when the
 * setting names it: three notes embedded, and a question that shares no word with its answer.
 */
async function embeddingsCheck(check: Check, env: NodeJS.ProcessEnv): Promise<string> {
  const name = `${check.provider}:${check.model}`
  const named = modelNamed('embeddings', name, env)
  if ('missing' in named) throw new Error(named.missing.why)
  const { provider, model, url } = named.model
  const key = providerKey(provider.id, env)
  const dir = mkdtempSync(join(tmpdir(), 'bazilion-real-embeddings-'))
  const root = join(dir, 'team')
  mkdirSync(root)
  const failures: string[] = []
  const index = openMemoryIndex({
    dbPath: join(dir, '.search.sqlite'),
    teams: [{ id: 'team', root }],
    method: 'meaning',
    embedder: providerEmbedder({
      name,
      url,
      model,
      promptNames: provider.embeddings?.promptNames ?? false,
      ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}),
    }),
    // A search that fell back to the notes' words would pass for what it is not.
    onMeaningFailed: (error) => failures.push(error.message),
  })
  try {
    const memory = index.team({ id: 'team', root })
    await memory.write('garden.md', 'Water the tomatoes at dusk, so that the leaves dry.')
    await memory.write('trip.md', 'We take the night train to the coast on Friday.')
    await memory.write('car.md', 'The tyres were changed in March; the service is in autumn.')
    await index.embed()
    const { waiting } = await index.status()
    if (waiting > 0) throw new Error(`${waiting} notes were not embedded`)
    const [first] = await memory.search('when do we travel')
    const [failure] = failures
    if (failure) throw new Error(failure)
    if (first?.key !== 'trip.md') throw new Error(`the question found ${first?.key ?? 'nothing'}`)
    return 'found the note by meaning'
  } finally {
    await index.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

export interface Spoken {
  bytes: Buffer
  mimeType: string
  extension: string
}

export interface ToolContext {
  env: NodeJS.ProcessEnv
  signal: AbortSignal
  /** How long the check may take; adapters that take no signal get it as their own limit. */
  deadlineMs: number
  /** The first speech made, which the transcription checks transcribe. */
  spoken?: Spoken
}

const NO_SIGN_IN = {
  connected: () => false,
  accessToken: () => Promise.reject(new Error('no ChatGPT sign-in')),
}

function size(bytes: Buffer): string {
  return bytes.length >= 1024 * 1024
    ? `${(bytes.length / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes.length / 1024))} KB`
}

/** One second of a 440 Hz tone, for transcription when no speech check made words to hear. */
function tone(): Spoken {
  const rate = 16_000
  const pcm = Buffer.alloc(rate * 2)
  for (let i = 0; i < rate; i++)
    pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000), i * 2)
  return { bytes: wavFromPcm(pcm, rate, 1), mimeType: 'audio/wav', extension: 'wav' }
}

/** The words, compared without case or punctuation. */
const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** Run one tool check: what it got, in a few words; throws with the provider's reason. */
export async function runTool(check: Check, ctx: ToolContext): Promise<string> {
  const { env, signal } = ctx
  const route = check.route ?? ''
  // The environment as it would be with this route chosen in its setting.
  const choosing = (setting: string, value: string) => ({ ...env, [setting]: value })
  switch (check.kind) {
    case 'search': {
      const host = createWebSearchHost({
        backends: [route as SearchBackend],
        env: () => env,
        model: `openai:${check.model ?? ''}`,
        codexToken: NO_SIGN_IN.accessToken,
        signal,
      })
      const found = await host.search({ query: SEARCH_QUERY, count: 3 })
      if (found.answer) return `answered, citing ${found.results.length} pages`
      if (found.results.length === 0) throw new Error(`no results for "${SEARCH_QUERY}"`)
      return `${found.results.length} results, the first ${found.results[0]?.url}`
    }
    case 'fetch': {
      const page = await firecrawlScrape(FETCH_URL, 'markdown', env, fetch, ctx.deadlineMs)
      if (!page.text.trim()) throw new Error('Firecrawl returned an empty page')
      return `rendered "${oneLine(page.title ?? page.text, 40)}" (${page.text.length} characters)`
    }
    case 'x-search': {
      const host = createXSearchHost({ env: () => env, signal })
      const found = await host.search({
        query: 'What did xAI post most recently?',
        handles: ['xai'],
      })
      if (!found.answer.trim()) throw new Error('xAI returned no answer')
      const model = env.BAZILION_X_SEARCH_MODEL?.trim() || X_SEARCH_DEFAULT_MODEL
      const read = found.postsRead ?? found.posts.length
      return `${model} answered from ${read} post${read === 1 ? '' : 's'}`
    }
    case 'image': {
      const chosen = imageRoute(choosing('BAZILION_IMAGE_MODEL', route), false)
      if (!chosen.ready) throw new Error(chosen.reason)
      const prompt = 'A small red paper boat on a plain white background.'
      const [first] = await requestImages(chosen, prompt, [], signal, { codex: NO_SIGN_IN })
      if (!first) throw new Error(`${chosen.model} returned no image`)
      const bytes = Buffer.from(first, 'base64')
      const type = pictureType(bytes)
      if (!type) throw new Error(`${chosen.model} returned data that is not a picture`)
      return `a ${type.extension.toUpperCase()} of ${size(bytes)}`
    }
    case 'speech': {
      const chosen = speechRoute(choosing('BAZILION_SPEECH_MODEL', route))
      if (!chosen.ready) throw new Error(chosen.reason)
      // The model's first voice, as when no voice is set.
      const spoken = await synthesize(chosen, SPOKEN_WORD, undefined, { signal })
      ctx.spoken ??= spoken
      return `${size(spoken.bytes)} of ${spoken.mimeType}`
    }
    case 'transcription': {
      const chosen = transcriptionRoute(choosing('BAZILION_TRANSCRIPTION_MODEL', route))
      if (!chosen.ready) throw new Error(chosen.reason)
      const audio = ctx.spoken ?? tone()
      const transcript = await transcribeAudio(
        chosen,
        { bytes: audio.bytes, mimeType: audio.mimeType, name: `speech.${audio.extension}` },
        { signal },
      )
      const heard = oneLine(transcript.text, 60)
      if (!ctx.spoken) return `answered for a tone: "${heard}" (no speech was made to hear)`
      if (!heard) throw new Error(`heard nothing in "${SPOKEN_WORD}"`)
      const same = words(transcript.text).includes(words(SPOKEN_WORD))
      return same ? `heard "${heard}"` : `heard "${heard}", not "${SPOKEN_WORD}"`
    }
    case 'sound':
    case 'music': {
      const chosen = audioRoute(choosing('BAZILION_AUDIO_MODEL', route))
      if (!chosen.ready) throw new Error(chosen.reason)
      if (chosen.route.provider === 'llama-swap') throw new Error('a local server is not checked')
      const shortest = AUDIO_LENGTHS[chosen.route.id][check.kind]?.least
      const audio = await generateAudio(
        chosen,
        check.kind === 'sound'
          ? { kind: 'sound', prompt: 'A single soft knock on a wooden door.', seconds: 1 }
          : {
              kind: 'music',
              prompt: 'A short, calm piano jingle.',
              instrumental: true,
              ...(shortest ? { seconds: shortest } : {}),
            },
        { signal },
      )
      return `${size(audio.bytes)} of ${audio.mimeType}`
    }
    case 'video': {
      const chosen = videoRoute(choosing('BAZILION_VIDEO_MODEL', route))
      if (!chosen.ready) throw new Error(chosen.reason)
      if (chosen.route.provider === 'llama-swap') throw new Error('a local server is not checked')
      const choices = VIDEO_CHOICES[chosen.route.id]
      const seconds = choices.seconds.least
      const video = await generateVideo(
        chosen,
        {
          prompt: 'A paper boat drifting on a calm pond.',
          seconds,
          shape: choices.shapes[0] ?? 'landscape',
        },
        { signal },
      )
      return `${seconds} s: ${size(video.bytes)} of ${video.mimeType}`
    }
    case 'embeddings':
      return await embeddingsCheck(check, env)
    case 'provider':
      throw new Error('a provider is checked with a turn, not as a tool')
  }
}
