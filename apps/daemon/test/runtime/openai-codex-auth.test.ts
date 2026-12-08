import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedAgent } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  type BazilionDb,
  initSchema,
  openDb,
  openSecrets,
  passwordReplaced,
  rekeySecrets,
  resolvePaths,
} from '../../src/core/index.ts'
import { resolveAgentApiKey } from '../../src/lib/api-key.ts'
import {
  clearCredentials,
  getStatus,
  hasCredentials,
  loadAccessToken,
  OPENAI_CODEX_SECRET_KEY,
  saveLoginCredentials,
} from '../../src/runtime/auth/openai-codex.ts'

const oauthMocks = vi.hoisted(() => ({
  loginOpenAICodex: vi.fn(),
  refreshOpenAICodexToken: vi.fn(),
}))

vi.mock('@earendil-works/pi-ai/providers/openai-codex', () => ({
  openaiCodexProvider: () => ({
    auth: {
      oauth: {
        login: oauthMocks.loginOpenAICodex,
        refresh: (credential: { refresh: string }, signal: AbortSignal) =>
          oauthMocks.refreshOpenAICodexToken(credential, signal),
      },
    },
  }),
}))

// These tests exercise the storage + expiry logic directly. Pi-ai's network
// calls are mocked: refresh tests control the rotating-credential response and
// concurrency gates deterministically without touching the wire.

let home: string
let db: BazilionDb
let authToken: string

beforeEach(() => {
  oauthMocks.loginOpenAICodex.mockReset()
  oauthMocks.refreshOpenAICodexToken.mockReset()
  home = mkdtempSync(join(tmpdir(), 'bazilion-oauth-test-'))
  const paths = resolvePaths(home)
  mkdirSync(paths.home, { recursive: true })
  // Stamp out an auth.json with a fake bootstrap token — secretsRepo derives
  // its PBKDF2 key from this string, so encryption round-trip works.
  authToken = randomBytes(24).toString('hex')
  writeFileSync(paths.authFile, JSON.stringify({ token: authToken }))
  db = openDb(paths.db)
  initSchema(db)
})
afterEach(() => {
  db.close()
  rmSync(home, { recursive: true, force: true })
})

function fakeAccessJwt(accountId: string): string {
  // A minimal three-part JWT so decodeAccountId can extract the chatgpt_account_id
  // from the JSON claim. Signature isn't validated locally.
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(
    JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: accountId } }),
  ).toString('base64url')
  return `${header}.${payload}.sig`
}

test('hasCredentials / getStatus return disconnected on a fresh home', () => {
  expect(hasCredentials(db, authToken)).toBe(false)
  const status = getStatus(db, authToken)
  expect(status).toEqual({ connected: false, expiresAt: null, accountId: null })
})

test('saveLoginCredentials persists and getStatus reflects it', () => {
  saveLoginCredentials(db, authToken, {
    refresh: 'refresh-token',
    access: fakeAccessJwt('acct-abc'),
    expires: Date.now() + 30 * 60_000,
  })
  expect(hasCredentials(db, authToken)).toBe(true)
  const status = getStatus(db, authToken)
  expect(status.connected).toBe(true)
  expect(status.accountId).toBe('acct-abc')
  expect(status.expiresAt).toBeGreaterThan(Date.now())
})

test('loadAccessToken returns the stored access when still fresh', async () => {
  const access = fakeAccessJwt('acct-abc')
  saveLoginCredentials(db, authToken, {
    refresh: 'refresh-token',
    access,
    expires: Date.now() + 30 * 60_000,
  })
  await expect(loadAccessToken(db, authToken)).resolves.toBe(access)
})

test('a failed refresh surfaces an actionable re-login error, not the raw upstream failure', async () => {
  saveLoginCredentials(db, authToken, {
    refresh: 'revoked-refresh-token',
    access: fakeAccessJwt('acct-expired'),
    expires: Date.now() - 1,
  })
  oauthMocks.refreshOpenAICodexToken.mockRejectedValue(
    new Error('invalid_grant: token has been revoked'),
  )

  // BAZ-051: the operator must see the fix, not an opaque upstream error.
  await expect(loadAccessToken(db, authToken)).rejects.toThrow(
    /could not be refreshed.*bazilion provider chatgpt login/s,
  )
  // The stored credentials are left untouched for the operator to replace.
  expect(hasCredentials(db, authToken)).toBe(true)
})

test('a ChatGPT token only the fallback needs costs the turn its fallback, not the turn', async () => {
  saveLoginCredentials(db, authToken, {
    refresh: 'revoked-refresh-token',
    access: fakeAccessJwt('acct-expired'),
    expires: Date.now() - 1,
  })
  oauthMocks.refreshOpenAICodexToken.mockRejectedValue(new Error('invalid_grant: revoked'))
  const agent = (model: string) => ({ model }) as ResolvedAgent
  const fallback = 'openai-codex:gpt-6.2-sol'

  // An Agent on another provider goes on without the fallback.
  await expect(
    resolveAgentApiKey(db, authToken, agent('anthropic:claude-sonnet-5-5'), undefined, fallback),
  ).resolves.toEqual({ withoutFallback: true })
  // An Agent on ChatGPT itself cannot have its turn.
  await expect(
    resolveAgentApiKey(db, authToken, agent(fallback), undefined, 'anthropic:claude-sonnet-5-5'),
  ).rejects.toThrow(/could not be refreshed/)
  // Neither model on ChatGPT: the token is not read at all.
  await expect(
    resolveAgentApiKey(db, authToken, agent('anthropic:claude-sonnet-5-5'), undefined, 'groq:x'),
  ).resolves.toEqual({})
  expect(oauthMocks.refreshOpenAICodexToken).toHaveBeenCalledTimes(2)
})

test('loadAccessToken single-flights concurrent refreshes and persists rotated credentials', async () => {
  const access = fakeAccessJwt('acct-refreshed')
  saveLoginCredentials(db, authToken, {
    refresh: 'refresh-before-rotation',
    access: fakeAccessJwt('acct-expired'),
    expires: Date.now() - 1,
  })

  let releaseRefresh: (() => void) | undefined
  const refreshGate = new Promise<void>((resolve) => {
    releaseRefresh = resolve
  })
  oauthMocks.refreshOpenAICodexToken.mockImplementation(
    async (credential: { refresh: string; type: string }) => {
      expect(credential).toMatchObject({ refresh: 'refresh-before-rotation', type: 'oauth' })
      await refreshGate
      return {
        refresh: 'refresh-after-rotation',
        access,
        expires: Date.now() + 30 * 60_000,
        accountId: 'acct-refreshed',
      }
    },
  )

  const first = loadAccessToken(db, authToken)
  const second = loadAccessToken(db, authToken)
  await vi.waitFor(() => expect(oauthMocks.refreshOpenAICodexToken).toHaveBeenCalledOnce())
  releaseRefresh?.()

  await expect(Promise.all([first, second])).resolves.toEqual([access, access])
  expect(oauthMocks.refreshOpenAICodexToken).toHaveBeenCalledOnce()
  const stored = JSON.parse(openSecrets(db, authToken).get(OPENAI_CODEX_SECRET_KEY) as string)
  expect(stored).toMatchObject({ refresh: 'refresh-after-rotation', access })
})

test('after the bootstrap token is replaced, a holder of the old one and of the new share one refresh', async () => {
  const access = fakeAccessJwt('acct-refreshed')
  saveLoginCredentials(db, authToken, {
    refresh: 'refresh-before-rotation',
    access: fakeAccessJwt('acct-expired'),
    expires: Date.now() - 1,
  })
  // The token is replaced: a turn that started before holds the old one, a newer one the new.
  const replacement = 'the-token-that-took-its-place'
  db.raw.transaction(() => rekeySecrets(db, authToken, replacement))()
  passwordReplaced(db, authToken, replacement)

  let releaseRefresh: (() => void) | undefined
  const refreshGate = new Promise<void>((resolve) => {
    releaseRefresh = resolve
  })
  oauthMocks.refreshOpenAICodexToken.mockImplementation(async () => {
    await refreshGate
    return {
      refresh: 'refresh-after-rotation',
      access,
      expires: Date.now() + 30 * 60_000,
      accountId: 'acct-refreshed',
    }
  })

  const before = loadAccessToken(db, authToken)
  const after = loadAccessToken(db, replacement)
  await vi.waitFor(() => expect(oauthMocks.refreshOpenAICodexToken).toHaveBeenCalledOnce())
  releaseRefresh?.()

  // Two refreshes with one refresh token would have the provider refuse the second.
  await expect(Promise.all([before, after])).resolves.toEqual([access, access])
  expect(oauthMocks.refreshOpenAICodexToken).toHaveBeenCalledOnce()
  const stored = JSON.parse(openSecrets(db, replacement).get(OPENAI_CODEX_SECRET_KEY) as string)
  expect(stored).toMatchObject({ refresh: 'refresh-after-rotation', access })
})

test('refresh flight re-reads credentials before using the expired refresh token', async () => {
  saveLoginCredentials(db, authToken, {
    refresh: 'stale-refresh',
    access: fakeAccessJwt('acct-expired'),
    expires: Date.now() - 1,
  })

  const pending = loadAccessToken(db, authToken)
  const replacementAccess = fakeAccessJwt('acct-reconnected')
  saveLoginCredentials(db, authToken, {
    refresh: 'replacement-refresh',
    access: replacementAccess,
    expires: Date.now() + 30 * 60_000,
  })

  await expect(pending).resolves.toBe(replacementAccess)
  expect(oauthMocks.refreshOpenAICodexToken).not.toHaveBeenCalled()
})

test('in-flight refresh does not overwrite a same-refresh credential replacement', async () => {
  const originalAccess = fakeAccessJwt('acct-original')
  saveLoginCredentials(db, authToken, {
    refresh: 'shared-refresh-value',
    access: originalAccess,
    expires: Date.now() - 1,
  })

  let releaseRefresh: (() => void) | undefined
  const refreshGate = new Promise<void>((resolve) => {
    releaseRefresh = resolve
  })
  oauthMocks.refreshOpenAICodexToken.mockImplementation(async () => {
    await refreshGate
    return {
      refresh: 'network-rotated-refresh',
      access: fakeAccessJwt('acct-network-result'),
      expires: Date.now() + 30 * 60_000,
      accountId: 'acct-network-result',
    }
  })

  const pending = loadAccessToken(db, authToken)
  await vi.waitFor(() => expect(oauthMocks.refreshOpenAICodexToken).toHaveBeenCalledOnce())

  const replacementAccess = fakeAccessJwt('acct-reconnected')
  const replacementExpires = Date.now() + 45 * 60_000
  saveLoginCredentials(db, authToken, {
    // Some providers can retain the refresh value while replacing access and
    // expiry, so the overwrite guard must compare the complete tuple.
    refresh: 'shared-refresh-value',
    access: replacementAccess,
    expires: replacementExpires,
  })
  releaseRefresh?.()

  await expect(pending).resolves.toBe(replacementAccess)
  expect(JSON.parse(openSecrets(db, authToken).get(OPENAI_CODEX_SECRET_KEY) as string)).toEqual({
    refresh: 'shared-refresh-value',
    access: replacementAccess,
    expires: replacementExpires,
    type: 'oauth',
  })
})

/** A token request the server never answers: it ends only when its signal aborts, as fetch does. */
function unansweredRefresh(seen: AbortSignal[]) {
  oauthMocks.refreshOpenAICodexToken.mockImplementation(
    (_credential: unknown, signal: AbortSignal) =>
      new Promise((_resolve, reject) => {
        seen.push(signal)
        signal.addEventListener('abort', () => reject(new Error('This operation was aborted')))
      }),
  )
}

/** How a promise stands once what is ready to run has run. */
function stateOf(promise: Promise<unknown>): Promise<string> {
  return Promise.race([
    promise.then(
      () => 'resolved',
      (error: Error) => `rejected: ${error.message}`,
    ),
    new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 0)),
  ])
}

function expiredLogin(): void {
  saveLoginCredentials(db, authToken, {
    refresh: 'refresh-token',
    access: fakeAccessJwt('acct-expired'),
    expires: Date.now() - 1,
  })
}

test('a caller that stops leaves at once; the refresh goes on and its new token is kept', async () => {
  expiredLogin()
  const signals: AbortSignal[] = []
  let answer: ((credential: unknown) => void) | undefined
  oauthMocks.refreshOpenAICodexToken.mockImplementation(
    (_credential: unknown, signal: AbortSignal) =>
      new Promise((resolve) => {
        signals.push(signal)
        answer = resolve
      }),
  )
  const turn = new AbortController()
  const search = new AbortController()
  const first = loadAccessToken(db, authToken, turn.signal)
  const second = loadAccessToken(db, authToken, search.signal)
  await vi.waitFor(() => expect(signals).toHaveLength(1))

  // Both callers stop: their waits end at once, and the request to the token server goes on,
  // since the server may already have rotated the refresh token it was sent.
  search.abort(new Error('search past its deadline'))
  turn.abort(new Error('turn stopped'))
  expect(await stateOf(second)).toBe('rejected: search past its deadline')
  expect(await stateOf(first)).toBe('rejected: turn stopped')
  expect(signals[0]?.aborted).toBe(false)

  // A caller meanwhile joins the same refresh rather than sending the old refresh token again.
  const third = loadAccessToken(db, authToken)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(signals).toHaveLength(1)
  // The answer comes: it is saved, and the caller still waiting gets it.
  answer?.({
    refresh: 'rotated-refresh-token',
    access: fakeAccessJwt('acct-new'),
    expires: Date.now() + 3_600_000,
  })
  expect(await third).toBe(fakeAccessJwt('acct-new'))
  expect(getStatus(db, authToken).accountId).toBe('acct-new')
})

test('a caller already stopped does not start a refresh', async () => {
  expiredLogin()
  await expect(
    loadAccessToken(db, authToken, AbortSignal.abort(new Error('already stopped'))),
  ).rejects.toThrow('already stopped')
  expect(oauthMocks.refreshOpenAICodexToken).not.toHaveBeenCalled()
})

test('a token server that never answers ends the refresh after the 45 seconds OpenAI’s own client gives it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    expiredLogin()
    const signals: AbortSignal[] = []
    unansweredRefresh(signals)
    // A caller without a deadline of its own (a turn nobody watches) is not left waiting.
    const pending = loadAccessToken(db, authToken)
    const outcome = pending.catch((error: Error) => error)
    await vi.advanceTimersByTimeAsync(0)
    expect(signals).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(44_999)
    expect(signals[0]?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(signals[0]?.aborted).toBe(true)
    expect(String(await outcome)).toMatch(
      /did not answer the token refresh in 45 seconds; try again/,
    )
    expect(hasCredentials(db, authToken)).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})

test('loadAccessToken throws a helpful error when not configured', async () => {
  await expect(loadAccessToken(db, authToken)).rejects.toThrow(/not configured/)
})

test('clearCredentials wipes the stored blob', () => {
  saveLoginCredentials(db, authToken, {
    refresh: 'r',
    access: fakeAccessJwt('x'),
    expires: Date.now() + 60_000,
  })
  expect(hasCredentials(db, authToken)).toBe(true)
  clearCredentials(db, authToken)
  expect(hasCredentials(db, authToken)).toBe(false)
})

test('credential blob is stored under OPENAI_CODEX_SECRET_KEY and decrypts to JSON', () => {
  const access = fakeAccessJwt('acct-1')
  saveLoginCredentials(db, authToken, { refresh: 'r1', access, expires: 1000 })
  const secrets = openSecrets(db, authToken)
  const raw = secrets.get(OPENAI_CODEX_SECRET_KEY)
  expect(raw).toBeTruthy()
  const parsed = JSON.parse(raw as string)
  expect(parsed).toEqual({ refresh: 'r1', access, expires: 1000, type: 'oauth' })
})

test('malformed blob is treated as disconnected', () => {
  const secrets = openSecrets(db, authToken)
  secrets.set(OPENAI_CODEX_SECRET_KEY, 'not-json{')
  expect(hasCredentials(db, authToken)).toBe(false)
  expect(getStatus(db, authToken).connected).toBe(false)
})
