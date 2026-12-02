// Replacing the bootstrap token (BAZ-115): `auth.json` and the database change together, across
// a stop at any point, and whoever held the old token in the running daemon keeps its secrets.

import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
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
  before.set('BAZILION_TELEGRAM_BOT_TOKEN', '123:abc')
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
    BAZILION_TELEGRAM_BOT_TOKEN: '123:abc',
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
    BAZILION_TELEGRAM_BOT_TOKEN: '123:abc',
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

test('it waits for an update to be over, whoever carries the update out', async () => {
  const update = join(home, 'update.json')
  const unfinished = JSON.stringify({
    from: '0.68.0',
    to: '0.69.0',
    requestedAt: 1,
    state: 'starting',
  })
  // A daemon that can update itself, and one started alone with `bazilion serve` on a home whose
  // update was cut short: for both, a failed update would put back a database that goes with
  // the token of before.
  for (const updater of [
    JSON.stringify({ inPlace: true, command: 'the installer line' }),
    undefined,
  ]) {
    vi.stubEnv('BAZILION_UPDATER', updater)
    const daemon = await start()
    const { authToken: old } = daemon.getCtx()
    const replace = () =>
      daemon.app.request('/api/tokens/bootstrap', { method: 'POST', ...bearer(old) })
    writeFileSync(update, unfinished)
    const updating = await replace()
    expect(updating.status).toBe(409)
    expect(((await updating.json()) as { error: string }).error).toContain('Bazilion is updating')
    expect(daemon.getCtx().authToken).toBe(old)
    // Once the file says how it went, the update is over.
    writeFileSync(update, JSON.stringify({ ...JSON.parse(unfinished), state: 'done' }))
    expect((await replace()).status).toBe(200)
    rmSync(update)
    await stop()
  }
})

/** The pair a backup's archive holds: the token of its auth.json, and whether its database knows it. */
async function archivedPair(
  daemon: Awaited<ReturnType<typeof start>>,
  snapshot: Awaited<ReturnType<typeof import('../../src/lib/backup.ts').createBackupSnapshot>>,
) {
  const { createBackupArchive } = await import('../../src/lib/backup.ts')
  const { extract } = await import('tar')
  const { DatabaseSync } = await import('node:sqlite')
  const into = mkdtempSync(join(tmpdir(), 'bazilion-token-restored-'))
  try {
    const chunks: Buffer[] = []
    for await (const chunk of createBackupArchive(daemon.getCtx().paths, snapshot)) {
      chunks.push(Buffer.from(chunk))
    }
    const archive = join(into, 'backup.tar.gz')
    writeFileSync(archive, Buffer.concat(chunks))
    await extract({ file: archive, cwd: into })
    const auth = JSON.parse(readFileSync(join(into, 'auth.json'), 'utf8')) as Record<
      string,
      unknown
    >
    const db = new DatabaseSync(join(into, 'bazilion.db'), { readOnly: true })
    try {
      const known = db
        .prepare(
          "SELECT 1 AS ok FROM web_tokens WHERE token_hash = ? AND kind = 'bootstrap' AND revoked_at IS NULL",
        )
        .get(daemon.webTokenRepo.hashToken(String(auth.token)))
      return { auth, pair: known !== undefined, files: readdirSync(into).sort() }
    } finally {
      db.close()
    }
  } finally {
    rmSync(into, { recursive: true, force: true })
  }
}

test('a backup holds the auth.json its database goes with, whenever the token is replaced', async () => {
  const daemon = await start()
  const { db, authToken: old } = daemon.getCtx()
  const { createBackupSnapshot } = await import('../../src/lib/backup.ts')

  // The snapshot is taken; the token is replaced while the archive is still to be read.
  const snapshot = await createBackupSnapshot(db)
  daemon.replaceBootstrapToken()
  const now = daemon.getCtx().authToken
  expect(now).not.toBe(old)
  const before = await archivedPair(daemon, snapshot)
  snapshot.cleanup()
  // It is the home as it was: the old token, with the database that knows it.
  expect(before).toMatchObject({ auth: { token: old }, pair: true })
  expect(before.files).toContain('auth.json')
  expect(before.files.filter((name) => name.startsWith('auth'))).toEqual(['auth.json'])

  // A replacement whose last write of auth.json failed: the file names both, the database
  // holds the new one, and a backup taken then holds the new one alone.
  writeFileSync(authFile(), `${JSON.stringify({ token: old, next: now })}\n`)
  writeFileSync(join(home, 'auth.json.4242.partial'), '{"token":"half"}')
  const unsettled = await createBackupSnapshot(db)
  const during = await archivedPair(daemon, unsettled)
  unsettled.cleanup()
  expect(during).toMatchObject({ auth: { token: now }, pair: true })
  expect(during.auth).not.toHaveProperty('next')
  expect(during.files.filter((name) => name.startsWith('auth'))).toEqual(['auth.json'])

  // A tool put an old copy of the file back: the daemon still holds the token, and its backup
  // is a pair with it. Without it, a file that names no token of the database is no backup.
  writeFileSync(authFile(), `${JSON.stringify({ token: old })}\n`)
  const reverted = await createBackupSnapshot(db, now)
  const held = await archivedPair(daemon, reverted)
  reverted.cleanup()
  expect(held).toMatchObject({ auth: { token: now }, pair: true })
  await expect(createBackupSnapshot(db)).rejects.toThrow(
    'auth.json does not hold the bootstrap token of the database',
  )
  writeFileSync(authFile(), `${JSON.stringify({ token: now })}\n`)
})

test('a backup snapshot does not outlive its daemon', async () => {
  const daemon = await start()
  const { db, paths } = daemon.getCtx()
  const { createBackupSnapshot, removeBackupSnapshots, removeStaleBackupSnapshots } = await import(
    '../../src/lib/backup.ts'
  )
  // The archive is still being read when the daemon stops: the copy of the database and its
  // token goes with it.
  const reading = await createBackupSnapshot(db)
  expect(existsSync(reading.authFile ?? '')).toBe(true)
  // A start does not take away a snapshot of the daemon that runs.
  removeStaleBackupSnapshots(paths.home)
  expect(existsSync(reading.directory)).toBe(true)
  removeBackupSnapshots()
  expect(existsSync(reading.directory)).toBe(false)

  // A daemon that was killed left one: the next start on the same home removes it, and leaves
  // another home's alone.
  const left = await createBackupSnapshot(db)
  const other = mkdtempSync(join(tmpdir(), 'bazilion-backup-000000000000-'))
  await stop()
  const again = await start()
  const backup = await import('../../src/lib/backup.ts')
  expect(existsSync(left.directory)).toBe(true)
  backup.removeStaleBackupSnapshots(again.getCtx().paths.home)
  expect(existsSync(left.directory)).toBe(false)
  expect(existsSync(other)).toBe(true)
  rmSync(other, { recursive: true, force: true })
})

test('auth.json that is a link is written where it points', async () => {
  const daemon = await start()
  const { authToken: old } = daemon.getCtx()
  // As a dotfile manager keeps it: the file elsewhere, a link in the home.
  const elsewhere = mkdtempSync(join(tmpdir(), 'bazilion-token-dotfiles-'))
  try {
    const target = join(elsewhere, 'auth.json')
    renameSync(authFile(), target)
    symlinkSync(target, authFile())
    daemon.replaceBootstrapToken()
    const now = daemon.getCtx().authToken
    expect(lstatSync(authFile()).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ token: now })
    expect(now).not.toBe(old)
    expect(readdirSync(elsewhere)).toEqual(['auth.json'])
    // Back in the home, for the cleanup and the next start.
    rmSync(authFile())
    renameSync(target, authFile())
  } finally {
    rmSync(elsewhere, { recursive: true, force: true })
  }
})
