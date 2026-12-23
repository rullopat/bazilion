import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CONVERSATION_TITLE_MAX,
  type Conversation,
  type ConversationTarget,
  type Message,
} from '@bazilion/api-types'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { resolveAgent } from '../core/agent/resolve.ts'
import type { BazilionDb } from '../core/db/client.ts'
import { DomainError } from '../core/errors.ts'
import type { Paths } from '../core/paths.ts'
import * as agentRepo from '../core/repos/agents.ts'
import * as conversations from '../core/repos/conversations.ts'
import { messageText } from '../core/repos/messages.ts'
import { readSessionHeader, sessionHasEntries } from '../runtime/pi/session-file.ts'

function sessionsDir(paths: Paths, agentId: string): string {
  return join(paths.agentDir(agentId), 'sessions')
}

/**
 * Start a new, empty conversation for the Agent and select it, unless `select` is false (a
 * helper's own). Old ones stay in the library.
 */
export function startConversation(
  db: BazilionDb,
  paths: Paths,
  agentId: string,
  title?: string,
  options: conversations.NewConversationOptions = {},
): Conversation {
  const agent = resolveAgent(db, paths, agentId)
  // A refused title must not leave a session file behind.
  if (title !== undefined) conversations.validTitle(title)
  const id = randomUUID()
  const header = SessionManager.inMemory(agent.team.path, { id }).getHeader()
  writeFileSync(join(sessionsDir(paths, agentId), `${id}.jsonl`), `${JSON.stringify(header)}\n`, {
    flag: 'wx',
    mode: 0o600,
  })
  return conversations.create(db, agentId, id, title, options)
}

/** "From Ada: the first line of its text", within a title's length. */
export function requestTitle(sender: string, text: string): string {
  const line = text
    .split('\n')
    .map((part) => part.trim())
    .find(Boolean)
  const title = (line ? `From ${sender}: ${line}` : `From ${sender}`)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: a title is one line of text.
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (title.length <= CONVERSATION_TITLE_MAX) return title
  const chars = Array.from(title)
  while (chars.join('').length > CONVERSATION_TITLE_MAX - 1) chars.pop()
  return `${chars.join('').trimEnd()}…`
}

/**
 * The conversation of its own a request opens on its recipient (BAZ-151), for the exchange the
 * request starts there: titled by its sender, and not selected, so the owner's chat stays where
 * they left it.
 */
export function openRequestConversation(
  db: BazilionDb,
  paths: Paths,
  agentId: string,
  request: Message,
): Conversation {
  const sender = agentRepo.get(db, request.fromAgentId)
  return startConversation(
    db,
    paths,
    agentId,
    requestTitle(sender?.name ?? 'another Agent', messageText(request.payload)),
    {
      select: false,
      ...(sender ? { from: { agentId: sender.id, exchangeId: request.causalChainId } } : {}),
    },
  )
}

/**
 * The conversation a turn writes to: the given one (a queued follow-up keeps the conversation it
 * was sent to), else the selected one, else a new one. Its transcript must exist.
 */
export function resolveConversationTarget(
  db: BazilionDb,
  paths: Paths,
  agentId: string,
  pinnedId?: string,
): ConversationTarget {
  const id =
    pinnedId ?? conversations.selectedId(db, agentId) ?? startConversation(db, paths, agentId).id
  if (!conversations.get(db, agentId, id)) throw new Error('Conversation not found')
  readSessionHeader(sessionsDir(paths, agentId), id)
  return { id }
}

/** Switch the Agent to one of its conversations; its transcript must be readable. */
export function selectConversation(
  db: BazilionDb,
  paths: Paths,
  agentId: string,
  id: string,
): Conversation {
  if (!conversations.get(db, agentId, id)) throw new DomainError(404, 'Conversation not found')
  try {
    readSessionHeader(sessionsDir(paths, agentId), id)
  } catch {
    throw new DomainError(409, 'That conversation has no readable history, so it cannot continue.')
  }
  return conversations.select(db, agentId, id)
}

const TITLE_CHARS = 60

/** A conversation title from its first message: the first line, cut at a word. */
export function titleFromMessage(message: string): string | null {
  const line = message
    .split('\n')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .find((part) => part.length > 0)
  if (!line) return null
  // Control characters are not allowed in a title.
  const clean = Array.from(line)
    .filter((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)
    .join('')
    .trim()
  if (!clean) return null
  if (clean.length <= TITLE_CHARS) return clean
  const cut = clean.slice(0, TITLE_CHARS)
  const space = cut.lastIndexOf(' ')
  return `${(space > TITLE_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/**
 * Name a conversation after the operator's first message in it. Only a conversation that still
 * has its numbered title, was never renamed and has no turn yet is touched.
 */
export function titleConversationFromMessage(
  db: BazilionDb,
  paths: Paths,
  agentId: string,
  conversationId: string,
  message: string,
): void {
  const conversation = conversations.get(db, agentId, conversationId)
  if (!conversation || !conversations.hasDefaultTitle(conversation)) return
  if (conversation.updatedAt !== conversation.createdAt) return
  if (sessionHasEntries(sessionsDir(paths, agentId), conversationId)) return
  const title = titleFromMessage(message)
  if (title) conversations.rename(db, agentId, conversationId, title)
}

/** The selected conversation without creating one. */
export function selectedConversationTarget(
  db: BazilionDb,
  agentId: string,
): ConversationTarget | null {
  const id = conversations.selectedId(db, agentId)
  return id ? { id } : null
}

/**
 * The conversation a schedule's run, a wake or an inbox wake runs in: the one it belongs to while
 * its history can be read, else the selected one, so that one conversation lost never holds up or
 * drops the Agent's work.
 */
export function readableConversation(
  db: BazilionDb,
  paths: Paths,
  agentId: string,
  wanted: string | null | undefined,
): ConversationTarget {
  if (wanted) {
    try {
      return resolveConversationTarget(db, paths, agentId, wanted)
    } catch {
      // Its history is gone or cannot be read: the selected conversation.
    }
  }
  return resolveConversationTarget(db, paths, agentId)
}
