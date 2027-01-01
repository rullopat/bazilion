// Wire shapes for chat streaming and provider message exchange. The worker
// emits `ChatFrame`s as NDJSON, the daemon forwards them verbatim, every UI
// renders the contained `SessionEvent`s. `ProviderMessage` is the shape both
// the worker (in `done` frames) and clients (when displaying history) speak.

import type { CompactionMark, ContextUse, EarlierPart } from './chat.ts'
import type { AgentFile, SentFile } from './files.ts'
import type { AgentQuestion } from './questions.ts'
import type { ResultReference } from './results.ts'
import type { ModelStep } from './working.ts'

export type Role = 'system' | 'user' | 'assistant' | 'tool'

/**
 * Why a reply failed, as its provider said it: the same for every provider. `provider` is the
 * provider's name as Setup shows it (ChatGPT, Anthropic, LM Studio), `model` the model's id.
 */
export interface ReplyFailure {
  /** The provider's own words, without the turn's credentials; empty when it gave none. */
  reason: string
  provider?: string
  model?: string
}

/**
 * A failed reply on one line, for every place that says it in words (the terminal, Telegram,
 * notifications, a schedule's runs): who did not reply, then why.
 */
export function replyFailureLine(failure: ReplyFailure): string {
  const who = failure.provider ?? 'The model'
  const which = failure.model ? ` (${failure.model})` : ''
  const why = failure.reason.trim()
  return why ? `${who}${which} did not reply: ${why}` : `${who}${which} did not reply.`
}

/** The model that answered in place of one that failed: its provider's name and its id. */
export interface ReplyModel {
  provider?: string
  model?: string
}

/**
 * A reply that failed and the fallback model that took over the turn (BAZ-128), on one line: who
 * did not reply and why, then who answers.
 */
export function fallbackLine(failure: ReplyFailure, to: ReplyModel): string {
  const said = replyFailureLine(failure)
  const who = to.provider ?? 'Another model'
  const which = to.model ? ` (${to.model})` : ''
  return `${said}${/[.!?]$/.test(said) ? '' : '.'} ${who}${which} answers instead.`
}

/** That a model was not given the pictures of a message, on one line. */
export function picturesUnreadLine(model: ReplyModel): string {
  const who = [model.provider, model.model ? `(${model.model})` : ''].filter(Boolean).join(' ')
  return `${who || 'The model'} reads text only, as far as Bazilion knows: it got this message without its pictures.`
}

export interface ToolCall {
  id: string
  name: string
  /** JSON-serialized arguments object */
  arguments: string
}

/** A call a codemode script made, as its step shows it (BAZ-100). */
export interface ScriptCall {
  name: string
  status: 'ok' | 'error' | 'cancelled' | 'running' | 'unfinished'
  /** What the call works on (a path, a URL, a query), from the start of its arguments (BAZ-164). */
  target?: string
}

export interface ProviderMessage {
  /** for role='tool': files the tool saved as results (deliver_file, image_generate). */
  results?: ResultReference[]
  role: Role
  content: string
  /** When the message was written, in milliseconds since the epoch (BAZ-101). */
  at?: number
  /** for role='tool' of a codemode script: the calls it made, in order. */
  calls?: ScriptCall[]
  toolCalls?: ToolCall[]
  /** for role='tool': links the result back to the originating call */
  toolCallId?: string
  /** for role='tool': name of the tool that produced this result. Pi requires it on ToolResultMessage. */
  toolName?: string
  /** for role='tool': images the tool emitted (browser screenshots, MCP image results). */
  images?: ToolResultImage[]
  /** for role='tool': the call failed or was refused, so nothing it asked for happened. */
  isError?: boolean
  /**
   * for role='assistant': the reply ended there, stopped by the operator or failed. A failed
   * attempt the Agent made again by itself, with a reply after it, is not marked.
   */
  stopped?: 'cancelled' | 'failed'
  /**
   * for a reply that failed: why, as its provider said it. With `takenOverBy` the turn went on
   * with the fallback model, and the reply is not `stopped`.
   */
  failure?: ReplyFailure
  /** for a reply that failed: the fallback model that took the turn over (BAZ-128). */
  takenOverBy?: ReplyModel
  /** for role='assistant': written by the fallback model, not the Agent's own (BAZ-128). */
  writtenBy?: ReplyModel
  /**
   * for role='assistant': the model that answered, where its server names another than the one
   * asked: the Agent's model is a name for several (llama-swap's selectors, BAZ-158).
   */
  answeredBy?: string
  /** for role='user': the model that was not given its pictures, since it reads text only. */
  picturesUnread?: ReplyModel
  /** for role='user': the files the owner sent with it (BAZ-129). */
  files?: SentFile[]
  /** for role='assistant': the Agent's files its text names, by the words that name them (BAZ-129). */
  named?: AgentFile[]
}

export interface ToolDef {
  name: string
  description: string
  /** JSON Schema for the tool's arguments object */
  parameters: object
}

/**
 * An image produced by a tool result (e.g. a browser screenshot) or attached to a message: its
 * bytes while a turn runs, or, in a conversation's history, where the daemon serves them.
 */
export interface ToolResultImage {
  /** base64-encoded image bytes (no data: prefix), as a turn's events carry them. */
  data?: string
  /** In a conversation's history: the address of the image's bytes on the daemon's API. */
  url?: string
  /** e.g. "image/png". */
  mimeType: string
}

/** Whether a turn has a human response path for dangerous shell commands. */
export type BashApprovalMode = 'interactive' | 'auto_deny'

export type CommandRiskCode =
  | 'sensitive-path-read'
  | 'broad-destructive-operation'
  | 'remote-pipe-execution'
  | 'outbound-exfiltration'
  | 'privilege-or-credential-access'
  /** An MCP tool that sends or changes something outside, set to ask first. */
  | 'outward-action'
  /** Working in the operator's own running Chrome, signed in as them (BAZ-102). */
  | 'your-browser'

export interface CommandRisk {
  code: CommandRiskCode
  message: string
  /** Inclusive/exclusive UTF-16 offsets into the original command. */
  span: { start: number; end: number }
}

/**
 * `expired` is in conversations from before 0.104.0, when an approval stopped waiting after five
 * minutes: one waits now until it is answered or its turn is stopped.
 */
export type CommandApprovalStatus =
  'pending' | 'allowed' | 'denied' | 'auto_denied' | 'expired' | 'cancelled'

/**
 * A command or a tool that waits for the owner, as long as it takes, and what they decided. It is
 * never a Team Policy approval.
 */
export interface CommandApproval {
  id: string
  turnId: string
  toolCallId: string
  agentId: string
  teamId: string
  command: string
  risks: CommandRisk[]
  /**
   * Set for an MCP tool that asks first (`server · tool`): `command` is then the tool and its
   * arguments, not a shell command.
   */
  tool?: string
  /** That MCP tool: its server and its name there, which Always sets to ask no more. */
  mcpTool?: { serverId: string; name: string }
  /**
   * A digest of the whole call of that tool. `command` shows a long call's start only, and what
   * is allowed is the call that was asked about, to its last character.
   */
  call?: string
  status: CommandApprovalStatus
  /** Allowed with Always: the MCP tool asks no more, for every Agent (Setup → Accounts and apps). */
  always?: boolean
  /** Allowed without asking, by this rule of the Agent's (the prefix it matched). */
  rule?: string
  /** What the review model said, when one answered first (BAZILION_BASH_APPROVAL=review). */
  review?: CommandReview
  /**
   * The prefix "Always for this Agent" offers: the program and its subcommand (`git push`). Only
   * for a single simple command, the only kind a rule can allow.
   */
  suggestedRule?: string
  /** When the Agent asked, epoch milliseconds. */
  createdAt: number
}

/** The review model's answer: allowed, refused, or passed on to the owner. */
export interface CommandReview {
  decision: 'allow' | 'deny' | 'ask'
  reason: string
  /** `provider:model` */
  model: string
}

/** A command an Agent may run without asking: one that starts with `prefix`, word for word. */
export interface CommandRule {
  id: string
  agentId: string
  prefix: string
  createdAt: number
}

export interface ListCommandRulesResponse {
  rules: CommandRule[]
}

export type SessionEvent =
  | { type: 'agent_question'; question: AgentQuestion }
  | {
      type: 'user_message'
      text: string
      /** The id of the message told to the working Agent (BAZ-159), which it now has. */
      told?: string
      /**
       * The message as the conversation shows it, for a reader that did not send it (BAZ-160):
       * without the notes meant for the Agent, with its files, and its pictures by where the
       * daemon serves them.
       */
      message?: ProviderMessage
    }
  /**
   * A message of the owner's for the work in progress (BAZ-159): the Agent reads it once the
   * step it is at is done, and a `user_message` with this id says so. One the turn ends before
   * is a follow-up. Its pictures have their type alone: they are nowhere to be read yet.
   */
  | { type: 'told'; id: string; message: ProviderMessage }
  | { type: 'assistant_delta'; delta: string }
  | {
      type: 'assistant_message'
      text: string
      /** The model that answered, where the server named another than the one asked (BAZ-158). */
      answeredBy?: string
    }
  | { type: 'tool_call'; id: string; name: string; arguments: string }
  | {
      type: 'tool_result'
      id: string
      name: string
      result: string
      /** Images emitted by the tool (browser screenshots, MCP image results). */
      images?: ToolResultImage[]
      /** A codemode script's calls, in order (BAZ-100). */
      calls?: ScriptCall[]
    }
  | { type: 'tool_error'; id: string; name: string; error: string; calls?: ScriptCall[] }
  | {
      /** A file the Agent saved for the user (deliver_file, image_generate); fetch it by result id. */
      type: 'file'
      result: ResultReference
      name: string
      mimeType: string
    }
  | { type: 'command_approval'; approval: CommandApproval }
  | {
      /**
       * Live output of a running tool (e.g. bash). Cumulative: each update for the same `id`
       * replaces the previous one. A bounded, redacted tail; the tool result follows.
       */
      type: 'tool_progress'
      /** Tool-call id. */
      id: string
      name: string
      output: string
      /** A codemode script's calls so far, in order: what `output` lists, each with its target. */
      calls?: ScriptCall[]
    }
  /**
   * The turn could not go on. `failure` is there when the model's provider refused a reply:
   * `error` is then that failure on one line (`replyFailureLine`).
   */
  | { type: 'error'; error: string; failure?: ReplyFailure }
  /**
   * The provider refused the reply for good and the fallback model takes the turn over
   * (BAZ-128): what follows in the turn is the fallback's.
   */
  | { type: 'fallback'; failure: ReplyFailure; to: ReplyModel }
  /** The message has pictures its model is not given, since it reads text only. */
  | { type: 'pictures_unread'; model: ReplyModel }
  /**
   * The conversation neared the model's window, or a reply was cut short by it: older messages
   * are being summarized (`running`), then were (`done`), or could not be (`failed`).
   */
  | { type: 'compaction'; state: 'running' | 'done' | 'failed'; error?: string }
  /**
   * What the turn's model is at (BAZ-164), said each time that changes: asked, reading, thinking,
   * writing. It says nothing of the conversation, which no reader keeps it in: a reader shows
   * the latest one while the reply is on its way.
   */
  | { type: 'model'; step: ModelStep }

/**
 * The wire envelope the worker emits on stdout (NDJSON, one per line) and
 * the chat HTTP endpoint forwards verbatim to clients.
 *
 * - `event`: one per SessionEvent emitted during the turn
 * - `done`:  sent exactly once at the end of a successful turn with the
 *            final message list
 * - `fatal`: sent at most once when the worker itself fails before/after
 *            the turn can run — distinct from an `error` SessionEvent which
 *            lives within a completed turn
 */
export type ChatFrame =
  | { kind: 'event'; event: SessionEvent }
  | {
      kind: 'done'
      /**
       * The whole conversation after the turn, as `GET …/sessions/messages` gives it; with `from`,
       * what follows the messages the request said it shows (`ChatRequest.known`); with `earlier`,
       * its latest part, when those messages are not the conversation's any more. (From the
       * worker to the daemon it is always whole, and `earlier` says where its parts are.)
       */
      messages: ProviderMessage[]
      from?: number
      earlier?: EarlierPart[]
      compactions?: CompactionMark[]
      context?: ContextUse
      /**
       * The turn had been told to stop when it said this: by the owner, or by Bazilion stopping.
       * Without it the turn ran to its end, whatever stops it a moment later.
       */
      stopped?: true
    }
  | { kind: 'fatal'; error: string }
