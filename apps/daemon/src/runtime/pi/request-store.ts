// How the requests a turn hands the model are kept (BAZ-120), beside the conversation:
// `agents/<agent>/requests/<conversation>/` holds `requests.jsonl`, one line per event (a request
// sent, then its answer, keyed by `n`), and `parts/<sha256>.json`. Each element of a top-level
// array of a body (each message, each tool, each system block) and each other top-level value is a
// part, kept once by the hash of its JSON: a conversation's messages and tools are kept once, not
// once per request, and a request's line lists its keys in order with their parts, so its body
// rebuilds exactly. The worker writes it (`request-recorder.ts`), the daemon reads it
// (`lib/model-requests/`). Worker code: erasable TypeScript only.

import { createHash } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

export const REQUESTS_FILE = 'requests.jsonl'
export const PARTS_DIR = 'parts'

/** The folder of one conversation's requests, in its Agent's folder. */
export function requestsDir(agentDir: string, conversationId: string): string {
  return join(agentDir, 'requests', conversationId)
}

/**
 * A body as kept: each top-level key in order with its part, or with its array's parts in order.
 * A body that is not an object is one part.
 */
export type StoredBody = Array<[key: string, part: string | string[]]> | string

export interface SentLine {
  event: 'sent'
  n: number
  /** When it was handed to the provider's client (ms since the epoch). */
  at: number
  provider: string
  model: string
  api: string
  body: StoredBody
}

export interface AnsweredLine {
  event: 'answered'
  n: number
  /** When the answer ended. */
  at: number
  firstTokenMs: number | null
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number } | null
  stopReason: string | null
  error: string | null
  status: number | null
}

export type RequestLine = SentLine | AnsweredLine

/**
 * A body as JSON carries it: binary data (Bedrock's image bytes) as base64, and nothing JSON leaves
 * out (a function, the abort signal Google's client takes with it). `text` sees every string, so
 * the credentials go in the same pass.
 */
export function plainJson(value: unknown, text: (value: string) => string): unknown {
  const json = JSON.stringify(
    value,
    function (this: Record<string, unknown>, key: string, entry: unknown) {
      // Before `toJSON`: a Buffer would otherwise arrive as `{ type: 'Buffer', data: [...] }`.
      const original = this[key]
      if (original instanceof Uint8Array) return Buffer.from(original).toString('base64')
      if (typeof AbortSignal !== 'undefined' && original instanceof AbortSignal) return undefined
      return typeof entry === 'string' ? text(entry) : entry
    },
  )
  return json === undefined ? null : JSON.parse(json)
}

function hashOf(json: string): string {
  return createHash('sha256').update(json).digest('hex')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Make a folder of the home: for its owner alone, as the rest of it. */
export function makePrivateDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 })
}

/**
 * Keep a body's parts that are not kept yet and say how it is made of them. `known` holds the
 * parts this process has seen kept, so each is looked for on disk once.
 */
export function storeBody(dir: string, body: unknown, known: Set<string>): StoredBody {
  const partsDir = join(dir, PARTS_DIR)
  makePrivateDir(partsDir)
  const keep = (value: unknown): string => {
    const json = JSON.stringify(value) ?? 'null'
    const hash = hashOf(json)
    if (known.has(hash)) return hash
    const file = join(partsDir, `${hash}.json`)
    if (!existsSync(file)) {
      // Whole or not at all: a cut-short write never stands under a part's name.
      const partial = `${file}.${process.pid}.partial`
      writeFileSync(partial, json, { mode: 0o600 })
      renameSync(partial, file)
    }
    known.add(hash)
    return hash
  }
  if (!isRecord(body)) return keep(body)
  return Object.entries(body).map(([key, value]): [string, string | string[]] => [
    key,
    Array.isArray(value) ? value.map(keep) : keep(value),
  ])
}

/** Add one event to the conversation's file. */
export function appendRequestLine(dir: string, line: RequestLine): void {
  makePrivateDir(dir)
  appendFileSync(join(dir, REQUESTS_FILE), `${JSON.stringify(line)}\n`, { mode: 0o600 })
}

function isRequestLine(value: unknown): value is RequestLine {
  return (
    isRecord(value) &&
    (value.event === 'sent' || value.event === 'answered') &&
    typeof value.n === 'number' &&
    typeof value.at === 'number'
  )
}

/** Every event of a conversation, in order; a line that does not read (cut short) is passed over. */
export function readRequestLines(dir: string): RequestLine[] {
  let text: string
  try {
    text = readFileSync(join(dir, REQUESTS_FILE), 'utf8')
  } catch {
    return []
  }
  const lines: RequestLine[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const value: unknown = JSON.parse(line)
      if (isRequestLine(value)) lines.push(value)
    } catch {
      // A line a stopped worker left half written.
    }
  }
  return lines
}

/**
 * The number of the last request kept in a conversation, 0 when there is none. It reads the file
 * from its end, so a long conversation's file is not read whole at each turn.
 */
export function lastRequestNumber(dir: string): number {
  let fd: number
  try {
    fd = openSync(join(dir, REQUESTS_FILE), 'r')
  } catch {
    return 0
  }
  try {
    let end = fstatSync(fd).size
    let tail = ''
    const block = Buffer.alloc(64 * 1024)
    while (end > 0) {
      const start = Math.max(0, end - block.length)
      const read = readSync(fd, block, 0, end - start, start)
      tail = block.toString('latin1', 0, read) + tail
      end = start
      // Complete lines, newest first; the first one (maybe cut) waits for what comes before it.
      const lines = tail.split('\n')
      for (let index = lines.length - 1; index >= (end > 0 ? 1 : 0); index--) {
        const n = numberOf(lines[index] ?? '')
        if (n !== null) return n
      }
      tail = end > 0 ? (lines[0] ?? '') : ''
    }
    return 0
  } finally {
    closeSync(fd)
  }
}

function numberOf(line: string): number | null {
  if (!line.trim()) return null
  try {
    const value: unknown = JSON.parse(Buffer.from(line, 'latin1').toString('utf8'))
    return isRequestLine(value) ? value.n : null
  } catch {
    return null
  }
}

/**
 * A kept body as it was handed to the provider's client (after `plainJson`). `parts` holds the
 * parts already read, by hash, shared between the bodies of one conversation: callers never change
 * what they get. Throws when a part is missing.
 */
export function rebuildBody(dir: string, body: StoredBody, parts: Map<string, unknown>): unknown {
  const part = (hash: string): unknown => {
    if (parts.has(hash)) return parts.get(hash)
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`not a part: ${hash}`)
    const value: unknown = JSON.parse(readFileSync(join(dir, PARTS_DIR, `${hash}.json`), 'utf8'))
    parts.set(hash, value)
    return value
  }
  if (typeof body === 'string') return part(body)
  return Object.fromEntries(
    body.map(([key, hashes]) => [key, Array.isArray(hashes) ? hashes.map(part) : part(hashes)]),
  )
}
