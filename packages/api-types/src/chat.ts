import type { BashApprovalMode, CommandApproval, ProviderMessage } from './events.ts'

/**
 * A file the user attaches to a chat message. The daemon sends `image/*` to the model as vision
 * input and stores anything else on disk, telling the agent its path.
 */
export interface Attachment {
  /** Original filename when known (used for stored non-image files). */
  name?: string
  /** e.g. "image/png", "application/pdf", "text/csv". */
  mimeType: string
  /** base64-encoded bytes (no data: prefix). */
  data: string
}

export interface ChatRequest {
  message: string
  /** Files attached to this message (images → vision; others → stored + referenced). */
  attachments?: Attachment[]
  /** Whether a human can answer shell approvals; omitted means dangerous commands are denied. */
  bashApprovalMode?: BashApprovalMode
  /** Live clarification support, independent of shell approvals. Omit for piped clients. */
  questionMode?: 'web' | 'tty'
  /**
   * The messages the client shows: how many the conversation holds up to its last one, and when
   * that one was written. The turn's last frame then carries only what follows them (its `from`),
   * not the whole conversation again. A client that cannot say when (`at` null: the message was
   * saved without a time) is given the conversation as it opens, in parts, not whole.
   */
  known?: { count: number; at: number | null }
}

export interface CommandApprovalDecisionRequest {
  decision: 'allow' | 'deny'
  /**
   * With `allow`, from now on: this Agent's commands that start with `prefix` run without asking,
   * or (`tool`) the approval's MCP tool asks no more, for every Agent.
   */
  remember?: { prefix: string } | { tool: true }
}

export interface CommandApprovalDecisionResponse {
  approval: CommandApproval
}

export interface ListCommandApprovalsResponse {
  approvals: CommandApproval[]
}

export interface TruncateChatRequest {
  /** Number of leading messages to preserve; everything after is dropped. */
  keepCount: number
  /** The conversation the count refers to; refused when the Agent has switched to another. */
  conversationId?: string
}

export interface TruncateChatResponse {
  before: number
  after: number
}

/**
 * Has anything new happened on this agent's session? The web chat polls it to notice turns run
 * elsewhere (inbox wakes, triggers, other tabs): the session file only grows, so a new name or a
 * bigger size means new entries.
 */
export interface SessionHeadResponse {
  /** The selected conversation's transcript exists in metadata but cannot be read. */
  unavailable?: boolean
  /** The selected conversation; null before the Agent's first turn. */
  conversationId: string | null
  /** Basename of the selected `.jsonl` session file, or `null` if none. */
  file: string | null
  /** Byte size of that file (monotonically increasing while in use). */
  size: number
}

/**
 * Where a compaction summarized a conversation: the messages before `index` became `summary`. The
 * model reads that summary in their place; people still read them.
 */
export interface CompactionMark {
  /** Position in the conversation's messages; the ones before it were summarized. */
  index: number
  summary: string
  /** How large the conversation was, in tokens, when it was summarized. */
  tokensBefore: number
  /** When, in milliseconds since the epoch. */
  at: number
}

/** How full the model's window is when the next turn starts. */
export interface ContextUse {
  /** Null until the model replies after the latest compaction (it reports what it read). */
  tokens: number | null
  /** The model's window; null when Pi's catalog does not know the model. */
  window: number | null
}

/**
 * A part of a conversation that a compaction summarized: the messages between two compactions,
 * or before the first. A reader is sent it when they ask (`ConversationMessagesResponse`).
 */
export interface EarlierPart {
  /** Its messages: those from position `from` up to `to`, which is not one of them. */
  from: number
  to: number
  /** When its first and its last message were written, when they say. */
  firstAt?: number
  lastAt?: number
}

/** `GET /api/agents/:id/sessions/messages`: the selected conversation for the chat's first paint. */
export interface SessionMessagesResponse {
  /**
   * Every message of the conversation, those a compaction summarized included. With `from`, those
   * after the ones the request said it had. With `earlier`, the ones from the latest compaction
   * on: what the Agent still reads as it was written.
   */
  messages: ProviderMessage[]
  /**
   * Where `messages` start: the request named the messages it had (`after`, and `at`, when the
   * last of them was written) and they are still the conversation's. A long conversation that
   * another source adds to is not sent whole at each of its steps.
   */
  from?: number
  /**
   * Asked with `part=latest`, and the conversation was compacted: the parts before `messages`,
   * oldest first, which were not sent. `messages` start where the last of them ends.
   */
  earlier?: EarlierPart[]
  compactions: CompactionMark[]
  context: ContextUse
  head: SessionHeadResponse
}

/**
 * `GET /api/agents/:agentId/conversations/:id/messages?from=&to=`: the messages of a conversation
 * from position `from` up to `to`, an earlier part of it (`EarlierPart`).
 */
export interface ConversationMessagesResponse {
  messages: ProviderMessage[]
}

export interface ContextFileEntry {
  /** One of the Agent's own files (SOUL.md) or a project's AGENTS.md, by its path in the Team. */
  name: string
  /** Full character count of the file's contribution to the system prompt. */
  chars: number
  /** Rough token estimate (chars / 4). */
  tokens: number
}

export interface ContextToolEntry {
  name: string
  /** Char size of its parameters' JSON schema. */
  schemaChars: number
  /** Description char size. */
  descriptionChars: number
  /** Count of top-level properties on the input schema, when shaped like JSONSchema. */
  paramCount: number | null
}

export interface ContextSkillEntry {
  name: string
  /**
   * Char count of what the system prompt carries of the skill: its name, description, runtime
   * directory line and SKILL.md body, without the frontmatter. Only its name when it could not be
   * loaded.
   */
  blockChars: number
}

export interface ContextTeamEntry {
  id: string
  name: string
  path: string
  userMdChars: number
}

export interface ContextHistoryBreakdown {
  /** Count of `message` entries. */
  messageEntries: number
  /** Count of `compaction` entries (summarization boundaries). */
  compactionEntries: number
  /** Approximate characters the branch sends the model (`tokensEstimate` × 4). */
  chars: number
  /** Byte size of the conversation's session file on disk. */
  bytes: number
  /** Pi's token estimate (chars / 4) for history alone. */
  tokensEstimate: number
}

/** `GET /api/agents/:id/chat/context`: what a turn of the agent would be given. */
export interface ChatContextResponse {
  agentId: string
  /** provider:model string the agent currently resolves to. */
  model: string
  systemPrompt: {
    chars: number
    tokens: number
    /** The files in it: the Agent's own, then the project's AGENTS.md. */
    files: ContextFileEntry[]
    /** Char count of the skill-list text rendered into the system prompt. */
    skillsListChars: number
    /** Char count of the team block rendered into the system prompt. */
    teamListChars: number
    /** Char count of the USER.md block (0 when the team's userMd is empty). */
    userMdChars: number
    /** Fixed memory-hint block the runtime always appends. */
    memoryHintChars: number
  }
  tools: {
    count: number
    /** Char count of the tools' names and descriptions. */
    listChars: number
    /** Char count of their parameters' JSON schemas. */
    schemaChars: number
    entries: ContextToolEntry[]
  }
  skills: {
    count: number
    entries: ContextSkillEntry[]
  }
  team: ContextTeamEntry
  history: ContextHistoryBreakdown
  /** Sum of system prompt + tools (names, descriptions, schemas) + history, in chars + tokens. */
  totals: { chars: number; tokens: number }
  /** How full the model's window is, as the model last reported it. */
  window: ContextUse
}

export interface ChatCompactRequest {
  /**
   * Ignored: Pi decides how much recent history stays verbatim. Kept only until
   * `bazilion agent compact --keep-tail` stops sending it.
   */
  keepTail?: number
  /** Optional freeform guidance prepended to the summarizer system prompt. */
  customInstructions?: string
}

export interface ChatCompactResponse {
  /** Entry count before compaction. */
  before: number
  /** Entry count after compaction (1 compaction + `keptTail` messages). */
  after: number
  /** Message entries summarized into the compaction (the head that was dropped). */
  summarized: number
  /** Message entries preserved verbatim after the compaction boundary. */
  keptTail: number
  /** Rough token estimate of the log before compaction. */
  tokensBefore: number
  /** Rough token estimate of the log after compaction. */
  tokensAfter: number
  /** The summary text produced by the model. */
  summary: string
}
