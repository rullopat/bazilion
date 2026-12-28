import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

type MockHandler = unknown | ((req: IncomingMessage, res: ServerResponse) => void)

export interface MockLlm {
  url: string
  push(responses: MockHandler[]): void
  /** Persistent handler used when the queue is empty (instead of a 500). */
  setFallback(handler: MockHandler): void
  /** The window LM Studio says test-model is loaded with; null: it is not loaded. */
  setModelWindow(window: number | null): void
  /**
   * The window LM Studio loads test-model with for a request that names it while it is not loaded
   * (its loading on demand); null, as at the start: it does not load it.
   */
  loadOnRequest(window: number | null): void
  reset(): void
  callCount(): number
  stop(): Promise<void>
}

export interface CannedMessage {
  role?: string
  content?: string | null
  tool_calls?: Array<{
    id: string
    type: string
    function: { name: string; arguments: string }
  }>
}
interface CannedChoice {
  message: CannedMessage
  finish_reason?: string
}
export interface CannedResponse {
  choices: CannedChoice[]
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
}

/** A canned final assistant answer. */
export function reply(content: string): CannedResponse {
  return { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }
}

/** The window a stand-in LM Studio says its models are loaded with, unless a test says otherwise. */
export const FIXTURE_WINDOW = 32_768

/**
 * LM Studio's two model listings for a stand-in server: the OpenAI one (`/v1/models`) and its
 * own (`/api/v1/models`), which says the window each loaded model has (none when `window` is
 * null); and Ollama's running models (`/api/ps`) and what a model can do (`/api/show`), so that
 * a stand-in can be Ollama too. Null for any other request.
 */
export function lmStudioListing(
  request: IncomingMessage,
  models: ReadonlyArray<{ id: string; window: number | null }>,
): string | null {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname
  // Ollama's word on what a model can do is asked for with a POST.
  if (path === '/api/show') return JSON.stringify({ capabilities: ['completion', 'tools'] })
  if (request.method !== 'GET') return null
  if (path === '/v1/models') {
    return JSON.stringify({
      object: 'list',
      data: models.map(({ id }) => ({ id, object: 'model', created: 0, owned_by: 'lmstudio' })),
    })
  }
  if (path === '/api/ps') {
    return JSON.stringify({
      models: models.flatMap(({ id, window }) =>
        window ? [{ name: id, model: id, context_length: window }] : [],
      ),
    })
  }
  if (path === '/api/v1/models') {
    return JSON.stringify({
      models: models.map(({ id, window }) => ({
        type: 'llm',
        key: id,
        loaded_instances: window ? [{ id, config: { context_length: window } }] : [],
      })),
    })
  }
  return null
}

/** Answer a model listing, as `lmStudioListing` gives it; false when the request is not one. */
export function answerListing(
  request: IncomingMessage,
  response: ServerResponse,
  models: ReadonlyArray<{ id: string; window: number | null }> = [
    { id: 'test-model', window: FIXTURE_WINDOW },
  ],
): boolean {
  const listing = lmStudioListing(request, models)
  if (listing === null) return false
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(listing)
  return true
}

let toolCallCount = 0
/** A canned assistant turn that calls one tool. */
export function toolCall(name: string, args: unknown): CannedResponse {
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: `call-${name}-${++toolCallCount}`,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
  }
}

/**
 * Translate a canned non-streaming OpenAI-shaped response into OpenAI SSE
 * chunks and write them to `res`. Pi-ai's openai-completions client always
 * runs in `stream: true` mode, so LMStudio-style JSON bodies need to be
 * re-chunked into `data: {...}\n\n` lines terminated by `data: [DONE]`.
 */
export function sseFromCanned(res: ServerResponse, canned: CannedResponse): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  const choice = canned.choices[0]
  const message = choice?.message ?? {}
  const finish = choice?.finish_reason ?? 'stop'

  // Role delta (always first in OpenAI's SSE protocol).
  const roleChunk = {
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
  }
  res.write(`data: ${JSON.stringify(roleChunk)}\n\n`)

  if (typeof message.content === 'string' && message.content.length > 0) {
    const textChunk = {
      id: 'chatcmpl-mock',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { content: message.content }, finish_reason: null }],
    }
    res.write(`data: ${JSON.stringify(textChunk)}\n\n`)
  }

  if (message.tool_calls && message.tool_calls.length > 0) {
    const toolChunk = {
      id: 'chatcmpl-mock',
      object: 'chat.completion.chunk',
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: message.tool_calls.map((tc, i) => ({
              index: i,
              id: tc.id,
              type: tc.type,
              function: { name: tc.function.name, arguments: tc.function.arguments },
            })),
          },
          finish_reason: null,
        },
      ],
    }
    res.write(`data: ${JSON.stringify(toolChunk)}\n\n`)
  }

  const finalChunk = {
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: {}, finish_reason: finish }],
    usage: canned.usage,
  }
  res.write(`data: ${JSON.stringify(finalChunk)}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
}

/** A reply, keeping the request's body for the test to read. */
export function replyKeeping(content: string, bodies: string[]) {
  return (req: IncomingMessage, res: ServerResponse) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      bodies.push(body)
      sseFromCanned(res, reply(content))
    })
  }
}

/**
 * Start a node:http server that serves LMStudio-style /v1/chat/completions
 * responses from an in-memory queue. Push responses before each turn — the
 * server consumes them in order. Queue items may be objects (OpenAI-shaped
 * non-streaming responses, translated to SSE on the wire) or functions
 * `(req, res) => void` for custom behavior such as routing by request body
 * (e.g. inbox-wake vs operator turns) or a handler that never responds.
 */
export function startLmStudioMock(): Promise<MockLlm> {
  const queue: MockHandler[] = []
  let fallback: MockHandler = null
  let modelWindow: number | null = FIXTURE_WINDOW
  let loadsWith: number | null = null
  let calls = 0
  const server = createServer((req, res) => {
    // A model listing consumes no queue item and never counts as a completion call.
    if (answerListing(req, res, [{ id: 'test-model', window: modelWindow }])) return
    calls++
    modelWindow ??= loadsWith
    const item = queue.length > 0 ? queue.shift() : fallback
    if (!item) {
      res.writeHead(500, { 'content-type': 'text/plain' })
      res.end('mock response queue empty')
      return
    }
    if (typeof item === 'function') {
      ;(item as (req: IncomingMessage, res: ServerResponse) => void)(req, res)
      return
    }
    sseFromCanned(res, item as CannedResponse)
  })
  return new Promise((resolve) => {
    // Literal loopback keeps synthetic-provider tests independent of host DNS/NSS files.
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') throw new Error('unexpected server address')
      resolve({
        url: `http://127.0.0.1:${addr.port}/v1`,
        push(items) {
          queue.push(...items)
        },
        setFallback(handler) {
          fallback = handler
        },
        setModelWindow(window) {
          modelWindow = window
        },
        loadOnRequest(window) {
          loadsWith = window
        },
        reset() {
          queue.length = 0
          fallback = null
          modelWindow = FIXTURE_WINDOW
          loadsWith = null
          calls = 0
        },
        callCount: () => calls,
        stop: () => new Promise((r) => server.close(() => r())),
      })
    })
  })
}
