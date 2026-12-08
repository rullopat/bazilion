import { join } from 'node:path'
import type {
  ConversationListResponse,
  ConversationMessagesResponse,
  ConversationReadResponse,
  ConversationSearchResponse,
  ConversationUsage,
  ModelRequestDeleteResponse,
  ModelRequestListResponse,
  ModelRequestResponse,
  NewConversationInput,
  ResolvedAgent,
} from '@bazilion/api-types'
import { resolveAgent } from '../core/agent/resolve.ts'
import { mergeSecretsIntoEnv } from '../core/index.ts'
import * as conversations from '../core/repos/conversations.ts'
import { runAgentLifecycleMutation } from '../lib/agent-cancel.ts'
import { placesOf } from '../lib/agent-files.ts'
import { searchConversations } from '../lib/conversation-search.ts'
import { selectConversation, startConversation } from '../lib/conversation-target.ts'
import { getCtx } from '../lib/ctx.ts'
import { helperWritesTo } from '../lib/helpers.ts'
import {
  deleteModelRequests,
  listModelRequests,
  readModelRequest,
  recordingRequests,
} from '../lib/model-requests/index.ts'
import { conversationUsage, planProviders } from '../lib/usage.ts'
import { namedFileFinder } from '../runtime/agent-files.ts'
import {
  conversationImageUrl,
  latestPart,
  loadConversation,
  loadConversationRange,
  piMessagesToProviderView,
  readSessionImage,
} from '../runtime/index.ts'
import { envSecretValues } from '../runtime/worker/runtime.ts'
import { jsonBody, newRouter, routeAgent, routeAgentRef } from './http.ts'

// The conversation library: list, start, read, rename and switch an Agent's conversations.

export const conversationsRouter = newRouter<{ Variables: { agentId: string } }>()

/** `GET /api/conversations/search?q=…[&agent=…][&limit=…]`: messages holding every word. */
export const conversationSearchRouter = newRouter()

conversationSearchRouter.get('/search', async (c) => {
  const { db, paths, authToken } = getCtx()
  const agent = c.req.query('agent')
  return c.json(
    (await searchConversations(db, paths, {
      signal: c.req.raw.signal,
      query: c.req.query('q') ?? '',
      ...(agent ? { agentId: routeAgentRef(agent).id } : {}),
      limit: Number(c.req.query('limit') ?? 20) || 20,
      secrets: envSecretValues(mergeSecretsIntoEnv(db, authToken)),
    })) satisfies ConversationSearchResponse,
  )
})

conversationsRouter.use('/:agentId/conversations/*', async (c, next) => {
  // Accepts an Agent id, unique name or id prefix; everything below uses the full id.
  c.set('agentId', routeAgent(c, 'agentId').id)
  await next()
})

conversationsRouter.get('/:agentId/conversations', (c) => {
  const { db, paths } = getCtx()
  const list = conversations.list(
    db,
    c.get('agentId'),
    Number(c.req.query('limit') ?? 20),
    Number(c.req.query('offset') ?? 0),
  )
  const used = conversationUsage(
    paths,
    c.get('agentId'),
    planProviders(mergeSecretsIntoEnv(db, getCtx().authToken)),
  )
  const usage: Record<string, ConversationUsage> = {}
  for (const conversation of list.conversations) {
    const found = used.get(conversation.id)
    if (found) usage[conversation.id] = found
  }
  return c.json({ ...list, usage } satisfies ConversationListResponse)
})

/** Start a new conversation and make it the one new turns write to. */
conversationsRouter.post('/:agentId/conversations', async (c) => {
  const input = await jsonBody<NewConversationInput>(c)
  const agentId = c.get('agentId')
  const { db, paths } = getCtx()
  return c.json(
    await runAgentLifecycleMutation(agentId, () =>
      startConversation(db, paths, agentId, input?.title),
    ),
  )
})

/**
 * A picture of a conversation, by the `ref` its history gives it: the history carries where each
 * is, never its bytes. A picture in a transcript never changes, so the browser keeps it.
 */
conversationsRouter.get('/:agentId/conversations/:id/images/:ref', (c) => {
  const { db, paths } = getCtx()
  const agentId = c.get('agentId')
  const id = c.req.param('id')
  if (!conversations.get(db, agentId, id)) return c.json({ error: 'Conversation not found' }, 404)
  let image: ReturnType<typeof readSessionImage>
  try {
    image = readSessionImage(join(paths.agentDir(agentId), 'sessions'), id, c.req.param('ref'))
  } catch {
    image = null
  }
  if (!image) return c.json({ error: 'Picture not found' }, 404)
  // Only a raster picture is shown as one; anything else is bytes to download.
  const shown = /^image\/(png|jpeg|gif|webp)$/.test(image.mimeType)
  return c.body(new Uint8Array(image.bytes), 200, {
    'content-type': shown ? image.mimeType : 'application/octet-stream',
    'cache-control': 'private, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
  })
})

/**
 * The messages of a conversation from position `from` up to `to`: an earlier part of it, which
 * its reader was told of and not sent (`earlier`). 404 when the conversation holds no such
 * positions: it is not the one the reader was told of any more.
 */
conversationsRouter.get('/:agentId/conversations/:id/messages', (c) => {
  const { db, paths, authToken } = getCtx()
  const agentId = c.get('agentId')
  const id = c.req.param('id')
  if (!conversations.get(db, agentId, id)) return c.json({ error: 'Conversation not found' }, 404)
  const from = Number(c.req.query('from'))
  const to = Number(c.req.query('to'))
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from) {
    return c.json({ error: 'from and to are positions in the conversation, from before to' }, 400)
  }
  let part: ReturnType<typeof loadConversationRange>
  let agent: ResolvedAgent
  try {
    agent = resolveAgent(db, paths, agentId)
    part = loadConversationRange(agent, paths, { id }, from, to)
  } catch {
    return c.json({ error: 'Conversation history is missing, corrupt or unavailable' }, 409)
  }
  if (!part) return c.json({ error: 'The conversation has no such messages' }, 404)
  return c.json({
    messages: piMessagesToProviderView(
      part,
      envSecretValues(mergeSecretsIntoEnv(db, authToken)),
      conversationImageUrl(agentId, id),
      namedFileFinder(placesOf(db, agent)),
    ),
  } satisfies ConversationMessagesResponse)
})

/**
 * A conversation, to read: whole, or with `part=latest` from its latest compaction on, with where
 * its earlier parts are.
 */
conversationsRouter.get('/:agentId/conversations/:id', (c) => {
  const { db, paths, authToken } = getCtx()
  const agentId = c.get('agentId')
  const id = c.req.param('id')
  const conversation = conversations.get(db, agentId, id)
  if (!conversation) return c.json({ error: 'Conversation not found' }, 404)
  try {
    const agent = resolveAgent(db, paths, agentId)
    const history = loadConversation(agent, paths, { id })
    const shown =
      c.req.query('part') === 'latest'
        ? latestPart(history)
        : { messages: history.messages, earlier: [] }
    const messages = piMessagesToProviderView(
      shown.messages,
      envSecretValues(mergeSecretsIntoEnv(db, authToken)),
      conversationImageUrl(agentId, id),
      namedFileFinder(placesOf(db, agent)),
    )
    const usage =
      conversationUsage(paths, agentId, planProviders(mergeSecretsIntoEnv(db, authToken))).get(
        id,
      ) ?? null
    return c.json({
      conversation,
      messages,
      ...(shown.earlier.length > 0 ? { earlier: shown.earlier } : {}),
      compactions: history.compactions,
      usage,
    } satisfies ConversationReadResponse)
  } catch {
    return c.json(
      {
        error: 'Conversation history is missing, corrupt or unavailable',
        conversation,
      },
      409,
    )
  }
})

// Requests to the model (BAZ-120): what each turn of the conversation handed the provider, kept
// while Developer tools record them (`BAZILION_RECORD_REQUESTS`).

conversationsRouter.get('/:agentId/conversations/:id/requests', (c) => {
  const { db, paths, authToken } = getCtx()
  const agentId = c.get('agentId')
  const id = c.req.param('id')
  if (!conversations.get(db, agentId, id)) return c.json({ error: 'Conversation not found' }, 404)
  return c.json({
    recording: recordingRequests(mergeSecretsIntoEnv(db, authToken)),
    requests: listModelRequests(paths.agentDir(agentId), id),
  } satisfies ModelRequestListResponse)
})

/** One request whole; `?images=true` keeps the pictures in its body instead of a note of each. */
conversationsRouter.get('/:agentId/conversations/:id/requests/:n', (c) => {
  const { db, paths } = getCtx()
  const agentId = c.get('agentId')
  const id = c.req.param('id')
  if (!conversations.get(db, agentId, id)) return c.json({ error: 'Conversation not found' }, 404)
  const n = c.req.param('n')
  const request = /^[1-9][0-9]*$/.test(n)
    ? readModelRequest(paths.agentDir(agentId), id, Number(n), {
        images: c.req.query('images') === 'true',
      })
    : null
  if (!request) return c.json({ error: 'Request not found' }, 404)
  return c.json(request satisfies ModelRequestResponse)
})

conversationsRouter.delete('/:agentId/conversations/:id/requests', (c) => {
  const { db, paths } = getCtx()
  const agentId = c.get('agentId')
  const id = c.req.param('id')
  if (!conversations.get(db, agentId, id)) return c.json({ error: 'Conversation not found' }, 404)
  return c.json({
    deleted: deleteModelRequests(paths.agentDir(agentId), id),
  } satisfies ModelRequestDeleteResponse)
})

/** Switch to an earlier conversation: new turns write to it. Refused while a turn runs. */
conversationsRouter.post('/:agentId/conversations/:id/select', async (c) => {
  const agentId = c.get('agentId')
  const id = c.req.param('id')
  const { db, paths } = getCtx()
  // Two writers of one transcript would each lose what the other wrote.
  if (helperWritesTo(agentId, id)) {
    return c.json(
      {
        error: 'A helper is still working in that conversation: continue it once it has finished.',
      },
      409,
    )
  }
  return c.json({
    conversation: await runAgentLifecycleMutation(agentId, () =>
      selectConversation(db, paths, agentId, id),
    ),
  })
})

conversationsRouter.patch('/:agentId/conversations/:id', async (c) => {
  const input = await jsonBody<{ title: string }>(c)
  return c.json({
    conversation: conversations.rename(
      getCtx().db,
      c.get('agentId'),
      c.req.param('id'),
      input?.title as string,
    ),
  })
})
