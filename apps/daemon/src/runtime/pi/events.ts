// Translator: pi `AgentSessionEvent` → Bazilion `SessionEvent[]`.
//
// The worker's NDJSON wire format (`ChatFrame`) is still the same discrete
// event stream CLI / browser clients know how to render. This module is the
// adapter at the single choke-point — pi event in, zero-or-more Bazilion
// events out.
//
// Coverage:
//   - user message_start   → one `user_message`
//   - assistant text_delta → one `assistant_delta` per chunk
//   - assistant message_end:
//       - if the message carries text   → one `assistant_message`
//       - for every tool-call content   → one `tool_call`
//   - tool_execution_update → one `tool_progress` (cumulative live output tail, paced by
//                             `paceToolProgress` in the worker)
//   - tool_execution_end   → `tool_result` or `tool_error` based on isError
//   - message_end with aborted/error stopReason → one `error`
//
// Tool output (live progress, results, errors and history) is redacted here, in one place, with
// the session's credential values.
//
// Not surfaced here (intentional):
//   - agent_start / agent_end      — run-row lifecycle, not chat events
//   - turn_start / turn_end        — nothing of the conversation; what the model is at while a
//   - message_start (assistant)      reply is on its way (asked, reading, thinking, writing a
//   - message_update (non-text)      call) is said by `model-steps.ts` as `model` events
//   - queue_update                 — session meta, not assistant output
//   - auto_retry_*                 — retried, said as a `model` step; the user sees the failure
//                                    only when it is the turn's (the worker holds a refused
//                                    reply until Pi will not try again)

import {
  type AgentFile,
  type ProviderMessage,
  type ReplyFailure,
  replyFailureLine,
  type ScriptCall,
  type SessionEvent,
  stepTarget,
  type ToolCall,
  type ToolResultImage,
} from '@bazilion/api-types'
import type { AgentMessage, AgentToolResult } from '@earendil-works/pi-agent-core'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import { LLAMA_SWAP } from '../../core/llama-swap.ts'
import { findPiProvider, providerNameFromPi } from '../../core/providers.ts'
import { namedInText, sentFiles } from '../agent-files.ts'
import { redactExactValues } from '../worker/runtime.ts'
import { byFallback, replyModel } from './fallback.ts'
import { picturesUnread } from './unread-pictures.ts'

/** Live output is a bounded tail; the final tool result carries the complete (truncated) output. */
const PROGRESS_TAIL_CHARS = 8 * 1024
/** Live output of one tool call is sent at most this often (Pi's bash updates every 100 ms). */
const PROGRESS_INTERVAL_MS = 250

export function translatePiEvent(
  e: AgentSessionEvent,
  secrets: readonly string[] = [],
): SessionEvent[] {
  switch (e.type) {
    case 'compaction_start':
      return [{ type: 'compaction', state: 'running' }]

    case 'compaction_end':
      if (e.aborted) return []
      return e.result
        ? [{ type: 'compaction', state: 'done' }]
        : [
            {
              type: 'compaction',
              state: 'failed',
              error: redactExactValues(e.errorMessage ?? 'no summary came back', secrets),
            },
          ]

    case 'message_start': {
      if (e.message.role === 'user') {
        return [{ type: 'user_message', text: stringifyContent(e.message.content) }]
      }
      return []
    }

    case 'message_update': {
      const inner = e.assistantMessageEvent
      if (inner.type === 'text_delta') {
        return [{ type: 'assistant_delta', delta: inner.delta }]
      }
      return []
    }

    case 'message_end': {
      const m = e.message
      if (m.role !== 'assistant') return []
      const out: SessionEvent[] = []
      const text = extractAssistantText(m as AssistantMessage)
      const by = answeredBy(m as AssistantMessage)
      if (text) out.push({ type: 'assistant_message', text, ...(by ? { answeredBy: by } : {}) })
      for (const block of (m as AssistantMessage).content ?? []) {
        if (block.type === 'toolCall') {
          out.push({
            type: 'tool_call',
            id: block.id,
            name: block.name,
            arguments: JSON.stringify(block.arguments ?? {}),
          })
        }
      }
      const stopReason = (m as AssistantMessage).stopReason
      if (stopReason === 'error') {
        const failure = replyFailure(m as AssistantMessage, secrets)
        out.push({ type: 'error', error: replyFailureLine(failure), failure })
      } else if (stopReason === 'aborted') {
        out.push({ type: 'error', error: (m as AssistantMessage).errorMessage ?? stopReason })
      }
      return out
    }

    case 'tool_execution_update': {
      // A call a codemode script made is part of the script's step (BAZ-100).
      if (isNested(e)) return []
      // Cumulative partial results (Pi's bash streams its output so far): each update replaces
      // the previous one for the same call. A script's are the calls it has made so far.
      const calls = scriptCalls(e.partialResult, secrets)
      const output = progressTail(
        calls ? callsText(calls) : extractToolResultText(e.partialResult),
        secrets,
      )
      if (!output) return []
      return [
        {
          type: 'tool_progress',
          id: e.toolCallId,
          name: e.toolName,
          output,
          ...(calls && calls.length > 0 ? { calls } : {}),
        },
      ]
    }

    case 'tool_execution_end': {
      if (isNested(e)) return []
      const text = redactExactValues(extractToolResultText(e.result), secrets)
      const calls = scriptCalls(e.result, secrets)
      const made = calls && calls.length > 0 ? { calls } : {}
      if (e.isError) {
        return [{ type: 'tool_error', id: e.toolCallId, name: e.toolName, error: text, ...made }]
      }
      const images = extractToolResultImages(e.result)
      return [
        {
          type: 'tool_result',
          id: e.toolCallId,
          name: e.toolName,
          result: text,
          ...(images.length > 0 ? { images } : {}),
          ...made,
        },
      ]
    }

    default:
      return []
  }
}

/**
 * Pace live output: per tool call only the latest tail is kept and sent at most every
 * `intervalMs`, and a pending tail is always sent before the call's result. Other events pass
 * straight through.
 */
export function paceToolProgress(
  send: (event: SessionEvent) => void,
  intervalMs = PROGRESS_INTERVAL_MS,
): { send(event: SessionEvent): void; stop(): void } {
  const calls = new Map<
    string,
    { sentAt: number; pending?: SessionEvent; timer?: ReturnType<typeof setTimeout> }
  >()
  const flush = (id: string) => {
    const call = calls.get(id)
    if (!call?.pending) return
    clearTimeout(call.timer)
    const event = call.pending
    call.pending = undefined
    call.timer = undefined
    call.sentAt = Date.now()
    send(event)
  }
  return {
    send(event) {
      if (event.type === 'tool_progress') {
        const call = calls.get(event.id) ?? { sentAt: 0 }
        calls.set(event.id, call)
        call.pending = event
        const wait = call.sentAt + intervalMs - Date.now()
        if (wait <= 0) flush(event.id)
        else call.timer ??= setTimeout(() => flush(event.id), wait)
        return
      }
      if (event.type === 'tool_result' || event.type === 'tool_error') {
        flush(event.id)
        calls.delete(event.id)
      }
      send(event)
    },
    /** Drop what is still pending: the turn is over. */
    stop() {
      for (const call of calls.values()) clearTimeout(call.timer)
      calls.clear()
    },
  }
}

/**
 * The model that answered, where it is not the one asked (BAZ-158): llama-swap answers a selector
 * with one of its models, and the reply names that one. Other providers name a dated copy of
 * what was asked, which says nothing new.
 */
function answeredBy(message: AssistantMessage): string | undefined {
  if (!message.provider || findPiProvider(message.provider)?.id !== LLAMA_SWAP) return undefined
  const model = message.responseModel?.trim()
  return model && model !== message.model ? model : undefined
}

function extractAssistantText(m: AssistantMessage): string {
  let out = ''
  for (const block of m.content ?? []) {
    if (block.type === 'text') out += block.text
  }
  return out
}

function extractAssistantToolCalls(m: AssistantMessage): ToolCall[] {
  const out: ToolCall[] = []
  for (const block of m.content ?? []) {
    if (block.type === 'toolCall') {
      out.push({
        id: block.id,
        name: block.name,
        arguments: JSON.stringify(block.arguments ?? {}),
      })
    }
  }
  return out
}

/** A tool call that a codemode script made, not the model (`parentToolCallId`). */
function isNested(event: unknown): boolean {
  return typeof (event as { parentToolCallId?: unknown }).parentToolCallId === 'string'
}

const CALL_STATES = new Set<ScriptCall['status']>([
  'ok',
  'error',
  'cancelled',
  'running',
  'unfinished',
])

/**
 * The calls a codemode script made, from its partial or final result's details: each with what
 * it works on, read from the start of its arguments that Pi keeps, without the turn's
 * credentials.
 */
export function scriptCalls(result: unknown, secrets: readonly string[] = []): ScriptCall[] | null {
  const calls = (result as { details?: { calls?: unknown } } | undefined)?.details?.calls
  if (!Array.isArray(calls)) return null
  return calls.flatMap((call) => {
    const { name, status, args } = (call ?? {}) as {
      name?: unknown
      status?: unknown
      args?: unknown
    }
    if (typeof name !== 'string' || !CALL_STATES.has(status as ScriptCall['status'])) return []
    const target = typeof args === 'string' ? stepTarget(redactExactValues(args, secrets)) : null
    return [{ name, status: status as ScriptCall['status'], ...(target ? { target } : {}) }]
  })
}

/** "✓ memory_search offers" per line: a script's calls as its live output. */
function callsText(calls: readonly ScriptCall[]): string {
  const mark = { ok: '✓', error: '✗', cancelled: '–', running: '…', unfinished: '…' }
  return calls
    .map((call) => `${mark[call.status]} ${call.name}${call.target ? ` ${call.target}` : ''}`)
    .join('\n')
}

/** Flatten `AgentToolResult.content` blocks into a single string — matches the
 *  shape Bazilion tools always returned before pi adoption. */
export function extractToolResultText(result: unknown): string {
  const r = result as AgentToolResult<unknown> | undefined
  if (!r?.content) return ''
  let out = ''
  for (const block of r.content) {
    if (block.type === 'text') out += block.text
  }
  return out
}

/** Pull image blocks out of a tool result (browser screenshots, MCP images). */
export function extractToolResultImages(
  result: unknown,
  imageUrl?: (ref: string) => string,
): ToolResultImage[] {
  const r = result as AgentToolResult<unknown> | undefined
  if (!r?.content) return []
  const out: ToolResultImage[] = []
  for (const block of r.content) {
    if (block.type === 'image') {
      const b = block as { data?: string; mimeType?: string; ref?: string }
      if (typeof b.mimeType !== 'string') continue
      // From a conversation's history (`withImageRefs`): where it is, never its bytes.
      if (typeof b.ref === 'string') {
        // Without an address (recall, search) the picture is still there, as one.
        out.push(
          imageUrl ? { url: imageUrl(b.ref), mimeType: b.mimeType } : { mimeType: b.mimeType },
        )
      } else if (typeof b.data === 'string' && b.data) {
        out.push({ data: b.data, mimeType: b.mimeType })
      }
    }
  }
  return out
}

/**
 * Redact a cumulative live output and keep its tail. A trailing prefix of a credential is held
 * back, because the rest of it may only arrive with the next update. A cut tail starts on a line
 * boundary, so clients can line successive tails up; only a single line longer than the whole
 * tail is cut mid-line.
 */
function progressTail(text: string, secrets: readonly string[]): string {
  let output = redactExactValues(text, secrets)
  let end = output.length
  for (const secret of secrets) {
    for (let start = Math.max(0, output.length - secret.length + 1); start < end; start++) {
      let matches = true
      for (let i = start; i < output.length && matches; i++)
        matches = output.charCodeAt(i) === secret.charCodeAt(i - start)
      if (matches) {
        end = start
        break
      }
    }
  }
  output = output.slice(0, end)
  if (output.length <= PROGRESS_TAIL_CHARS) return output
  const cut = output.length - PROGRESS_TAIL_CHARS
  const lineStart = output.indexOf('\n', cut - 1) + 1
  // The output's final newline starts no line: the tail would be empty.
  if (lineStart > 0 && lineStart < output.length) return output.slice(lineStart)
  // Never start on the second half of a surrogate pair.
  const first = output.charCodeAt(cut)
  return output.slice(first >= 0xdc00 && first <= 0xdfff ? cut + 1 : cut)
}

/** Stringify a pi user-message content array. */
function stringifyContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const block of content as { type: string; text?: string }[]) {
    if (block.type === 'text' && typeof block.text === 'string') out += block.text
  }
  return out
}

/**
 * Why a reply failed, the same for every provider: which provider and model did not reply, and
 * what the provider said, without the turn's credentials.
 */
export function replyFailure(message: AssistantMessage, secrets: readonly string[]): ReplyFailure {
  return {
    reason: redactExactValues(message.errorMessage ?? '', secrets).trim(),
    ...(message.provider ? { provider: providerNameFromPi(message.provider) } : {}),
    ...(message.model ? { model: message.model } : {}),
  }
}

/** Where the daemon serves a picture of an Agent's conversation (`withImageRefs`). */
export function conversationImageUrl(agentId: string, conversationId: string) {
  return (ref: string) =>
    `/api/agents/${encodeURIComponent(agentId)}/conversations/${encodeURIComponent(conversationId)}/images/${encodeURIComponent(ref)}`
}

/**
 * Convert pi's authoritative `session.state.messages` (AgentMessage[]) into
 * Bazilion's ProviderMessage[] shape, so the `done` ChatFrame stays
 * compatible with browser + CLI clients that rehydrate from it.
 *
 * Notes on role mapping: pi uses `"toolResult"` for tool-response messages;
 * Bazilion uses `"tool"`. AssistantMessage content arrays become either
 * `content` string (text blocks joined) or a `toolCalls` array (toolCall
 * blocks converted).
 */
export function piMessagesToProviderView(
  messages: AgentMessage[],
  secrets: readonly string[] = [],
  /** Where the daemon serves a picture of the conversation, by its `ref`. */
  imageUrl?: (ref: string) => string,
  /** The Agent's file a name means, for the files the owner sent and those a reply names. */
  files?: (named: string) => AgentFile | null,
): ProviderMessage[] {
  const out: ProviderMessage[] = []
  for (const [index, m] of messages.entries()) {
    // Custom Bazilion message types would land in this switch too, but we
    // don't register any via CustomAgentMessages declaration merging yet.
    switch (m.role) {
      case 'user': {
        const content = (m as { content: unknown }).content
        const images = extractToolResultImages({ content }, imageUrl)
        // The notes of the files the owner sent are for the Agent: the files show as files.
        const sent = sentFiles(stringifyContent(content))
        const attached = sent.files.map((file) => {
          const found = files?.(file.path)
          return found ? { ...file, byteLength: found.byteLength } : file
        })
        const unread = picturesUnread(m)
        out.push({
          role: 'user',
          content: sent.content,
          ...writtenAt(m),
          ...(images.length > 0 ? { images } : {}),
          ...(unread ? { picturesUnread: unread } : {}),
          ...(attached.length > 0 ? { files: attached } : {}),
        })
        break
      }
      case 'assistant': {
        const am = m as AssistantMessage
        const text = extractAssistantText(am)
        const toolCalls = extractAssistantToolCalls(am)
        const msg: ProviderMessage = { role: 'assistant', content: text, ...writtenAt(m) }
        if (toolCalls.length > 0) msg.toolCalls = toolCalls
        if (am.stopReason === 'aborted') msg.stopped = 'cancelled'
        else if (am.stopReason === 'error') {
          const next = nextReply(messages, index)
          if (next && byFallback(next) && !byFallback(am)) {
            // The fallback model took the turn over from this reply (BAZ-128).
            msg.failure = replyFailure(am, secrets)
            msg.takenOverBy = replyModel(next)
          } else if (!next) {
            msg.stopped = 'failed'
            msg.failure = replyFailure(am, secrets)
          }
        }
        if (byFallback(am)) msg.writtenBy = replyModel(am)
        const by = answeredBy(am)
        if (by) msg.answeredBy = by
        if (files && text) {
          const named = namedInText(text).flatMap((name) => files(name) ?? [])
          if (named.length > 0) msg.named = named
        }
        out.push(msg)
        break
      }
      case 'toolResult': {
        const tr = m as {
          content: unknown
          toolCallId?: string
          toolName?: string
          isError?: boolean
        }
        const images = extractToolResultImages({ content: tr.content }, imageUrl)
        const calls = scriptCalls(m, secrets)
        out.push({
          role: 'tool',
          content: redactExactValues(stringifyContent(tr.content), secrets),
          ...writtenAt(m),
          toolCallId: tr.toolCallId,
          toolName: tr.toolName,
          results: extractResultReferences(m),
          ...(calls && calls.length > 0 ? { calls } : {}),
          ...(images.length > 0 ? { images } : {}),
          ...(tr.isError ? { isError: true } : {}),
        })
        break
      }
      default:
        // System and other unknown roles are skipped — the runtime's system
        // prompt is already wired via pi's settingsManager + our buildSystemPrompt.
        break
    }
  }
  return out
}

/**
 * The reply the Agent wrote next after the failed reply at `index`, before it was given another
 * message. One of the same model means Pi tried a passing failure again, or redid a reply the
 * window cut short: the reply that followed is the turn's, and the failed one is no failure of it.
 * One of the fallback's means it took the turn over.
 */
function nextReply(messages: readonly AgentMessage[], index: number): AssistantMessage | null {
  for (const later of messages.slice(index + 1)) {
    if (later.role === 'user') return null
    if (later.role === 'assistant') return later as AssistantMessage
  }
  return null
}

/** Whether a message of Pi's is one the history shows: what `piMessagesToProviderView` keeps. */
export function isShownMessage(message: AgentMessage): boolean {
  return message.role === 'user' || message.role === 'assistant' || message.role === 'toolResult'
}

/** When Pi wrote a message, as the history shows it (`at`). */
export function writtenTime(message: AgentMessage): number | undefined {
  return writtenAt(message).at
}

/** When Pi wrote the message (its `timestamp`), when it says. */
function writtenAt(message: unknown): { at?: number } {
  const at = (message as { timestamp?: unknown }).timestamp
  return typeof at === 'number' && Number.isFinite(at) && at > 0 ? { at } : {}
}

/** Saved-file references from a tool result's details; never paths or inline bytes. */
function extractResultReferences(
  value: unknown,
): import('@bazilion/api-types').ResultReference[] | undefined {
  if (!value || typeof value !== 'object') return undefined
  const refs = (value as { details?: { results?: unknown } }).details?.results
  if (!Array.isArray(refs)) return undefined
  return refs.flatMap((ref) => {
    const id = (ref as { resultId?: unknown } | null)?.resultId
    return typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id) ? [{ resultId: id }] : []
  })
}
