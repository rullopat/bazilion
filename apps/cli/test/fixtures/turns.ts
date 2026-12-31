// What tests of a turn that runs share: a model that answers when the test lets it, and an NDJSON
// answer read as it comes.

import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ChatFrame, SessionEvent, TurnFrame } from '@bazilion/api-types'
import { type CannedResponse, sseFromCanned } from './mock-lmstudio.ts'

/** Something a test waits for, and lets happen. */
export function gate() {
  let open!: () => void
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, opened }
}

/**
 * A request the model keeps until the test lets it go: it says when it came, keeps what it was
 * sent, writes `first` as the start of its reply at once, and the rest (`canned`) when let go.
 */
export function holding(canned: CannedResponse, bodies: string[], first?: string) {
  const came = gate()
  const go = gate()
  const handler = (request: IncomingMessage, response: ServerResponse) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk
    })
    request.on('end', async () => {
      bodies.push(body)
      const closed = once(response, 'close')
      if (first) {
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
        })
        for (const delta of [{ role: 'assistant' }, { content: first }]) {
          response.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl-mock',
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta, finish_reason: null }],
            })}\n\n`,
          )
        }
      }
      came.open()
      // A turn that was stopped meanwhile has closed the request: nothing more to write.
      const outcome = await Promise.race([go.opened.then(() => 'go'), closed.then(() => 'closed')])
      if (outcome === 'closed') return
      if (!first) return sseFromCanned(response, canned)
      const choice = canned.choices[0]
      if (choice?.message.content) {
        response.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-mock',
            object: 'chat.completion.chunk',
            choices: [
              { index: 0, delta: { content: choice.message.content }, finish_reason: null },
            ],
          })}\n\n`,
        )
      }
      const calls = choice?.message.tool_calls ?? []
      if (calls.length > 0) {
        response.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-mock',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: { tool_calls: calls.map((call, index) => ({ index, ...call })) },
                finish_reason: null,
              },
            ],
          })}\n\n`,
        )
      }
      response.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-mock',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: choice?.finish_reason ?? 'stop' }],
        })}\n\n`,
      )
      response.end('data: [DONE]\n\n')
    })
  }
  return { handler, came: came.opened, go: go.open }
}

/** An NDJSON answer, read as it comes: its frames so far, and a wait for one. */
export function reading<Frame>(response: Response) {
  const frames: Frame[] = []
  let waiting: Array<() => void> = []
  let ended = false
  const tell = () => {
    for (const waiter of waiting.splice(0)) waiter()
    waiting = []
  }
  const done = (async () => {
    const decoder = new TextDecoder()
    let pending = ''
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        pending += decoder.decode(chunk, { stream: true })
        const lines = pending.split('\n')
        pending = lines.pop() ?? ''
        for (const line of lines) if (line.trim()) frames.push(JSON.parse(line) as Frame)
        tell()
      }
    } finally {
      ended = true
      tell()
    }
  })()
  return {
    frames,
    done,
    /** The first frame that passes, waited for. */
    async until<Found extends Frame>(
      passes: (frame: Frame) => frame is Found,
      what: string,
    ): Promise<Found> {
      for (let seen = 0; ; ) {
        for (; seen < frames.length; seen++) {
          const frame = frames[seen]
          if (frame !== undefined && passes(frame)) return frame
        }
        if (ended) throw new Error(`the answer ended before ${what}`)
        await new Promise<void>((resolve) => waiting.push(resolve))
      }
    },
  }
}

type EventFrame<Type extends SessionEvent['type']> = {
  kind: 'event'
  event: Extract<SessionEvent, { type: Type }>
}

/** A frame that carries an event of `type`, and passes `also` when given. */
export function event<Type extends SessionEvent['type']>(
  type: Type,
  also: (event: Extract<SessionEvent, { type: Type }>) => boolean = () => true,
) {
  return (frame: ChatFrame | TurnFrame): frame is EventFrame<Type> =>
    frame.kind === 'event' &&
    frame.event.type === type &&
    also(frame.event as Extract<SessionEvent, { type: Type }>)
}
export const kind =
  <Kind extends TurnFrame['kind']>(wanted: Kind) =>
  (frame: ChatFrame | TurnFrame): frame is Extract<TurnFrame, { kind: Kind }> =>
    frame.kind === wanted

/** What the model was sent as the conversation: each message's role and text. */
export function sentMessages(body: string): Array<{ role: string; text: string }> {
  const { messages } = JSON.parse(body) as {
    messages: Array<{ role: string; content: unknown }>
  }
  return messages.map(({ role, content }) => ({
    role,
    text:
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.map((part: { text?: string }) => part.text ?? '').join('')
          : '',
  }))
}
