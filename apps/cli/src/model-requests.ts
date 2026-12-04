// How `bazilion conversation requests list` and `show` say the recorded requests to the model
// (BAZ-120).

import type {
  ModelRequestListResponse,
  ModelRequestResponse,
  ModelRequestSummary,
  RequestStart,
} from '@bazilion/api-types'
import { RECORD_REQUESTS_SETTING, REQUEST_PARTS } from '@bazilion/api-types'
import { columnize } from './columnize.ts'
import { terminalSafe } from './command-helpers.ts'

const count = (value: number) => value.toLocaleString('en-US')
const percent = (share: number) => `${Math.round(share * 100)}%`
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`

/** Where a request starts differently from the one before it. */
export function startText(start: RequestStart, detail = false): string {
  switch (start.kind) {
    case 'first':
      return 'first'
    case 'kept':
      return 'same start'
    case 'model':
      return detail ? `another model than the request before (${start.previous})` : 'another model'
    case 'changed': {
      const where = `changed at ${start.path.join(' › ')}`
      return detail ? `${where} (${percent(start.keptShare)} of the prompt before it)` : where
    }
  }
}

/** All the prompt's tokens, and the share read from the provider's cache. */
export function promptText(request: ModelRequestSummary): string {
  const usage = request.reply?.usage
  if (!usage) return ''
  const total = usage.input + usage.cacheRead + usage.cacheWrite
  return total > 0 ? `${count(total)} (${percent(usage.cacheRead / total)} cached)` : '0'
}

/** The answer's output tokens, or how it ended without one. */
export function outputText(request: ModelRequestSummary): string {
  const reply = request.reply
  if (!reply) return 'no answer'
  if (reply.error || reply.stopReason === 'error')
    return `error${reply.status !== null ? ` ${reply.status}` : ''}`
  if (reply.stopReason === 'aborted') return 'stopped'
  return reply.usage ? count(reply.usage.output) : ''
}

function timeOf(at: number): string {
  return new Date(at).toISOString().slice(0, 19).replace('T', ' ')
}

/** The lines of `bazilion conversation requests list`. */
export function requestListLines(body: ModelRequestListResponse): string[] {
  if (body.requests.length === 0) {
    return body.recording
      ? ['No requests are recorded for this conversation yet; its next turns are.']
      : [
          'No requests are recorded for this conversation: Developer tools are off.',
          `Turn them on with \`bazilion config set ${RECORD_REQUESTS_SETTING} true\` (or Setup → System → Developer tools), and each turn's requests are kept.`,
        ]
  }
  const rows = body.requests.map((request) => [
    String(request.n),
    timeOf(request.sentAt),
    terminalSafe(request.model),
    promptText(request),
    outputText(request),
    request.reply ? seconds(request.reply.endedAt - request.sentAt) : '',
    terminalSafe(startText(request.start)),
  ])
  return [
    ...columnize([['n', 'time', 'model', 'prompt', 'output', 'duration', 'start'], ...rows]),
    ...(body.recording ? [] : ['Developer tools are off: no new requests are recorded.']),
  ]
}

function valueText(value: unknown): string {
  return terminalSafe(JSON.stringify(value, null, 2) ?? 'null', true)
}

/** The lines of `bazilion conversation requests show`. */
export function requestDetailLines(body: ModelRequestResponse): string[] {
  const { request, items, change } = body
  const reply = request.reply
  const lines = [
    `Request ${request.n}`,
    `  sent    ${timeOf(request.sentAt)} to ${terminalSafe(`${request.provider} ${request.model}`)} (${terminalSafe(request.api)})`,
  ]
  if (reply) {
    const ended = [
      reply.status !== null ? String(reply.status) : null,
      reply.stopReason,
      reply.firstTokenMs !== null ? `first token after ${seconds(reply.firstTokenMs)}` : null,
      `ended after ${seconds(reply.endedAt - request.sentAt)}`,
    ].filter((part) => part !== null)
    lines.push(`  answer  ${ended.join(' · ')}`)
    if (reply.usage) {
      const total = reply.usage.input + reply.usage.cacheRead + reply.usage.cacheWrite
      lines.push(
        `  tokens  ${count(total)} in the prompt, ${count(reply.usage.cacheRead)} read from the cache, ${count(reply.usage.cacheWrite)} written to it · ${count(reply.usage.output)} out`,
      )
    }
    if (reply.error) lines.push(`  error   ${terminalSafe(reply.error)}`)
  } else lines.push('  answer  none: the turn ended before it came')
  lines.push(`  start   ${terminalSafe(startText(request.start, true))}`)
  for (const part of REQUEST_PARTS) {
    const own = items.filter((item) => item.part === part)
    if (own.length === 0) continue
    lines.push('', `${part} · ${count(own.length)} · ${count(request.chars[part])} chars`)
    // Sizes to the right, so that they read as a column of numbers.
    const width = Math.max(...own.map((item) => count(item.chars).length))
    for (const line of columnize(
      own.map((item) => [item.status, count(item.chars).padStart(width), terminalSafe(item.label)]),
    ))
      lines.push(`  ${line}`)
  }
  if (change) {
    const where = terminalSafe(change.path.join(' › '))
    lines.push(
      '',
      `Before, at ${where}:`,
      valueText(change.before),
      '',
      'Now:',
      valueText(change.after),
    )
  }
  return lines
}
