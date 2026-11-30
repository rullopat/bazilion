import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { UPDATE_FILE } from '@bazilion/api-types'
import { create } from 'tar'
import { type BazilionDb, type Paths, webTokenRepo } from '../core/index.ts'
import { DAEMON_PID_FILE } from './daemon-liveness.ts'

export interface BackupSnapshot {
  directory: string
  database: string
  /**
   * `auth.json` as the snapshot's database goes with it, or null when the home has none. The
   * archive takes this one, not the live file: the bootstrap token may be replaced while the
   * archive is still being read.
   */
  authFile: string | null
  cleanup(): void
}

// One online backup per source connection at a time: queue only the snapshot step, so a slow
// download never blocks the next caller from taking its own snapshot. The tail settles whether
// or not a snapshot fails, so one failure never blocks the backups after it.
let snapshotTail: Promise<unknown> = Promise.resolve()

/** Online SQLite snapshot of the live database, checked for corruption. Call cleanup() after. */
export function createBackupSnapshot(db: BazilionDb): Promise<BackupSnapshot> {
  const snapshot = snapshotTail.then(() => takeSnapshot(db))
  snapshotTail = snapshot.catch(() => {})
  return snapshot
}

const BOOTSTRAP_ROW =
  "SELECT 1 AS ok FROM web_tokens WHERE token_hash = ? AND kind = 'bootstrap' AND revoked_at IS NULL"

/**
 * Write `auth.json` as it goes with `snapshot` into `into`: with the token whose bootstrap row
 * that database holds, and nothing of a replacement on its way. False when the file names no
 * such token: the token was replaced between the snapshot and this look.
 */
function captureAuthFile(snapshot: DatabaseSync, authFile: string, into: string): boolean {
  const { next, ...held } = JSON.parse(readFileSync(authFile, 'utf8')) as Record<string, unknown>
  const holds = (token: unknown): token is string =>
    typeof token === 'string' &&
    token.length > 0 &&
    snapshot.prepare(BOOTSTRAP_ROW).get(webTokenRepo.hashToken(token)) !== undefined
  const token = [held.token, next].find(holds)
  if (token === undefined) return false
  writeFileSync(into, `${JSON.stringify({ ...held, token }, null, 2)}\n`, { mode: 0o600 })
  return true
}

async function takeSnapshot(db: BazilionDb): Promise<BackupSnapshot> {
  const directory = mkdtempSync(join(tmpdir(), 'bazilion-backup-'))
  const cleanup = () => rmSync(directory, { recursive: true, force: true })
  try {
    // A name other than bazilion.db, so the archive filter can tell it from the live file.
    const database = join(directory, 'bazilion.snapshot')
    const liveAuth = join(db.home, 'auth.json')
    const authFile = existsSync(liveAuth) ? join(directory, 'auth.snapshot') : null
    // The database and auth.json are a pair, and the token may be replaced at any moment: when
    // the file does not go with the snapshot, both are taken again, once.
    for (let again = false; ; again = true) {
      rmSync(database, { force: true })
      await db.backupTo(database)
      const snapshot = new DatabaseSync(database, { readOnly: true })
      try {
        const check = snapshot.prepare('PRAGMA integrity_check').get()
        if (check?.integrity_check !== 'ok') {
          throw new Error(`SQLite snapshot failed integrity_check: ${check?.integrity_check}`)
        }
        if (authFile === null || captureAuthFile(snapshot, liveAuth, authFile)) break
        if (again) throw new Error('auth.json does not hold the bootstrap token of the database')
      } finally {
        snapshot.close()
      }
    }
    return { directory, database, authFile, cleanup }
  } catch (error) {
    cleanup()
    throw error
  }
}

/**
 * tar.gz of the home with the snapshot as `bazilion.db` and the `auth.json` taken with it. Left
 * out: the live database and its journals, the live `auth.json`, the pidfile, qmd indexes
 * (rebuilt from their Markdown) and browser profiles (they hold site logins).
 */
export function createBackupArchive(paths: Paths, snapshot: BackupSnapshot) {
  const snapshotPath = resolve(snapshot.database)
  const authPath = snapshot.authFile === null ? null : resolve(snapshot.authFile)
  return create(
    {
      cwd: paths.home,
      gzip: true,
      portable: true,
      // The snapshot is an absolute path outside `cwd`; onWriteEntry renames it.
      preservePaths: true,
      strict: true,
      filter(path) {
        if (resolve(path) === snapshotPath || resolve(path) === authPath) return true
        const entry = path.replace(/^\.\//, '')
        return !(
          entry === 'bazilion.db' ||
          entry.startsWith('bazilion.db-') ||
          // The one taken with the snapshot stands in for the live file.
          (authPath !== null && entry === 'auth.json') ||
          // What a cut-short write of auth.json left beside it.
          /^auth\.json\.\d+\.partial$/.test(entry) ||
          entry === DAEMON_PID_FILE ||
          /^teams\/[^/]+\/memory\/\.qmd-index\.sqlite/.test(entry) ||
          entry === 'browsers' ||
          entry.startsWith('browsers/') ||
          // The databases kept from before schema upgrades belong to this home, not to a backup.
          entry === 'upgrades' ||
          entry.startsWith('upgrades/') ||
          // How this install's last update went is not something a restored home should say.
          entry === UPDATE_FILE ||
          entry.startsWith(`${UPDATE_FILE}.`)
        )
      },
      onWriteEntry(entry) {
        if (resolve(entry.absolute) === snapshotPath) entry.path = './bazilion.db'
        else if (resolve(entry.absolute) === authPath) entry.path = './auth.json'
      },
    },
    ['.', snapshotPath, ...(authPath === null ? [] : [authPath])],
  )
}
