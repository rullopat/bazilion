import type { WebSession, WebToken } from './entities.ts'

export interface CreateTokenRequest {
  label: string
  /** Expire the token after this many days. Omitted: the token never expires. */
  expiresInDays?: number
}

export interface CreateTokenResponse {
  /** Plaintext token — returned exactly once. */
  token: string
  meta: WebToken
}

export interface ListTokensResponse {
  tokens: WebToken[]
}

/**
 * `POST /api/tokens/bootstrap`: the bootstrap token was replaced. The new one is in `auth.json`
 * on the daemon's machine and is not sent: `bazilion token show-local` prints it there.
 */
export interface ReplaceBootstrapTokenResponse {
  /** The new bootstrap token's row. */
  token: WebToken
  /** Browser sessions opened with the old token that were ended. */
  sessionsEnded: number
  /** Saved secrets encrypted again with the new token. */
  secrets: number
  /** Saved secrets the old token did not open: they were unreadable before, and still are. */
  unreadable: number
  /** Where the `auth.json` from before is kept, for the database copies made until now. */
  kept: string
}

/**
 * How long a one-time sign-in link signs in: the time a browser has to open it. The CLI gives a
 * browser as long to ask for the web UI's plain address, where the daemon gave no link.
 */
export const SIGN_IN_LINK_MS = 2 * 60_000

/** `POST /api/auth/sign-in-link`: a one-time link that signs a browser in. */
export interface SignInLinkResponse {
  /** A path on the web UI, used once: open it in the browser before `expiresAt`. */
  path: string
  expiresAt: number
}

export interface ListSessionsResponse {
  sessions: WebSession[]
}

/** `GET /api/auth/whoami`. */
export interface AuthenticatedOwnerResponse {
  authenticated: true
  /** First run is over: every part of `setup` is settled. */
  setupComplete: boolean
  /**
   * What first run settles before the first Agent: a `model` to think with, and where `commands`
   * run (this computer or Docker), which a new installation is asked and never assumes.
   */
  setup: { model: boolean; commands: boolean }
  publicOrigin: string | null
  principal: {
    kind: 'bootstrap' | 'device' | 'session'
    tokenId: string
    label: string
    sessionId: string | null
  }
}
