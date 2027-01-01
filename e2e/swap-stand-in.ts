// A stand-in for a llama-swap server that takes its time (BAZ-164). It loads its model when that
// is first asked, holds the request meanwhile and says where the load is in its status stream
// (`GET /api/events`), as llama-swap does with Gufo behind it; then it reads what it was sent and
// says how far it is to a request that asks (`return_progress`). What a browser test needs to
// see an Agent's line go through a load and a reading.

import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface SlowSwap {
  /** Its OpenAI-compatible address (…/v1). */
  url: string
  close(): Promise<void>
}

export interface SlowSwapOptions {
  model: string
  /** The context the model is started with, which the listing states. */
  window: number
  /** The stages of a load, in order, with how long each lasts. */
  stages: { message: string; progress: number; ms: number }[]
  /** What a request is: its tokens, those the server had already, and how it reads the rest. */
  reads: { total: number; cache: number; pieces: number; every: number }
  reply: string
}

export async function startSlowSwap(options: SlowSwapOptions): Promise<SlowSwap> {
  const { model } = options
  const held = new Set<NodeJS.Timeout>()
  const streams = new Set<ServerResponse>()
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        held.delete(timer)
        resolve()
      }, ms)
      held.add(timer)
    })

  // The model's status as llama-swap's own page reads it: nothing until it is first asked.
  let status: Record<string, unknown>[] = []
  const message = () =>
    `event:message\ndata:${JSON.stringify({ type: 'modelStatus', data: JSON.stringify(status) })}\n\n`
  const say = (next: Record<string, unknown>[]) => {
    status = next
    for (const stream of streams) stream.write(message())
  }
  let loading: Promise<void> | undefined
  const load = () => {
    loading ??= (async () => {
      say([{ id: model, state: 'starting' }])
      await wait(250)
      for (const stage of options.stages) {
        say([
          {
            id: model,
            state: 'starting',
            loadingProgress: stage.progress,
            loadingMessage: stage.message,
          },
        ])
        await wait(stage.ms)
      }
      say([{ id: model, state: 'ready' }])
    })()
    return loading
  }
  const ready = () => status[0]?.state === 'ready'

  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => {
      raw += chunk
    })
    request.on('end', async () => {
      const path = request.url?.split('?')[0] ?? ''
      const json = (body: unknown, code = 200) => {
        response.writeHead(code, { 'content-type': 'application/json' })
        response.end(JSON.stringify(body))
      }
      if (path === '/v1/models') {
        return json({
          object: 'list',
          data: [
            {
              id: model,
              architecture: { input_modalities: ['text'], output_modalities: ['text'] },
              capabilities: { function_calling: true },
              context_length: options.window,
              context_window: options.window,
              meta: {
                n_ctx: options.window,
                llamaswap: {
                  type: 'model',
                  aliases: [],
                  multi_gufo: { modality: 'llm', kind: 'Chat', route: '/v1/chat/completions' },
                },
              },
              status: { value: ready() ? 'loaded' : 'unloaded' },
            },
          ],
        })
      }
      if (path === '/running') return json({ running: ready() ? [{ model, state: 'ready' }] : [] })
      if (path === '/api/events') {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write(message())
        streams.add(response)
        response.on('close', () => streams.delete(response))
        return
      }
      if (request.method !== 'POST' || path !== '/v1/chat/completions')
        return json({ error: { message: 'not found' } }, 404)

      // The request is held while the model is loaded, as llama-swap holds it.
      const body = JSON.parse(raw) as { return_progress?: boolean }
      await load()
      if (response.destroyed) return
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunk = (delta: unknown, finish: string | null, more: Record<string, unknown> = {}) =>
        `data: ${JSON.stringify({ id: 'stand-in', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: finish }], ...more })}\n\n`
      const { total, cache, pieces, every } = options.reads
      if (body.return_progress === true) {
        for (let piece = 0; piece <= pieces; piece++) {
          if (response.destroyed) return
          const processed = cache + Math.round(((total - cache) * piece) / pieces)
          response.write(
            chunk({}, null, {
              prompt_progress: { total, cache, processed, time_ms: piece * every },
            }),
          )
          await wait(every)
        }
      } else await wait(pieces * every)
      if (response.destroyed) return
      response.end(
        `${chunk({ role: 'assistant', content: options.reply }, null)}${chunk({}, 'stop')}data: ${JSON.stringify(
          {
            id: 'stand-in',
            object: 'chat.completion.chunk',
            model,
            choices: [],
            usage: { prompt_tokens: total, completion_tokens: 12, total_tokens: total + 12 },
          },
        )}\n\ndata: [DONE]\n\n`,
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/v1`,
    close: () =>
      new Promise((resolve) => {
        for (const timer of held) clearTimeout(timer)
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
