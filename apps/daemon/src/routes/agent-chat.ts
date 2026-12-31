// /api/agents/:id chat: the streaming turn, Stop, the selected conversation's transcript, and
// the compact / context / truncate actions on it.

import { randomUUID } from 'node:crypto'
import type {
  Attachment,
  ChatCompactRequest,
  ChatCompactResponse,
  ChatContextResponse,
  ChatFrame,
  ChatRequest,
  ContextFileEntry,
  ContextSkillEntry,
  ContextTeamEntry,
  ContextToolEntry,
  ConversationTarget,
  MediaAbility,
  SessionHeadResponse,
  SessionMessagesResponse,
  TruncateChatRequest,
  TruncateChatResponse,
} from '@bazilion/api-types'
import type { Context } from 'hono'
import { agentAbility } from '../core/ability-models.ts'
import { agentSecretValues, usableSecretName } from '../core/agent-secrets.ts'
import { DomainError } from '../core/errors.ts'
import { mergeSecretsIntoEnv, resolveAgent } from '../core/index.ts'
import { ConversationChangedError } from '../core/repos/conversations.ts'
import { runAgentLifecycleMutation } from '../lib/agent-cancel.ts'
import { placesOf } from '../lib/agent-files.ts'
import { prepareAgentTurn, runAgentTurn } from '../lib/agent-turn.ts'
import { assertProviderReady, resolveAgentApiKey } from '../lib/api-key.ts'
import { isBrowserEnabled, resolveBrowserConfig } from '../lib/browser/config.ts'
import { conversationBrowserChoice } from '../lib/browser/host.ts'
import { dockerTurn } from '../lib/coding-environment.ts'
import { selectedConversationTarget } from '../lib/conversation-target.ts'
import { getCtx } from '../lib/ctx.ts'
import { abilityReady } from '../lib/media/fallback.ts'
import { conversationChanged } from '../lib/memory/conversations.ts'
import { teamMemory } from '../lib/memory/service.ts'
import { createDbMessagingHost } from '../lib/messaging-host.ts'
import { loadRepositoryInstructions } from '../lib/repository-instructions.ts'
import { agentContacts } from '../lib/team-host.ts'
import { telegramLive } from '../lib/telegram/live.ts'
import { createDbUserMdHost } from '../lib/user-md-host.ts'
import { stopAgentTurn } from '../lib/user-queue.ts'
import { searchBackends } from '../lib/web-search.ts'
import { xSearchReady } from '../lib/x-search.ts'
import { namedFileFinder } from '../runtime/agent-files.ts'
import { hasCredentials } from '../runtime/auth/openai-codex.ts'
import {
  conversationImageUrl,
  conversationUsage,
  conversationWindow,
  createBazilionSession,
  describeTurn,
  loadHomeDocuments,
  loadSessionHead,
  loadShownConversation,
  openConversation,
  type PromptSection,
  piMessagesToProviderView,
} from '../runtime/index.ts'
import { resolveShellSecurityConfig } from '../runtime/shell/security.ts'
import { envSecretValues } from '../runtime/worker/runtime.ts'
import { jsonBody, newRouter, routeAgent } from './http.ts'

export const agentChatRouter = newRouter()

// Cap attachments per message: keeps a runaway client from blowing up the worker stdin payload
// and the model's context.
const MAX_INPUT_ATTACHMENTS = 16

function sanitizeAttachments(raw: unknown): Attachment[] {
  if (!Array.isArray(raw)) return []
  const out: Attachment[] = []
  for (const r of raw) {
    const a = r as Attachment
    if (
      a &&
      typeof a === 'object' &&
      typeof a.data === 'string' &&
      typeof a.mimeType === 'string'
    ) {
      out.push({
        mimeType: a.mimeType,
        data: a.data,
        ...(typeof a.name === 'string' ? { name: a.name } : {}),
      })
      if (out.length >= MAX_INPUT_ATTACHMENTS) break
    }
  }
  return out
}

// Stop: aborts the agent's running turn and, when follow-ups are waiting, pauses its queue so
// they do not start right away. 409 when there was nothing to stop.
agentChatRouter.post('/:id/cancel', (c) => {
  const result = stopAgentTurn(getCtx().db, routeAgent(c).id)
  if (!result.cancelled && !result.queuePaused) {
    return c.json({ error: 'agent has no active turn' }, 409)
  }
  return c.json(result)
})

/** The selected conversation's transcript size: clients poll it to notice out-of-band turns. */
agentChatRouter.get('/:id/sessions/head', (c) => {
  const { db, paths } = getCtx()
  const resolved = resolveAgent(db, paths, c.req.param('id'))
  const target = selectedConversationTarget(db, resolved.agent.id)
  const conversationId = target?.id ?? null
  try {
    return c.json({
      ...loadSessionHead(resolved, paths, target),
      conversationId,
    } satisfies SessionHeadResponse)
  } catch {
    return c.json(unavailableHead(target, conversationId))
  }
})

/**
 * The selected conversation's transcript as ProviderMessage[], for the chat's first paint. With
 * `part=latest` a compacted conversation is given from its latest compaction on, with where its
 * earlier parts are: its reader asks for one of those when they want it
 * (`GET …/conversations/:id/messages`).
 */
agentChatRouter.get('/:id/sessions/messages', (c) => {
  const { db, paths, authToken } = getCtx()
  const resolved = resolveAgent(db, paths, c.req.param('id'))
  const target = selectedConversationTarget(db, resolved.agent.id)
  const conversationId = target?.id ?? null
  try {
    // The head is read first: a turn's worker, another process, may write its next message while
    // this is answered. Read after the messages, the head would name a message they do not hold,
    // and the page, told the conversation is that long, would never ask for it. Read before
    // them, it names at most what they hold, and the page that finds it moved asks again.
    const head = { ...loadSessionHead(resolved, paths, target), conversationId }
    // The messages the page already has, when they are still the conversation's: only what
    // follows them is read, made and sent (`from`).
    const { messages, compactions, context, from, earlier } = loadShownConversation(
      resolved,
      paths,
      target,
      shownAt(shownToClient(knownQuery(c.req.query('after'), c.req.query('at')))),
      c.req.query('part') === 'latest',
    )
    return c.json({
      messages: piMessagesToProviderView(
        messages,
        envSecretValues(mergeSecretsIntoEnv(db, authToken)),
        conversationId ? conversationImageUrl(resolved.agent.id, conversationId) : undefined,
        namedFileFinder(placesOf(db, resolved)),
      ),
      ...(from === undefined ? {} : { from }),
      ...(earlier ? { earlier } : {}),
      compactions,
      context,
      head,
    } satisfies SessionMessagesResponse)
  } catch {
    return c.json({
      messages: [],
      compactions: [],
      context: { tokens: null, window: null },
      head: unavailableHead(target, conversationId),
    } satisfies SessionMessagesResponse)
  }
})

/** How many shown messages a request's query says it has (`after`), the last written at `at`. */
function knownQuery(after: string | undefined, at: string | undefined): unknown {
  return after === undefined || at === undefined ? null : { count: Number(after), at: Number(at) }
}

/**
 * The messages a request says its client shows, when it says it well. `at` is null when the
 * client could not say when the last of them was written.
 */
export function shownToClient(known: unknown): { count: number; at: number | null } | null {
  if (!known || typeof known !== 'object') return null
  const { count, at } = known as { count?: unknown; at?: unknown }
  return typeof count === 'number' &&
    Number.isInteger(count) &&
    count > 0 &&
    (typeof at === 'number' || at === null)
    ? { count, at }
    : null
}

/** The same, for reading what follows them: only a client that says when can be given that. */
function shownAt(known: { count: number; at: number | null } | null) {
  return known && known.at !== null ? { count: known.count, at: known.at } : null
}

/**
 * A turn's last frame as its client is to have it. The worker sends the whole conversation, with
 * where its earlier parts are (`earlier`). A client that named the messages it shows (`known`)
 * is sent what follows them, when they are still the conversation's (the last of them written
 * at `known.at`): a long conversation is not sent whole again at the end of each turn. When they
 * are not (the transcript was cut or written anew), or when it could not say when the last was
 * written (`at` null), it is given the conversation as its reader opens it: from its latest
 * compaction on, with the earlier parts. A client that named none is given the conversation
 * whole, as before.
 */
export function afterKnown(
  frame: ChatFrame,
  known: { count: number; at: number | null } | null,
): ChatFrame {
  if (frame.kind !== 'done') return frame
  const { earlier, ...rest } = frame
  // Whole: the frame itself when it says nothing of parts.
  const whole = earlier ? rest : frame
  if (!known) return whole
  const last = whole.messages[known.count - 1]
  if (last && known.at !== null && last.at === known.at) {
    return { ...whole, messages: whole.messages.slice(known.count), from: known.count }
  }
  const start = earlier?.at(-1)?.to ?? 0
  return earlier && start > 0 ? { ...whole, messages: whole.messages.slice(start), earlier } : whole
}

function unavailableHead(
  target: ConversationTarget | null,
  conversationId: string | null,
): SessionHeadResponse {
  return { file: target ? `${target.id}.jsonl` : null, size: 0, conversationId, unavailable: true }
}

/**
 * Streaming chat. Prior history comes from the agent's session file; the client sends only the
 * new message. The response is NDJSON `ChatFrame`s.
 */
agentChatRouter.post('/:id/chat', async (c) => {
  const { id } = routeAgent(c)
  const body = await jsonBody<ChatRequest>(c)
  if (!body) return c.json({ error: 'invalid JSON body' }, 400)
  const { message, questionMode, bashApprovalMode } = body
  const known = shownToClient(body.known)
  if (questionMode !== undefined && questionMode !== 'web' && questionMode !== 'tty') {
    return c.json({ error: 'questionMode must be "web" or "tty"' }, 400)
  }
  if (typeof message !== 'string') return c.json({ error: 'message is required' }, 400)
  if (
    bashApprovalMode !== undefined &&
    bashApprovalMode !== 'interactive' &&
    bashApprovalMode !== 'auto_deny'
  ) {
    return c.json({ error: 'bashApprovalMode must be "interactive" or "auto_deny"' }, 400)
  }
  const attachments = sanitizeAttachments(body.attachments)
  // A turn needs *something*: text or at least one attachment.
  if (!message && attachments.length === 0) {
    return c.json({ error: 'message or an attachment is required' }, 400)
  }

  // Refusals before the turn starts (a busy Agent, an unavailable provider) are DomainErrors.
  // The web queues the message as a follow-up when the Agent is busy.
  const preparedTurn = await prepareAgentTurn({
    origin: 'http',
    attemptId: c.req.header('x-request-id') ?? randomUUID(),
    agentId: id,
    message,
    attachments,
    bashApprovalMode: bashApprovalMode ?? 'auto_deny',
    ...(questionMode ? { questionMode } : {}),
  })
  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder()
      // Flush the response headers before the first provider frame. NDJSON consumers already
      // ignore blank lines.
      controller.enqueue(encoder.encode('\n'))
      try {
        for await (const frame of runAgentTurn(preparedTurn)) {
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(afterKnown(frame, known))}\n`))
          } catch {
            // client disconnected: keep draining so state gets saved
          }
        }
      } catch (err) {
        const error = (err as Error).message
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify({ kind: 'fatal', error })}\n`))
        } catch {}
      }
      try {
        controller.close()
      } catch {}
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
 * Run `action` on the Agent's selected conversation while no turn can start. 409 when the Agent
 * has no conversation yet, is busy, or its conversation cannot be opened.
 */
async function withSelectedConversation(
  c: Context,
  action: (agentId: string, target: ConversationTarget) => Promise<Response> | Response,
): Promise<Response> {
  const { id } = routeAgent(c)
  try {
    return await runAgentLifecycleMutation(id, async () => {
      const target = selectedConversationTarget(getCtx().db, id)
      if (!target) return c.json({ error: 'Start a conversation before using this action.' }, 409)
      return await action(id, target)
    })
  } catch (error) {
    if (error instanceof DomainError) throw error
    return c.json(
      { error: error instanceof Error ? error.message : 'Conversation unavailable' },
      409,
    )
  }
}

agentChatRouter.post('/:id/chat/compact', async (c) => {
  // Every field is optional, so is the body.
  const body: ChatCompactRequest = (await jsonBody<ChatCompactRequest>(c)) ?? {}
  return withSelectedConversation(c, async (id, target) => {
    const { db, paths, authToken } = getCtx()
    const resolved = resolveAgent(db, paths, id)
    assertProviderReady(db, authToken, resolved.model)
    const memory = teamMemory(db, paths, resolved.team)
    const handle = await createBazilionSession({
      agent: resolved,
      conversation: target,
      paths,
      env: mergeSecretsIntoEnv(db, authToken),
      memory,
      messagingHost: createDbMessagingHost(db, { agentId: resolved.agent.id }),
      ...(await resolveAgentApiKey(db, authToken, resolved, c.req.raw.signal)),
    })
    try {
      const sessionManager = handle.session.sessionManager
      const entriesBefore = sessionManager.getEntries().length
      const result = await handle.session.compact(body.customInstructions)
      const entriesAfter = sessionManager.getEntries().length
      let keptTail = 0
      if (result.firstKeptEntryId) {
        const branch = sessionManager.getBranch()
        const idx = branch.findIndex((e) => e.id === result.firstKeptEntryId)
        if (idx >= 0) for (const e of branch.slice(idx)) if (e.type === 'message') keptTail++
      }
      return c.json({
        before: entriesBefore,
        after: entriesAfter,
        summarized: Math.max(0, entriesBefore - entriesAfter + 1),
        keptTail,
        tokensBefore: result.tokensBefore,
        tokensAfter: handle.session.getContextUsage()?.tokens ?? 0,
        summary: result.summary,
      } satisfies ChatCompactResponse)
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502)
    } finally {
      handle.dispose()
      // The messages the summary stands for are found by the Agent's memory search in this
      // conversation too, from now on.
      conversationChanged(db, paths, id, target.id)
    }
  })
})

const CONTEXT_FILE_ORDER = ['ROLE.md', 'SOUL.md', 'IDENTITY.md', 'BOOTSTRAP.md'] as const

function estimateTokens(chars: number): number {
  return Math.ceil(Math.max(0, chars) / 4)
}

function countProperties(schema: unknown): number | null {
  if (!schema || typeof schema !== 'object') return null
  const props = (schema as { properties?: unknown }).properties
  if (!props || typeof props !== 'object') return null
  return Object.keys(props as Record<string, unknown>).length
}

/** What a turn of this Agent would be given: system prompt parts, tools, skills, history. */
agentChatRouter.get('/:id/chat/context', (c) =>
  withSelectedConversation(c, (id, target) => {
    const { db, paths, authToken } = getCtx()
    const resolved = resolveAgent(db, paths, id)
    const env = mergeSecretsIntoEnv(db, authToken)
    const docker =
      resolveShellSecurityConfig(env).sandboxMode === 'docker'
        ? dockerTurn(db, paths, resolved, env)
        : undefined
    const files: ContextFileEntry[] = []
    const count = (name: string, chars: number) =>
      files.push({ name, chars, tokens: estimateTokens(chars) })
    // As the prompt gives them: an IDENTITY.md nobody filled in is not in it.
    const documents = loadHomeDocuments(resolved.agent.dir)
    for (const file of CONTEXT_FILE_ORDER) {
      const content = documents[file]
      if (content) count(file, content.length + file.length + 6)
    }
    // The project's own instructions, which Pi adds after Bazilion's prompt.
    let instructionsChars = 0
    for (const file of loadRepositoryInstructions(resolved.team.path, docker?.cwd ?? '.')) {
      instructionsChars += file.content.length
      count(file.path, file.content.length)
    }

    // The hosts a chat turn has (`turnHosts` in lib/agent-turn.ts), since each brings its tools:
    // none is called here. MCP tools depend on the turn itself and are not counted.
    const reportOnly = async (): Promise<never> => {
      throw new Error('context report only')
    }
    const codexConnected = hasCredentials(db, authToken)
    const ready = (ability: MediaAbility) =>
      abilityReady(ability, agentAbility(db, id, ability, env), env, codexConnected)
    // The Agent's own secrets: the prompt names them, and so does web_fetch.
    const secrets = agentSecretValues(db, authToken, id).filter((secret) =>
      usableSecretName(secret.name),
    )
    // Which tools still wait depends on the conversation: one that used its browser has them all.
    const conversation = openConversation(resolved, paths, target)
    const options: Parameters<typeof describeTurn>[0] = {
      agent: resolved,
      paths,
      env: { ...env, ...Object.fromEntries(secrets.map(({ name, value }) => [name, value])) },
      secrets: secrets.map(({ name, hosts }) => ({ name, hosts })),
      ...(docker ? { docker } : {}),
      memory: teamMemory(db, paths, resolved.team),
      messagingHost: createDbMessagingHost(db, { agentId: resolved.agent.id }),
      userMdHost: createDbUserMdHost(db, paths),
      skillHost: { write: reportOnly },
      jobHost: {
        start: reportOnly,
        list: reportOnly,
        output: reportOnly,
        input: reportOnly,
        stop: reportOnly,
      },
      scheduleHost: { add: reportOnly, list: reportOnly, remove: reportOnly },
      secretHost: { list: reportOnly, request: reportOnly },
      helperHost: { start: reportOnly, wait: reportOnly, stop: reportOnly },
      recallHost: { search: reportOnly, read: reportOnly },
      workspaceHost: { show: reportOnly },
      // As in a chat turn: the operator is there, and its replies go to the topic if it has one.
      teamHost: { createAgent: reportOnly },
      askUser: reportOnly,
      telegram: resolved.agent.telegramTopicId !== null && telegramLive() !== null,
      contacts: agentContacts(db, resolved.agent.id),
      fileSink: reportOnly,
      showResult: reportOnly,
      readResult: reportOnly,
      ...(isBrowserEnabled(env)
        ? {
            browserHost: { invoke: reportOnly, use: reportOnly },
            browser: conversationBrowserChoice(
              paths,
              id,
              target.id,
              resolveBrowserConfig(env).attach ? 'yours' : 'own',
            ),
          }
        : {}),
      ...(searchBackends(env, resolved.model, codexConnected).length
        ? { webSearchHost: { search: reportOnly } }
        : {}),
      ...(xSearchReady(env) ? { xSearchHost: { search: reportOnly } } : {}),
      ...(ready('images') ? { imageGenerationHost: { generate: reportOnly } } : {}),
      ...(ready('video') ? { videoHost: { generate: reportOnly } } : {}),
      ...(ready('audio') ? { audioHost: { generate: reportOnly } } : {}),
      ...(ready('speech') ? { speechHost: { speak: reportOnly } } : {}),
      ...(ready('transcription') ? { transcriptionHost: { transcribe: reportOnly } } : {}),
    }
    const turn = describeTurn(options, conversation.getBranch())
    const sectionChars = (sectionId: PromptSection['id']) =>
      turn.promptSections.find((section) => section.id === sectionId)?.text.length ?? 0
    const systemPromptChars = turn.systemPrompt.length + instructionsChars

    let toolsSchemaChars = 0
    let toolsListChars = 0
    const toolEntries: ContextToolEntry[] = turn.tools.map((tool) => {
      const schemaChars = JSON.stringify(tool.parameters ?? {}).length
      toolsSchemaChars += schemaChars
      toolsListChars += tool.name.length + tool.description.length + 3
      return {
        name: tool.name,
        schemaChars,
        descriptionChars: tool.description.length,
        paramCount: countProperties(tool.parameters),
      }
    })
    toolEntries.sort((a, b) => b.schemaChars - a.schemaChars)

    // What the prompt carries of each skill, not its whole SKILL.md: one that could not be loaded
    // is only named, among those unavailable.
    const carried = new Map(turn.skills.map((skill) => [skill.name, skill.chars]))
    const skillEntries: ContextSkillEntry[] = resolved.skills.map((name) => ({
      name,
      blockChars: carried.get(name) ?? name.length + 2,
    }))
    skillEntries.sort((a, b) => b.blockChars - a.blockChars)

    const team: ContextTeamEntry = {
      id: resolved.team.id,
      name: resolved.team.name,
      path: resolved.team.path,
      userMdChars: resolved.team.userMd.length,
    }
    const history = conversationUsage(conversation)
    const historyChars = history.tokens * 4

    const cap = c.req.query('detail') === '1' ? Number.POSITIVE_INFINITY : 30
    const totalsChars = systemPromptChars + toolsListChars + toolsSchemaChars + historyChars
    return c.json({
      agentId: resolved.agent.id,
      model: resolved.model,
      systemPrompt: {
        chars: systemPromptChars,
        tokens: estimateTokens(systemPromptChars),
        files,
        skillsListChars: sectionChars('skills'),
        teamListChars: sectionChars('team'),
        userMdChars: sectionChars('user'),
        memoryHintChars: sectionChars('memory'),
      },
      tools: {
        count: turn.tools.length,
        listChars: toolsListChars,
        schemaChars: toolsSchemaChars,
        entries: toolEntries.slice(0, cap),
      },
      skills: { count: resolved.skills.length, entries: skillEntries.slice(0, cap) },
      team,
      history: {
        messageEntries: history.messageEntries,
        compactionEntries: history.compactionEntries,
        chars: historyChars,
        bytes: loadSessionHead(resolved, paths, target).size,
        tokensEstimate: history.tokens,
      },
      totals: { chars: totalsChars, tokens: estimateTokens(totalsChars) },
      window: conversationWindow(conversation, resolved),
    } satisfies ChatContextResponse)
  }),
)

agentChatRouter.post('/:id/chat/truncate', async (c) => {
  const body = await jsonBody<TruncateChatRequest>(c)
  if (!body) return c.json({ error: 'invalid JSON body' }, 400)
  const keep = Number(body.keepCount)
  if (!Number.isInteger(keep) || keep < 0) {
    return c.json({ error: 'keepCount must be a non-negative integer' }, 400)
  }
  return withSelectedConversation(c, (id, target) => {
    // keepCount counts the messages of the conversation the client shows.
    if (body.conversationId !== undefined && body.conversationId !== target.id) {
      throw new ConversationChangedError()
    }
    const { db, paths } = getCtx()
    const conversation = openConversation(resolveAgent(db, paths, id), paths, target)
    // The messages a client shows: Pi's system-prompt entries are not among them.
    const branch = conversation.getBranch()
    const messageEntries = branch.filter((e) => e.type === 'message' && e.message.role !== 'system')
    const before = messageEntries.length
    const after = Math.max(0, Math.min(keep, before))
    if (after === before) return c.json({ before, after } satisfies TruncateChatResponse)

    // Back to just before the first message dropped, so what came between it and the last one
    // kept stays: a compaction made after a reply, a change of model.
    const firstDropped = messageEntries[after]
    const lastKept = firstDropped ? branch[branch.indexOf(firstDropped) - 1] : undefined
    if (lastKept) conversation.branch(lastKept.id)
    else conversation.resetLeaf()
    // Moving the leaf only lasts in memory; an appended marker makes it the file's last entry,
    // which is where the next turn continues. Pi leaves it out of the model's context.
    conversation.appendCustomEntry('bazilion.truncate', { keep: after })
    // What the search held of the messages cut off goes with them.
    conversationChanged(db, paths, id, target.id)
    return c.json({ before, after } satisfies TruncateChatResponse)
  })
})
