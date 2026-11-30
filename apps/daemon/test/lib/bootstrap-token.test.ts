// Replacing the bootstrap token (BAZ-115): `auth.json` and the database change together, across
// a stop at any point, and whoever held the old token in the running daemon keeps its secrets.

import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReplaceBootstrapTokenResponse } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

let home: string
let oldHome: string | undefined

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bazilion-token-'))
  oldHome = process.env.BAZILION_HOME
  process.env.BAZILION_HOME = home
  vi.stubEnv('BAZILION_UPDATER', undefined)
  vi.resetModules()
})

afterEach(async () => {
  await stop()
  if (oldHome === undefined) delete process.env.BAZILION_HOME
  else process.env.BAZILION_HOME = oldHome
  rmSync(home, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.resetModules()
})

/** The daemon's modules, as a process that has just started on the home has them. */
async function start() {
  vi.resetModules()
  const ctx = await import('../../src/lib/ctx.ts')
  const core = await import('../../src/core/index.ts')
  const token = await import('../../src/lib/bootstrap-token.ts')
  const { createApp } = await import('../../src/app.ts')
  return { ...ctx, ...core, ...token, app: createApp() }
}

async function stop() {
  try {
    const { closeCtxForShutdown } = await import('../../src/lib/ctx.ts')
    closeCtxForShutdown()
  } catch {
    // A start that was refused opened nothing.
  }
}

const authFile = () => join(home, 'auth.json')
const readAuth = () => JSON.parse(readFileSync(authFile(), 'utf8')) as Record<string, unknown>
const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } })

test('a replaced token stops signing in, and the secrets open with the new one', async () => {
  const daemon = await start()
  const { db, authToken: old } = daemon.getCtx()
  // Something else `bazilion login` keeps in the file stays.
  writeFileSync(
    authFile(),
    `${JSON.stringify({ token: old, remote: { server: 'https://x.test', token: 'device' } })}\n`,
    { mode: 0o600 },
  )
  // A holder from before the replacement: a turn, the Telegram bot, a token refresh in flight.
  const before = daemon.openSecrets(db, old)
  before.set('ANTHROPIC_API_KEY', 'sk-ant-one')
  before.set('TELEGRAM_BOT_TOKEN', '123:abc')
  // A row that was already unreadable is left alone.
  db.raw.run("INSERT INTO secrets (key, envelope, updated_at) VALUES ('BROKEN', 'not json', 1)")

  const replaced = daemon.replaceBootstrapToken()
  const now = daemon.getCtx().authToken

  expect(now).not.toBe(old)
  expect(now).toMatch(/^[0-9a-f]{48}$/)
  expect(replaced).toMatchObject({ sessionsEnded: 0, secrets: 2, unreadable: 1 })
  expect(replaced.token).toMatchObject({ kind: 'bootstrap', label: 'bootstrap', revokedAt: null })
  expect(readAuth()).toEqual({ token: now, remote: { server: 'https://x.test', token: 'device' } })
  expect(statSync(authFile()).mode & 0o777).toBe(0o600)
  expect(readdirSync(home).filter((name) => name.includes('partial'))).toEqual([])

  expect(daemon.webTokenRepo.findActiveByToken(db, old)).toBeNull()
  expect(daemon.webTokenRepo.rejectionReason(db, old)).toBe('revoked')
  expect(daemon.webTokenRepo.findActiveByToken(db, now)?.kind).toBe('bootstrap')
  expect(daemon.webTokenRepo.list(db).filter((token) => token.kind === 'bootstrap')).toHaveLength(1)

  // The new token opens them, and so does whoever still holds the old one, to read and to write.
  expect(daemon.openSecrets(db, now).getAll()).toEqual({
    ANTHROPIC_API_KEY: 'sk-ant-one',
    TELEGRAM_BOT_TOKEN: '123:abc',
  })
  expect(before.get('ANTHROPIC_API_KEY')).toBe('sk-ant-one')
  before.set('OPENAI_CODEX_OAUTH', 'refreshed')
  expect(daemon.openSecrets(db, now).get('OPENAI_CODEX_OAUTH')).toBe('refreshed')
  expect(daemon.mergeSecretsIntoEnv(db, old, {}).ANTHROPIC_API_KEY).toBe('sk-ant-one')

  // The file from before is kept for the database copies made until now.
  expect(replaced.kept).toMatch(/upgrades\/auth-until-.*\.json$/)
  expect(JSON.parse(readFileSync(replaced.kept, 'utf8')).token).toBe(old)
  expect(statSync(replaced.kept).mode & 0o777).toBe(0o600)

  // A daemon that starts afterwards has only the files to go by.
  await stop()
  const again = await start()
  const ctx = again.getCtx()
  expect(ctx.authToken).toBe(now)
  expect(again.openSecrets(ctx.db, now).getAll()).toEqual({
    ANTHROPIC_API_KEY: 'sk-ant-one',
    OPENAI_CODEX_OAUTH: 'refreshed',
    TELEGRAM_BOT_TOKEN: '123:abc',
  })
  // The old token is a stranger to it.
  expect(again.openSecrets(ctx.db, old).getAll()).toEqual({})

  // And a second replacement goes from there.
  again.replaceBootstrapToken()
  expect(again.openSecrets(ctx.db, old).getAll()).toEqual({})
  expect(again.openSecrets(ctx.db, now).get('ANTHROPIC_API_KEY')).toBe('sk-ant-one')
  expect(again.openSecrets(ctx.db, again.getCtx().authToken).get('ANTHROPIC_API_KEY')).toBe(
    'sk-ant-one',
  )
})

test('the browser that asked stays signed in; the others opened with the old token are ended', async () => {
  const daemon = await start()
  const { db, authToken: old } = daemon.getCtx()
  const bootstrap = daemon.webTokenRepo.findActiveByToken(db, old)
  if (!bootstrap) throw new Error('no bootstrap token')
  const device = daemon.webTokenRepo.create(db, 'phone')
  const asking = daemon.webSessionRepo.create(db, bootstrap.id)
  const other = daemon.webSessionRepo.create(db, bootstrap.id)
  const phone = daemon.webSessionRepo.create(db, device.meta.id)

  const response = await daemon.app.request('/api/tokens/bootstrap', {
    method: 'POST',
    headers: {
      cookie: `bz_session_dev=${asking.cookieValue}; bz_csrf_dev=${asking.csrfToken}`,
      'x-bazilion-csrf': asking.csrfToken,
    },
  })
  expect(response.status).toBe(200)
  const replaced = (await response.json()) as ReplaceBootstrapTokenResponse
  expect(replaced.sessionsEnded).toBe(1)
  // Nothing in the answer is the token itself.
  expect(JSON.stringify(replaced)).not.toContain(daemon.getCtx().authToken)

  expect(daemon.webSessionRepo.authenticate(db, asking.cookieValue)?.tokenId).toBe(
    replaced.token.id,
  )
  expect(daemon.webSessionRepo.authenticate(db, other.cookieValue)).toBeNull()
  expect(daemon.webSessionRepo.authenticate(db, phone.cookieValue)?.tokenId).toBe(device.meta.id)
  expect(daemon.webTokenRepo.findActiveByToken(db, device.token)).not.toBeNull()
})

test('over HTTP: the old token replaces itself once, and is refused afterwards', async () => {
  const daemon = await start()
  const { db, authToken: old } = daemon.getCtx()
  const bootstrap = daemon.webTokenRepo.findActiveByToken(db, old)
  const session = daemon.webSessionRepo.create(db, bootstrap?.id ?? '')

  // Revoking it is still refused, and says what to do instead.
  const revoke = await daemon.app.request(`/api/tokens/${bootstrap?.id}`, {
    method: 'DELETE',
    ...bearer(old),
  })
  expect(revoke.status).toBe(409)
  expect(((await revoke.json()) as { error: string }).error).toContain('bazilion token replace')

  const first = await daemon.app.request('/api/tokens/bootstrap', {
    method: 'POST',
    ...bearer(old),
  })
  expect(first.status).toBe(200)
  // Asked for with a token, not from a browser: every session of the old one ends.
  expect(((await first.json()) as ReplaceBootstrapTokenResponse).sessionsEnded).toBe(1)
  expect(daemon.webSessionRepo.authenticate(db, session.cookieValue)).toBeNull()

  const second = await daemon.app.request('/api/tokens/bootstrap', {
    method: 'POST',
    ...bearer(old),
  })
  expect(second.status).toBe(401)
  expect(await second.json()).toEqual({ error: 'credential revoked' })
  const now = daemon.getCtx().authToken
  expect((await daemon.app.request('/api/tokens', bearer(now))).status).toBe(200)
})

test('cut short before the database changed, the next start keeps the old token', async () => {
  const daemon = await start()
  const { db, authToken: old } = daemon.getCtx()
  daemon.openSecrets(db, old).set('ANTHROPIC_API_KEY', 'sk-ant-one')
  await stop()
  // Step 1 was written, then the power went.
  writeFileSync(authFile(), `${JSON.stringify({ token: old, next: 'f'.repeat(48) })}\n`)
  writeFileSync(join(home, 'auth.json.4242.partial'), '{"token":"half"}')

  const again = await start()
  const ctx = again.getCtx()
  expect(ctx.authToken).toBe(old)
  expect(readAuth()).toEqual({ token: old })
  expect(again.openSecrets(ctx.db, old).get('ANTHROPIC_API_KEY')).toBe('sk-ant-one')
  // What a cut-short write left beside the file held a token.
  expect(existsSync(join(home, 'auth.json.4242.partial'))).toBe(false)
})

test('cut short after the database changed, the next start finishes with the new token', async () => {
  const daemon = await start()
  const { db, authToken: old } = daemon.getCtx()
  daemon.openSecrets(db, old).set('ANTHROPIC_API_KEY', 'sk-ant-one')
  daemon.replaceBootstrapToken()
  const now = daemon.getCtx().authToken
  await stop()
  // The transaction was committed, and the power went before step 3.
  writeFileSync(authFile(), `${JSON.stringify({ token: old, next: now })}\n`)

  const again = await start()
  const ctx = again.getCtx()
  expect(ctx.authToken).toBe(now)
  expect(readAuth()).toEqual({ token: now })
  expect(again.openSecrets(ctx.db, now).get('ANTHROPIC_API_KEY')).toBe('sk-ant-one')
})

test('a replacement the database refuses changes nothing', async () => {
  const daemon = await start()
  const { db, authToken: old } = daemon.getCtx()
  daemon.openSecrets(db, old).set('ANTHROPIC_API_KEY', 'sk-ant-one')
  const envelope = () =>
    db.raw.query<{ envelope: string }, []>('SELECT envelope FROM secrets').get()?.envelope
  const sealed = envelope()
  // The secrets are encrypted again first; then the new row is refused.
  db.raw.exec(
    "CREATE TRIGGER refuse BEFORE INSERT ON web_tokens BEGIN SELECT RAISE(ABORT, 'disk full'); END",
  )

  expect(() => daemon.replaceBootstrapToken()).toThrow('disk full')

  expect(daemon.getCtx().authToken).toBe(old)
  expect(readAuth()).toEqual({ token: old })
  expect(envelope()).toBe(sealed)
  expect(daemon.openSecrets(db, old).get('ANTHROPIC_API_KEY')).toBe('sk-ant-one')
  expect(daemon.webTokenRepo.findActiveByToken(db, old)?.kind).toBe('bootstrap')
  expect(existsSync(join(home, 'upgrades')) ? readdirSync(join(home, 'upgrades')) : []).toEqual([])

  // Over HTTP it is an error that says why, and the token still signs in.
  const response = await daemon.app.request('/api/tokens/bootstrap', {
    method: 'POST',
    ...bearer(old),
  })
  expect(response.status).toBe(500)
  expect(((await response.json()) as { error: string }).error).toContain('disk full')
  expect((await daemon.app.request('/api/tokens', bearer(old))).status).toBe(200)
})

test('it waits for an update and for a backup to be over', async () => {
  vi.stubEnv('BAZILION_UPDATER', JSON.stringify({ inPlace: true, command: 'the installer line' }))
  const daemon = await start()
  const { db, authToken: old } = daemon.getCtx()
  const replace = () =>
    daemon.app.request('/api/tokens/bootstrap', { method: 'POST', ...bearer(old) })

  // An update is on its way until the file says how it went: its failure would put back a
  // database that goes with the token of before.
  const update = join(home, 'update.json')
  writeFileSync(
    update,
    JSON.stringify({ from: '0.68.0', to: '0.69.0', requestedAt: 1, state: 'starting' }),
  )
  const updating = await replace()
  expect(updating.status).toBe(409)
  expect(((await updating.json()) as { error: string }).error).toContain('Bazilion is updating')
  rmSync(update)

  // A backup holds the token its database goes with.
  const { createBackupSnapshot, backupsUnderWay } = await import('../../src/lib/backup.ts')
  const snapshot = await createBackupSnapshot(db)
  expect(backupsUnderWay()).toBe(1)
  const backingUp = await replace()
  expect(backingUp.status).toBe(409)
  expect(((await backingUp.json()) as { error: string }).error).toContain('backup')
  snapshot.cleanup()
  snapshot.cleanup()
  expect(backupsUnderWay()).toBe(0)

  expect(daemon.getCtx().authToken).toBe(old)
  expect((await replace()).status).toBe(200)
})
