// A stand-in llama-swap server (BAZ-148, BAZ-158): its listing as llama-swap writes it for a
// multi-gufo stack (every model's kind and routes, loaded or not, and the selectors a test gives
// it), `/running`, a chat that says which model answers, Gufo's media routes, each answering as
// Gufo's documentation says, and the embeddings and reranking memory search asks for. It records
// what it was sent. For what an Agent is at (BAZ-164) it has llama-swap's status stream
// (`/api/events`: each model's state, with its load while it starts) and Gufo's word on how far
// a chat request has been read (`prompt_progress`, for a request that asks with
// `return_progress`).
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

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[a-z0-9]+/g) ?? []

/** A text's place among others: texts that share words are near each other. */
function vectorOf(text: string): number[] {
  const vector = new Array<number>(48).fill(0)
  for (const word of wordsOf(text)) {
    let place = 0
    for (const char of word) place = (place * 31 + char.charCodeAt(0)) % vector.length
    vector[place] = (vector[place] ?? 0) + 1
  }
  return vector
}

const text = (
  aliases: string[],
  window: number,
  loaded: boolean,
  gufo: { reasoning_default?: string } = {},
) => ({
  architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
  capabilities: { vision: true, function_calling: true },
  context_length: window,
  context_window: window,
  reasoning: { mandatory: false, supported_efforts: ['none', 'low', 'high', 'xhigh'] },
  meta: {
    n_ctx: window,
    llamaswap: {
      type: 'model',
      aliases,
      multi_gufo: { modality: 'llm', kind: 'Chat', route: '/v1/chat/completions', ...gufo },
    },
  },
  status: { value: loaded ? 'loaded' : 'unloaded' },
})

/** A model that is not a chat model, as 0.4.1 lists it: its own name, its purpose an alias. */
const media = (
  aliases: string[],
  entry: Record<string, unknown>,
  gufo: Record<string, unknown>,
) => ({
  ...entry,
  meta: { llamaswap: { type: 'model', aliases, multi_gufo: gufo } },
  status: { value: 'unloaded' },
})

/**
 * A selector as llama-swap lists it: a name of its own for several models, with what its
 * configuration calls it, and nothing of what the models read or how much.
 */
export const selector = (
  id: string,
  targets: string[],
  said: { name?: string; description?: string } = {},
  strategy = 'fit',
) => ({
  id,
  object: 'model',
  owned_by: 'llama-swap',
  ...said,
  meta: { llamaswap: { type: 'selector', strategy, targets, no_evict: false } },
  status: { value: 'unloaded' },
})

/**
 * The listing of multi-gufo 0.4.1's example stack: models by their own names, what each is for an
 * alias, every chat model in two context sizes (the plain name and `-1m`), one model of every
 * other kind, and three speech models. The first says its default reasoning, as 0.5.0 does.
 */
export function listing() {
  return {
    object: 'list',
    data: [
      { id: 'qwen4-35b', ...text(['chat', 'qwen4'], 524_288, true, { reasoning_default: 'high' }) },
      { id: 'qwen4-35b-1m', ...text(['chat-1m'], 1_048_576, false) },
      {
        id: 'qwen-image-2.1-turbo',
        ...media(
          ['image'],
          {
            architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] },
            capabilities: { image_generation: true, image_to_image: true },
          },
          {
            modality: 'image',
            kind: 'Images',
            route: '/v1/images/generations',
            also: ['/v1/images/edits'],
          },
        ),
      },
      {
        id: 'qwen3-tts-customvoice',
        ...media(
          ['speech', 'tts-1'],
          {
            architecture: { input_modalities: ['text'], output_modalities: ['audio'] },
            capabilities: { audio_speech: true },
          },
          {
            modality: 'tts',
            kind: 'Text to speech',
            route: '/v1/audio/speech',
            also: ['/v1/audio/voices?model=qwen3-tts-customvoice'],
            voices: ['aiden', 'serena', 'vivian'],
          },
        ),
      },
      {
        id: 'qwen3-tts-voicedesign',
        ...media(
          ['speech-design'],
          {
            architecture: { input_modalities: ['text'], output_modalities: ['audio'] },
            capabilities: { audio_speech: true },
          },
          {
            modality: 'tts',
            kind: 'Text to speech',
            route: '/v1/audio/speech',
            voices: ['voice-design'],
          },
        ),
      },
      {
        id: 'qwen3-asr',
        ...media(
          ['transcribe', 'whisper-1'],
          {
            architecture: { input_modalities: ['audio'], output_modalities: ['text'] },
            capabilities: { audio_transcriptions: true },
          },
          { modality: 'asr', kind: 'Speech to text', route: '/v1/audio/transcriptions' },
        ),
      },
      {
        id: 'minimax-h3',
        ...media(
          ['video'],
          { architecture: { input_modalities: ['text', 'image'], output_modalities: ['video'] } },
          { modality: 'video', kind: 'Video', route: '/v1/videos' },
        ),
      },
      {
        id: 'yue2-3b',
        ...media(
          ['music'],
          { architecture: { output_modalities: ['audio'] } },
          {
            modality: 'audio-generation',
            kind: 'Music and sound',
            route: '/upstream/yue2-3b/v1/audio/music',
            also: ['/upstream/yue2-3b/v1/audio/sound-effects'],
          },
        ),
      },
      {
        id: 'embeddinggemma-2',
        ...media(
          ['embed'],
          { architecture: { input_modalities: ['text'] }, capabilities: { embeddings: true } },
          { modality: 'embedding', route: '/v1/embeddings' },
        ),
      },
      {
        id: 'qwen3-reranker-0.6b',
        ...media(
          ['rerank'],
          { architecture: { input_modalities: ['text'] }, capabilities: { reranker: true } },
          { modality: 'rerank', route: '/v1/rerank' },
        ),
      },
      {
        id: 'qwen3guard-gen-4b',
        ...media(
          ['guard'],
          { architecture: { output_modalities: ['decisions'] } },
          { modality: 'decision', route: '/v1/systemone' },
        ),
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

export interface SwapStandIn {
  url: string
  /** What `GET /v1/models` answers; a test may change it. */
  listed: ReturnType<typeof listing>
  /** The selectors it lists beside its models: none, until a test names some. */
  selectors: ReturnType<typeof selector>[]
  received: Received[]
  /** The models llama-swap has loaded and ready (`GET /running`); null: it does not answer. */
  running: string[] | null
  /** How many looks at a job say it is still running before it is done. */
  looks: number
  /**
   * The statuses of its models that `/api/events` sends, one after the other, as llama-swap
   * sends one at each change; null: it has no such stream (a build before it). A chat waits
   * until they were sent, as a request waits for its model's load.
   */
  loads: StatusModel[][] | null
  /** How far a chat has been read, said before its first word to a request that asks. */
  reads: PromptProgress[]
  stop(): Promise<void>
}

/** A model in llama-swap's status: its state, and where its load is while it starts. */
export interface StatusModel {
  id: string
  state: 'stopped' | 'starting' | 'ready' | 'stopping' | 'shutdown'
  aliases?: string[]
  loadingProgress?: number
  loadingMessage?: string
}

/** Gufo's `prompt_progress`: `processed` counts the cached tokens too. */
export interface PromptProgress {
  total: number
  cache: number
  processed: number
  time_ms: number
}

export async function startSwap(): Promise<SwapStandIn> {
  const state: Omit<SwapStandIn, 'url' | 'stop'> = {
    listed: listing(),
    selectors: [],
    received: [],
    running: [],
    looks: 1,
    loads: null,
    reads: [],
  }
  // Settled once the status stream was asked for: a chat that waits for a load waits for it.
  let watched: () => void = () => {}
  const watching = new Promise<void>((resolve) => {
    watched = resolve
  })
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
    if (path === '/v1/models')
      return Response.json({ ...state.listed, data: [...state.listed.data, ...state.selectors] })
    if (path === '/running') {
      if (!state.running) return new Response('not found', { status: 404 })
      return Response.json({
        running: state.running.map((model) => ({ model, state: 'ready' })),
      })
    }
    if (path === '/api/events') {
      if (!state.loads) return new Response('not found', { status: 404 })
      // What llama-swap's own page reads: other kinds of message beside the models' status.
      const message = (type: string, data: unknown) =>
        `event:message\ndata:${JSON.stringify({ type, data: JSON.stringify(data) })}\n\n`
      const sent =
        message('uiConfig', { title: 'llama-swap' }) +
        state.loads.map((models) => message('modelStatus', models)).join('')
      watched()
      return new Response(sent, { headers: { 'content-type': 'text/event-stream' } })
    }
    if (request.method === 'POST' && path === '/v1/chat/completions') {
      // The model is loaded first: the request is held until then, as llama-swap holds it.
      if (state.loads?.length) {
        await watching
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      // A selector is answered by one of its models, a loaded one before the first, under that
      // model's own name; any other name is answered under the name asked.
      const asked = String(received.json?.model ?? '')
      const own = (name: string) =>
        state.listed.data.find(
          (entry) => entry.id === name || entry.meta.llamaswap.aliases.includes(name),
        )?.id ?? name
      const models = state.selectors
        .find((entry) => entry.id === asked)
        ?.meta.llamaswap.targets.map(own)
      const model = models?.find((id) => state.running?.includes(id)) ?? models?.[0] ?? asked
      const chunk = (delta: unknown, finish: string | null) =>
        `data: ${JSON.stringify({
          id: 'chatcmpl-stand-in',
          object: 'chat.completion.chunk',
          model,
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`
      // How far it has read, before the first word, to a request that asks (Gufo's chunks: an
      // empty delta and `prompt_progress`).
      const read =
        received.json?.return_progress === true
          ? state.reads.map(
              (prompt_progress) =>
                `data: ${JSON.stringify({
                  id: 'chatcmpl-stand-in',
                  object: 'chat.completion.chunk',
                  model,
                  choices: [{ index: 0, delta: {}, finish_reason: null }],
                  prompt_progress,
                })}\n\n`,
            )
          : []
      const chunks = [
        ...read,
        chunk({ role: 'assistant' }, null),
        chunk({ content: `Here, ${model}.` }, null),
        chunk({}, 'stop'),
      ]
      return new Response(`${chunks.join('')}data: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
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
    if (request.method === 'POST' && (path === '/v1/embeddings' || path === '/v1/rerank')) {
      // The answer names the model itself, whatever name it was asked under.
      const asked = String(received.json?.model ?? '')
      const model = state.listed.data.find(
        (entry) => entry.id === asked || entry.meta.llamaswap.aliases.includes(asked),
      )
      if (!model) return Response.json({ error: { message: `no model ${asked}` } }, { status: 404 })
      if (path === '/v1/embeddings') {
        // A model's own words for what a text is, added when the request names them.
        const prompt = received.json?.prompt_name
        const worded = (text: string) => (typeof prompt === 'string' ? `${prompt}: ${text}` : text)
        const input = received.json?.input as string[]
        return Response.json({
          model: model.id,
          data: input.map((text, index) => ({ index, embedding: vectorOf(worded(text)) })),
        })
      }
      const query = wordsOf(String(received.json?.query ?? ''))
      const documents = received.json?.documents as string[]
      return Response.json({
        model: model.id,
        results: documents.map((text, index) => {
          const held = new Set(wordsOf(text))
          const shared = query.filter((word) => held.has(word)).length
          return { index, relevance_score: query.length > 0 ? shared / query.length : 0 }
        }),
      })
    }
    if (request.method === 'POST' && path === '/v1/videos') return job(path, MP4)
    if (request.method === 'POST' && path.startsWith('/upstream/yue2-3b/v1/audio/'))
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
