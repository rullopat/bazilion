// What the log says while Telegram gives no updates. The bot asks again every few seconds, so a
// line per try would fill the log for as long as the network or Telegram is away: it says why
// once, again only when the reason changes, and when updates come again, with how long it took.

import { GrammyError, HttpError } from 'grammy'
import { redactToken } from './config.ts'

/**
 * Why a call to Telegram failed, in its own words and never with the bot token. grammY leaves the
 * cause of a failed request out of its message, since the request's URL holds the token: the
 * cause is its `error`, which node-fetch writes as that URL followed by `reason:` and the reason.
 */
export function failureCause(e: unknown, botToken: string): string {
  if (e instanceof GrammyError) return `Telegram answered ${e.error_code}: ${e.description}`
  const cause = e instanceof HttpError ? e.error : e
  let text: string
  if (cause instanceof Error) {
    text = /reason: ([\s\S]*)$/.exec(cause.message)?.[1] ?? cause.message
  } else if (typeof cause === 'object' && cause && 'status' in cause && 'statusText' in cause) {
    text = `Telegram answered ${String(cause.status)}: ${String(cause.statusText)}`
  } else {
    text = String(cause)
  }
  return redactToken(text.trim() || (e instanceof Error ? e.message : String(e)), botToken)
}

/** A length of time as people say it: 40 s, 6 min 10 s, 2 h 5 min. */
export function spokenDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(seconds / 3600)
  const min = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (h > 0) return min > 0 ? `${h} h ${min} min` : `${h} h`
  if (min > 0) return s > 0 ? `${min} min ${s} s` : `${min} min`
  return `${s} s`
}

export interface PollOutage {
  /** A try failed for this reason: the line to log, or none when this reason was said already. */
  failed(cause: string, now: number): string | undefined
  /** A try was answered: the line to log when it ends a time without updates, or none. */
  answered(now: number): string | undefined
}

export function pollOutage(): PollOutage {
  let since: number | undefined
  const said = new Set<string>()
  return {
    failed(cause, now) {
      if (said.has(cause)) return undefined
      said.add(cause)
      if (since === undefined) {
        since = now
        return `telegram: no updates from Telegram (${cause}); trying again, and saying here when they come`
      }
      return `telegram: still no updates from Telegram (${cause})`
    },
    answered(now) {
      if (since === undefined) return undefined
      const line = `telegram: updates come again, after ${spokenDuration(now - since)} without them`
      since = undefined
      said.clear()
      return line
    },
  }
}
