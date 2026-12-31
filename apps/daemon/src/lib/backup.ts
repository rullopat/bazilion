import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { UPDATE_FILE } from '@bazilion/api-types'
import { create } from 'tar'
import { type BazilionDb, type Paths, webTokenRepo } from '../core/index.ts'
import * as resultRepo from '../core/repos/results.ts'
import { DAEMON_PID_FILE, DAEMON_PORT_FILE } from './daemon-liveness.ts'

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

// A snapshot is a copy of the database with the token that opens its secrets, outside the home
// while its archive is read. A daemon that stops meanwhile takes its snapshots away, and the
// next one on the same home removes what a daemon that was killed left.
const snapshotDirs = new Set<string>()

/** What the snapshot folders of one home start with, in the system's temporary folder. */
function snapshotPrefix(home: string): string {
  return `bazilion-backup-${createHash('sha256').update(home).digest('hex').slice(0, 12)}-`
}

/** When the daemon stops: no snapshot stays behind. */
export function removeBackupSnapshots(): void {
  for (const directory of snapshotDirs) rmSync(directory, { recursive: true, force: true })
  snapshotDirs.clear()
}

/** When the daemon starts: the snapshots a daemon killed during a backup left of this home. */
export function removeStaleBackupSnapshots(home: string): void {
  const prefix = snapshotPrefix(home)
  let names: string[]
  try {
    names = readdirSync(tmpdir())
  } catch {
    return
  }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue
    const directory = join(tmpdir(), name)
    if (snapshotDirs.has(directory)) continue
    try {
      // Only folders of this user: another user of the computer can make one with this name,
      // which must neither be removed nor stop the daemon from starting. Windows has no user
      // ids, and gives each user a temporary folder of their own.
      const uid = process.getuid?.()
      if (uid !== undefined && lstatSync(directory).uid !== uid) continue
      rmSync(directory, { recursive: true, force: true })
    } catch {
      // What cannot be removed stays; the next start tries again.
    }
  }
}

/**
 * Online SQLite snapshot of the live database, checked for corruption. Call cleanup() after.
 * `holder` is the bootstrap token the daemon holds: it goes into the snapshot's `auth.json`
 * when the file in the home names another one (a tool that put an old copy back).
 */
export function createBackupSnapshot(db: BazilionDb, holder?: string): Promise<BackupSnapshot> {
  const snapshot = snapshotTail.then(() => takeSnapshot(db, holder))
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
function captureAuthFile(
  snapshot: DatabaseSync,
  authFile: string,
  into: string,
  holder: string | undefined,
): boolean {
  const { next, ...held } = JSON.parse(readFileSync(authFile, 'utf8')) as Record<string, unknown>
  const holds = (token: unknown): token is string =>
    typeof token === 'string' &&
    token.length > 0 &&
    snapshot.prepare(BOOTSTRAP_ROW).get(webTokenRepo.hashToken(token)) !== undefined
  const token = [held.token, next, holder].find(holds)
  if (token === undefined) return false
  writeFileSync(into, `${JSON.stringify({ ...held, token }, null, 2)}\n`, { mode: 0o600 })
  return true
}

/**
 * Work in progress belongs to the daemon that runs it, not to a backup: the turns that ran when
 * it was taken, and what Agents had asked the owner then, are left out. A home restored from it
 * starts with its Agents free, and goes on with nothing of that day (BAZ-161, BAZ-162); what a
 * turn had written until then is in its conversation.
 */
function leaveRunningWorkOut(file: string): void {
  const snapshot = new DatabaseSync(file)
  try {
    snapshot.exec('DELETE FROM running_turns; DELETE FROM waiting_asks;')
    // In the file itself, not in a journal beside it: the archive takes the file alone.
    snapshot.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  } finally {
    snapshot.close()
  }
}

async function takeSnapshot(db: BazilionDb, holder?: string): Promise<BackupSnapshot> {
  const directory = mkdtempSync(join(tmpdir(), snapshotPrefix(db.home)))
  snapshotDirs.add(directory)
  // The archive takes the results' files from the home: a result removed after the snapshot
  // keeps its file until the archive is read.
  const release = resultRepo.keepFilesWhileRead(db)
  const cleanup = () => {
    snapshotDirs.delete(directory)
    rmSync(directory, { recursive: true, force: true })
    release()
  }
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
      leaveRunningWorkOut(database)
      const snapshot = new DatabaseSync(database, { readOnly: true })
      try {
        const check = snapshot.prepare('PRAGMA integrity_check').get()
        if (check?.integrity_check !== 'ok') {
          throw new Error(`SQLite snapshot failed integrity_check: ${check?.integrity_check}`)
        }
        if (authFile === null || captureAuthFile(snapshot, liveAuth, authFile, holder)) break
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
 * out: the live database and its journals, the live `auth.json`, the pidfile and the port file,
 * memory's search index (made again from the notes), browser profiles (they hold site logins)
 * and the requests to the model Developer tools recorded.
 */
export function createBackupArchive(paths: Paths, snapshot: BackupSnapshot) {
  const snapshotPath = resolve(snapshot.database)
  const authPath = snapshot.authFile === null ? null : resolve(snapshot.authFile)
  const archive = create(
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
          entry === DAEMON_PORT_FILE ||
          // The search index, made again from the notes at the next start.
          /^memory\/\.search\.sqlite/.test(entry) ||
          // The requests Developer tools recorded are a developer's record, not the home's work.
          /^agents\/[^/]+\/requests(\/|$)/.test(entry) ||
          entry === 'browsers' ||
          entry.startsWith('browsers/') ||
          // Copies a worker made for deliver_file, not yet saved as results.
          entry === 'results/incoming' ||
          entry.startsWith('results/incoming/') ||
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
  // tar raises an error for each file it cannot read (one that went away, one its owner may not
  // read), whenever it meets it: also while nobody is reading the archive, and after its reader
  // has given up. An `error` event that nobody hears ends the daemon, so one listener stays for
  // the archive's whole life and keeps what went wrong.
  archive.on('error', (error: unknown) => {
    if (!archiveFailures.has(archive))
      archiveFailures.set(archive, error instanceof Error ? error : new Error(String(error)))
  })
  return archive
}

const archiveFailures = new WeakMap<object, Error>()

/**
 * What went wrong while `archive` was made, if anything did. Whoever reads an archive to its
 * end asks this before keeping it: tar may go on after a file it could not read, and such an
 * archive is not whole.
 */
export function backupArchiveFailure(archive: object): Error | undefined {
  return archiveFailures.get(archive)
}
