// How a request's start compares with the request before it (BAZ-120): a provider's prompt cache
// reuses the longest start two requests share, read in the order tools → system prompt →
// messages, so the first difference in that order is where reuse ends. Cache markers that move at
// every request without changing the prompt (Anthropic's and OpenAI-compatible `cache_control`,
// Bedrock's `cachePoint`) are left out of the comparison, and a message's text sent as a string
// equals the same text sent as one text block (Pi wraps the newest message's text to mark it).

import type { ModelRequestItem, RequestPart, RequestStart } from '@bazilion/api-types'
import type { RequestItemAt } from './shape.ts'

const PROMPT_PARTS: readonly RequestPart[] = ['tools', 'system', 'messages']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Parts are shared between the bodies of a conversation (`rebuildBody`), so what is worked out of
// one is kept for every request that holds it.
const comparables = new WeakMap<object, unknown>()
const comparableJsons = new WeakMap<object, string>()
const rawLengths = new WeakMap<object, number>()

/** A value as the comparison sees it: no cache markers, a message's text always in blocks. */
export function comparable(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value
  const known = comparables.get(value)
  if (known !== undefined) return known
  let result: unknown
  if (Array.isArray(value)) {
    result = value
      .filter(
        (entry) => !(isRecord(entry) && Object.keys(entry).length === 1 && 'cachePoint' in entry),
      )
      .map(comparable)
  } else {
    const entries: Array<[string, unknown]> = []
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'cache_control' || key === 'cachePoint') continue
      entries.push([
        key,
        key === 'content' && typeof entry === 'string'
          ? [{ type: 'text', text: entry }]
          : comparable(entry),
      ])
    }
    result = Object.fromEntries(entries)
  }
  comparables.set(value, result)
  return result
}

function comparableJson(value: unknown): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null'
  const known = comparableJsons.get(value)
  if (known !== undefined) return known
  const json = JSON.stringify(comparable(value))
  comparableJsons.set(value, json)
  return json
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

/** The prompt as a provider reads it: tools, system prompt, messages, without cache markers. */
function promptOf(items: readonly RequestItemAt[]): RequestItemAt[] {
  return PROMPT_PARTS.flatMap((part) => items.filter((item) => item.part === part && !item.marker))
}

export interface StartChange {
  part: RequestPart
  path: string[]
  before: unknown
  after: unknown
}

/** The first place two values differ, from inside them: its path, and the values there. */
export function firstDifference(
  before: unknown,
  after: unknown,
): { path: string[]; before: unknown; after: unknown } | null {
  if (Array.isArray(before) && Array.isArray(after)) {
    for (let index = 0; index < Math.max(before.length, after.length); index++) {
      if (index >= before.length)
        return { path: [String(index)], before: null, after: after[index] }
      if (index >= after.length)
        return { path: [String(index)], before: before[index], after: null }
      const inner = firstDifference(before[index], after[index])
      if (inner) return { ...inner, path: [String(index), ...inner.path] }
    }
    return null
  }
  if (isRecord(before) && isRecord(after)) {
    for (const key of Object.keys(after)) {
      if (!(key in before)) return { path: [key], before: null, after: after[key] }
      const inner = firstDifference(before[key], after[key])
      if (inner) return { ...inner, path: [key, ...inner.path] }
    }
    for (const key of Object.keys(before))
      if (!(key in after)) return { path: [key], before: before[key], after: null }
    return null
  }
  return Object.is(before, after) ? null : { path: [], before, after }
}

function commonPrefix(a: string, b: string): number {
  let index = 0
  while (index < a.length && index < b.length && a.charCodeAt(index) === b.charCodeAt(index))
    index++
  return index
}

/**
 * Where `current` starts differently from `previous`, and what was there. Another provider or
 * model is a start of its own; so is no previous request.
 */
export function compareStart(
  previous: { items: readonly RequestItemAt[]; provider: string; model: string } | null,
  current: { items: readonly RequestItemAt[]; provider: string; model: string },
): { start: RequestStart; change: StartChange | null } {
  if (!previous) return { start: { kind: 'first' }, change: null }
  if (previous.provider !== current.provider || previous.model !== current.model)
    return {
      start: { kind: 'model', previous: `${previous.provider}:${previous.model}` },
      change: null,
    }
  const before = promptOf(previous.items)
  const after = promptOf(current.items)
  const total = after.reduce((sum, item) => sum + comparableJson(item.value).length, 0)
  let kept = 0
  for (let index = 0; index < after.length; index++) {
    const was = before[index]
    const now = after[index] as RequestItemAt
    // Everything before was the previous request whole: this one only adds to it.
    if (!was) return { start: { kind: 'kept' }, change: null }
    const wasJson = comparableJson(was.value)
    const nowJson = comparableJson(now.value)
    if (wasJson === nowJson) {
      kept += nowJson.length
      continue
    }
    const same = was.part === now.part && was.key === now.key
    const inner = same ? firstDifference(comparable(was.value), comparable(now.value)) : null
    const path = [now.part, now.label, ...(inner?.path ?? [])]
    kept += same ? commonPrefix(wasJson, nowJson) : 0
    return {
      start: { kind: 'changed', part: now.part, path, keptShare: share(kept, total) },
      change: {
        part: now.part,
        path,
        before: inner ? inner.before : was.part === now.part ? comparable(was.value) : null,
        after: inner ? inner.after : comparable(now.value),
      },
    }
  }
  // This request is the previous one's start, shorter: the rest of that one is gone.
  const gone = before[after.length]
  if (!gone) return { start: { kind: 'kept' }, change: null }
  const path = [gone.part, gone.label]
  return {
    start: { kind: 'changed', part: gone.part, path, keptShare: share(kept, total) },
    change: { part: gone.part, path, before: comparable(gone.value), after: null },
  }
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
    return comparableJson(was.value) === comparableJson(item.value) ? 'same' : 'changed'
  })
}
