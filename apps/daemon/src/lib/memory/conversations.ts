// What was said in the Agents' conversations, kept in the memory index beside the Teams' notes
// (BAZ-156). A conversation's file stays the only truth. The index holds every message of it
// that the owner and the Agent wrote, not the tools it called nor what they printed, with
// stored credentials taken out, under that Agent alone. It is brought up to date when a
// conversation changes: at the end of a turn, when the owner compacts it or cuts it back,
// before its own Agent searches, and for every conversation at the daemon's start. A file that
// only grew, with no summary added, is read from where the last read ended, and the messages
// added to it are added to the index.

import { join } from 'node:path'
import type { MemoryEarlierHit, Team } from '@bazilion/api-types'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { FileEntry, SessionEntry } from '@earendil-works/pi-coding-agent'
import { agentSecretValues } from '../../core/agent-secrets.ts'
import type { BazilionDb } from '../../core/db/client.ts'
import type { Paths } from '../../core/paths.ts'
import { mergeSecretsIntoEnv } from '../../core/secrets.ts'
import type { SaidMemory, SaidMessage } from '../../runtime/memory/memory-index.ts'
import type { ConversationRow } from '../../runtime/memory/store.ts'
import type { MemoryBackend } from '../../runtime/memory/types.ts'
import { piMessagesToProviderView } from '../../runtime/pi/events.ts'
import { branchOf, conversationHistory } from '../../runtime/pi/history.ts'
import {
  checkHeader,
  lineWithoutImages,
  sessionFileState,
  sessionLines,
} from '../../runtime/pi/session-file.ts'
import { envSecretValues, redactExactValues, secretForms } from '../../runtime/worker/runtime.ts'
import { withoutWakeMark } from '../conversation-search.ts'
import { getCtx } from '../ctx.ts'
import { withoutHelperPreface } from '../helpers.ts'
import { indexIsOpen, stopped, teamMemory, withIndex } from './service.ts'

/**
 * A message as the index takes it: what the owner or the Agent wrote, without the values in
 * `secrets`. Nothing for a tool's output, and for a message that only called tools.
 */
function saidOf(
  message: AgentMessage,
  number: number,
  secrets: readonly string[],
): SaidMessage | undefined {
  if (message.role !== 'user' && message.role !== 'assistant') return undefined
  const [shown] = piMessagesToProviderView([message], secrets)
  if (!shown) return undefined
  // A wake's mark before its text is Bazilion's, which nobody said, and so is what a helper
  // is told before its task.
  const said = withoutHelperPreface(withoutWakeMark(shown.content))
  const text = redactExactValues(said, secrets).trim()
  if (!text) return undefined
  const at = (message as { timestamp?: unknown }).timestamp
  return {
    number,
    role: message.role,
    ...(typeof at === 'number' && Number.isFinite(at) ? { at } : {}),
    text,
  }
}

/**
 * A conversation's messages as the index takes them, each numbered as `recall` numbers it.
 * `count` is how many messages the conversation has, and `upto` how many of them its latest
 * summary stands for: the Agent still reads the ones after those while it is in it.
 */
export function saidIn(
  branch: readonly SessionEntry[],
  secrets: readonly string[],
): { count: number; upto: number; messages: SaidMessage[] } {
  const { messages, compactions } = conversationHistory(branch)
  return {
    count: messages.length,
    upto: compactions.at(-1)?.index ?? 0,
    messages: messages.flatMap((message, index) => saidOf(message, index + 1, secrets) ?? []),
  }
}

/** The values never kept in the index nor shown from it: Bazilion's credentials, and the Agent's. */
export function secretsOf(db: BazilionDb, agentId: string): string[] {
  const { authToken } = getCtx()
  const own = agentSecretValues(db, authToken, agentId).flatMap(({ value }) => secretForms(value))
  return [...new Set([...envSecretValues(mergeSecretsIntoEnv(db, authToken)), ...own])]
}

/**
 * What was appended to a conversation's file since it was read: where it ends now, its last
 * entry, and the messages added, numbered on from the ones before. Undefined when the file has
 * to be read whole: an entry that does not continue the one before it (the conversation was cut
 * back), a summary (it says anew what its Agent still reads), or a line that cannot be read.
 */
function grown(
  directory: string,
  known: ConversationRow,
  secrets: () => readonly string[],
): { size: number; leaf: string | null; count: number; messages: SaidMessage[] } | undefined {
  let { size, leaf, count } = known
  const added: SessionEntry[] = []
  for (const { line, end } of sessionLines(directory, known.id, known.size)) {
    if (line.trim()) {
      let entry: FileEntry
      try {
        entry = JSON.parse(lineWithoutImages(line)) as FileEntry
      } catch {
        return undefined
      }
      if (entry.type === 'session' || entry.parentId !== leaf || entry.type === 'compaction') {
        return undefined
      }
      leaf = entry.id
      added.push(entry)
    }
    size = end
  }
  // Counted as a whole reading counts them: the entries added are the end of the branch.
  const messages: SaidMessage[] = []
  for (const message of conversationHistory(added).messages) {
    count += 1
    const said = saidOf(message, count, secrets())
    if (said) messages.push(said)
  }
  return { size, leaf, count, messages }
}

/** A conversation's file read whole: its entries, where the last complete line ends. */
function whole(directory: string, id: string): { entries: FileEntry[]; size: number } {
  const entries: FileEntry[] = []
  let size = 0
  for (const { line, end } of sessionLines(directory, id)) {
    if (line.trim()) entries.push(JSON.parse(lineWithoutImages(line)) as FileEntry)
    size = end
  }
  checkHeader(entries[0], id)
  return { entries, size }
}

/** Brings one conversation into the index as its file is now. */
async function bring(
  db: BazilionDb,
  paths: Paths,
  said: SaidMemory,
  known: ConversationRow | undefined,
  agentId: string,
  conversationId: string,
): Promise<void> {
  const directory = join(paths.agentDir(agentId), 'sessions')
  let file: { ino: number; size: number }
  try {
    file = sessionFileState(directory, conversationId)
  } catch {
    // No file: a conversation nothing was written to, or one that is gone.
    if (known) await said.remove(conversationId)
    return
  }
  const which = String(file.ino)
  // The credentials are read once, and only when there is a message to take them out of.
  let held: string[] | undefined
  const secrets = (): string[] => {
    held ??= secretsOf(db, agentId)
    return held
  }
  if (known && known.file === which) {
    if (file.size === known.size) return
    if (file.size > known.size) {
      const now = grown(directory, known, secrets)
      if (now) {
        const { messages, ...read } = now
        if (read.size !== known.size) await said.add({ ...known, ...read }, messages)
        return
      }
    }
  }
  const { entries, size } = whole(directory, conversationId)
  const last = entries.at(-1)
  const { count, upto, messages } = saidIn(branchOf(entries), secrets())
  await said.put(
    {
      id: conversationId,
      agent: agentId,
      file: which,
      size,
      leaf: last && last.type !== 'session' ? last.id : null,
      count,
      upto,
    },
    messages,
  )
}

/**
 * Readings of conversations run one after another: two of the same conversation would each put
 * what it read, the earlier one last.
 */
let queue: Promise<unknown> = Promise.resolve()
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work)
  queue = next.catch(() => {})
  return next
}

const unread = (conversationId: string, error: unknown): void => {
  if (stopped(error)) return
  console.warn(
    `memory: conversation ${conversationId} could not be read for the search: ${(error as Error).message}`,
  )
}

/** One conversation of an Agent, brought up to date in the index the settings want now. */
export function syncConversation(
  db: BazilionDb,
  paths: Paths,
  agentId: string,
  conversationId: string,
): Promise<void> {
  return inTurn(() =>
    withIndex(db, paths, async (index) => {
      const said = index.said(agentId)
      const known = await said.conversation(conversationId)
      await bring(db, paths, said, known, agentId, conversationId)
    }),
  )
}

/**
 * A conversation changed (a turn of it ended, it was compacted or cut back): the index follows,
 * without anybody waiting for it. While the home's index is not open nothing is done: the
 * daemon reads every conversation when it starts.
 */
export function conversationChanged(
  db: BazilionDb,
  paths: Paths,
  agentId: string,
  conversationId: string,
): void {
  if (!indexIsOpen(db, paths)) return
  void syncConversation(db, paths, agentId, conversationId).catch((error) =>
    unread(conversationId, error),
  )
}

interface Row {
  id: string
  agentId: string
}

/**
 * Every conversation of every Agent, as its file is now; what the index holds of a conversation
 * or an Agent that is gone leaves it. The daemon does other things between two conversations,
 * and a turn that searches meanwhile has its own conversation read before the rest.
 */
export async function syncConversations(db: BazilionDb, paths: Paths): Promise<void> {
  const rows = db.raw
    .query<Row, []>('SELECT id, agent_id AS agentId FROM agent_conversations ORDER BY agent_id')
    .all()
  const there = new Set(rows.map((row) => row.id))
  const held = await withIndex(db, paths, (index) => index.conversations())
  for (const gone of held.filter((each) => !there.has(each.id))) {
    await inTurn(() => withIndex(db, paths, (index) => index.said(gone.agent).remove(gone.id)))
  }
  for (const row of rows) {
    await new Promise((resolve) => setImmediate(resolve))
    try {
      await syncConversation(db, paths, row.agentId, row.id)
    } catch (error) {
      if (stopped(error)) return
      unread(row.id, error)
    }
  }
}

/** At the daemon's start: every conversation, in the background. */
export function syncConversationsLater(db: BazilionDb, paths: Paths): void {
  void syncConversations(db, paths).catch((error) => {
    if (!stopped(error)) {
      console.warn(
        `memory: the conversations could not be read for the search: ${(error as Error).message}`,
      )
    }
  })
}

/**
 * A deleted Agent's conversations leave the index. While the home's index is not open nothing
 * is done: the daemon removes what is left of an Agent that is gone when it starts.
 */
export async function forgetAgentConversations(
  db: BazilionDb,
  paths: Paths,
  agentId: string,
): Promise<void> {
  if (!indexIsOpen(db, paths)) return
  await inTurn(() => withIndex(db, paths, (index) => index.forgetAgent(agentId)))
}

/**
 * A Team's memory as a turn of one of its Agents has it: the Team's notes, and what that
 * Agent's own conversations said. `conversationId` is the conversation the turn itself is in
 * (a helper's own, not the one it was started from): what it still reads of it is not found.
 */
export function turnMemory(
  db: BazilionDb,
  paths: Paths,
  team: Pick<Team, 'id' | 'memoryPath'>,
  turn: { agentId: string; conversationId: string },
): MemoryBackend {
  const memory = teamMemory(db, paths, team)
  memory.earlier = (query, options) => searchEarlier(db, paths, turn, query, options)
  return memory
}

/**
 * What an Agent's conversations said, searched for a turn of it: every message of its other
 * conversations, and of the one the turn is in those a summary stands for (the rest is before
 * it). That conversation is brought up to date first: a summary made a moment ago is what its
 * Agent most likely asks about, and what the turn has just written is not to be found as
 * earlier. Each hit names its conversation as the daemon knows it now.
 */
export async function searchEarlier(
  db: BazilionDb,
  paths: Paths,
  turn: { agentId: string; conversationId: string },
  query: string,
  options: { limit?: number } = {},
): Promise<MemoryEarlierHit[]> {
  const { agentId, conversationId } = turn
  await syncConversation(db, paths, agentId, conversationId).catch((error) => {
    if (stopped(error)) throw error
    unread(conversationId, error)
  })
  const hits = await withIndex(db, paths, (index) =>
    index.said(agentId).search(query, { ...options, here: conversationId }),
  )
  if (hits.length === 0) return []
  const titles = new Map(
    db.raw
      .query<{ id: string; title: string }, [string]>(
        'SELECT id, title FROM agent_conversations WHERE agent_id = ?',
      )
      .all(agentId)
      .map((row) => [row.id, row.title]),
  )
  // A credential stored since the message was read is not shown either.
  const secrets = secretsOf(db, agentId)
  return hits.flatMap((hit) => {
    const title = titles.get(hit.conversation)
    // A conversation that is gone since: nothing of it is shown.
    if (title === undefined) return []
    return [
      {
        conversationId: hit.conversation,
        conversationTitle: title,
        here: hit.conversation === conversationId,
        number: hit.number,
        role: hit.role === 'user' ? 'user' : 'assistant',
        at: hit.at,
        snippet: redactExactValues(hit.snippet, secrets),
        score: hit.score,
      } satisfies MemoryEarlierHit,
    ]
  })
}
