// Requests to the model (BAZ-120): what the worker recorded for a conversation while Developer
// tools were on (`runtime/pi/request-recorder.ts`), read back for Requests and the CLI. Each body
// is rebuilt from its parts, taken apart into its tools, system prompt, messages and settings
// (`shape.ts`) and compared with the request before it (`compare.ts`). What was read of a
// conversation is kept, so that each read takes only the requests recorded since the last.

import { randomUUID } from 'node:crypto'
import { renameSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  type ModelRequestItem,
  type ModelRequestReply,
  type ModelRequestResponse,
  type ModelRequestSummary,
  RECORD_REQUESTS_SETTING,
  REQUEST_PARTS,
  type RequestPart,
} from '@bazilion/api-types'
import { findFieldByEnvVar } from '../../core/index.ts'
import {
  type AnsweredLine,
  identityOf,
  readRequestLineAt,
  readRequestLinesFrom,
  rebuildBody,
  requestsDir,
  type SentLine,
  type StoredBody,
} from '../../runtime/pi/request-store.ts'
import { effectiveValue } from '../setting-fields.ts'
import { compareStart, itemStatuses, jsonLength, type StartChange } from './compare.ts'
import { withoutFileData } from './images.ts'
import { pointerOf, type RequestItemAt, splitRequest } from './shape.ts'

/** Whether turns record their requests now: the setting as the environment, secrets and config say. */
export function recordingRequests(env: NodeJS.ProcessEnv): boolean {
  const input = findFieldByEnvVar(RECORD_REQUESTS_SETTING)?.input
  return input ? effectiveValue(input, env[RECORD_REQUESTS_SETTING] ?? '') === 'true' : false
}

/** The folder of a conversation's requests; its id as the home's folders name conversations. */
function folderOf(agentDir: string, conversationId: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(conversationId) || /^\.+$/.test(conversationId))
    throw new Error(`not a conversation id: ${conversationId}`)
  return requestsDir(agentDir, conversationId)
}

/** One recorded request, rebuilt and taken apart, with the parts it was rebuilt from. */
interface Recorded {
  sent: SentLine
  body: unknown
  items: RequestItemAt[]
  parts: Map<string, unknown>
}

/** Where a request's line is in `requests.jsonl`. */
interface Place {
  offset: number
  length: number
}

function hashesOf(body: StoredBody): string[] {
  return typeof body === 'string' ? [body] : body.flatMap(([, hashes]) => hashes)
}

/**
 * The request a sent line holds, as it was sent, or null when a part of it is missing or does not
 * read. The parts in `parts` (another request of the conversation read them) are taken from there,
 * the rest read from the folder.
 */
function rebuild(
  dir: string,
  sent: SentLine,
  parts: ReadonlyMap<string, unknown>,
): Recorded | null {
  const own = new Map<string, unknown>()
  for (const hash of hashesOf(sent.body)) if (parts.has(hash)) own.set(hash, parts.get(hash))
  try {
    const body = rebuildBody(dir, sent.body, own)
    return { sent, body, items: splitRequest(sent.api, body), parts: own }
  } catch {
    return null
  }
}

/** The request whose sent line is at `place`, rebuilt; null when it is not there or does not. */
function rebuildAt(dir: string, place: Place, parts: ReadonlyMap<string, unknown>) {
  const line = readRequestLineAt(dir, place)
  return line?.event === 'sent' ? rebuild(dir, line, parts) : null
}

/** A request that rebuilt, as listed: its summary but the answer, which may come later. */
interface Listed {
  summary: Omit<ModelRequestSummary, 'reply'>
  place: Place
}

/**
 * What was read of one conversation's requests. The file is only ever appended to until the owner
 * deletes the folder, so the next read starts where this one ended.
 */
interface ConversationRead {
  /** The folder and the file read, as `identityOf` tells them. */
  folder: string
  file: string | null
  /** Bytes of `requests.jsonl` read: to the end of its last whole line. */
  offset: number
  /** Requests sent, whether or not they rebuilt. */
  sent: number
  /** The requests that rebuilt, oldest first. */
  requests: Listed[]
  answers: Map<number, AnsweredLine>
  /**
   * The latest request that rebuilt: the next one is compared with it. Its body is held only while
   * memory allows, and read again from the folder once it was let go.
   */
  latest: { place: Place; recorded: WeakRef<Recorded> } | null
}

/** By the conversation's folder. */
const conversationReads = new Map<string, ConversationRead>()

function freshRead(folder: string, file: string | null): ConversationRead {
  return { folder, file, offset: 0, sent: 0, requests: [], answers: new Map(), latest: null }
}

/**
 * A conversation's requests as recorded now: what was read before, and what was appended since.
 * Read from the start again when the folder or its file is another than the one read, or the file
 * is shorter than what was read; null when there is no folder.
 */
function readConversation(dir: string): ConversationRead | null {
  const folder = identityOf(dir)
  if (folder === null) {
    conversationReads.delete(dir)
    return null
  }
  const known = conversationReads.get(dir)
  let read = known?.folder === folder ? known : freshRead(folder, null)
  let appended = readRequestLinesFrom(dir, read.offset)
  if (read.offset > 0 && (appended.file !== read.file || appended.size < read.offset)) {
    read = freshRead(folder, appended.file)
    appended = readRequestLinesFrom(dir, 0)
  }
  read.file = appended.file
  for (const { line, offset, length } of appended.lines) {
    if (line.event === 'answered') {
      read.answers.set(line.n, line)
      continue
    }
    read.sent++
    const latest = read.latest
    const previous = latest
      ? (latest.recorded.deref() ?? rebuildAt(dir, latest.place, new Map()))
      : null
    const request = rebuild(dir, line, previous?.parts ?? new Map())
    if (!request) continue
    const place = { offset, length }
    read.requests.push({ summary: summaryOf(request, previous).summary, place })
    read.latest = { place, recorded: new WeakRef(request) }
  }
  read.offset = appended.end
  conversationReads.set(dir, read)
  return read
}

function replyOf(answer: AnsweredLine | undefined): ModelRequestReply | null {
  if (!answer) return null
  return {
    endedAt: answer.at,
    firstTokenMs: answer.firstTokenMs,
    usage: answer.usage,
    stopReason: answer.stopReason,
    error: answer.error,
    status: answer.status,
  }
}

function summaryOf(
  request: Recorded,
  previous: Recorded | null,
): { summary: Omit<ModelRequestSummary, 'reply'>; change: StartChange | null } {
  const chars = Object.fromEntries(REQUEST_PARTS.map((part) => [part, 0])) as Record<
    RequestPart,
    number
  >
  for (const item of request.items) chars[item.part] += jsonLength(item.value)
  const counted = (part: RequestPart) =>
    request.items.filter((item) => item.part === part && !item.marker).length
  const compared = (recorded: Recorded) => ({
    items: recorded.items,
    provider: recorded.sent.provider,
    model: recorded.sent.model,
    api: recorded.sent.api,
  })
  const { start, change } = compareStart(previous && compared(previous), compared(request))
  return {
    summary: {
      n: request.sent.n,
      sentAt: request.sent.at,
      provider: request.sent.provider,
      model: request.sent.model,
      api: request.sent.api,
      chars,
      tools: counted('tools'),
      messages: counted('messages'),
      start,
    },
    change,
  }
}

/** Every recorded request of a conversation, oldest first; one that does not rebuild is left out. */
export function listModelRequests(agentDir: string, conversationId: string): ModelRequestSummary[] {
  const read = readConversation(folderOf(agentDir, conversationId))
  if (!read) return []
  return read.requests.map(({ summary }) => ({
    ...summary,
    reply: replyOf(read.answers.get(summary.n)),
  }))
}

/** One request whole: its body, its items against the request before it, and where it changed. */
export function readModelRequest(
  agentDir: string,
  conversationId: string,
  n: number,
  options: { images?: boolean } = {},
): ModelRequestResponse | null {
  const dir = folderOf(agentDir, conversationId)
  const read = readConversation(dir)
  if (!read) return null
  const index = read.requests.findIndex((listed) => listed.summary.n === n)
  const listed = read.requests[index]
  // The parts already in memory are not read again.
  const parts = new Map(read.latest?.recorded.deref()?.parts)
  const request = listed ? rebuildAt(dir, listed.place, parts) : null
  if (!request) return null
  for (const [hash, part] of request.parts) parts.set(hash, part)
  // The request before it is the last earlier one that rebuilds, as the list compares them.
  let previous: Recorded | null = null
  for (let earlier = index - 1; earlier >= 0 && !previous; earlier--) {
    const place = read.requests[earlier]?.place
    previous = place ? rebuildAt(dir, place, parts) : null
  }
  const { summary, change } = summaryOf(request, previous)
  const statuses = itemStatuses(previous?.items ?? null, request.items)
  const served = (value: unknown) => (options.images ? value : withoutFileData(value))
  return {
    request: { ...summary, reply: replyOf(read.answers.get(n)) },
    payload: served(request.body),
    items: request.items.map(
      (item, at): ModelRequestItem => ({
        part: item.part,
        label: item.label,
        pointer: pointerOf(item.path),
        chars: jsonLength(item.value),
        status: statuses[at] ?? 'added',
      }),
    ),
    change: change &&
      previous && {
        ...change,
        previous: previous.sent.n,
        before: served(change.before),
        after: served(change.after),
      },
  }
}

/**
 * Remove a conversation's recorded requests; how many were sent. The folder is moved aside first,
 * in one step, under a name no conversation's id has: a turn recording meanwhile makes a new
 * folder instead of writing into the one being removed.
 */
export function deleteModelRequests(agentDir: string, conversationId: string): number {
  const dir = folderOf(agentDir, conversationId)
  const known = conversationReads.get(dir)
  conversationReads.delete(dir)
  const folder = identityOf(dir)
  if (folder === null) return 0
  // `~` is in no conversation id (`folderOf`); backups leave the whole `requests/` folder out.
  const aside = join(dirname(dir), `${basename(dir)}~deleted-${randomUUID()}`)
  try {
    renameSync(dir, aside)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  }
  // What was read of it stays true (the move keeps the folder and its file): only what was
  // appended since is counted.
  const from = known?.folder === folder ? known : null
  let appended = readRequestLinesFrom(aside, from?.offset ?? 0)
  const continued = from !== null && appended.file === from.file && appended.size >= from.offset
  if (!continued && from?.offset) appended = readRequestLinesFrom(aside, 0)
  const sent = appended.lines.filter(({ line }) => line.event === 'sent').length
  rmSync(aside, { recursive: true, force: true })
  return (continued ? from.sent : 0) + sent
}
