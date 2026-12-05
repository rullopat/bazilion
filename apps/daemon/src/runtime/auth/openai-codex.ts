// OpenAI ChatGPT / Codex OAuth — token storage + refresh on top of pi-ai.
//
// Pi-ai ships a complete OAuth flow for the ChatGPT backend through its
// `openai-codex` provider, so this module is
// thin: it adapts the credential I/O to Bazilion's encrypted secrets store
// and exposes a single `loadAccessToken(db, authToken, signal)` call that refreshes
// when the token is about to expire.
//
// Storage: Pi's complete OAuth credential blob lives under the
// secrets key `OPENAI_CODEX_OAUTH` in the `secrets` table. The blob is
// never copied into the env (unlike plain-API-key providers) — refresh is
// stateful, so every call reads and writes through the live secrets store.
//
// A refresh is shared by every caller that needs the new token, and ends when the last of them
// stops waiting (its turn stopped, its search or picture past its own deadline, its HTTP client
// gone), or when the token endpoint has not answered in the time OpenAI's own client gives it.

import type { OpenAICodexStatus } from '@bazilion/api-types'
import type { AuthInteraction, OAuthCredential, OAuthCredentials } from '@earendil-works/pi-ai'
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import { type BazilionDb, openSecrets } from '../../core/index.ts'

export const OPENAI_CODEX_SECRET_KEY = 'OPENAI_CODEX_OAUTH'

/** Refresh when the access token has less than this much life left. */
const REFRESH_MARGIN_MS = 60_000

/**
 * How long a refresh may go unanswered. The token endpoint answers a refresh with one small JSON
 * body, so the request shows no progress short of the answer itself: a refresh is stalled when it
 * has not answered. OpenAI's own client for this endpoint, the Codex CLI, gives a refresh request
 * 45 seconds (`request_chatgpt_token_refresh` in codex-rs/login/src/auth/manager.rs:
 * `timeout: Some(Duration::from_secs(45))`); Bazilion gives it the same.
 */
const REFRESH_ANSWER_MS = 45_000

interface RefreshFlight {
  promise: Promise<string>
  /** Ends the token request when nobody waits for it any more. */
  controller: AbortController
  /** Callers waiting for it now. */
  waiting: number
}

/**
 * One refresh flight per daemon database. Multiple Agents can reach the expiry margin at the
 * same time; without single-flight they would all submit the same (potentially rotating)
 * refresh token and race the credentials write. Not per bootstrap token: after the token is
 * replaced, callers hold either one, and would start a flight each. The WeakMap lets closed DB
 * handles be collected.
 */
const refreshFlights = new WeakMap<BazilionDb, RefreshFlight>()

function openAICodexOAuth() {
  const oauth = openaiCodexProvider().auth.oauth
  if (!oauth) throw new Error('Pi openai-codex provider does not expose OAuth')
  return oauth
}

export async function loginOpenAICodex(interaction: AuthInteraction): Promise<OAuthCredential> {
  return openAICodexOAuth().login({
    ...interaction,
    signal: interaction.signal ?? new AbortController().signal,
  })
}

/** One refresh request, ended by `signal`. */
export async function refreshOpenAICodexToken(
  credential: OAuthCredential,
  signal: AbortSignal,
): Promise<OAuthCredential> {
  return openAICodexOAuth().refresh(credential, signal)
}

export type StoredCredentials = OAuthCredential

function readCredentials(db: BazilionDb, authToken: string): StoredCredentials | null {
  const raw = openSecrets(db, authToken).get(OPENAI_CODEX_SECRET_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredCredentials>
    if (
      typeof parsed.refresh === 'string' &&
      parsed.refresh.length > 0 &&
      typeof parsed.access === 'string' &&
      parsed.access.length > 0 &&
      typeof parsed.expires === 'number'
    ) {
      return { ...parsed, type: 'oauth' } as StoredCredentials
    }
    return null
  } catch {
    return null
  }
}

function writeCredentials(db: BazilionDb, authToken: string, creds: StoredCredentials): void {
  openSecrets(db, authToken).set(OPENAI_CODEX_SECRET_KEY, JSON.stringify(creds))
}

export function clearCredentials(db: BazilionDb, authToken: string): void {
  openSecrets(db, authToken).remove(OPENAI_CODEX_SECRET_KEY)
}

export function hasCredentials(db: BazilionDb, authToken: string): boolean {
  return readCredentials(db, authToken) !== null
}

function decodeAccountId(accessToken: string): string | null {
  const parts = accessToken.split('.')
  if (parts.length !== 3) return null
  try {
    const payload = JSON.parse(Buffer.from(parts[1] as string, 'base64').toString('utf8')) as {
      'https://api.openai.com/auth'?: { chatgpt_account_id?: string }
    }
    return payload['https://api.openai.com/auth']?.chatgpt_account_id ?? null
  } catch {
    return null
  }
}

export function getStatus(db: BazilionDb, authToken: string): OpenAICodexStatus {
  const creds = readCredentials(db, authToken)
  if (!creds) return { connected: false, expiresAt: null, accountId: null }
  return {
    connected: true,
    expiresAt: creds.expires,
    accountId: decodeAccountId(creds.access),
  }
}

/**
 * Returns a valid access token, refreshing via pi-ai if the stored one is
 * within `REFRESH_MARGIN_MS` of expiry. Throws when no credentials are stored
 * so callers can surface an actionable "run `bazilion provider chatgpt login`"
 * error rather than a 401 from the upstream API. A caller stops waiting for a
 * refresh when `signal` aborts (rejecting with its reason); the refresh itself
 * ends once no caller waits for it.
 */
export async function loadAccessToken(
  db: BazilionDb,
  authToken: string,
  signal?: AbortSignal,
): Promise<string> {
  const creds = readCredentials(db, authToken)
  if (!creds) {
    throw credentialsMissingError()
  }
  if (creds.expires > Date.now() + REFRESH_MARGIN_MS) return creds.access
  signal?.throwIfAborted()

  let flight = refreshFlights.get(db)
  if (!flight) {
    // Publish the flight before starting it. The microtask boundary makes the
    // credential re-read below happen after publication, so every concurrent
    // caller observes this same flight instead of starting a second refresh.
    const controller = new AbortController()
    const pending = Promise.resolve().then(() =>
      refreshExpiredAccessToken(db, authToken, controller.signal),
    )
    const started: RefreshFlight = { promise: pending, controller, waiting: 0 }
    refreshFlights.set(db, started)
    flight = started
    void pending
      .catch(() => {})
      .finally(() => {
        if (refreshFlights.get(db) === started) refreshFlights.delete(db)
      })
  }
  return waitForRefresh(db, flight, signal)
}

/** Wait for `flight` until it ends or `signal` aborts; the last caller to leave ends it. */
function waitForRefresh(
  db: BazilionDb,
  flight: RefreshFlight,
  signal: AbortSignal | undefined,
): Promise<string> {
  flight.waiting += 1
  return new Promise<string>((resolve, reject) => {
    let left = false
    const leave = (): boolean => {
      if (left) return false
      left = true
      flight.waiting -= 1
      signal?.removeEventListener('abort', onAbort)
      return true
    }
    function onAbort(): void {
      if (!leave()) return
      if (flight.waiting === 0) {
        // Nobody needs the new token any more: the next caller starts a refresh of its own.
        if (refreshFlights.get(db) === flight) refreshFlights.delete(db)
        flight.controller.abort(new Error('nobody waits for the refreshed ChatGPT token'))
      }
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    flight.promise.then(
      (token) => {
        if (leave()) resolve(token)
      },
      (error: unknown) => {
        if (leave()) reject(error)
      },
    )
  })
}

async function refreshExpiredAccessToken(
  db: BazilionDb,
  authToken: string,
  stopped: AbortSignal,
): Promise<string> {
  // Credentials may have been refreshed or replaced between the caller's
  // initial expiry check and this flight acquiring ownership. Re-read after
  // publishing the flight and skip the network call when another path won.
  const creds = readCredentials(db, authToken)
  if (!creds) throw credentialsMissingError()
  if (creds.expires > Date.now() + REFRESH_MARGIN_MS) return creds.access
  stopped.throwIfAborted()

  // A failed refresh must be actionable, not a raw upstream error
  // (a revoked or expired refresh token otherwise surfaces as an opaque
  // provider 4xx mid-turn). Name the re-login action.
  const unanswered = new AbortController()
  const timer = setTimeout(() => unanswered.abort(), REFRESH_ANSWER_MS)
  timer.unref?.()
  let next: StoredCredentials
  try {
    next = await refreshOpenAICodexToken(creds, AbortSignal.any([stopped, unanswered.signal]))
  } catch (error) {
    if (stopped.aborted) throw stopped.reason
    if (unanswered.signal.aborted)
      throw new Error(
        `ChatGPT's sign-in server did not answer the token refresh in ${REFRESH_ANSWER_MS / 1000} seconds; try again`,
      )
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(
      `OpenAI ChatGPT credentials could not be refreshed (${detail}). Sign in again: run ` +
        '`bazilion provider chatgpt login` or click Connect on /config.',
    )
  } finally {
    clearTimeout(timer)
  }

  // A logout or a new login can happen while the network request is pending.
  // Never resurrect cleared credentials or overwrite a newer credential set.
  // New credentials are kept even when nobody waits any more: the refresh token they replace
  // may no longer be accepted.
  const current = readCredentials(db, authToken)
  if (!current) throw credentialsMissingError()
  if (!sameCredentials(current, creds)) {
    if (current.expires > Date.now() + REFRESH_MARGIN_MS) return current.access
    throw new Error('OpenAI ChatGPT OAuth credentials changed while refresh was in progress')
  }

  writeCredentials(db, authToken, next)
  return next.access
}

function credentialsMissingError(): Error {
  return new Error(
    'OpenAI ChatGPT OAuth not configured — run `bazilion provider chatgpt login` (or use the Connect button on /config)',
  )
}

function sameCredentials(left: StoredCredentials, right: StoredCredentials): boolean {
  return (
    left.refresh === right.refresh && left.access === right.access && left.expires === right.expires
  )
}

/** Persist credentials fetched by pi-ai's `loginOpenAICodex`. */
export function saveLoginCredentials(
  db: BazilionDb,
  authToken: string,
  creds: OAuthCredentials,
): void {
  writeCredentials(db, authToken, { ...creds, type: 'oauth' })
}
