// Records each request a turn hands the provider's client, while Developer tools are on (BAZ-120):
// the body as finally sent, without the turn's credentials, then its answer's HTTP status, usage,
// stop reason, error and timing. Kept beside the conversation (`request-store.ts`). Recording
// never fails or holds up a turn: whatever goes wrong is said once on stderr, which the daemon
// logs, and the turn goes on. Worker code: erasable TypeScript only.

import type { AssistantMessage } from '@earendil-works/pi-ai'
import type { AgentSession } from '@earendil-works/pi-coding-agent'
import {
  type AnsweredLine,
  appendRequestLine,
  identityOf,
  lastRequestNumber,
  makePrivateDir,
  plainJson,
  storeBody,
} from './request-store.ts'

const REDACTED_VALUE = '[REDACTED]'

export interface RequestRecording {
  /** The conversation's folder: `agents/<agent>/requests/<conversation>`. */
  dir: string
  /** The turn's credentials, asked at each request: a token refreshed mid-turn counts. */
  secrets: () => readonly string[]
  /** Where a failure to record is said, once; stderr by default. */
  warn?: (message: string) => void
  now?: () => number
}

/**
 * The conversation's folder as this recorder found or made it. Another object for each: one the
 * owner deleted and this recorder made again is another folder, whatever the file system says.
 */
interface Folder {
  identity: string
}

/** A request handed to the provider whose answer has not ended yet. */
interface Pending {
  n: number
  sentAt: number
  status: number | null
  firstTokenAt: number | null
  /** Where it was kept: its answer goes there or nowhere. */
  folder: Folder
}

/**
 * The HTTP status a request's answer came with. A provider's client that retries reports each
 * failed attempt's status, then the status of the attempt that answered, except Google's, which
 * reports nothing then. So a failure status is the answer's only when the answer failed with
 * nothing of it streamed; on one that came, it was an earlier attempt's, and the answer's own is
 * not known.
 */
function answerStatus(request: Pending, message: AssistantMessage): number | null {
  if (request.status === null || request.status < 400) return request.status
  const failed =
    Boolean(message.errorMessage) ||
    message.stopReason === 'error' ||
    message.stopReason === 'aborted'
  return failed && request.firstTokenAt === null ? request.status : null
}

/** Every string with the values in it replaced, longest first, as `redactExactValues` does. */
function redactor(values: readonly string[]): (text: string) => string {
  const sorted = [...new Set(values)].filter(Boolean).sort((a, b) => b.length - a.length)
  return (text) => {
    let redacted = text
    for (const value of sorted)
      if (redacted.includes(value)) redacted = redacted.replaceAll(value, REDACTED_VALUE)
    return redacted
  }
}

/**
 * Wrap the session's `onPayload` and `onResponse` (Pi's own run first, and what it returns is what
 * is sent) and follow its events, so that each request and its answer are kept. Answers are matched
 * to requests in the order sent; a request sent again (a provider's client retrying it) is a new
 * request. Returns what stops recording.
 */
export function recordModelRequests(
  session: AgentSession,
  recording: RequestRecording,
): () => void {
  const { dir } = recording
  const now = recording.now ?? Date.now
  const warn = recording.warn ?? ((message: string) => process.stderr.write(`${message}\n`))
  const agent = session.agent
  const piPayload = agent.onPayload
  const piResponse = agent.onResponse
  // The parts kept in `folder` and its last request's number, as this recorder wrote them.
  const known = new Set<string>()
  let folder: Folder | null = null
  let last: number | null = null
  const pending: Pending[] = []
  let warned = false
  let stopped = false

  const attempt = <T>(write: () => T): T | null => {
    try {
      return write()
    } catch (error) {
      if (!warned) {
        warned = true
        warn(
          `Requests to the model are not being recorded in ${dir}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
      return null
    }
  }

  /** Whether `kept` is the folder at `dir` now: not deleted, nor made again, since. */
  const stillThere = (kept: Folder | null): kept is Folder =>
    kept !== null && kept === folder && identityOf(dir) === kept.identity

  const answer = (request: Pending, ended: Omit<AnsweredLine, 'event' | 'n' | 'firstTokenMs'>) =>
    attempt(() => {
      // The owner deleted the request meanwhile: its answer goes with it, and makes nothing again.
      if (!stillThere(request.folder)) return
      try {
        appendRequestLine(dir, {
          event: 'answered',
          n: request.n,
          ...ended,
          firstTokenMs:
            request.firstTokenAt === null ? null : request.firstTokenAt - request.sentAt,
        })
      } catch (error) {
        if (stillThere(request.folder)) throw error
      }
    })

  /** The folder to keep the next request in, made when there is none. */
  const currentFolder = (): Folder => {
    const identity = identityOf(dir)
    if (identity !== null && folder?.identity === identity) return folder
    // Not made yet, deleted by the owner (its requests start again from 1), or another folder
    // than the one this recorder wrote in: nothing written before is in it.
    if (identity === null) makePrivateDir(dir)
    const made = identityOf(dir)
    if (made === null) throw new Error(`${dir} could not be made`)
    known.clear()
    last = null
    folder = { identity: made }
    return folder
  }

  const sent = (payload: unknown, model: { provider: string; id: string; api: string }) =>
    attempt((): Pending | null => {
      const into = currentFolder()
      const n = (last ?? lastRequestNumber(dir)) + 1
      const at = now()
      const body = plainJson(payload, redactor(recording.secrets()))
      try {
        appendRequestLine(dir, {
          event: 'sent',
          n,
          at,
          provider: model.provider,
          model: model.id,
          api: model.api,
          body: storeBody(dir, body, known),
        })
      } catch (error) {
        // Deleted while it was being kept: it goes with the rest, and the next one starts anew.
        if (stillThere(into)) throw error
        folder = null
        return null
      }
      last = n
      return { n, sentAt: at, status: null, firstTokenAt: null, folder: into }
    })

  agent.onPayload = async (payload, model) => {
    const replaced = piPayload ? await piPayload(payload, model) : undefined
    if (stopped) return replaced
    // A request still waiting was sent again before anything of its answer came.
    for (const request of pending.splice(0))
      answer(request, {
        at: now(),
        usage: null,
        stopReason: null,
        error: 'Sent again before an answer came',
        status: request.status,
      })
    const request = sent(replaced === undefined ? payload : replaced, model)
    if (request) pending.push(request)
    return replaced
  }

  agent.onResponse = async (response, model) => {
    if (piResponse) await piResponse(response, model)
    const request = pending[0]
    if (request && !stopped) request.status = response.status
  }

  const unsubscribe = session.subscribe((event) => {
    // A tool's own calls (codemode) are not the turn's requests.
    if ('parentToolCallId' in event && event.parentToolCallId) return
    if (event.type !== 'message_update' && event.type !== 'message_end') return
    if (event.message.role !== 'assistant') return
    if (event.type === 'message_update') {
      const request = pending[0]
      if (request && request.firstTokenAt === null) request.firstTokenAt = now()
      return
    }
    const request = pending.shift()
    if (!request) return
    const message = event.message as AssistantMessage
    const usage = message.usage
    answer(request, {
      at: now(),
      // Nothing reported (an error before the answer) is not an answer of no tokens.
      usage:
        usage && usage.input + usage.output + usage.cacheRead + usage.cacheWrite > 0
          ? {
              input: usage.input,
              output: usage.output,
              cacheRead: usage.cacheRead,
              cacheWrite: usage.cacheWrite,
            }
          : null,
      stopReason: message.stopReason ?? null,
      error: message.errorMessage ? redactor(recording.secrets())(message.errorMessage) : null,
      status: answerStatus(request, message),
    })
  })

  return () => {
    stopped = true
    pending.splice(0)
    unsubscribe()
  }
}
