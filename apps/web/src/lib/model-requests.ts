// Requests to the model (BAZ-120) as the Requests sheet says them: how much of each prompt the
// provider read from its cache and how much it processed again, how a request's start compares
// with the request before it, its parts, and a word-level comparison of what changed. Pure
// functions; components/requests/ renders what they return.

import {
  formatTokens,
  type ModelRequestItem,
  type ModelRequestSummary,
  type ModelRequestUsage,
  RECORD_REQUESTS_SETTING,
  REQUEST_PARTS,
  type RequestPart,
  type RequestStart,
  type ServiceCard,
} from '@bazilion/api-types'

/** The requests of one conversation; `/:n` is one of them. */
export function requestsPath(agentId: string, conversationId: string): string {
  return `/api/agents/${encodeURIComponent(agentId)}/conversations/${encodeURIComponent(conversationId)}/requests`
}

/** The System page's card with the switch (`developer` in the daemon's services). */
export const DEVELOPER_CARD = 'developer'

/** Whether requests are recorded now, as the daemon reads the setting (its environment first). */
export function recordsRequests(cards: readonly ServiceCard[]): boolean {
  for (const card of cards) {
    const field = card.fields.find((entry) => entry.envVar === RECORD_REQUESTS_SETTING)
    if (!field) continue
    return field.input.type === 'switch'
      ? field.effective === field.input.on
      : field.effective === 'true'
  }
  return false
}

export interface Prompt {
  /** Read from the provider's cache. */
  cached: number
  /** Processed again: not in the cache (`input`), or written to it now (`cacheWrite`). */
  processed: number
  total: number
}

/** The prompt tokens of a request with a reply that said them; null otherwise. */
export function promptOf(usage: ModelRequestUsage | null | undefined): Prompt | null {
  if (!usage) return null
  const processed = usage.input + usage.cacheWrite
  return { cached: usage.cacheRead, processed, total: usage.cacheRead + processed }
}

/** A share as a whole percentage that never says all or nothing when it is not. */
export function percent(share: number): string {
  if (!(share > 0)) return '0%'
  if (share >= 1) return '100%'
  return `${Math.min(99, Math.max(1, Math.round(share * 100)))}%`
}

/** "97% from the cache", or "none from the cache". */
export function cacheLine(prompt: Prompt): string {
  if (prompt.cached === 0) return 'none from the cache'
  if (prompt.processed === 0) return 'all from the cache'
  return `${percent(prompt.cached / prompt.total)} from the cache`
}

export const PART_LABELS: Record<RequestPart, string> = {
  tools: 'Tools',
  system: 'System prompt',
  messages: 'Messages',
  settings: 'Settings',
}

/** Where in a request something is: "tools › schedule_add › description". */
export function pathLabel(part: RequestPart, path: readonly string[]): string {
  // The path may or may not start with its part: the part is said once, in words.
  const rest = path[0] === part ? path.slice(1) : path
  return [PART_LABELS[part].toLowerCase(), ...rest].join(' › ')
}

/** How a request starts, as the list says it. */
export function startLabel(start: RequestStart): string {
  switch (start.kind) {
    case 'first':
      return 'First request'
    case 'kept':
      return 'Same start'
    case 'changed':
      return `Changed at ${pathLabel(start.part, start.path)}`
    case 'model':
      return 'Another model'
  }
}

/** What of the prompt came before the change, when the start changed. */
export function keptLabel(start: RequestStart): string | null {
  return start.kind === 'changed' ? `${percent(start.keptShare)} kept` : null
}

/** The start is not the previous request's, so the cache could not be read past it. */
export function startBroken(start: RequestStart): boolean {
  return start.kind === 'changed' || start.kind === 'model'
}

/** "820 ms", "3.1 s", "14 s", "2 min 5 s". */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`
  if (ms < 10_000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, '')} s`
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  const rest = seconds % 60
  return rest ? `${Math.floor(seconds / 60)} min ${rest} s` : `${seconds / 60} min`
}

/** From sending to the end of the reply; null without one. */
export function tookMs(request: ModelRequestSummary): number | null {
  return request.reply ? request.reply.endedAt - request.sentAt : null
}

/** A count with its thing: "1 tool", "24 tools". */
export function counted(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`
}

/** "12.3k characters". */
export function characters(count: number): string {
  return count < 1000 ? counted(count, 'character') : `${formatTokens(count)} characters`
}

/** The time a request was sent, to the second: requests of one turn are seconds apart. */
export function sentTime(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export type ReplyState =
  | { kind: 'ok'; stopReason: string | null }
  | { kind: 'waiting' }
  | { kind: 'none' }
  | { kind: 'error'; text: string }

/**
 * Whether a request got its answer. One without a reply is still waiting for it while it is the
 * newest and its Agent works; otherwise its turn ended without one (a stop, a crash).
 */
export function replyState(request: ModelRequestSummary, waiting: boolean): ReplyState {
  const reply = request.reply
  if (!reply) return waiting ? { kind: 'waiting' } : { kind: 'none' }
  if (reply.error) {
    const status = reply.status !== null && reply.status >= 400 ? `HTTP ${reply.status}: ` : ''
    return { kind: 'error', text: `${status}${reply.error}` }
  }
  return { kind: 'ok', stopReason: reply.stopReason }
}

/** Why a reply ended, as Pi names it, in words. */
export function stopWords(reason: string): string {
  switch (reason) {
    case 'stop':
      return 'The model finished its reply'
    case 'toolUse':
      return 'The model called tools'
    case 'length':
      return 'The reply reached its length limit'
    case 'aborted':
      return 'Stopped'
    default:
      return reason
  }
}

export const REPLY_WORDS: Record<Exclude<ReplyState['kind'], 'ok'>, string> = {
  waiting: 'Waiting for the reply',
  none: 'No reply: the turn ended without one',
  error: 'The provider answered with an error',
}

/** The requests together: what their prompts were, and how often a start changed. */
export function totals(requests: readonly ModelRequestSummary[]): {
  prompt: Prompt
  broken: number
} {
  const prompt: Prompt = { cached: 0, processed: 0, total: 0 }
  let broken = 0
  for (const request of requests) {
    const own = promptOf(request.reply?.usage)
    if (own) {
      prompt.cached += own.cached
      prompt.processed += own.processed
      prompt.total += own.total
    }
    if (startBroken(request.start)) broken += 1
  }
  return { prompt, broken }
}

export interface PartGroup {
  part: RequestPart
  /** "Tools (24)", "System prompt". */
  title: string
  items: ModelRequestItem[]
  chars: number
  added: number
  changed: number
}

/** A request's items by part: the tools, the system prompt, the messages, the settings. */
export function groupItems(items: readonly ModelRequestItem[]): PartGroup[] {
  return REQUEST_PARTS.flatMap((part) => {
    const own = items.filter((item) => item.part === part)
    if (own.length === 0) return []
    const counts = part === 'tools' || part === 'messages'
    return [
      {
        part,
        title: counts ? `${PART_LABELS[part]} (${own.length})` : PART_LABELS[part],
        items: own,
        chars: own.reduce((sum, item) => sum + item.chars, 0),
        added: own.filter((item) => item.status === 'added').length,
        changed: own.filter((item) => item.status === 'changed').length,
      },
    ]
  })
}

/** The value at a JSON Pointer (RFC 6901); `found` is false when nothing is there. */
export function readPointer(root: unknown, pointer: string): { found: boolean; value: unknown } {
  if (pointer === '') return { found: true, value: root }
  if (!pointer.startsWith('/')) return { found: false, value: undefined }
  let value = root
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~')
    if (Array.isArray(value)) {
      if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) {
        return { found: false, value: undefined }
      }
      value = value[Number(key)]
    } else if (value && typeof value === 'object' && Object.hasOwn(value, key)) {
      value = (value as Record<string, unknown>)[key]
    } else {
      return { found: false, value: undefined }
    }
  }
  return { found: true, value }
}

/** A value as people read it: text as it is, anything else as indented JSON. */
export function readable(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined) return ''
  return JSON.stringify(value, null, 2) ?? String(value)
}

/** The body as sent, indented. */
export function prettyBody(payload: unknown): string {
  return JSON.stringify(payload, null, 2) ?? ''
}

// Image parts as each provider's API writes them: Anthropic's `image`, OpenAI's `image_url` and
// `input_image`, Google's inline data, Bedrock's `image` with its bytes.
const IMAGE_TYPES = new Set(['image', 'image_url', 'input_image'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** How many images a body carries: their data is left out of what the sheet is sent. */
export function imageCount(payload: unknown): number {
  let count = 0
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) walk(entry)
      return
    }
    if (!isRecord(value)) return
    if (typeof value.type === 'string' && IMAGE_TYPES.has(value.type)) {
      count += 1
      return
    }
    if ('inlineData' in value || 'inline_data' in value) {
      count += 1
      return
    }
    // Bedrock: `{ image: { format, source: { bytes } } }`.
    const image = value.image
    if (isRecord(image) && isRecord(image.source) && 'bytes' in image.source) {
      count += 1
      return
    }
    for (const entry of Object.values(value)) walk(entry)
  }
  walk(payload)
  return count
}

export interface DiffPart {
  kind: 'same' | 'removed' | 'added'
  text: string
}

/** Words, runs of white space, and each other sign on its own. */
export function words(text: string): string[] {
  return text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? []
}

/**
 * What changed from `before` to `after`: the words both share at their start and at their end,
 * and what lies between them, as what went and what came. The view shows where a request's start
 * first changed, which is one stretch (a time in a tool's description, a message rewritten), and
 * this finds it in one pass over both, however long they are.
 */
export function wordDiff(before: string, after: string): DiffPart[] {
  const a = words(before)
  const b = words(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  let end = 0
  while (
    start + end < a.length &&
    start + end < b.length &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  ) {
    end += 1
  }
  const parts: DiffPart[] = [
    { kind: 'same', text: a.slice(0, start).join('') },
    { kind: 'removed', text: a.slice(start, a.length - end).join('') },
    { kind: 'added', text: b.slice(start, b.length - end).join('') },
    { kind: 'same', text: a.slice(a.length - end).join('') },
  ]
  return parts.filter((part) => part.text !== '')
}
