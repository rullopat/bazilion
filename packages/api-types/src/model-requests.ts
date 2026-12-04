// Requests to the model (BAZ-120): what Bazilion handed the provider for each call of a
// conversation, recorded while Developer tools are on (`BAZILION_RECORD_REQUESTS`), and how each
// one's start compares with the request before it, which is what a provider's prompt cache reuses.

/** The setting that turns recording on. */
export const RECORD_REQUESTS_SETTING = 'BAZILION_RECORD_REQUESTS'

/**
 * The parts of a request, in the order they are shown: the tools, the system prompt, the
 * messages, and `settings`, the rest (model, limits, reasoning…). The order a start is compared
 * in is the provider's (the daemon's `compare.ts`): Anthropic and Bedrock read the tools first,
 * other APIs the system prompt.
 */
export const REQUEST_PARTS = ['tools', 'system', 'messages', 'settings'] as const
export type RequestPart = (typeof REQUEST_PARTS)[number]

/** How a request's start compares with the previous request recorded in its conversation. */
export type RequestStart =
  /** No earlier request is recorded in this conversation. */
  | { kind: 'first' }
  /** The previous request's tools, system prompt and messages are this one's start, unchanged. */
  | { kind: 'kept' }
  /**
   * They differ first at `path`: what comes after it cannot come from the provider's cache.
   * `keptShare` is the share (0 to 1) of the prompt's characters before that point.
   */
  | { kind: 'changed'; part: RequestPart; path: string[]; keptShare: number }
  /** Another provider or model than the previous request: nothing of it could be reused. */
  | { kind: 'model'; previous: string }

/** Tokens as the provider reported them for one request. */
export interface ModelRequestUsage {
  /** Prompt tokens the provider processed (not read from its cache). */
  input: number
  output: number
  /** Prompt tokens read from the provider's cache. */
  cacheRead: number
  /** Prompt tokens written to the provider's cache. */
  cacheWrite: number
}

export interface ModelRequestReply {
  endedAt: number
  /** From sending to the first streamed token; null when nothing streamed. */
  firstTokenMs: number | null
  usage: ModelRequestUsage | null
  stopReason: string | null
  error: string | null
  /** The HTTP status of the provider's answer, when its client reports one. */
  status: number | null
}

export interface ModelRequestSummary {
  /** From 1, in the order sent within the conversation. */
  n: number
  /** When it was handed to the provider (ms since the epoch). */
  sentAt: number
  provider: string
  model: string
  /** Pi's name for the provider's API (`anthropic-messages`, `openai-completions`…). */
  api: string
  /** Characters of each part, as JSON. */
  chars: Record<RequestPart, number>
  /** Tools declared and messages carried. */
  tools: number
  messages: number
  start: RequestStart
  /** Null while the answer is coming, or when the turn ended without one (a stop, a crash). */
  reply: ModelRequestReply | null
}

export interface ModelRequestListResponse {
  /** Whether new requests are being recorded now. */
  recording: boolean
  /** Oldest first. */
  requests: ModelRequestSummary[]
}

/** One tool, system block, message or setting of a request, as the detail view lists it. */
export interface ModelRequestItem {
  part: RequestPart
  /** What people call it: a tool's name, "System prompt", "12 · user", "max_tokens". */
  label: string
  /** JSON Pointer (RFC 6901) of its value in `payload`. */
  pointer: string
  /** Characters of its JSON. */
  chars: number
  /** Against the previous request: the same, new at the end, or different. */
  status: 'same' | 'added' | 'changed'
}

export interface ModelRequestResponse {
  request: ModelRequestSummary
  /**
   * The body Bazilion handed the provider's client, with credentials Bazilion knows replaced by
   * `[REDACTED]`. Image data is replaced by a note of its type and size unless the request asked
   * for it whole (`?images=true`).
   */
  payload: unknown
  items: ModelRequestItem[]
  /**
   * Where the start first differs from the request it was compared with (`previous`, the latest
   * earlier one that could be read): the path as it is in the bodies sent, and the value there,
   * before and now.
   */
  change: {
    previous: number
    part: RequestPart
    path: string[]
    before: unknown
    after: unknown
  } | null
}

export interface ModelRequestDeleteResponse {
  deleted: number
}
