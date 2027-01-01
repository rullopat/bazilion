// What a working Agent is at (BAZ-164): the shapes a turn's frames and the activity feed say it
// in, and the words for them, the same in the web UI and the CLI. Most of a turn is its model's:
// asked and not answering yet (its server may load it first, then reads what it was sent),
// thinking, writing a reply or a call. The rest is the calls that run.

import type { ReplyModel } from './events.ts'
import { formatTokens } from './usage.ts'

/** What a turn's model is at, from the moment it is asked until its reply has ended. */
export type ModelStep =
  /** Asked, and nothing of the reply has come yet. */
  | { at: 'asked'; model: ReplyModel }
  /**
   * Its server loads a model first (llama-swap says so): `stage` is the server's own word for
   * where the load is, `share` how much of it is done (0 to 1), where the server says either.
   */
  | { at: 'loading'; model: string; stage?: string; share?: number }
  /**
   * Its server reads what it was sent, and says how far it is (llama.cpp's `prompt_progress`):
   * of `total` tokens it had `cached` at hand, and has `read` so far, the cached ones included,
   * in `ms` milliseconds.
   */
  | { at: 'reading'; total: number; cached: number; read: number; ms: number }
  | { at: 'thinking' }
  /** The words of its reply. */
  | { at: 'writing' }
  /** A call of a tool, whose `target` is there once the model has written it whole. */
  | { at: 'calling'; tool: string; target?: string }
  /** The reply failed in a way that may pass: it is asked again, for the `attempt`th time. */
  | { at: 'again'; attempt: number; of: number }

/** A call of a tool, by its name and what it works on. */
export interface ToolStep {
  /** Tool name, e.g. `write`, `bash`, `browser_navigate`. */
  tool: string
  /**
   * What the call works on (a path, a command, a URL, a recipient Agent id, what a script says
   * it is for); null when unknown.
   */
  target: string | null
}

/**
 * The model a running call asks, when the call has one of its own: a picture's, a voice's, a
 * transcription's. Not the turn's chat model.
 */
export interface CallModel {
  /** The model's name: the one asked, or the one its server loads for that name. */
  model: string
  /** Its server loads it first: where the load is, when the server says. */
  loading?: { stage?: string; share?: number }
}

/** What a running turn is at, as the activity feed says it. */
export type ActivityNow =
  /**
   * Its model. `waited`: the whole seconds since it was asked, while nothing of the reply has
   * come.
   */
  | (ModelStep & { waited?: number })
  /**
   * A call runs; `inside` is the call a script is making now, `asks` the model the call asks
   * when it has one of its own.
   */
  | ({ at: 'tool'; inside?: ToolStep; asks?: CallModel } & ToolStep)
  /** The turn's conversation neared its model's window and is summarized first. */
  | { at: 'summary' }

/** "820 ms", "3.1 s", "14 s", "2 min 5 s": a length of time, the one way it is written. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`
  if (ms < 10_000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, '')} s`
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  const rest = seconds % 60
  return rest ? `${Math.floor(seconds / 60)} min ${rest} s` : `${seconds / 60} min`
}

/** How much of what a server reads anew is read, from 0 to 100; null when it reads nothing new. */
export function readingPercent(step: Extract<ModelStep, { at: 'reading' }>): number | null {
  const fresh = step.total - step.cached
  if (!(fresh > 0)) return null
  const done = Math.min(Math.max(step.read - step.cached, 0), fresh)
  return Math.floor((done / fresh) * 100)
}

/**
 * How long the rest of the reading takes at the pace so far, in milliseconds; null before the
 * server has read anything anew, and once it has read it all.
 */
export function readingLeftMs(step: Extract<ModelStep, { at: 'reading' }>): number | null {
  const done = step.read - step.cached
  const left = step.total - step.read
  if (!(done > 0) || !(left > 0) || !(step.ms > 0)) return null
  return (left * step.ms) / done
}

const waitedFor = (seconds: number | undefined) =>
  seconds !== undefined && seconds >= 1 ? `, ${formatDuration(Math.floor(seconds) * 1000)}` : ''

/** The model a step names, as it is said: its id, else its provider, else "the model". */
const named = (model: ReplyModel) => model.model || model.provider || 'the model'

/**
 * What a turn's model is at in a few words, as they follow "Working:" (lower case, no full
 * stop). `calling` says a call in words: the web's captions, the CLI's tool names.
 */
export function modelStepLine(
  step: ModelStep & { waited?: number },
  calling: (tool: string, target: string | null) => string,
): string {
  switch (step.at) {
    case 'asked':
      return `waiting for ${named(step.model)}${waitedFor(step.waited)}`
    case 'loading': {
      // A server's stage is its own word for where the load is: a share beside it says less
      // (Gufo's marks the stage, not the time left).
      const stage = step.stage?.trim()
      const how = stage
        ? `: ${stage.charAt(0).toLowerCase()}${stage.slice(1)}`
        : step.share !== undefined
          ? `, ${Math.floor(Math.min(Math.max(step.share, 0), 1) * 100)}%`
          : ''
      return `loading ${step.model}${how}${waitedFor(step.waited)}`
    }
    case 'reading': {
      const percent = readingPercent(step)
      if (percent === null) return 'reading'
      const left = readingLeftMs(step)
      const seconds = left === null ? 0 : Math.round(left / 1000)
      return `reading ${formatTokens(step.total - step.cached)} tokens, ${percent}%${
        seconds >= 1 ? `, about ${formatDuration(seconds * 1000)} left` : ''
      }`
    }
    case 'thinking':
      return 'thinking'
    case 'writing':
      return 'writing its reply'
    case 'calling':
      return calling(step.tool, step.target ?? null)
    case 'again':
      return `asking again after a failure (${step.attempt} of ${step.of})`
  }
}

const TARGET_CHARS = 160
/** The argument that says what a tool call works on, first match wins. */
const TARGET_KEYS = ['path', 'command', 'url', 'query', 'to', 'key', 'file'] as const

const oneLine = (value: string): string | null => {
  const line = value.trim().split('\n')[0]?.trim() ?? ''
  if (!line) return null
  return line.length > TARGET_CHARS ? `${line.slice(0, TARGET_CHARS - 1)}…` : line
}

/**
 * A string's value in JSON that may be cut short (a script's calls are kept by the start of
 * their arguments): what is there of it, with "…" when its end is not.
 */
function cutJsonString(text: string, key: string): string | null {
  const start = new RegExp(`"${key}"\\s*:\\s*"`).exec(text)
  if (!start) return null
  let value = ''
  for (let index = start.index + start[0].length; index < text.length; index++) {
    const character = text[index]
    if (character === '"') return value
    if (character !== '\\') {
      value += character
      continue
    }
    const escaped = text[++index]
    if (escaped === undefined) break
    if (escaped === 'n' || escaped === 'r' || escaped === 't') value += escaped === 't' ? ' ' : '\n'
    else if (escaped === 'u') {
      const code = Number.parseInt(text.slice(index + 1, index + 5), 16)
      if (text.length < index + 5 || Number.isNaN(code)) break
      value += String.fromCharCode(code)
      index += 4
    } else value += escaped
  }
  // Cut before its end: what marks the cut is not part of it.
  return `${value.replace(/\.{3}$/, '')}…`
}

/** What a tool call works on, from its arguments. */
export function targetOfArguments(args: unknown): string | null {
  if (!args || typeof args !== 'object') return null
  for (const key of TARGET_KEYS) {
    const value = (args as Record<string, unknown>)[key]
    if (typeof value === 'string' && value.trim()) return oneLine(value)
  }
  return null
}

/**
 * What a tool call works on, from its JSON arguments: whole, or the start of them that a
 * script's record of its calls keeps.
 */
export function stepTarget(rawArguments: string): string | null {
  let args: unknown
  try {
    args = JSON.parse(rawArguments)
  } catch {
    for (const key of TARGET_KEYS) {
      const value = cutJsonString(rawArguments, key)
      if (value?.trim()) return oneLine(value)
    }
    return null
  }
  return targetOfArguments(args)
}

/** The line a script may start with, which sets its limits and is no comment of its author's. */
const OPTIONS_LINE = /^[ \t]*\/\/ @options:/

/**
 * What a script says it is for: its first line when that is a comment, after the `// @options:`
 * line when it has one. An Agent is asked to start each script so, and the step is captioned
 * with it. `writing`: the script is still being written, so its last line may not be whole and
 * says nothing yet.
 */
export function scriptTitle(code: string, options: { writing?: boolean } = {}): string | null {
  const lines = code.split(/\r?\n/)
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.trim() !== '' && !(index === 0 && OPTIONS_LINE.test(line))) break
    index++
  }
  if (index >= lines.length || (options.writing && index === lines.length - 1)) return null
  const line = lines[index] ?? ''
  const said = /^\s*\/\/+(.*)$/.exec(line) ?? /^\s*\/\*+(.*?)\*+\/\s*$/.exec(line)
  return said ? oneLine(said[1] ?? '') : null
}
