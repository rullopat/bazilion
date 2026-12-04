// How a request's start compares with the request before it (BAZ-120): a provider's prompt cache
// reuses the longest start two requests share, so the first difference in the order the provider
// reads the prompt is where reuse ends. That order depends on the API (`promptOrder`). Cache
// markers that move at every request without changing the prompt (Anthropic's and
// OpenAI-compatible `cache_control`, Bedrock's `cachePoint`) are left out of the comparison, and a
// message's text sent as a string equals the same text sent as one text block (Pi wraps the
// newest message's text to mark it). Where they differ is told as the values were sent.

import { createHash } from 'node:crypto'
import type { ModelRequestItem, RequestPart, RequestStart } from '@bazilion/api-types'
import type { RequestItemAt } from './shape.ts'

/**
 * The order an API's provider reads a prompt in. Anthropic documents its cache as tools, then the
 * system prompt, then the messages, and Bedrock follows it for Claude. Other servers render the
 * prompt with the model's chat template, and the usual ones (OpenAI-compatible local servers,
 * Qwen-style templates) put the system prompt first, then the tools.
 */
export function promptOrder(api: string): readonly RequestPart[] {
  return api === 'anthropic-messages' || api === 'bedrock-converse-stream'
    ? ['tools', 'system', 'messages']
    : ['system', 'tools', 'messages']
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMarkerKey(key: string): boolean {
  return key === 'cache_control' || key === 'cachePoint'
}

/** An entry of a list that only marks where a cache ends (Bedrock's `{ cachePoint }` block). */
function isMarkerEntry(entry: unknown): boolean {
  return isRecord(entry) && Object.keys(entry).length === 1 && 'cachePoint' in entry
}

/** What the comparison sees of a value: no cache markers, a message's text always in blocks. */
function comparableReplacer(key: string, value: unknown): unknown {
  if (isMarkerKey(key)) return undefined
  if (key === 'content' && typeof value === 'string') return [{ type: 'text', text: value }]
  if (Array.isArray(value)) return value.filter((entry) => !isMarkerEntry(entry))
  return value
}

/** A value's JSON as the comparison sees it; `key` is the name it has in the object holding it. */
function comparableJson(value: unknown, key?: string): string {
  const seen =
    key === 'content' && typeof value === 'string' ? [{ type: 'text', text: value }] : value
  return JSON.stringify(seen, comparableReplacer) ?? 'null'
}

/** A value as the comparison sees it, by its digest and the length of its JSON. */
interface Comparable {
  digest: string
  length: number
}

// Parts are shared between the bodies of a conversation (`rebuildBody`), so what is worked out of
// one is kept for every request that holds it, for as long as one does.
const comparables = new WeakMap<object, Comparable>()
const rawLengths = new WeakMap<object, number>()

function comparableOf(value: unknown): Comparable {
  const known = typeof value === 'object' && value !== null ? comparables.get(value) : undefined
  if (known) return known
  const json = comparableJson(value)
  const result = { digest: createHash('sha256').update(json).digest('hex'), length: json.length }
  if (typeof value === 'object' && value !== null) comparables.set(value, result)
  return result
}

function sameComparable(before: unknown, after: unknown): boolean {
  return comparableOf(before).digest === comparableOf(after).digest
}

/** Characters of a value's JSON, as sent. */
export function jsonLength(value: unknown): number {
  if (typeof value !== 'object' || value === null) return (JSON.stringify(value) ?? 'null').length
  const known = rawLengths.get(value)
  if (known !== undefined) return known
  const length = JSON.stringify(value).length
  rawLengths.set(value, length)
  return length
}

/** One part's items of the prompt, without the cache markers sent on their own. */
function partOf(items: readonly RequestItemAt[], part: RequestPart): RequestItemAt[] {
  return items.filter((item) => item.part === part && !item.marker)
}

export interface StartChange {
  part: RequestPart
  path: string[]
  before: unknown
  after: unknown
}

interface Difference {
  path: string[]
  before: unknown
  after: unknown
}

/** A list's entries that are not cache markers, each with its place in the list as sent. */
function entriesOf(list: readonly unknown[]): Array<{ at: number; value: unknown }> {
  const entries: Array<{ at: number; value: unknown }> = []
  list.forEach((value, at) => {
    if (!isMarkerEntry(value)) entries.push({ at, value })
  })
  return entries
}

/**
 * The first place two values the comparison sees as different differ, walked as they were sent:
 * its path inside them and the values there, as sent. The walk stops where their shapes differ (a
 * string sent where blocks were), and there the values are told whole.
 */
export function firstDifference(before: unknown, after: unknown): Difference {
  const here = { path: [], before, after }
  const within = (key: string, was: unknown, now: unknown): Difference => {
    const inner = firstDifference(was, now)
    return { ...inner, path: [key, ...inner.path] }
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const was = entriesOf(before)
    const now = entriesOf(after)
    for (let index = 0; index < Math.max(was.length, now.length); index++) {
      const w = was[index]
      const n = now[index]
      if (w && n) {
        if (comparableJson(w.value) !== comparableJson(n.value))
          return within(String(n.at), w.value, n.value)
      } else if (w) return { path: [String(w.at)], before: w.value, after: null }
      else if (n) return { path: [String(n.at)], before: null, after: n.value }
    }
    return here
  }
  if (isRecord(before) && isRecord(after)) {
    const was = Object.keys(before).filter((key) => !isMarkerKey(key))
    const now = Object.keys(after).filter((key) => !isMarkerKey(key))
    for (let index = 0; index < Math.max(was.length, now.length); index++) {
      const w = was[index]
      const n = now[index]
      if (w !== undefined && w === n) {
        if (comparableJson(before[w], w) !== comparableJson(after[w], w))
          return within(w, before[w], after[w])
        continue
      }
      if (n !== undefined && !Object.hasOwn(before, n))
        return { path: [n], before: null, after: after[n] }
      if (w !== undefined && !Object.hasOwn(after, w))
        return { path: [w], before: before[w], after: null }
      // The same keys in another order: the values differ here, whole.
      break
    }
    return here
  }
  return here
}

function commonPrefix(a: string, b: string): number {
  let index = 0
  while (index < a.length && index < b.length && a.charCodeAt(index) === b.charCodeAt(index))
    index++
  return index
}

/** A request as the comparison takes it. */
export interface Compared {
  items: readonly RequestItemAt[]
  provider: string
  model: string
  api: string
}

/**
 * Where `current` starts differently from `previous`, and what was there, part by part in the
 * order its API reads them: an item gone from the end of a part is a difference too, and only the
 * last part may go on past where the previous request's ended. Another provider or model is a
 * start of its own; so is no previous request.
 */
export function compareStart(
  previous: Compared | null,
  current: Compared,
): { start: RequestStart; change: StartChange | null } {
  if (!previous) return { start: { kind: 'first' }, change: null }
  if (previous.provider !== current.provider || previous.model !== current.model)
    return {
      start: { kind: 'model', previous: `${previous.provider}:${previous.model}` },
      change: null,
    }
  const order = promptOrder(current.api)
  const total = order
    .flatMap((part) => partOf(current.items, part))
    .reduce((sum, item) => sum + comparableOf(item.value).length, 0)
  let kept = 0
  const changed = (part: RequestPart, difference: Difference) => ({
    start: { kind: 'changed' as const, part, path: difference.path, keptShare: share(kept, total) },
    change: { part, ...difference },
  })
  for (const [place, part] of order.entries()) {
    const before = partOf(previous.items, part)
    const after = partOf(current.items, part)
    for (let index = 0; index < Math.max(before.length, after.length); index++) {
      const was = before[index]
      const now = after[index]
      // The previous request had more of this part: the first one gone is the difference.
      if (was && !now)
        return changed(part, { path: [part, was.label], before: was.value, after: null })
      if (!now) continue
      if (!was) {
        // Everything before was the previous request whole: this one only adds to it.
        if (place === order.length - 1) return { start: { kind: 'kept' }, change: null }
        return changed(part, { path: [part, now.label], before: null, after: now.value })
      }
      if (sameComparable(was.value, now.value)) {
        kept += comparableOf(now.value).length
        continue
      }
      if (was.key !== now.key)
        return changed(part, { path: [part, now.label], before: was.value, after: now.value })
      kept += commonPrefix(comparableJson(was.value), comparableJson(now.value))
      const inner = firstDifference(was.value, now.value)
      return changed(part, { ...inner, path: [part, now.label, ...inner.path] })
    }
  }
  return { start: { kind: 'kept' }, change: null }
}

function share(kept: number, total: number): number {
  return total > 0 ? Math.min(1, kept / total) : 1
}

/** Each item of `current` against the same item of `previous`: a tool by name, a message by place. */
export function itemStatuses(
  previous: readonly RequestItemAt[] | null,
  current: readonly RequestItemAt[],
): Array<ModelRequestItem['status']> {
  const before = new Map((previous ?? []).map((item) => [item.key, item]))
  return current.map((item) => {
    const was = before.get(item.key)
    if (!was) return 'added'
    return sameComparable(was.value, item.value) ? 'same' : 'changed'
  })
}
