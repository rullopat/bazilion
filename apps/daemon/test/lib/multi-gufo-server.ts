// A stand-in multi-gufo server (BAZ-148): llama-swap's listing as multi-gufo writes it (every model's
// kind and routes, loaded or not), `/running`, and Gufo's media routes, each answering as Gufo's
// documentation says. It records what it was sent.
import { type MockServer, startMockServer } from '../runtime/mock-server.ts'

export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
export const WAV = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.alloc(4),
  Buffer.from('WAVE'),
  Buffer.alloc(32),
])
export const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from('ftypisom'),
  Buffer.alloc(16),
])

const text = (aliases: string[], extra: Record<string, unknown> = {}) => ({
  architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
  capabilities: { vision: true, function_calling: true },
  context_window: 262144,
  meta: {
    n_ctx: 262144,
    llamaswap: {
      aliases,
      multi_gufo: { modality: 'llm', kind: 'Chat', route: '/v1/chat/completions' },
    },
  },
  ...extra,
})

/** The listing of a stack with one model of every kind, two chat models and three speech models. */
export function listing() {
  return {
    object: 'list',
    data: [
      { id: 'flash-next', ...text([]) },
      { id: 'chat', ...text(['qwen4']) },
      {
        id: 'image',
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] },
        capabilities: { image_generation: true, image_to_image: true },
        meta: {
          llamaswap: {
            aliases: [],
            multi_gufo: {
              modality: 'image',
              kind: 'Images',
              route: '/v1/images/generations',
              also: ['/v1/images/edits'],
            },
          },
        },
      },
      {
        id: 'speech',
        architecture: { input_modalities: ['text'], output_modalities: ['audio'] },
        capabilities: { audio_speech: true },
        meta: {
          llamaswap: {
            aliases: ['tts-1'],
            multi_gufo: {
              modality: 'tts',
              kind: 'Text to speech',
              route: '/v1/audio/speech',
              also: ['/v1/audio/voices?model=speech'],
              voices: ['aiden', 'serena', 'vivian'],
            },
          },
        },
      },
      {
        id: 'speech-design',
        architecture: { input_modalities: ['text'], output_modalities: ['audio'] },
        capabilities: { audio_speech: true },
        meta: {
          llamaswap: {
            aliases: [],
            multi_gufo: {
              modality: 'tts',
              kind: 'Text to speech',
              route: '/v1/audio/speech',
              voices: ['voice-design'],
            },
          },
        },
      },
      {
        id: 'transcribe',
        architecture: { input_modalities: ['audio'], output_modalities: ['text'] },
        capabilities: { audio_transcriptions: true },
        meta: {
          llamaswap: {
            aliases: ['whisper-1'],
            multi_gufo: {
              modality: 'asr',
              kind: 'Speech to text',
              route: '/v1/audio/transcriptions',
            },
          },
        },
      },
      {
        id: 'minimax-h3',
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['video'] },
        meta: {
          llamaswap: {
            multi_gufo: {
              modality: 'video',
              kind: 'Video',
              route: '/upstream/minimax-h3/v1/videos',
            },
          },
        },
      },
      {
        id: 'music',
        architecture: { output_modalities: ['audio'] },
        meta: {
          llamaswap: {
            aliases: [],
            multi_gufo: {
              modality: 'audio-generation',
              kind: 'Music and sound',
              route: '/upstream/music/v1/audio/music',
              also: ['/upstream/music/v1/audio/sound-effects'],
            },
          },
        },
      },
      {
        id: 'embed',
        architecture: { input_modalities: ['text'] },
        capabilities: { embeddings: true },
        meta: { llamaswap: { multi_gufo: { modality: 'embedding', route: '/v1/embeddings' } } },
      },
      {
        id: 'rerank',
        architecture: { input_modalities: ['text'] },
        capabilities: { reranker: true },
        meta: { llamaswap: { multi_gufo: { modality: 'rerank', route: '/v1/rerank' } } },
      },
      {
        id: 'guard',
        architecture: { output_modalities: ['decisions'] },
        meta: { llamaswap: { multi_gufo: { modality: 'decision', route: '/v1/systemone' } } },
      },
    ],
  }
}

export interface Received {
  method: string
  path: string
  search: string
  headers: Headers
  json?: Record<string, unknown>
  form?: FormData
}

export interface GufoStandIn {
  url: string
  received: Received[]
  /** The models llama-swap has loaded and ready (`GET /running`); null: it does not answer. */
  running: string[] | null
  /** How many looks at a job say it is still running before it is done. */
  looks: number
  stop(): Promise<void>
}

export async function startGufo(): Promise<GufoStandIn> {
  const state: Omit<GufoStandIn, 'url' | 'stop'> = { received: [], running: [], looks: 1 }
  const jobs = new Map<string, { looked: number; content: Buffer }>()
  const job = (route: string, content: Buffer) => {
    const id = `job-${jobs.size + 1}`
    jobs.set(`${route}/${id}`, { looked: 0, content })
    return Response.json({ id, status: 'queued' }, { status: 202 })
  }
  const server: MockServer = await startMockServer(async (request) => {
    const url = new URL(request.url)
    const received: Received = {
      method: request.method,
      path: url.pathname,
      search: url.search,
      headers: request.headers,
    }
    const type = request.headers.get('content-type') ?? ''
    if (type.startsWith('application/json'))
      received.json = (await request.json()) as Record<string, unknown>
    if (type.startsWith('multipart/form-data')) received.form = await request.formData()
    state.received.push(received)
    const path = url.pathname
    if (path === '/v1/models') return Response.json(listing())
    if (path === '/running') {
      if (!state.running) return new Response('not found', { status: 404 })
      return Response.json({
        running: state.running.map((model) => ({ model, state: 'ready' })),
      })
    }
    if (path === '/v1/images/generations' || path === '/v1/images/edits')
      return Response.json({ created: 1, data: [{ b64_json: PNG.toString('base64') }] })
    if (path === '/v1/audio/voices')
      return Response.json({
        voices: ['aiden', 'serena', 'vivian', 'voice-clone'],
        model: url.searchParams.get('model'),
      })
    if (path === '/v1/audio/speech') return new Response(new Uint8Array(WAV))
    if (path === '/v1/audio/transcriptions')
      return Response.json({
        text: 'Hello there. See you soon.',
        segments: [
          { start: 0, end: 1.2, text: 'Hello there.' },
          { start: 1.2, end: 2.5, text: 'See you soon.' },
        ],
      })
    if (request.method === 'POST' && path === '/upstream/minimax-h3/v1/videos')
      return job(path, MP4)
    if (request.method === 'POST' && path.startsWith('/upstream/music/v1/audio/'))
      return job(path, WAV)
    const content = /^(.*)\/content$/.exec(path)?.[1]
    const known = jobs.get(content ?? path)
    if (known && content) return new Response(new Uint8Array(known.content))
    if (known) {
      known.looked += 1
      const done = known.looked > state.looks
      return Response.json({
        status: done ? 'completed' : 'in_progress',
        progress: done ? 100 : 50,
      })
    }
    return Response.json({ error: { message: `no route ${path}` } }, { status: 404 })
  })
  return Object.assign(state, {
    url: `${server.url}/v1`,
    stop: () => server.stop(),
  })
}
