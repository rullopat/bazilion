// A stand-in OpenAI-compatible model server for the browser tests and the website's pictures. It
// answers each chat turn from a script chosen by the last user message, one step per model call:
// a step's text is the reply, its tools are tool calls the Agent then runs. Nothing is sent to a
// real provider.

import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface ToolCall {
  name: string
  args: unknown
}

export interface Step {
  text?: string
  tools?: ToolCall[]
  /** Hold the reply back this long, so a turn stays in progress. */
  delay?: number
  /**
   * Send the text a piece at a time, this many milliseconds apart, as a model writes it.
   * Without it the whole text is one piece.
   */
  every?: number
  /** How many words to a piece (three unless said): a connection often hands over many at once. */
  words?: number
  /** Refuse the request instead, with this status and message, as a provider's error says it. */
  refuse?: { status: number; message: string }
  /**
   * How many tokens the request was, as the server reports it with this reply: how full the
   * model's window is by then. Without it every request is the same small size.
   */
  tokens?: number
  /**
   * Write the reply's first tool call a piece at a time, `every` milliseconds apart, as a model
   * writes a long one: its name first, then its arguments in `pieces` parts.
   */
  writes?: { pieces: number; every: number }
  /**
   * Say how far the request has been read before the first word, as a llama.cpp server does for
   * a request that asks (`return_progress`): `pieces` times, `every` milliseconds apart, from
   * what was cached to the whole of it.
   */
  reads?: { total: number; cache: number; pieces: number; every: number }
}

export interface Script {
  match: RegExp
  steps: () => Step[]
  /** It answers another Agent's message too, which otherwise gets an acknowledgement. */
  wakes?: boolean
}

export interface ModelServer {
  /** The OpenAI-compatible base URL, ending in /v1. */
  url: string
  /** The model id it is chosen by default; it lists `models`. */
  model: string
  /** List these from now on, as a server does once models are loaded or unloaded. */
  setModels(ids: readonly string[]): void
  close(): Promise<void>
}

/** The context window the stand-in says its models are loaded with, as LM Studio does. */
const WINDOW = 32_768

const WAKE = [
  'Got it. Starting on this now; I will report back when it is ready for review.',
  'Understood. I have what I need and will deliver before the checkpoint.',
]

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content))
    return content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('')
  return ''
}

/** The step a request asks for: the script of its last user message, at the step it reached. */
export function answer(
  scripts: readonly Script[],
  messages: readonly { role: string; content?: unknown }[],
  wakes = { count: 0 },
): Step {
  const lastUser = messages.findLastIndex((message) => message.role === 'user')
  const prompt = lastUser >= 0 ? textOf(messages[lastUser]?.content) : ''
  const step = messages.slice(lastUser + 1).filter((message) => message.role === 'assistant').length
  if (prompt.includes('[[bazilion:inbox-wake]]')) {
    const own = scripts.find((entry) => entry.wakes && entry.match.test(prompt))
    if (own) return own.steps()[step] ?? { text: 'Done.' }
    return step === 0 ? { text: WAKE[wakes.count++ % WAKE.length] } : { text: 'Noted.' }
  }
  const script = scripts.find((entry) => !entry.wakes && entry.match.test(prompt))
  if (!script) return { text: 'Noted. Tell me what you would like me to do next.' }
  return script.steps()[step] ?? { text: 'Done.' }
}

/**
 * Usage as a server with a prompt cache reports it: the prompt as llama.cpp renders it (the system
 * message, the tools, then the other messages), about four characters a token, and the part it
 * shares with the request before read from the cache.
 */
function cachedUsage(
  body: { tools?: unknown[]; messages?: { role: string }[] },
  previous: { prompt: string },
): Record<string, unknown> {
  const messages = body.messages ?? []
  const system = messages[0]?.role === 'system' ? [messages[0]] : []
  const prompt = JSON.stringify([...system, body.tools ?? [], ...messages.slice(system.length)])
  let same = 0
  while (same < prompt.length && prompt[same] === previous.prompt[same]) same++
  previous.prompt = prompt
  const tokens = Math.ceil(prompt.length / 4)
  return {
    prompt_tokens: tokens,
    completion_tokens: 180,
    total_tokens: tokens + 180,
    prompt_tokens_details: { cached_tokens: Math.floor(same / 4) },
  }
}

export async function startModelServer(
  scripts: readonly Script[],
  {
    port = 0,
    model = 'paper-coder-32b',
    models = [model],
    cache = false,
  }: {
    port?: number
    model?: string
    models?: string[]
    /** Report a prompt cache's reads (`cachedUsage`) instead of the same usage every time. */
    cache?: boolean
  } = {},
): Promise<ModelServer> {
  const wakes = { count: 0 }
  const previous = { prompt: '' }
  const held = new Set<NodeJS.Timeout>()
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => {
      raw += chunk
    })
    request.on('end', () => {
      // What a llama.cpp server says of the model it serves: the window it is loaded with.
      if (request.method === 'GET' && request.url?.split('?')[0]?.endsWith('/props')) {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ default_generation_settings: { n_ctx: WINDOW } }))
        return
      }
      if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) {
        response.writeHead(request.url?.endsWith('/models') ? 200 : 404, {
          'content-type': 'application/json',
        })
        // LM Studio's own listing says the window each loaded model has.
        response.end(
          JSON.stringify(
            request.url?.endsWith('/api/v1/models')
              ? {
                  models: models.map((id) => ({
                    key: id,
                    capabilities: { vision: false },
                    loaded_instances: [{ id, config: { context_length: WINDOW } }],
                  })),
                }
              : { data: models.map((id) => ({ id })) },
          ),
        )
        return
      }
      const body = JSON.parse(raw) as {
        model: string
        tools?: unknown[]
        messages?: { role: string }[]
        return_progress?: boolean
      }
      const reply = answer(scripts, body.messages ?? [], wakes)
      if (reply.refuse) {
        response.writeHead(reply.refuse.status, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: reply.refuse.message } }))
        return
      }
      const chunk = (delta: unknown, finishReason: string | null = null) =>
        `data: ${JSON.stringify({ id: 'stand-in', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`
      // A text that is written piece by piece starts empty: its pieces follow.
      const pieces = reply.every ? (reply.text ?? '').split(/(?<=\s)/) : []
      const first = chunk({
        role: 'assistant',
        content: pieces.length > 0 ? '' : (reply.text ?? ''),
      })
      const tools = reply.tools ?? []
      const call = (index: number, name: string, args: string) =>
        chunk({
          tool_calls: [
            {
              index,
              id: `call_${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 8)}`,
              type: 'function',
              function: { name, arguments: args },
            },
          ],
        })
      // A call written a piece at a time is sent apart from the others, before them.
      const slow = reply.writes && tools[0] ? { ...reply.writes, tool: tools[0] } : null
      let out = ''
      tools.forEach((tool, index) => {
        if (slow && index === 0) return
        out += call(index, tool.name, JSON.stringify(tool.args))
      })
      out += chunk({}, tools.length > 0 ? 'tool_calls' : 'stop')
      const prompt = reply.tokens ?? 1200
      const usage = cache
        ? cachedUsage(body, previous)
        : { prompt_tokens: prompt, completion_tokens: 180, total_tokens: prompt + 180 }
      out += `data: ${JSON.stringify({ id: 'stand-in', object: 'chat.completion.chunk', model: body.model, choices: [], usage })}\n\n`
      // How far it has read, for a request that asks: a chunk with an empty delta each time.
      const reads = body.return_progress === true ? reply.reads : undefined
      const read = (piece: number) => {
        if (!reads) return ''
        const processed =
          reads.cache + Math.round(((reads.total - reads.cache) * piece) / reads.pieces)
        return `data: ${JSON.stringify({ id: 'stand-in', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: {}, finish_reason: null }], prompt_progress: { total: reads.total, cache: reads.cache, processed, time_ms: piece * reads.every } })}\n\n`
      }
      const wait = (ms: number | undefined, then: () => void) => {
        const timer = setTimeout(() => {
          held.delete(timer)
          then()
        }, ms)
        held.add(timer)
      }
      // The text, a few words to a piece.
      const words = (then: () => void) => {
        const size = reply.words ?? 3
        let next = 0
        const more = () => {
          if (response.destroyed) return
          if (next >= pieces.length) return then()
          response.write(chunk({ content: pieces.slice(next, next + size).join('') }))
          next += size
          wait(reply.every, more)
        }
        more()
      }
      // The call that is written a piece at a time: its name, then its arguments.
      const written = (then: () => void) => {
        if (!slow) return then()
        const args = JSON.stringify(slow.tool.args)
        const size = Math.ceil(args.length / slow.pieces)
        response.write(call(0, slow.tool.name, ''))
        let next = 0
        const more = () => {
          if (response.destroyed) return
          if (next >= args.length) return then()
          response.write(
            chunk({
              tool_calls: [{ index: 0, function: { arguments: args.slice(next, next + size) } }],
            }),
          )
          next += size
          wait(slow.every, more)
        }
        more()
      }
      const send = (piece = 0) => {
        if (response.destroyed) return
        if (piece === 0) response.writeHead(200, { 'content-type': 'text/event-stream' })
        if (reads && piece <= reads.pieces) {
          response.write(read(piece))
          return wait(reads.every, () => send(piece + 1))
        }
        if (pieces.length === 0 && !slow) return response.end(`${first}${out}data: [DONE]\n\n`)
        // Piece by piece, then the rest of the answer (its end, what it used).
        response.write(first)
        words(() =>
          written(() => {
            if (!response.destroyed) response.end(`${out}data: [DONE]\n\n`)
          }),
        )
      }
      if (!reply.delay) return send()
      wait(reply.delay, send)
    })
  })
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  const { port: bound } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${bound}/v1`,
    model,
    setModels: (ids) => {
      models.splice(0, models.length, ...ids)
    },
    close: () =>
      new Promise((resolve) => {
        for (const timer of held) clearTimeout(timer)
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
