// The chat transcript as render entries: persisted history projected from ProviderMessage[], and
// a pure reducer that folds the live turn's SessionEvents into the same shape.

import type {
  Attachment,
  ChatFrame,
  ChatRequest,
  CommandApproval,
  CompactionMark,
  ProviderMessage,
  ReplyFailure,
  ReplyModel,
  ScriptCall,
  SentFile,
  SessionEvent,
  ToolResultImage,
  TurnFrame,
} from '@bazilion/api-types'
import { scriptCallsText } from '../../lib/tool-steps'

export interface ToolItem {
  /** `progress` is the live output tail of a running call, replaced by its result. */
  kind: 'call' | 'result' | 'error' | 'progress'
  id: string
  name: string
  body: string
  /** A script's calls, so far or in all: what `body` lists first, each by itself (BAZ-164). */
  calls?: ScriptCall[]
}

export type RenderEntry =
  | {
      type: 'user'
      content: string
      images?: ToolResultImage[]
      /** The files sent with it: by where they were saved once the turn has them (BAZ-129). */
      files?: SentFileEntry[]
      /** When it was sent, in milliseconds since the epoch (BAZ-101). */
      at?: number
      /**
       * Told to the working Agent, which has not read it yet (BAZ-159): the id it was told
       * under. It waits at the end of the turn on screen until the Agent has it.
       */
      told?: string
    }
  /**
   * `by`: written by the fallback model, which took the turn over (BAZ-128). `named`: the paths
   * of the Agent's files the reply names, which link to the viewer (BAZ-129).
   */
  | {
      type: 'assistant'
      content: string
      at?: number
      by?: ReplyModel
      /** The model that answered, where the Agent's model is a name for several (BAZ-158). */
      answered?: string
      named?: string[]
    }
  /** Steps. `at`: when the message that made the first of them was written, once it is saved. */
  | { type: 'tool'; items: ToolItem[]; at?: number }
  | { type: 'images'; images: ToolResultImage[] }
  | { type: 'result'; resultId: string }
  | { type: 'command_approval'; approval: CommandApproval }
  | { type: 'system'; content: string }
  | { type: 'error'; content: string }
  /**
   * A reply that ended there: stopped by the operator, or failed, with why when it is known.
   * `before`: the fallback model failed too, and this is why the turn's own model did not reply.
   */
  | {
      type: 'stopped'
      reason: 'cancelled' | 'failed'
      failure?: ReplyFailure
      before?: ReplyFailure
    }
  /** A reply its provider refused, and the fallback model that took the turn over (BAZ-128). */
  | { type: 'fallback'; failure: ReplyFailure; to: ReplyModel }
  /** The pictures of the message above were not given to its model, which reads text only. */
  | { type: 'pictures_unread'; model: ReplyModel }
  /** Where the messages above were summarized to make room in the model's window. */
  | { type: 'compacted'; mark: CompactionMark }
  /** A compaction during the turn on screen; the turn's end replaces it with its divider. */
  | { type: 'compacting'; state: 'running' | 'done' | 'failed'; error?: string }

/**
 * The entries of a history loaded again, with those that came back unchanged kept as they were:
 * the transcript draws a message again only when its entry changes, and a reload (each turn's end
 * brings the whole history) would otherwise draw every message of a long conversation again.
 */
export function keepUnchanged(
  previous: readonly RenderEntry[],
  next: RenderEntry[],
): RenderEntry[] {
  let kept = 0
  const shared = next.map((entry, index) => {
    const before = previous[index]
    if (before === undefined || !sameValue(before, entry)) return entry
    kept++
    return before
  })
  return kept === next.length && next.length === previous.length
    ? (previous as RenderEntry[])
    : shared
}

/** Whether two values read from JSON hold the same. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => sameValue(item, b[index]))
  }
  if (Array.isArray(b)) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) =>
    sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  )
}

/** A browser turn: risky shell commands and agent questions wait for the user in the chat. */
export function interactiveChatRequest(
  message: string,
  attachments: Attachment[],
  /** The messages on screen: the turn's last frame then carries only what follows them. */
  known?: { count: number; at: number | undefined },
): ChatRequest {
  return {
    message,
    attachments,
    bashApprovalMode: 'interactive',
    questionMode: 'web',
    // Without a time (a message saved without one) the page still says it holds messages: the
    // frame then brings the conversation as it opens, in parts, and not whole.
    ...(known && known.count > 0 ? { known: { count: known.count, at: known.at ?? null } } : {}),
  }
}

export function shellApprovalsUrl(agentId: string): string {
  return `/api/shell-approvals?agentId=${encodeURIComponent(agentId)}`
}

export const isImageMime = (mimeType: string) => mimeType.startsWith('image/')

/** A file sent with a message; `path` once the turn saved it, `byteLength` while it is there. */
export type SentFileEntry = Partial<SentFile> & { name: string }

/** The pictures a model is sent as pictures; any other file is saved for the Agent's tools. */
const MODEL_PICTURES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** The message being sent, shown at once: the `done` frame replaces it with the saved history. */
export function draftEntry(text: string, attachments: Attachment[]): RenderEntry {
  const images = attachments.filter((file) => MODEL_PICTURES.has(file.mimeType))
  const files = attachments
    .filter((file) => !MODEL_PICTURES.has(file.mimeType))
    .map((file) => ({ name: file.name ?? 'file', mimeType: file.mimeType }))
  return {
    type: 'user',
    content: text,
    at: Date.now(),
    ...(images.length > 0 ? { images } : {}),
    ...(files.length > 0 ? { files } : {}),
  }
}

/**
 * Persisted messages as entries: assistant text, then its tool calls and the tool results that
 * answer them grouped into one tool box. Saved results and images are deliverables, so they stand
 * outside the box. `start` is where `messages` begin in their conversation (a page holds a
 * compacted one from its latest compaction on): the dividers are those that stand among them.
 */
export function projectMessages(
  messages: ProviderMessage[],
  compactions: readonly CompactionMark[] = [],
  start = 0,
): RenderEntry[] {
  const entries: RenderEntry[] = []
  let openTool: Extract<RenderEntry, { type: 'tool' }> | null = null
  /** The open box of steps, or a new one, which is as old as the message that opens it. */
  const toolBox = (at: number | undefined) => {
    if (!openTool) {
      openTool = { type: 'tool', items: [], ...(at ? { at } : {}) }
      entries.push(openTool)
    }
    return openTool
  }
  /** The dividers that stand before the message at `position`, in the order they happened. */
  const dividersAt = (position: number) => {
    for (const mark of compactions) {
      if (mark.index !== position) continue
      openTool = null
      entries.push({ type: 'compacted', mark })
    }
  }
  messages.forEach((message, index) => {
    dividersAt(start + index)
    if (message.role === 'user') {
      openTool = null
      entries.push(userEntry(message))
      if (message.picturesUnread)
        entries.push({ type: 'pictures_unread', model: message.picturesUnread })
    } else if (message.role === 'assistant') {
      if (message.content) {
        openTool = null
        entries.push({
          type: 'assistant',
          content: message.content,
          ...(message.at ? { at: message.at } : {}),
          ...(message.writtenBy ? { by: message.writtenBy } : {}),
          ...(message.answeredBy ? { answered: message.answeredBy } : {}),
          ...(message.named?.length ? { named: message.named.map((file) => file.path) } : {}),
        })
      }
      for (const call of message.toolCalls ?? []) {
        toolBox(message.at).items.push({
          kind: 'call',
          id: call.id,
          name: call.name,
          body: call.arguments,
        })
      }
      if (message.stopped) {
        openTool = null
        if (message.stopped === 'failed' && message.failure) addFailure(entries, message.failure)
        else entries.push({ type: 'stopped', reason: message.stopped })
      } else if (message.failure && message.takenOverBy) {
        openTool = null
        entries.push({ type: 'fallback', failure: message.failure, to: message.takenOverBy })
      }
    } else if (message.role === 'tool') {
      toolBox(message.at).items.push({
        kind: message.isError || /^error:/i.test(message.content) ? 'error' : 'result',
        id: message.toolCallId ?? '',
        name: message.toolName ?? '',
        // A script's step lists the calls it made before what it returned (BAZ-100).
        body: message.calls?.length
          ? `${scriptCallsText(message.calls)}\n\n${message.content}`
          : message.content,
        ...(message.calls?.length ? { calls: message.calls } : {}),
      })
      for (const result of message.results ?? []) {
        entries.push({ type: 'result', resultId: result.resultId })
        openTool = null
      }
      if (message.images?.length) {
        entries.push({ type: 'images', images: message.images })
        openTool = null
      }
    }
  })
  // A compaction that kept nothing verbatim stands after everything.
  dividersAt(start + messages.length)
  return entries
}

/** A message of the user's as the transcript draws it. */
function userEntry(message: ProviderMessage): Extract<RenderEntry, { type: 'user' }> {
  return {
    type: 'user',
    content: message.content,
    ...(message.at ? { at: message.at } : {}),
    ...(message.images?.length ? { images: message.images } : {}),
    ...(message.files?.length ? { files: message.files } : {}),
  }
}

/** One tool call with what came of it. */
export interface Step {
  id: string
  name: string
  /** JSON-serialized arguments. */
  args: string
  status: 'running' | 'done' | 'failed'
  /** The result or the error text; the live tail while it runs. */
  output: string
  /** A script's calls, so far or in all. */
  calls?: ScriptCall[]
}

/** The call each step was made from: what is read of a step's arguments is kept with its call. */
const calls = new WeakMap<Step, ToolItem>()

export function callOf(step: Step): ToolItem | undefined {
  return calls.get(step)
}

/** Pair each call with its result. A result without its call (a cut history) stands alone. */
export function pairSteps(items: readonly ToolItem[]): Step[] {
  const steps: Step[] = []
  const byId = new Map<string, Step>()
  for (const item of items) {
    const known = byId.get(item.id)
    if (item.kind === 'call') {
      const step: Step = {
        id: item.id,
        name: item.name,
        args: item.body,
        status: 'running',
        output: '',
      }
      calls.set(step, item)
      steps.push(step)
      byId.set(item.id, step)
    } else if (known) {
      if (item.kind !== 'progress') known.status = item.kind === 'error' ? 'failed' : 'done'
      known.output = item.body
      if (item.calls) known.calls = item.calls
    } else if (item.kind !== 'progress') {
      steps.push({
        id: item.id,
        name: item.name,
        args: '',
        status: item.kind === 'error' ? 'failed' : 'done',
        output: item.body,
        ...(item.calls ? { calls: item.calls } : {}),
      })
    }
  }
  return steps
}

/**
 * The transcript as blocks to draw. A run of tool boxes and saved results becomes one `work`
 * block: its steps, then the files it delivered, so files of one turn sit together.
 */
export type TranscriptBlock =
  | {
      type: 'entry'
      /** Position of the entry in the list the blocks were made from. */
      index: number
      entry: Exclude<RenderEntry, { type: 'tool' } | { type: 'result' }>
    }
  | {
      type: 'work'
      index: number
      items: ToolItem[]
      resultIds: string[]
      /** When the first of its steps was asked for, as far as the steps say (`at` of a box). */
      at?: number
    }

export function groupEntries(entries: readonly RenderEntry[]): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = []
  let work: Extract<TranscriptBlock, { type: 'work' }> | null = null
  entries.forEach((entry, index) => {
    if (entry.type === 'tool' || entry.type === 'result') {
      if (!work) {
        work = { type: 'work', index, items: [], resultIds: [] }
        blocks.push(work)
      }
      if (entry.type === 'tool') {
        work.items.push(...entry.items)
        if (work.at === undefined && entry.at) work.at = entry.at
      } else work.resultIds.push(entry.resultId)
      return
    }
    work = null
    blocks.push({ type: 'entry', index, entry })
  })
  return blocks
}

/**
 * The approvals the daemon holds for the Agent, shown: each pending one gets its card. With
 * `dropAnswered`, a card still pending here that the daemon no longer holds goes, since it was
 * answered elsewhere or ran out; the turn's own messages say what came of it. Nothing changed
 * gives back the same list.
 */
export function showPendingApprovals(
  entries: RenderEntry[],
  pending: readonly CommandApproval[],
  dropAnswered: boolean,
): RenderEntry[] {
  const held = new Set(pending.map((approval) => approval.id))
  const kept = dropAnswered
    ? entries.filter(
        (entry) =>
          entry.type !== 'command_approval' ||
          entry.approval.status !== 'pending' ||
          held.has(entry.approval.id),
      )
    : entries
  let next = kept.length === entries.length ? entries : kept
  // A card already shown stays as it is: one answered here keeps its outcome.
  for (const approval of pending) {
    const shown = next.some(
      (entry) => entry.type === 'command_approval' && entry.approval.id === approval.id,
    )
    if (!shown) next = upsertCommandApprovalEntry(next, approval)
  }
  return next
}

/** Keep one card per shell approval, in the position it first appeared. */
export function upsertCommandApprovalEntry(
  entries: RenderEntry[],
  approval: CommandApproval,
): RenderEntry[] {
  const index = entries.findIndex(
    (entry) => entry.type === 'command_approval' && entry.approval.id === approval.id,
  )
  if (index === -1) return [...entries, { type: 'command_approval', approval }]
  const next = [...entries]
  next[index] = { type: 'command_approval', approval }
  return next
}

/** Insert or replace the live output tail of one running tool call, right after its call line. */
export function upsertToolProgress(
  entries: RenderEntry[],
  event: { id: string; name: string; output: string; calls?: ScriptCall[] },
): RenderEntry[] {
  const progress: ToolItem = {
    kind: 'progress',
    id: event.id,
    name: event.name,
    body: event.output,
    ...(event.calls?.length ? { calls: event.calls } : {}),
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]
    if (entry?.type !== 'tool') continue
    const call = entry.items.findIndex((item) => item.id === event.id)
    if (call < 0) continue
    const items = [...entry.items]
    const existing = items.findIndex((item) => item.kind === 'progress' && item.id === event.id)
    if (existing >= 0) items[existing] = progress
    else items.splice(call + 1, 0, progress)
    const next = [...entries]
    next[i] = { ...entry, items }
    return next
  }
  return appendToolItem(entries, progress)
}

/** The note of the fallback that took the turn on screen over, when one did. */
function turnFallback(
  entries: readonly RenderEntry[],
): { index: number; entry: Extract<RenderEntry, { type: 'fallback' }> } | null {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]
    if (entry?.type === 'user') return null
    if (entry?.type === 'fallback') return { index, entry }
  }
  return null
}

/**
 * A reply the provider refused, at the end of `entries`. When the fallback model had taken the
 * turn over, its failure says why the turn's own model did not reply either; and when the
 * fallback did nothing before it failed, one block says both, in place of the note.
 */
function addFailure(entries: RenderEntry[], failure: ReplyFailure): RenderEntry[] {
  const fallback = turnFallback(entries)
  if (fallback && fallback.index === entries.length - 1) entries.pop()
  entries.push({
    type: 'stopped',
    reason: 'failed',
    failure,
    ...(fallback ? { before: fallback.entry.failure } : {}),
  })
  return entries
}

function appendToolItem(entries: RenderEntry[], item: ToolItem): RenderEntry[] {
  const last = entries[entries.length - 1]
  if (last?.type === 'tool') {
    return [...entries.slice(0, -1), { ...last, items: [...last.items, item] }]
  }
  return [...entries, { type: 'tool', items: [item] }]
}

/**
 * A step's result or error joins its call, wherever that is by now: a card of something it asked
 * the owner, or a note, may have come to stand under its steps since, and a result put after
 * those would leave the step running above them for the rest of the turn.
 */
function endToolItem(entries: RenderEntry[], item: ToolItem): RenderEntry[] {
  for (let at = entries.length - 1; at >= 0; at--) {
    const entry = entries[at]
    if (entry?.type !== 'tool') continue
    if (!entry.items.some((known) => known.kind === 'call' && known.id === item.id)) continue
    const next = [...entries]
    next[at] = { ...entry, items: [...entry.items, item] }
    return next
  }
  return appendToolItem(entries, item)
}

function setAssistantText(entries: RenderEntry[], text: (previous: string) => string) {
  const last = entries[entries.length - 1]
  if (last?.type === 'assistant') {
    return [...entries.slice(0, -1), { ...last, content: text(last.content) }]
  }
  // Stamped as it arrives; the saved history's own time replaces it when the turn ends. Once the
  // fallback took the turn over, what is written is its.
  const by = turnFallback(entries)?.entry.to
  return [
    ...entries,
    { type: 'assistant' as const, content: text(''), at: Date.now(), ...(by ? { by } : {}) },
  ]
}

/**
 * The reply at the end of `entries`, with the model that answered it when the server named one:
 * the model of the message whose text the reply now is, and of no earlier one.
 */
function answeredBy(entries: RenderEntry[], model: string | undefined): RenderEntry[] {
  const last = entries[entries.length - 1]
  if (last?.type !== 'assistant' || last.answered === model) return entries
  const { answered: _earlier, ...reply } = last
  return [...entries.slice(0, -1), model ? { ...reply, answered: model } : reply]
}

/** Where the messages told to the turn, and not read yet, start: they wait at its end. */
function waitingFrom(entries: readonly RenderEntry[]): number {
  let from = entries.length
  while (from > 0) {
    const entry = entries[from - 1]
    if (entry?.type !== 'user' || entry.told === undefined) break
    from--
  }
  return from
}

/**
 * Whether the line under a conversation says what its Agent is at, for a page that joins the
 * turn: what the model is at when the turn says so (all but its reply being written, which the
 * page shows), else whether no reply is on its way.
 */
export function waitsForModel(live: readonly SessionEvent[]): boolean {
  const at = live.find((event) => event.type === 'model')
  if (at?.type === 'model') return at.step.at !== 'writing'
  return live.every((event) => event.type !== 'assistant_delta')
}

/**
 * Fold one live event into the turn's entries. Events without a visible entry change nothing.
 * What was told to the working Agent and is not read yet stays last: the reply being written
 * and the steps go on above it, and it takes its place among them when the Agent has it.
 */
export function applyEvent(entries: RenderEntry[], event: SessionEvent): RenderEntry[] {
  const from = waitingFrom(entries)
  if (event.type === 'told') {
    // Told once: a page that joins the turn is given it again with what is on its way.
    if (entries.some((entry) => entry.type === 'user' && entry.told === event.id)) return entries
    return [...entries, { ...userEntry(event.message), told: event.id }]
  }
  if (event.type === 'user_message') {
    // The bubble that waited is the message now, wherever it is: a card of the approvals'
    // list may have come after it.
    const rest =
      event.told === undefined
        ? entries
        : entries.filter((entry) => !(entry.type === 'user' && entry.told === event.told))
    const at = waitingFrom(rest)
    // Without the message as the conversation shows it, its words as the Agent reads them.
    const read = userEntry(event.message ?? { role: 'user', content: event.text })
    return [...rest.slice(0, at), read, ...rest.slice(at)]
  }
  if (from === entries.length) return applyToTurn(entries, event)
  const turn = entries.slice(0, from)
  const next = applyToTurn(turn, event)
  return next === turn ? entries : [...next, ...entries.slice(from)]
}

function applyToTurn(entries: RenderEntry[], event: SessionEvent): RenderEntry[] {
  switch (event.type) {
    case 'assistant_delta':
      return setAssistantText(entries, (previous) => previous + event.delta)
    case 'assistant_message':
      return answeredBy(
        setAssistantText(entries, () => event.text),
        event.answeredBy,
      )
    case 'command_approval':
      return upsertCommandApprovalEntry(entries, event.approval)
    case 'tool_progress':
      return upsertToolProgress(entries, event)
    case 'tool_call':
      return appendToolItem(entries, {
        kind: 'call',
        id: event.id,
        name: event.name,
        body: event.arguments,
      })
    case 'tool_result':
    case 'tool_error': {
      // The result replaces the live output tail of its call.
      const cleared = entries.map((entry) =>
        entry.type === 'tool'
          ? {
              ...entry,
              items: entry.items.filter((i) => !(i.kind === 'progress' && i.id === event.id)),
            }
          : entry,
      )
      const text = event.type === 'tool_result' ? event.result : event.error
      const body = event.calls?.length ? `${scriptCallsText(event.calls)}\n\n${text}` : text
      const made = event.calls?.length ? { calls: event.calls } : {}
      const item: ToolItem =
        event.type === 'tool_result'
          ? { kind: 'result', id: event.id, name: event.name, body, ...made }
          : { kind: 'error', id: event.id, name: event.name, body, ...made }
      const next = endToolItem(cleared, item)
      return event.type === 'tool_result' && event.images?.length
        ? [...next, { type: 'images', images: event.images }]
        : next
    }
    case 'file':
      return [...entries, { type: 'result', resultId: event.result.resultId }]
    case 'compaction': {
      const entry: RenderEntry = {
        type: 'compacting',
        state: event.state,
        ...(event.error ? { error: event.error } : {}),
      }
      const at = entries.findLastIndex((candidate) => candidate.type === 'compacting')
      return at >= 0 && entries[at]?.type === 'compacting' && entries[at].state === 'running'
        ? entries.map((candidate, index) => (index === at ? entry : candidate))
        : [...entries, entry]
    }
    case 'error':
      // Stopping a turn is not an error: the conversation says where it stopped.
      if (event.error === 'cancelled') return [...entries, { type: 'stopped', reason: 'cancelled' }]
      // A reply the provider refused reads as it will once the turn is over.
      if (event.failure) return addFailure([...entries], event.failure)
      return [...entries, { type: 'error', content: `[error] ${event.error}` }]
    case 'fallback':
      return [...entries, { type: 'fallback', failure: event.failure, to: event.to }]
    case 'pictures_unread':
      return [...entries, { type: 'pictures_unread', model: event.model }]
    default:
      return entries
  }
}

/** Pending shell approvals become terminal when the turn dies. */
export function cancelPendingApprovals(entries: RenderEntry[]): RenderEntry[] {
  return entries.map((entry) =>
    entry.type === 'command_approval' && entry.approval.status === 'pending'
      ? { type: 'command_approval', approval: { ...entry.approval, status: 'cancelled' } }
      : entry,
  )
}

/**
 * Parse an NDJSON response body into frames; malformed lines are skipped. A turn the page joins
 * (BAZ-160) starts with a `joined` frame, which a turn it started has not.
 */
export async function* readFrames<Frame extends TurnFrame = ChatFrame>(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<Frame> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  // The end of a line is looked for in what arrived, not in all that was kept: the last frame of
  // a turn carries the whole conversation, in many pieces.
  const pending: string[] = []
  for (;;) {
    const { done, value } = await reader.read()
    const text = done ? decoder.decode() : decoder.decode(value, { stream: true })
    const end = text.lastIndexOf('\n')
    if (end >= 0) {
      const lines = pending.join('') + text.slice(0, end)
      pending.length = 0
      if (end + 1 < text.length) pending.push(text.slice(end + 1))
      yield* framesOf<Frame>(lines)
    } else if (text) {
      pending.push(text)
    }
    if (done) {
      yield* framesOf<Frame>(pending.join(''))
      return
    }
  }
}

function* framesOf<Frame>(text: string): Generator<Frame> {
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      yield JSON.parse(line) as Frame
    } catch {
      // A partial or foreign line; the next frames still count.
    }
  }
}
