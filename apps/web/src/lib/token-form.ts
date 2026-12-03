// The Access page: what minting a token sends, and how a token is doing.

import type { CreateTokenRequest, WebToken } from '@bazilion/api-types'
import type { Tone } from './model-facts'
import { useHydrated } from './use-resource'

export interface TokenDraft {
  label: string
  /** Days until it expires, as typed; empty for a token that never does. */
  days: string
}

export interface TokenForm {
  problems: { days?: string }
  /** What is still needed, once something was typed; null when nothing is missing. */
  missing: string | null
  /** What Create sends; null while the label is missing or the days are wrong. */
  body: CreateTokenRequest | null
}

export function tokenForm(draft: TokenDraft): TokenForm {
  const label = draft.label.trim()
  const days = draft.days.trim()
  const problems: TokenForm['problems'] = {}
  if (days !== '' && (!/^\d+$/.test(days) || Number(days) < 1)) {
    problems.days = 'A whole number of days, 1 or more. Empty means it never expires.'
  }
  const missing =
    label === '' && days !== '' ? 'A token needs a label to tell it from the others.' : null
  if (label === '' || problems.days) return { problems, missing, body: null }
  return { problems, missing, body: { label, ...(days ? { expiresInDays: Number(days) } : {}) } }
}

/** Whether a token still signs in. */
export function tokenState(token: WebToken, now: number): { label: string; tone: Tone } {
  if (token.revokedAt) return { label: 'Revoked', tone: 'neutral' }
  if (token.expiresAt !== null && token.expiresAt <= now)
    return { label: 'Expired', tone: 'neutral' }
  return { label: 'Active', tone: 'success' }
}

/**
 * The Access page's moments, once the page runs in the browser, whose time zone the server does
 * not know; nothing before that, so that the page the server drew is the one the browser takes.
 */
export function useWhen(): (timestamp: number) => string {
  const hydrated = useHydrated()
  return (timestamp) => (hydrated ? when(timestamp) : '')
}

/** A moment to the minute, in this browser's time zone, as the conversation's times are. */
export function when(timestamp: number): string {
  const date = new Date(timestamp)
  const two = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`
}
