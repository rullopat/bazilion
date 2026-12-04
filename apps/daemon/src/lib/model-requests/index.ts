// Requests to the model (BAZ-120): what the worker recorded for a conversation while Developer
// tools were on (`runtime/pi/request-recorder.ts`), read back for Requests and the CLI. Each body
// is rebuilt from its parts, taken apart into its tools, system prompt, messages and settings
// (`shape.ts`) and compared with the request before it (`compare.ts`).

import { rmSync } from 'node:fs'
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
  readRequestLines,
  rebuildBody,
  requestsDir,
  type SentLine,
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

/** One recorded request, rebuilt and taken apart. */
interface Recorded {
  sent: SentLine
  body: unknown
  items: RequestItemAt[]
}

/** A conversation's requests in the order sent, their answers, and how to rebuild one. */
function readConversation(dir: string) {
  const lines = readRequestLines(dir)
  const answers = new Map<number, AnsweredLine>()
  for (const line of lines) if (line.event === 'answered') answers.set(line.n, line)
  const sent = lines.filter((line): line is SentLine => line.event === 'sent')
  // Shared by the bodies of the conversation: a message or a tool is read once for all of them.
  const parts = new Map<string, unknown>()
  /** The request as it was sent, or null when a part of it is missing or does not read. */
  const rebuild = (line: SentLine): Recorded | null => {
    try {
      const body = rebuildBody(dir, line.body, parts)
      return { sent: line, body, items: splitRequest(line.api, body) }
    } catch {
      return null
    }
  }
  return { sent, answers, rebuild }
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
  answer: AnsweredLine | undefined,
): { summary: ModelRequestSummary; change: StartChange | null } {
  const chars = Object.fromEntries(REQUEST_PARTS.map((part) => [part, 0])) as Record<
    RequestPart,
    number
  >
  for (const item of request.items) chars[item.part] += jsonLength(item.value)
  const counted = (part: RequestPart) =>
    request.items.filter((item) => item.part === part && !item.marker).length
  const { start, change } = compareStart(
    previous && {
      items: previous.items,
      provider: previous.sent.provider,
      model: previous.sent.model,
    },
    { items: request.items, provider: request.sent.provider, model: request.sent.model },
  )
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
      reply: replyOf(answer),
    },
    change,
  }
}

/** Every recorded request of a conversation, oldest first; one that does not rebuild is left out. */
export function listModelRequests(agentDir: string, conversationId: string): ModelRequestSummary[] {
  const { sent, answers, rebuild } = readConversation(folderOf(agentDir, conversationId))
  const requests = sent.map(rebuild).filter((request) => request !== null)
  return requests.map(
    (request, index) =>
      summaryOf(request, requests[index - 1] ?? null, answers.get(request.sent.n)).summary,
  )
}

/** One request whole: its body, its items against the request before it, and where it changed. */
export function readModelRequest(
  agentDir: string,
  conversationId: string,
  n: number,
  options: { images?: boolean } = {},
): ModelRequestResponse | null {
  const { sent, answers, rebuild } = readConversation(folderOf(agentDir, conversationId))
  const index = sent.findIndex((line) => line.n === n)
  const line = sent[index]
  const request = line ? rebuild(line) : null
  if (!request) return null
  // The request before it is the last earlier one that rebuilds, as the list compares them.
  let previous: Recorded | null = null
  for (let earlier = index - 1; earlier >= 0 && !previous; earlier--)
    previous = rebuild(sent[earlier] as SentLine)
  const { summary, change } = summaryOf(request, previous, answers.get(n))
  const statuses = itemStatuses(previous?.items ?? null, request.items)
  const served = (value: unknown) => (options.images ? value : withoutFileData(value))
  return {
    request: summary,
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

/** Remove a conversation's recorded requests; how many there were. */
export function deleteModelRequests(agentDir: string, conversationId: string): number {
  const dir = folderOf(agentDir, conversationId)
  const count = readRequestLines(dir).filter((line) => line.event === 'sent').length
  rmSync(dir, { recursive: true, force: true })
  return count
}
