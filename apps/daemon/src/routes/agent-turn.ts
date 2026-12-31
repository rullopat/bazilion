// /api/agents/:id turn and tell: the Agent's running turn, read by whoever joins it (BAZ-160),
// and a message that joins the work in progress (BAZ-159).

import type { TellRequest, TellResponse } from '@bazilion/api-types'
import { bodyLimit } from 'hono/body-limit'
import * as queue from '../core/repos/user-queue.ts'
import { selectedConversationTarget } from '../lib/conversation-target.ts'
import { getCtx } from '../lib/ctx.ts'
import { credentialCheck } from '../lib/middleware-auth.ts'
import { joinTurn, tellTurn } from '../lib/running-turns.ts'
import { enqueueUserInput } from '../lib/user-queue.ts'
import { shownToClient } from '../runtime/pi/shown.ts'
import { jsonBody, newRouter, routeAgent } from './http.ts'
import { keepAwake } from './turn-stream.ts'

export const agentTurnRouter = newRouter()
// As a follow-up's: the message is one when the turn does not take it.
agentTurnRouter.use('/:id/tell', bodyLimit({ maxSize: 36 * 1024 * 1024 }))

/**
 * The Agent's running turn as NDJSON `TurnFrame`s: a `joined` frame with the conversation after
 * what the reader says it shows (`after` and `at`, as for the conversation's messages) and what
 * is on its way, then the turn's frames to its last. `live=only` leaves the saved messages out.
 * 204 when no turn runs in the conversation (`conversation`; the selected one without it).
 */
agentTurnRouter.get('/:id/turn', (c) => {
  const { id } = routeAgent(c)
  const after = c.req.query('after')
  const at = c.req.query('at')
  const shown =
    c.req.query('live') === 'only'
      ? ('saved' as const)
      : shownToClient(
          after === undefined || at === undefined
            ? null
            : { count: Number(after), at: at === '' ? null : Number(at) },
        )
  const conversationId =
    c.req.query('conversation') ?? selectedConversationTarget(getCtx().db, id)?.id
  // A turn of a conversation nobody named, where none is selected, is nobody's to join.
  if (conversationId === undefined) return c.body(null, 204)
  const leave = new AbortController()
  const frames = joinTurn(id, { conversationId, shown, signal: leave.signal })
  if (!frames) return c.body(null, 204)
  const stillValid = credentialCheck(c)
  const encoder = new TextEncoder()
  let asleep = () => {}
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // The headers go before the worker answers. NDJSON readers ignore blank lines.
      controller.enqueue(encoder.encode('\n'))
      // A reader that may read no more is one that left.
      asleep = keepAwake(controller, stillValid, () => leave.abort())
      try {
        for await (const frame of frames) {
          controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`))
        }
      } catch {
        // The reader left: the turn goes on without it.
      }
      asleep()
      leave.abort()
      try {
        controller.close()
      } catch {}
    },
    cancel() {
      asleep()
      leave.abort()
    },
  })
  return new Response(stream, {
    headers: {
      'content-type': 'application/x-ndjson',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    },
  })
})

/**
 * Tell the working Agent something now: it reads the message once the step it is at is done.
 * When no turn of the conversation takes it (none runs, or it is ending), the message waits as
 * a follow-up, as it would have.
 */
agentTurnRouter.post('/:id/tell', async (c) => {
  const { id } = routeAgent(c)
  const body = await jsonBody<TellRequest>(c)
  const input = { message: body?.message as string, attachments: body?.attachments ?? [] }
  queue.validateInput(input.message, input.attachments)
  if (!input.message.trim() && !input.attachments.length)
    throw new queue.QueueInputError('The message is empty')
  const conversationId = body?.conversationId ?? selectedConversationTarget(getCtx().db, id)?.id
  const told = conversationId === undefined ? null : await tellTurn(id, conversationId, input)
  if (told) return c.json({ told: true, id: told.id } satisfies TellResponse)
  // A follow-up of the conversation it was told in, whichever one is selected by now.
  const queued = await enqueueUserInput(id, {
    ...input,
    ...(body?.conversationId ? { conversationId: body.conversationId } : {}),
  })
  return c.json({ told: false, queued } satisfies TellResponse, 202)
})
