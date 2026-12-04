// Scheduled backups (BAZ-117): Bazilion makes the archive `bazilion backup create` downloads by
// itself, into a folder the owner names.
//
// - The folder is the record. A backup is due when the folder holds no scheduled archive, or its
//   newest one is older than the period: no table, no stored "last run". Switching the schedule
//   on, or naming another folder, therefore makes the first backup at once, and a computer that
//   slept catches up when it wakes.
// - A scheduled archive is called `bazilion-scheduled-<UTC time>.tar.gz` (`.age` when
//   encrypted). Pruning and the removal of what a killed daemon left touch files of exactly
//   that pattern and nothing else in the folder.
// - A run that fails is kept in memory, shown on the Backup card and in the health report, and
//   tried again at the next look. It never prunes.

import {
  closeSync,
  createWriteStream,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { join } from 'node:path'
import { PassThrough, Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import type { BackupSchedule, BackupStatus, ScheduledArchive } from '@bazilion/api-types'
import { Encrypter } from 'age-encryption'
import { list } from 'tar'
import { teamRepo } from '../core/index.ts'
import { backupArchiveFailure, createBackupArchive, createBackupSnapshot } from './backup.ts'
import {
  type BackupSettings,
  insideHome,
  readBackupSettings,
  teamFolderOf,
} from './backup-settings.ts'
import { getCtx } from './ctx.ts'

const DAY_MS = 24 * 60 * 60 * 1_000
const PERIOD_MS: Record<Exclude<BackupSchedule, 'off'>, number> = {
  daily: DAY_MS,
  weekly: 7 * DAY_MS,
}
/**
 * How often the runner looks whether a backup is due. It only shapes timing: how late a backup
 * may be made, how soon a setting stored behind the daemon's back is noticed (one changed
 * through the API is noticed at once), and how soon a failed run is tried again.
 */
export const LOOK_MS = 10 * 60 * 1_000

const SCHEDULED =
  /^bazilion-scheduled-(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(\d{2})Z\.tar\.gz(\.age)?$/
const PARTIAL = '.partial'

const two = (value: number) => String(value).padStart(2, '0')

/** The name of the archive made at `at`: its UTC time, sortable and without colons. */
export function scheduledName(at: number, encrypted: boolean): string {
  const date = new Date(at)
  const day = `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())}`
  const time = `${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}`
  return `bazilion-scheduled-${day}T${time}Z.tar.gz${encrypted ? '.age' : ''}`
}

/** When a scheduled archive was made, from its name; null for any other file. */
export function parseScheduledName(name: string): { at: number; encrypted: boolean } | null {
  const match = SCHEDULED.exec(name)
  if (!match) return null
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  const at = Date.UTC(year, month - 1, day, hour, minute, second)
  // A date that does not exist (a 13th month) is not a name this module wrote.
  return scheduledName(at, false) === name.replace(/\.age$/, '')
    ? { at, encrypted: match[7] !== undefined }
    : null
}

/** The scheduled archives in `dir`, the newest first; none when the folder is not there. */
export function listScheduled(dir: string): ScheduledArchive[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const archives: ScheduledArchive[] = []
  for (const file of names) {
    const parsed = parseScheduledName(file)
    if (!parsed) continue
    try {
      const stat = statSync(join(dir, file))
      if (stat.isFile()) archives.push({ file, ...parsed, bytes: stat.size })
    } catch {
      // Gone since the folder was read.
    }
  }
  return archives.sort((a, b) => b.at - a.at || b.file.localeCompare(a.file))
}

/**
 * When the next backup is due: a period after the newest archive, or `now` when there is none.
 * An archive dated after `now` (the clock was set back) does not count as the last one, or
 * nothing would be made until the clock caught up with it.
 */
export function nextBackupAt(
  archives: readonly ScheduledArchive[],
  schedule: Exclude<BackupSchedule, 'off'>,
  now: number,
): number {
  const last = archives.find((archive) => archive.at <= now)
  return last ? last.at + PERIOD_MS[schedule] : now
}

/** Remove what a daemon that was killed while writing left: scheduled archives never finished. */
function removeLeftovers(dir: string): void {
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(PARTIAL) || !parseScheduledName(name.slice(0, -PARTIAL.length))) continue
    rmSync(join(dir, name), { force: true })
  }
}

/** Keep the `keep` newest scheduled archives of `dir` and remove the older ones. */
export function pruneScheduled(dir: string, keep: number): string[] {
  const removed: string[] = []
  for (const archive of listScheduled(dir).slice(keep)) {
    rmSync(join(dir, archive.file))
    removed.push(archive.file)
  }
  return removed
}

/**
 * Passes a tar.gz through unchanged while reading it as an archive: the stream fails when the
 * archive is damaged or ends before its end, so that such a file is never kept as a backup.
 */
export function archiveCheck(): Transform {
  const parser = list({ strict: true })
  let failed: Error | null = null
  parser.on('error', (error: Error) => {
    failed ??= error
  })
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (!failed) parser.write(chunk)
      done(failed, chunk)
    },
    flush(done) {
      if (failed) return done(failed)
      let called = false
      const finish = () => {
        if (called) return
        called = true
        done(failed)
      }
      // A whole archive ends; a damaged one says so, and may then never end.
      parser.once('end', finish)
      parser.once('error', finish)
      parser.end()
    },
  })
}

/**
 * Write the archive to `partial`, which must not exist (never write into, or follow, a file
 * that is already there), checked as it passes, encrypted when `encrypter` is given. The file
 * is opened first: tar starts reading the home the moment an archive is made, so none is made
 * for a file that cannot be written. It is on the disk, not only handed to the system, before
 * this returns: the older archives are removed on the strength of it.
 */
async function writeArchive(
  makeArchive: () => ReturnType<typeof createBackupArchive>,
  partial: string,
  encrypter: Encrypter | null,
  signal: AbortSignal,
): Promise<void> {
  const file = createWriteStream(partial, { fd: openSync(partial, 'wx', 0o600), flush: true })
  let source: Readable | undefined
  try {
    source = archiveReadable(makeArchive())
    if (!encrypter) {
      await pipeline(source, archiveCheck(), file, { signal })
      return
    }
    // The plain archive is checked before it is encrypted: nothing here can read it afterwards.
    const plain = new PassThrough()
    const checked = pipeline(source, archiveCheck(), plain, { signal })
    // Its failure reaches the second pipeline through `plain`; it is awaited below.
    checked.catch(() => {})
    const encrypted = await encrypter.encrypt(
      Readable.toWeb(plain) as unknown as ReadableStream<Uint8Array>,
    )
    await Promise.all([
      checked,
      pipeline(Readable.fromWeb(encrypted as unknown as WebReadableStream), file, { signal }),
    ])
  } finally {
    // Whatever happened, tar stops reading the home and the file is closed.
    source?.destroy()
    file.destroy()
  }
}

/** Have the folder's own record of a renamed file on the disk, where the system can say so. */
function syncFolder(dir: string): void {
  try {
    const folder = openSync(dir, 'r')
    try {
      fsyncSync(folder)
    } finally {
      closeSync(folder)
    }
  } catch {
    // Not every file system syncs a folder; the archive itself is on the disk either way.
  }
}

/**
 * The archive as a stream that is read only as fast as it is written, and that ends at once when
 * it is destroyed: tar stops reading the home without the chunk it was waiting for.
 */
function archiveReadable(archive: ReturnType<typeof createBackupArchive>): Readable {
  const iterator = archive[Symbol.asyncIterator]()
  return new Readable({
    read() {
      iterator.next().then(
        (next) => {
          if (!next.done) {
            this.push(Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value))
            return
          }
          // tar may go on after a file it could not read: such an archive ends, and is not whole.
          const failure = backupArchiveFailure(archive)
          if (failure) this.destroy(failure)
          else this.push(null)
        },
        (error) => this.destroy(error instanceof Error ? error : new Error(String(error))),
      )
    },
    destroy(error, done) {
      archive.destroy()
      done(error)
    },
  })
}

/** `listScheduled`, for a run: a folder that cannot be read says so in plain words first. */
function scheduledIn(dir: string): ScheduledArchive[] {
  try {
    return listScheduled(dir)
  } catch (error) {
    throw new Error(`the folder cannot be read: ${reason(error)}`)
  }
}

/** Why a run cannot start with these settings, or null. */
function refusal(settings: BackupSettings, home: string): string | null {
  if (settings.dir === '') return 'no folder is named (BAZILION_BACKUP_DIR)'
  if (insideHome(home, settings.dir))
    return `the folder ${settings.dir} is inside the Bazilion home (${home})`
  // Looked at again at every run: a Team may have been linked to the folder since it was named.
  const { db, paths } = getCtx()
  const team = teamFolderOf(teamRepo.list(db, paths), settings.dir)
  if (team)
    return `the folder ${settings.dir} is inside the folder the Team ${team.name} works in (${team.path})`
  return null
}

/**
 * Make one scheduled backup now and prune the folder; resolves with the archive's name. The
 * snapshot is removed and no unfinished file is left, whatever happens.
 */
export async function makeScheduledBackup(
  settings: BackupSettings,
  now: number,
  signal: AbortSignal,
): Promise<string> {
  const { db, paths, authToken } = getCtx()
  const refused = refusal(settings, paths.home)
  if (refused) throw new Error(refused)
  // A recipient from the daemon's environment was never checked: fail before anything is read.
  const encrypter = settings.recipient ? new Encrypter() : null
  try {
    encrypter?.addRecipient(settings.recipient)
  } catch {
    throw new Error('BAZILION_BACKUP_RECIPIENT is not an age recipient (age1…)')
  }
  try {
    mkdirSync(settings.dir, { recursive: true, mode: 0o700 })
    removeLeftovers(settings.dir)
  } catch (error) {
    throw new Error(`the folder cannot be used: ${reason(error)}`)
  }

  const name = scheduledName(now, encrypter !== null)
  const file = join(settings.dir, name)
  if (existsSync(file)) throw new Error(`${name} is already there`)
  const partial = `${file}${PARTIAL}`
  const snapshot = await createBackupSnapshot(db, authToken)
  try {
    signal.throwIfAborted()
    try {
      await writeArchive(() => createBackupArchive(paths, snapshot), partial, encrypter, signal)
      renameSync(partial, file)
      syncFolder(settings.dir)
    } finally {
      rmSync(partial, { force: true })
    }
  } finally {
    snapshot.cleanup()
  }
  try {
    pruneScheduled(settings.dir, settings.keep)
  } catch (error) {
    throw new Error(
      `${name} was written, but an older archive could not be removed: ${reason(error)}`,
    )
  }
  return name
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface State {
  timer: NodeJS.Timeout | null
  running: Promise<void> | null
  abort: AbortController | null
  /** A setting changed while a run was being written: look again when it is over. */
  again: boolean
  failure: { at: number; message: string } | null
}

const KEY = Symbol.for('bazilion.scheduled-backup')

/** One per process, pinned like the live feed so a split bundle still shares it. */
function state(): State {
  const holder = globalThis as unknown as Record<symbol, State | undefined>
  holder[KEY] ??= { timer: null, running: null, abort: null, again: false, failure: null }
  return holder[KEY]
}

/**
 * Make a backup when one is due; resolves when the look, and the run it started or found, is
 * over. One run at a time. It never throws: a failure is kept for the status.
 */
export function lookForBackup(now: number = Date.now()): Promise<void> {
  const current = state()
  if (current.running) return current.running
  let settings: BackupSettings
  try {
    settings = readBackupSettings(getCtx().db)
    if (settings.schedule === 'off') {
      // Nothing is failing any more once nothing is asked for.
      current.failure = null
      return Promise.resolve()
    }
    // A folder that cannot be used is a failed run, said once per look.
    const refused = refusal(settings, getCtx().paths.home)
    if (!refused && nextBackupAt(scheduledIn(settings.dir), settings.schedule, now) > now)
      return Promise.resolve()
  } catch (error) {
    current.failure = { at: now, message: reason(error) }
    return Promise.resolve()
  }
  const abort = new AbortController()
  current.abort = abort
  current.running = makeScheduledBackup(settings, now, abort.signal)
    .then(
      () => {
        current.failure = null
      },
      (error) => {
        // A daemon that stops takes its run with it: the next start makes the backup.
        if (abort.signal.aborted) return
        current.failure = { at: now, message: reason(error) }
        console.warn(`scheduled backup: ${reason(error)}`)
      },
    )
    .finally(() => {
      current.running = null
      current.abort = null
      if (current.again) backupSettingsChanged()
    })
  return current.running
}

/**
 * A backup setting was stored: look now instead of at the next tick, when the runner runs. A
 * run being written is finished first, with the settings it started with.
 */
export function backupSettingsChanged(): void {
  const current = state()
  current.again = current.timer !== null && current.running !== null
  if (current.timer && !current.running) void lookForBackup()
}

/** Why the last run failed, while that has not been made good. */
export function scheduledBackupFailure(): { at: number; message: string } | null {
  return state().failure
}

/** What the Backup card and `bazilion backup status` show. */
export function scheduledBackupStatus(now: number = Date.now()): BackupStatus {
  const current = state()
  const settings = readBackupSettings(getCtx().db)
  let archives: ScheduledArchive[] = []
  if (settings.dir !== '') {
    try {
      archives = listScheduled(settings.dir)
    } catch {
      // A folder that cannot be read has nothing to show; a run says why.
    }
  }
  return {
    schedule: settings.schedule,
    dir: settings.dir === '' ? null : settings.dir,
    keep: settings.keep,
    encrypted: settings.recipient !== '',
    recipient: settings.recipient === '' ? null : settings.recipient,
    running: current.running !== null,
    archives,
    nextAt: settings.schedule === 'off' ? null : nextBackupAt(archives, settings.schedule, now),
    failure: current.failure,
  }
}

/** Start looking: now, and then every LOOK_MS. Starting again replaces the previous timer. */
export function startScheduledBackups(): { stop(): Promise<void> } {
  const current = state()
  if (current.timer) clearInterval(current.timer)
  current.timer = setInterval(() => void lookForBackup(), LOOK_MS)
  current.timer.unref()
  void lookForBackup()
  return { stop: stopScheduledBackups }
}

/** Stop looking, and end a run that is being written; resolves when nothing is left of it. */
export async function stopScheduledBackups(): Promise<void> {
  const current = state()
  if (current.timer) clearInterval(current.timer)
  current.timer = null
  current.abort?.abort()
  await current.running
}

/** Test-only. */
export async function _resetScheduledBackupsForTest(): Promise<void> {
  await stopScheduledBackups()
  const holder = globalThis as unknown as Record<symbol, State | undefined>
  holder[KEY] = undefined
}
