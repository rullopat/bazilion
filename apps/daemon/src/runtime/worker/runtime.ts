// What the daemon hands a worker on stdin, and the exact-value redaction used on everything a
// worker sends back.

import type {
  Attachment,
  BashApprovalMode,
  ChatFrame,
  ConversationTarget,
  JoinedFrame,
  MemorySearchMethod,
  ResolvedAgent,
} from '@bazilion/api-types'
import type { QuietMail } from '../pi/message-notes.ts'
import type { DockerTurn } from '../shell/tooling.ts'
import type { AgentContact, InjectedMcpTool, Shown, WorkerHostName } from './ipc-protocol.ts'

const REDACTED_VALUE = '[REDACTED]'

/** Workspace AGENTS.md files read by the daemon; paths are relative to the Team root. */
export type RepositoryInstructions = ReadonlyArray<{
  readonly path: string
  readonly content: string
}>

/** Every Agent turn, whatever its origin; BAZILION_BASH_SANDBOX alone decides host or Docker bash. */
export interface AgentTurnWorkerSpec {
  kind: 'agent_turn'
  /** Pre-resolved agent record — the worker never queries the DB itself. */
  agent: ResolvedAgent
  conversation: ConversationTarget
  message: string
  images?: Attachment[]
  /**
   * The ChatGPT access token, when the turn's model or its fallback is ChatGPT's; other providers
   * read their key from the environment.
   */
  apiKey?: string
  /** The model that takes the turn over when its provider refuses a reply for good (BAZ-128). */
  fallback?: TurnFallback
  /** The turn's Docker settings; present exactly when BAZILION_BASH_SANDBOX is docker. */
  docker?: DockerTurn
  repositoryInstructions: RepositoryInstructions
  /** How the Team's memory is searched now, which memory_search describes. */
  memorySearch: MemorySearchMethod
  mcpTools?: InjectedMcpTool[]
  turnId: string
  bashApprovalMode: BashApprovalMode
  /** Whom the Agent can message, for its system prompt. */
  contacts: AgentContact[]
  /** The operator started the turn (a chat, a follow-up, Telegram), not a schedule or a teammate. */
  withOperator: boolean
  /** The turn's replies go to the Agent's Telegram topic too: it has one and the bot runs. */
  telegram?: boolean
  /** Messages from other Agents sent without waking it, given in full with the turn's message. */
  quietMail?: QuietMail[]
  /** The Agent's own secrets, by name: their values are in the worker's environment. */
  secrets?: AgentSecretUse[]
  /** The browser this conversation works in (BAZ-102), as the daemon's browser host has it. */
  browser?: 'own' | 'yours'
  /** Developer tools record each request to the model (`BAZILION_RECORD_REQUESTS`, BAZ-120). */
  recordRequests?: boolean
}

/** A turn's fallback model, ready to use: its provider is on and holds its credentials. */
export interface TurnFallback {
  /** `provider:model`. */
  model: string
  /** The window set by hand for it (Setup → Accounts and apps), when neither catalog nor server says. */
  contextWindowSetting: number | null
}

/** One of the Agent's secrets, as a turn uses it. */
export interface AgentSecretUse {
  name: string
  /** The hosts web_fetch may send it to in a header; empty means commands only. */
  hosts: string[]
}

/** The spec plus the daemon hosts serving this worker, so it offers only tools that work. */
export type WorkerInput = AgentTurnWorkerSpec & { hosts: WorkerHostName[] }

/**
 * The turn so far, which a reader that joins it asked for (`WorkerAsks.snapshot`): a `joined`
 * frame without the turn it is of, which the daemon knows, and with what the reader shows once
 * it has taken it (`shown`), so that the turn's last frame is cut for it too.
 */
export type SnapshotFrame = Omit<JoinedFrame, 'kind' | 'turn'> & {
  kind: 'snapshot'
  /** The asking's id. */
  id: string
  shown: Shown | null
}

/** A worker's stdout line. */
export type WorkerFrame = ChatFrame | SnapshotFrame

/** The daemon wrote the input itself; the worker checks only that it is one it knows. */
export function parseWorkerInput(value: unknown): WorkerInput {
  const kind = (value as { kind?: unknown } | null)?.kind
  if (kind !== 'agent_turn') throw new Error('worker: unknown or missing input kind')
  return value as WorkerInput
}

/**
 * The forms of a secret that output shows: as stored, without its ends' whitespace, each long line
 * of a multi-line one (a key file), and escaped as JSON prints it.
 */
export function secretForms(value: string): string[] {
  const forms = new Set([value, value.trim()])
  const lines = value.split(/\r?\n/).map((line) => line.trim())
  if (lines.length > 1) for (const line of lines) if (line.length >= 8) forms.add(line)
  forms.add(JSON.stringify(value).slice(1, -1))
  return [...forms].filter(Boolean)
}

/** Every string in a value (a tool result's details), with the values taken out. */
export function redactDeep<T>(value: T, values: readonly string[], depth = 0): T {
  if (typeof value === 'string') return redactExactValues(value, values) as T
  if (depth > 16 || !value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((entry) => redactDeep(entry, values, depth + 1)) as T
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, redactDeep(entry, values, depth + 1)]),
  ) as T
}

export function redactExactValues(text: string, values: readonly string[]): string {
  let redacted = text
  for (const value of [...new Set(values)].filter(Boolean).sort((a, b) => b.length - a.length)) {
    redacted = redacted.replaceAll(value, REDACTED_VALUE)
  }
  return redacted
}

/**
 * A `_`-separated part of a variable name that ends in a credential word (`OPENAI_API_KEY`,
 * `OPENAI_APIKEY`, `PGPASSWORD`, `MCP_TOKEN_<id>`, `GOOGLE_VERTEX_CREDENTIALS_JSON`), so
 * `GIT_AUTHOR_NAME`, `SSH_AUTH_SOCK` or `GNOME_KEYRING_CONTROL` are not mistaken for one.
 */
const CREDENTIAL_NAME = /(^|_)[A-Z0-9]*(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|OAUTH)(_|$)/i

/** A field of a JSON credential (`private_key`, `refresh`, `accessToken`), not `token_uri`. */
function isCredentialField(field: string): boolean {
  const words = field.replace(/([a-z\d])([A-Z])/g, '$1_$2')
  return /(^|_)(key|token|secret|password|refresh|access)$/i.test(words)
}

/**
 * Credential values from a merged env, for exact-value redaction: every value of a
 * credential-named variable plus the credential fields inside structured (JSON) credentials,
 * never their keys. Values shorter than 8 characters are skipped: they are too common in ordinary
 * output (`1`, `true`, a colour) to redact without destroying it, and are not real credentials.
 */
export function envSecretValues(env: NodeJS.ProcessEnv): string[] {
  const values = new Set<string>()
  function collect(value: unknown, depth = 0) {
    if (depth > 8 || !value || typeof value !== 'object') return
    for (const [field, entry] of Object.entries(value)) {
      if (typeof entry !== 'string') collect(entry, depth + 1)
      else if (entry.length >= 8 && isCredentialField(field)) values.add(entry)
    }
  }
  for (const [key, value] of Object.entries(env)) {
    if (!value || !CREDENTIAL_NAME.test(key)) continue
    if (value.length >= 8) values.add(value)
    try {
      collect(JSON.parse(value))
    } catch {
      /* Ordinary string credential. */
    }
  }
  return [...values]
}

/** Exact-value redactor that safely handles matches split across stream chunks. */
export class ExactValueStreamRedactor {
  readonly #values: string[] = []
  #pending = ''

  constructor(values: readonly string[]) {
    for (const value of values) this.add(value)
  }

  add(value: string): void {
    if (value && !this.#values.includes(value)) this.#values.push(value)
  }

  /** Text with the values taken out; an end that may be a value cut in two waits for the rest. */
  push(chunk: string): string {
    const data = this.#pending + chunk
    const cutoff = data.length - this.#unfinished(data)
    let output = ''
    let cursor = 0
    while (cursor < cutoff) {
      const match = this.#nextMatch(data, cursor)
      if (!match || match.index >= cutoff) {
        output += data.slice(cursor, cutoff)
        cursor = cutoff
        break
      }
      output += data.slice(cursor, match.index) + REDACTED_VALUE
      cursor = match.index + match.value.length
    }
    this.#pending = data.slice(cursor)
    return output
  }

  flush(): string {
    const output = redactExactValues(this.#pending, this.#values)
    this.#pending = ''
    return output
  }

  /** The length of the longest end of `data` that a value starts with. */
  #unfinished(data: string): number {
    let longest = 0
    for (const value of this.#values) {
      for (
        let index = Math.max(0, data.length - value.length + 1);
        index < data.length - longest;
        index++
      ) {
        if (data.charCodeAt(index) === value.charCodeAt(0) && value.startsWith(data.slice(index))) {
          longest = data.length - index
          break
        }
      }
    }
    return longest
  }

  #nextMatch(data: string, cursor: number): { index: number; value: string } | null {
    let next: { index: number; value: string } | null = null
    for (const value of this.#values) {
      const index = data.indexOf(value, cursor)
      if (index < 0) continue
      if (
        !next ||
        index < next.index ||
        (index === next.index && value.length > next.value.length)
      ) {
        next = { index, value }
      }
    }
    return next
  }
}

export function redactJsonValue<T>(value: T, secrets: readonly string[]): T {
  if (secrets.length === 0) return value
  if (typeof value === 'string') return redactExactValues(value, secrets) as T
  if (Array.isArray(value)) return value.map((item) => redactJsonValue(item, secrets)) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactJsonValue(item, secrets)]),
    ) as T
  }
  return value
}
