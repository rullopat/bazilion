// Scheduled backups (BAZ-117): when one is due, what a run writes and removes, what the settings
// refuse, and how a failure is said and made good.

import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import type { BackupStatus, HealthReport, ScheduledArchive } from '@bazilion/api-types'
import { Decrypter, generateIdentity, identityToRecipient } from 'age-encryption'
import { create, list } from 'tar'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openConfig } from '../../src/core/index.ts'
import { BACKUP_SETTINGS, readBackupSettings } from '../../src/lib/backup-settings.ts'
import {
  _resetScheduledBackupsForTest,
  archiveCheck,
  LOOK_MS,
  listScheduled,
  lookForBackup,
  makeScheduledBackup,
  nextBackupAt,
  parseScheduledName,
  scheduledBackupFailure,
  scheduledName,
  startScheduledBackups,
  stopScheduledBackups,
} from '../../src/lib/scheduled-backup.ts'
import { configRouter } from '../../src/routes/config.ts'
import { miscRouter } from '../../src/routes/misc.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { expectMode } from '../expect-mode.ts'

let env: TestEnv
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: 'test-only' }),
}))
// A test may hand the run another archive than the home's: one that ends early, or never.
// It also counts the archives made, and may say that tar could not read a file of one.
const archive = vi.hoisted(() => ({
  instead: null as (() => unknown) | null,
  made: 0,
  failed: null as Error | null,
}))
vi.mock('../../src/lib/backup.ts', async (original) => {
  const real = await original<typeof import('../../src/lib/backup.ts')>()
  return {
    ...real,
    createBackupArchive: (...args: Parameters<typeof real.createBackupArchive>) => {
      archive.made++
      return archive.instead ? archive.instead() : real.createBackupArchive(...args)
    },
    backupArchiveFailure: (made: object) => archive.failed ?? real.backupArchiveFailure(made),
  }
})

const DAY = 24 * 60 * 60 * 1_000
const T0 = Date.UTC(2026, 10, 30, 14, 22, 33)

/** The folder the archives go to: outside the home, and not there until a run makes it. */
let outside: string
let dir: string

beforeEach(() => {
  env = makeTestEnv()
  outside = mkdtempSync(join(tmpdir(), 'bazilion-scheduled-test-'))
  dir = join(outside, 'backups')
  archive.instead = null
  archive.made = 0
  archive.failed = null
  for (const name of BACKUP_SETTINGS) vi.stubEnv(name, undefined)
})
afterEach(async () => {
  await _resetScheduledBackupsForTest()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  env.cleanup()
  rmSync(outside, { recursive: true, force: true })
})

function configure(values: Record<string, string>): void {
  const config = openConfig(env.db)
  for (const [name, value] of Object.entries(values)) config.set(name, value)
}

const json = (method: string, body: unknown) => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
const put = (values: Record<string, string>) =>
  configRouter.request('/fields', json('PUT', { values }))
const putOne = (envVar: string, value: string) =>
  configRouter.request(`/fields/${envVar}`, json('PUT', { value }))
const refusal = async (response: Response) =>
  (await response.json()) as { error: string; errors?: Record<string, string> }
const status = async () =>
  (await (await miscRouter.request('/backup/status')).json()) as BackupStatus
const names = () => listScheduled(dir).map((entry: ScheduledArchive) => entry.file)

/** Wait for something the daemon does by itself: no look is asked for meanwhile. */
async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (await check()) return
    await delay(10)
  }
  throw new Error(`still not after 5 s: ${what}`)
}

/** The snapshot folders of this home still in the temporary folder (lib/backup.ts names them). */
function snapshotsLeft(): string[] {
  const prefix = `bazilion-backup-${createHash('sha256').update(env.paths.home).digest('hex').slice(0, 12)}-`
  return readdirSync(tmpdir()).filter((name) => name.startsWith(prefix))
}

/** The paths in a tar.gz. */
async function entries(file: string): Promise<string[]> {
  const paths: string[] = []
  await list({ file, strict: true, onReadEntry: (entry) => paths.push(entry.path) })
  return paths
}

/** A small archive of its own, whole, as bytes. */
async function smallArchive(): Promise<Buffer> {
  const source = mkdtempSync(join(outside, 'source-'))
  // Not compressible, so that half of the archive is well short of its end.
  writeFileSync(
    join(source, 'notes.bin'),
    Buffer.from(Array.from({ length: 64_000 }, (_, i) => (i * 7919) % 251)),
  )
  const chunks: Buffer[] = []
  for await (const chunk of create({ cwd: source, gzip: true, portable: true }, ['.']))
    chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

test('a scheduled archive is named by its UTC time, and no other name is taken for one', () => {
  expect(scheduledName(T0, false)).toBe('bazilion-scheduled-2026-11-30T142233Z.tar.gz')
  expect(scheduledName(T0, true)).toBe('bazilion-scheduled-2026-11-30T142233Z.tar.gz.age')
  expect(parseScheduledName(scheduledName(T0, false))).toEqual({ at: T0, encrypted: false })
  expect(parseScheduledName(scheduledName(T0, true))).toEqual({ at: T0, encrypted: true })
  // Names sort as their times do.
  expect(scheduledName(T0, false) < scheduledName(T0 + 1_000, false)).toBe(true)
  for (const other of [
    // What `bazilion backup create` and the download write.
    'bazilion-backup-2026-11-30.tar.gz',
    'bazilion-scheduled-2026-11-30T142233Z.tar.gz.partial',
    'bazilion-scheduled-2026-11-30T142233Z.tar.gz.age.partial',
    'bazilion-scheduled-2026-11-30T142233Z.tar.gz.bak',
    'copy of bazilion-scheduled-2026-11-30T142233Z.tar.gz',
    'bazilion-scheduled-2026-13-30T142233Z.tar.gz',
    'bazilion-scheduled-2026-11-30T252233Z.tar.gz',
    'bazilion-scheduled-2026-11-30T14:22:33Z.tar.gz',
    'bazilion-scheduled-2026-11-30.tar.gz',
  ])
    expect(parseScheduledName(other), other).toBeNull()
})

test('a backup is due with none in the folder, a period after the newest, and never by one dated ahead', () => {
  const at = (time: number): ScheduledArchive => ({
    file: scheduledName(time, false),
    at: time,
    bytes: 1,
    encrypted: false,
  })
  expect(nextBackupAt([], 'daily', T0)).toBe(T0)
  expect(nextBackupAt([at(T0 - DAY + 1), at(T0 - 3 * DAY)], 'daily', T0)).toBe(T0 + 1)
  expect(nextBackupAt([at(T0 - DAY)], 'daily', T0)).toBe(T0)
  expect(nextBackupAt([at(T0 - 2 * DAY)], 'daily', T0)).toBeLessThan(T0)
  expect(nextBackupAt([at(T0 - 2 * DAY)], 'weekly', T0)).toBe(T0 + 5 * DAY)
  expect(nextBackupAt([at(T0 - 7 * DAY)], 'weekly', T0)).toBe(T0)
  // The clock was set back: an archive from "tomorrow" is not the last backup.
  expect(nextBackupAt([at(T0 + DAY)], 'daily', T0)).toBe(T0)
  expect(nextBackupAt([at(T0 + DAY), at(T0 - 1_000)], 'daily', T0)).toBe(T0 - 1_000 + DAY)
})

test('a look makes the first backup at once, closed to others, and none again until a day has passed', async () => {
  configure({ BAZILION_BACKUP_SCHEDULE: 'daily', BAZILION_BACKUP_DIR: dir })
  await lookForBackup(T0)

  expect(readdirSync(dir)).toEqual(['bazilion-scheduled-2026-11-30T142233Z.tar.gz'])
  expectMode(dir, 0o700)
  const file = join(dir, 'bazilion-scheduled-2026-11-30T142233Z.tar.gz')
  expectMode(file, 0o600)
  // The database is the snapshot, under its name in a home.
  expect(await entries(file)).toEqual(expect.arrayContaining(['./bazilion.db', './teams/']))
  expect(scheduledBackupFailure()).toBeNull()
  // The copy of the database made for the archive is gone from the temporary folder.
  expect(snapshotsLeft()).toEqual([])

  await lookForBackup(T0 + DAY - 1)
  expect(names()).toHaveLength(1)
  await lookForBackup(T0 + DAY)
  expect(names()).toEqual([
    'bazilion-scheduled-2026-12-01T142233Z.tar.gz',
    'bazilion-scheduled-2026-11-30T142233Z.tar.gz',
  ])
})

test('a weekly schedule waits a week, and off makes none', async () => {
  configure({ BAZILION_BACKUP_SCHEDULE: 'weekly', BAZILION_BACKUP_DIR: dir })
  await lookForBackup(T0)
  await lookForBackup(T0 + 6 * DAY)
  expect(names()).toHaveLength(1)
  await lookForBackup(T0 + 7 * DAY)
  expect(names()).toHaveLength(2)

  configure({ BAZILION_BACKUP_SCHEDULE: 'off' })
  await lookForBackup(T0 + 30 * DAY)
  expect(names()).toHaveLength(2)
})

test('only the newest are kept, and nothing else in the folder is touched', async () => {
  mkdirSync(dir)
  const others = [
    'bazilion-backup-2026-01-01.tar.gz',
    'notes.txt',
    'bazilion-scheduled-2026-13-30T142233Z.tar.gz',
    'bazilion-scheduled-2026-01-01T000000Z.tar.gz.bak',
  ]
  for (const name of others) writeFileSync(join(dir, name), 'mine')
  mkdirSync(join(dir, 'bazilion-scheduled-2020-01-01T000000Z.tar.gz'))
  configure({
    BAZILION_BACKUP_SCHEDULE: 'daily',
    BAZILION_BACKUP_DIR: dir,
    BAZILION_BACKUP_KEEP: '2',
  })

  for (let day = 0; day < 4; day++) await lookForBackup(T0 + day * DAY)
  expect(names()).toEqual([
    'bazilion-scheduled-2026-12-03T142233Z.tar.gz',
    'bazilion-scheduled-2026-12-02T142233Z.tar.gz',
  ])
  for (const name of others) expect(readFileSync(join(dir, name), 'utf8'), name).toBe('mine')
  expect(existsSync(join(dir, 'bazilion-scheduled-2020-01-01T000000Z.tar.gz'))).toBe(true)

  // Plain and encrypted ones are counted together.
  configure({ BAZILION_BACKUP_RECIPIENT: await identityToRecipient(await generateIdentity()) })
  await lookForBackup(T0 + 4 * DAY)
  expect(names()).toEqual([
    'bazilion-scheduled-2026-12-04T142233Z.tar.gz.age',
    'bazilion-scheduled-2026-12-03T142233Z.tar.gz',
  ])
})

test('what a killed daemon left unfinished is removed, and a partial file of another name stays', async () => {
  mkdirSync(dir)
  const left = [
    'bazilion-scheduled-2026-11-29T142233Z.tar.gz.partial',
    'bazilion-scheduled-2026-11-28T142233Z.tar.gz.age.partial',
  ]
  for (const name of left) writeFileSync(join(dir, name), 'half')
  writeFileSync(join(dir, 'movie.mkv.partial'), 'mine')
  writeFileSync(join(dir, 'bazilion-backup-2026-11-29.tar.gz.partial'), 'mine')
  configure({ BAZILION_BACKUP_SCHEDULE: 'daily', BAZILION_BACKUP_DIR: dir })

  await lookForBackup(T0)
  expect(readdirSync(dir).sort()).toEqual([
    'bazilion-backup-2026-11-29.tar.gz.partial',
    'bazilion-scheduled-2026-11-30T142233Z.tar.gz',
    'movie.mkv.partial',
  ])
})

test('an encrypted archive opens with its identity alone and holds the database', async () => {
  const identity = await generateIdentity()
  configure({
    BAZILION_BACKUP_SCHEDULE: 'daily',
    BAZILION_BACKUP_DIR: dir,
    BAZILION_BACKUP_RECIPIENT: await identityToRecipient(identity),
  })
  await lookForBackup(T0)

  const file = join(dir, 'bazilion-scheduled-2026-11-30T142233Z.tar.gz.age')
  expect(readdirSync(dir)).toEqual(['bazilion-scheduled-2026-11-30T142233Z.tar.gz.age'])
  expectMode(file, 0o600)
  const sealed = readFileSync(file)
  expect(sealed.subarray(0, 22).toString()).toBe('age-encryption.org/v1\n')

  const stranger = new Decrypter()
  stranger.addIdentity(await generateIdentity())
  await expect(stranger.decrypt(sealed)).rejects.toThrow()

  const owner = new Decrypter()
  owner.addIdentity(identity)
  const plain = join(outside, 'opened.tar.gz')
  writeFileSync(plain, await owner.decrypt(sealed))
  expect(await entries(plain)).toContain('./bazilion.db')
})

test('a folder in the home is refused when saved, and never written to when the environment names it', async () => {
  const inside = join(env.home, 'backups')
  symlinkSync(env.home, join(outside, 'link'))
  for (const response of [
    await put({ BAZILION_BACKUP_SCHEDULE: 'daily', BAZILION_BACKUP_DIR: inside }),
    await putOne('BAZILION_BACKUP_DIR', inside),
    await putOne('BAZILION_BACKUP_DIR', env.home),
    await putOne('BAZILION_BACKUP_DIR', join(env.paths.home, 'teams', 'test-team', 'deep', 'down')),
    // Through a link, it is the home all the same.
    await putOne('BAZILION_BACKUP_DIR', join(outside, 'link', 'backups')),
  ]) {
    expect(response.status).toBe(400)
    expect((await refusal(response)).error).toMatch(
      /BAZILION_BACKUP_DIR must be outside the Bazilion home/,
    )
  }
  expect(openConfig(env.db).get('BAZILION_BACKUP_DIR')).toBeUndefined()
  expect(openConfig(env.db).get('BAZILION_BACKUP_SCHEDULE')).toBeUndefined()
  // A folder beside the home, or one that holds it, is not in it.
  expect((await putOne('BAZILION_BACKUP_DIR', `${env.home}-backups`)).status).toBe(200)
  expect((await putOne('BAZILION_BACKUP_DIR', join(env.home, '..'))).status).toBe(200)

  vi.stubEnv('BAZILION_BACKUP_DIR', inside)
  vi.stubEnv('BAZILION_BACKUP_SCHEDULE', 'daily')
  await lookForBackup(T0)
  expect(existsSync(inside)).toBe(false)
  expect(scheduledBackupFailure()?.message).toMatch(/is inside the Bazilion home/)
})

test('a mistyped recipient is refused when saved, and a folder must be a full path', async () => {
  const recipient = await identityToRecipient(await generateIdentity())
  const mistyped = `${recipient.slice(0, -1)}${recipient.endsWith('q') ? 'p' : 'q'}`
  for (const value of [mistyped, 'age1', 'me@example.com', 'AGE-SECRET-KEY-1ABC']) {
    const response = await putOne('BAZILION_BACKUP_RECIPIENT', value)
    expect(response.status, value).toBe(400)
    expect((await refusal(response)).error).toBe(
      'BAZILION_BACKUP_RECIPIENT is not an age recipient (age1…)',
    )
  }
  expect(openConfig(env.db).get('BAZILION_BACKUP_RECIPIENT')).toBeUndefined()
  expect((await putOne('BAZILION_BACKUP_RECIPIENT', ` ${recipient} `)).status).toBe(200)
  expect(openConfig(env.db).get('BAZILION_BACKUP_RECIPIENT')).toBe(recipient)

  for (const value of ['backups', '~/backups', './backups']) {
    const response = await putOne('BAZILION_BACKUP_DIR', value)
    expect(response.status, value).toBe(400)
    expect((await refusal(response)).error).toMatch(/must be the full path of a folder/)
  }
  expect((await putOne('BAZILION_BACKUP_KEEP', '0')).status).toBe(400)
  expect((await putOne('BAZILION_BACKUP_SCHEDULE', 'hourly')).status).toBe(400)

  // One the daemon's environment names was never checked: the run fails, and writes no plain
  // archive in its place.
  configure({ BAZILION_BACKUP_SCHEDULE: 'daily', BAZILION_BACKUP_DIR: dir })
  vi.stubEnv('BAZILION_BACKUP_RECIPIENT', mistyped)
  await lookForBackup(T0)
  expect(scheduledBackupFailure()?.message).toBe(
    'BAZILION_BACKUP_RECIPIENT is not an age recipient (age1…)',
  )
  expect(existsSync(dir)).toBe(false)
})

test('the schedule cannot be on without a folder', async () => {
  const alone = await putOne('BAZILION_BACKUP_SCHEDULE', 'daily')
  expect(alone.status).toBe(400)
  expect((await refusal(alone)).error).toMatch(/^BAZILION_BACKUP_DIR is needed for a schedule/)

  // On the card the folder says so, and nothing of the save is stored.
  const together = await put({ BAZILION_BACKUP_SCHEDULE: 'weekly', BAZILION_BACKUP_KEEP: '3' })
  expect(together.status).toBe(400)
  expect(Object.keys((await refusal(together)).errors ?? {})).toEqual(['BAZILION_BACKUP_DIR'])
  expect(openConfig(env.db).get('BAZILION_BACKUP_KEEP')).toBeUndefined()

  expect((await put({ BAZILION_BACKUP_SCHEDULE: 'weekly', BAZILION_BACKUP_DIR: dir })).status).toBe(
    200,
  )
  const cleared = await put({ BAZILION_BACKUP_DIR: '' })
  expect(cleared.status).toBe(400)
  expect((await refusal(cleared)).errors?.BAZILION_BACKUP_DIR).toMatch(/cannot be removed while/)
  const removed = await configRouter.request('/fields/BAZILION_BACKUP_DIR', { method: 'DELETE' })
  expect(removed.status).toBe(400)
  expect(openConfig(env.db).get('BAZILION_BACKUP_DIR')).toBe(dir)

  // Off first, then the folder may go; and a folder alone is no schedule.
  expect((await put({ BAZILION_BACKUP_SCHEDULE: 'off', BAZILION_BACKUP_DIR: '' })).status).toBe(200)
  expect((await putOne('BAZILION_BACKUP_DIR', dir)).status).toBe(200)
  // A folder the daemon's environment names counts.
  expect((await put({ BAZILION_BACKUP_DIR: '' })).status).toBe(200)
  vi.stubEnv('BAZILION_BACKUP_DIR', dir)
  expect((await putOne('BAZILION_BACKUP_SCHEDULE', 'daily')).status).toBe(200)
})

/** The health report of a home whose files are all there, so that only the backup can fail it. */
async function health(): Promise<HealthReport> {
  writeFileSync(env.paths.db, '')
  writeFileSync(env.paths.authFile, '{}')
  try {
    return (await (await miscRouter.request('/health/details')).json()) as HealthReport
  } finally {
    rmSync(env.paths.db)
    rmSync(env.paths.authFile)
  }
}

test('a failed run is said in health, never prunes, is tried again, and is gone with the next that works', async () => {
  expect(await health()).toMatchObject({ ok: true, backup: { schedule: 'off', failure: null } })

  // Two old archives and room for one: a run that works would remove the older.
  mkdirSync(dir)
  const old = [scheduledName(T0 - 3 * DAY, false), scheduledName(T0 - 2 * DAY, false)]
  for (const name of old) writeFileSync(join(dir, name), 'old')
  configure({
    BAZILION_BACKUP_SCHEDULE: 'daily',
    BAZILION_BACKUP_DIR: dir,
    BAZILION_BACKUP_KEEP: '1',
  })
  archive.instead = () =>
    new Readable({
      read() {
        this.destroy(new Error('the disk is full'))
      },
    })

  await lookForBackup(T0)
  expect(readdirSync(dir).sort()).toEqual(old)
  expect(scheduledBackupFailure()).toEqual({ at: T0, message: 'the disk is full' })
  const failed = await health()
  expect(failed.ok).toBe(false)
  expect(failed.problems).toEqual(['The scheduled backup failed: the disk is full'])
  expect(failed.backup).toEqual({ schedule: 'daily', failure: 'the disk is full' })
  expect((await status()).failure).toEqual({ at: T0, message: 'the disk is full' })

  // Still due, so the next look tries again.
  await lookForBackup(T0 + LOOK_MS)
  expect(scheduledBackupFailure()?.at).toBe(T0 + LOOK_MS)

  archive.instead = null
  await lookForBackup(T0 + 2 * LOOK_MS)
  expect(names()).toEqual([scheduledName(T0 + 2 * LOOK_MS, false)])
  expect(scheduledBackupFailure()).toBeNull()
  expect(await health()).toMatchObject({ ok: true, problems: [], backup: { failure: null } })
})

test('a folder that cannot be made fails the run, and switching the schedule off says no more of it', async () => {
  writeFileSync(join(outside, 'file'), 'not a folder')
  configure({
    BAZILION_BACKUP_SCHEDULE: 'daily',
    BAZILION_BACKUP_DIR: join(outside, 'file', 'backups'),
  })
  await lookForBackup(T0)
  expect(scheduledBackupFailure()?.message).toMatch(/ENOTDIR|EEXIST/)

  configure({ BAZILION_BACKUP_SCHEDULE: 'off' })
  await lookForBackup(T0 + 1)
  expect(scheduledBackupFailure()).toBeNull()
})

test('an archive that ends early is not kept', async () => {
  const whole = await smallArchive()
  const through = async (bytes: Buffer): Promise<Buffer> => {
    const out: Buffer[] = []
    await pipeline(Readable.from([bytes]), archiveCheck(), async (chunks) => {
      for await (const chunk of chunks) out.push(chunk as Buffer)
    })
    return Buffer.concat(out)
  }
  expect((await through(whole)).equals(whole)).toBe(true)
  await expect(through(whole.subarray(0, whole.length / 2))).rejects.toThrow()
  await expect(through(Buffer.from('not an archive at all'))).rejects.toThrow()

  // In a run, plain or encrypted: no file of it stays.
  configure({ BAZILION_BACKUP_SCHEDULE: 'daily', BAZILION_BACKUP_DIR: dir })
  archive.instead = () => Readable.from([whole.subarray(0, whole.length / 2)])
  await lookForBackup(T0)
  expect(readdirSync(dir)).toEqual([])
  expect(scheduledBackupFailure()).not.toBeNull()

  configure({ BAZILION_BACKUP_RECIPIENT: await identityToRecipient(await generateIdentity()) })
  await lookForBackup(T0 + 1)
  expect(readdirSync(dir)).toEqual([])
  expect(scheduledBackupFailure()?.at).toBe(T0 + 1)

  archive.instead = () => Readable.from([whole])
  await lookForBackup(T0 + 2)
  expect(readdirSync(dir)).toHaveLength(1)
  expect(scheduledBackupFailure()).toBeNull()
})

test('a setting stored through the API is acted on at once, one stored behind it at the next look', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  startScheduledBackups()
  await lookForBackup()
  expect(existsSync(dir)).toBe(false)

  // As the card saves it, or `bazilion config set`: no restart, no wait, nobody asking.
  const written = (folder: string) => async () =>
    listScheduled(folder).length === 1 && !(await status()).running
  expect((await put({ BAZILION_BACKUP_SCHEDULE: 'daily', BAZILION_BACKUP_DIR: dir })).status).toBe(
    200,
  )
  await until(written(dir), 'the first backup after the schedule was saved')

  // Another folder is an empty one: its first backup is made at once too.
  const other = join(outside, 'other')
  expect((await putOne('BAZILION_BACKUP_DIR', other)).status).toBe(200)
  await until(written(other), 'the first backup in another folder')

  // Stored without the daemon being told: the timer finds it, and not before.
  const third = join(outside, 'third')
  configure({ BAZILION_BACKUP_DIR: third })
  await delay(50)
  expect(existsSync(third)).toBe(false)
  vi.advanceTimersByTime(LOOK_MS - 1)
  await delay(50)
  expect(existsSync(third)).toBe(false)
  vi.advanceTimersByTime(1)
  await until(written(third), 'the backup the timer found due')
})

test('two looks at once make one backup', async () => {
  configure({ BAZILION_BACKUP_SCHEDULE: 'daily', BAZILION_BACKUP_DIR: dir })
  await Promise.all([lookForBackup(T0), lookForBackup(T0 + 1_000), lookForBackup(T0 + 2_000)])
  expect(names()).toEqual([scheduledName(T0, false)])
  expect(scheduledBackupFailure()).toBeNull()
})

test('stopping ends a run and leaves nothing unfinished behind', async () => {
  configure({ BAZILION_BACKUP_SCHEDULE: 'daily', BAZILION_BACKUP_DIR: dir })
  const whole = await smallArchive()
  let sent = false
  // An archive that starts and then never goes on.
  archive.instead = () =>
    new Readable({
      read() {
        if (sent) return
        sent = true
        this.push(whole.subarray(0, 1_000))
      },
    })
  const look = lookForBackup(T0)
  for (let i = 0; i < 200 && !existsSync(dir); i++) await delay(10)
  for (let i = 0; i < 200 && readdirSync(dir).length === 0; i++) await delay(10)
  expect(readdirSync(dir)).toEqual([`${scheduledName(T0, false)}.partial`])
  expect((await status()).running).toBe(true)

  await stopScheduledBackups()
  await look
  expect(readdirSync(dir)).toEqual([])
  // A daemon that stops has not failed: the next one makes the backup.
  expect(scheduledBackupFailure()).toBeNull()
  expect(snapshotsLeft()).toEqual([])
})

test('a setting changed while a run is being written is looked at when that run is over', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  startScheduledBackups()
  const whole = await smallArchive()
  let go: (() => void) | null = null
  let held = true
  // The first archive waits half-way until it is let go; the ones after it are whole at once.
  archive.instead = () => {
    if (!held) return Readable.from([whole])
    let sent = false
    return new Readable({
      read() {
        if (sent) return
        sent = true
        this.push(whole.subarray(0, 1_000))
        go = () => {
          this.push(whole.subarray(1_000))
          this.push(null)
        }
      },
    })
  }
  expect((await put({ BAZILION_BACKUP_SCHEDULE: 'daily', BAZILION_BACKUP_DIR: dir })).status).toBe(
    200,
  )
  for (let i = 0; i < 200 && go === null; i++) await delay(10)

  const other = join(outside, 'other')
  expect((await putOne('BAZILION_BACKUP_DIR', other)).status).toBe(200)
  expect(existsSync(other)).toBe(false)
  held = false
  ;(go as unknown as () => void)()
  // The run that was on, in the folder it started with; then the one the change asked for,
  // without anybody asking again.
  await until(() => listScheduled(other).length === 1, 'the backup in the folder named meanwhile')
  expect(names()).toHaveLength(1)
})

test('an archive that is already there is never written over', async () => {
  configure({ BAZILION_BACKUP_SCHEDULE: 'daily', BAZILION_BACKUP_DIR: dir })
  const settings = readBackupSettings(env.db)
  const signal = new AbortController().signal
  expect(await makeScheduledBackup(settings, T0, signal)).toBe(scheduledName(T0, false))
  const first = readFileSync(join(dir, scheduledName(T0, false)))
  writeFileSync(join(env.home, 'later.txt'), 'written after the first backup')
  await expect(makeScheduledBackup(settings, T0, signal)).rejects.toThrow(/is already there/)
  expect(readFileSync(join(dir, scheduledName(T0, false))).equals(first)).toBe(true)
  expect(readdirSync(dir)).toEqual([scheduledName(T0, false)])
})

test('the status says what is there, what is next and why the last run failed', async () => {
  expect(await status()).toEqual({
    schedule: 'off',
    dir: null,
    keep: 7,
    encrypted: false,
    recipient: null,
    running: false,
    archives: [],
    nextAt: null,
    failure: null,
  })

  mkdirSync(dir)
  const last = Date.now() - 60_000
  writeFileSync(join(dir, scheduledName(last, true)), 'sealed')
  writeFileSync(join(dir, scheduledName(last - DAY, false)), 'older, plain')
  writeFileSync(join(dir, 'bazilion-backup-2026-11-30.tar.gz'), 'by hand')
  const recipient = await identityToRecipient(await generateIdentity())
  configure({
    BAZILION_BACKUP_SCHEDULE: 'weekly',
    BAZILION_BACKUP_DIR: dir,
    BAZILION_BACKUP_KEEP: '30',
    BAZILION_BACKUP_RECIPIENT: recipient,
  })
  const at = Math.floor(last / 1_000) * 1_000
  expect(await status()).toEqual({
    schedule: 'weekly',
    dir,
    keep: 30,
    encrypted: true,
    recipient,
    running: false,
    archives: [
      { file: scheduledName(last, true), at, bytes: 6, encrypted: true },
      { file: scheduledName(last - DAY, false), at: at - DAY, bytes: 12, encrypted: false },
    ],
    nextAt: at + 7 * DAY,
    failure: null,
  })

  // With the schedule off, the folder's archives are still listed.
  configure({ BAZILION_BACKUP_SCHEDULE: 'off' })
  expect(await status()).toMatchObject({ schedule: 'off', nextAt: null })
  expect((await status()).archives).toHaveLength(2)
})

// Root reads and writes whatever the rights say: these three need an ordinary user, and Windows
// keeps no modes to take the rights away with.
const ordinaryUser = process.platform !== 'win32' && process.getuid?.() !== 0

test.runIf(ordinaryUser)(
  'a folder that is there but cannot be written fails the run before anything of the home is read',
  async () => {
    mkdirSync(dir)
    chmodSync(dir, 0o555)
    mkdirSync(join(env.paths.teamsDir, 'test-team', 'work'), { recursive: true })
    writeFileSync(join(env.paths.teamsDir, 'test-team', 'work', 'notes.txt'), 'x'.repeat(200_000))
    configure({ BAZILION_BACKUP_DIR: dir, BAZILION_BACKUP_SCHEDULE: 'daily' })
    try {
      await lookForBackup(T0)
      expect(scheduledBackupFailure()?.message).toMatch(/EACCES|permission denied/)
      // No archive was made for a file that could not be opened: an archive nobody reads goes on
      // reading the home, into memory, and says its errors to nobody.
      expect(archive.made).toBe(0)
      // The daemon is still there a moment later, with nothing of the run left behind.
      await delay(300)
      expect(snapshotsLeft()).toEqual([])
    } finally {
      chmodSync(dir, 0o755)
    }
    // Made writable, the next look makes the backup.
    await lookForBackup(T0 + LOOK_MS)
    expect(scheduledBackupFailure()).toBeNull()
    expect(listScheduled(dir)).toHaveLength(1)
  },
)

test.runIf(ordinaryUser)(
  'files of the home that cannot be read fail the run, however many, and the daemon goes on',
  async () => {
    const work = join(env.paths.teamsDir, 'test-team', 'work')
    mkdirSync(work, { recursive: true })
    writeFileSync(join(work, 'fine.txt'), 'fine')
    // tar says each of them when it meets it, the later ones after the run has already failed.
    const locked = ['a', 'b', 'c'].map((name) => join(work, `locked-${name}`))
    for (const file of locked) {
      writeFileSync(file, 'x')
      chmodSync(file, 0o000)
    }
    configure({ BAZILION_BACKUP_DIR: dir, BAZILION_BACKUP_SCHEDULE: 'daily' })
    try {
      await lookForBackup(T0)
      await delay(400)
      expect(scheduledBackupFailure()?.message).toMatch(/EACCES|permission denied/)
      // Nothing is kept as a backup, finished or not, and the snapshot is gone.
      expect(readdirSync(dir)).toEqual([])
      expect(snapshotsLeft()).toEqual([])
    } finally {
      for (const file of locked) chmodSync(file, 0o644)
    }
    await lookForBackup(T0 + LOOK_MS)
    expect(scheduledBackupFailure()).toBeNull()
    expect(listScheduled(dir)).toHaveLength(1)
  },
)

test('an archive that ends after tar could not read a file is not kept, nor downloaded whole', async () => {
  configure({ BAZILION_BACKUP_DIR: dir, BAZILION_BACKUP_SCHEDULE: 'daily' })
  // tar may go on after such a file and end the archive as if nothing had happened.
  archive.failed = new Error("EACCES: permission denied, open 'teams/test-team/work/locked'")
  await lookForBackup(T0)
  expect(scheduledBackupFailure()?.message).toMatch(/EACCES: permission denied/)
  expect(readdirSync(dir)).toEqual([])
  expect(snapshotsLeft()).toEqual([])
  // The download of the same archive breaks off instead of ending.
  const response = await miscRouter.request('/backup')
  await expect(response.arrayBuffer()).rejects.toThrow()
  await delay(100)
  expect(snapshotsLeft()).toEqual([])

  archive.failed = null
  await lookForBackup(T0 + LOOK_MS)
  expect(scheduledBackupFailure()).toBeNull()
  expect(listScheduled(dir)).toHaveLength(1)
})

test('the home spelled in other capitals is still the home, where the volume ignores case', async () => {
  // The same folder under another spelling exists only on a volume that ignores case (a Mac's).
  const shouted = join(
    env.home.slice(0, env.home.lastIndexOf('/')),
    env.home.split('/').at(-1)?.toUpperCase() ?? '',
  )
  if (shouted === env.home || !existsSync(shouted)) return
  const response = await putOne('BAZILION_BACKUP_DIR', join(shouted, 'backups'))
  expect(response.status).toBe(400)
  expect((await refusal(response)).error).toMatch(
    /BAZILION_BACKUP_DIR must be outside the Bazilion home/,
  )
  // And a setting from the daemon's environment is never written to.
  vi.stubEnv('BAZILION_BACKUP_DIR', join(shouted, 'backups'))
  vi.stubEnv('BAZILION_BACKUP_SCHEDULE', 'daily')
  await lookForBackup(T0)
  expect(scheduledBackupFailure()?.message).toMatch(/inside the Bazilion home/)
  expect(existsSync(join(env.home, 'backups'))).toBe(false)
})

test('a folder in a project a Team works in is refused: its Agents would read the archives', async () => {
  const { registerTeam } = await import('../../src/core/index.ts')
  const project = join(outside, 'client-site')
  mkdirSync(project)
  registerTeam(env.db, { id: 'client', name: 'Client', link: project }, env.paths)
  for (const folder of [project, join(project, 'backups'), join(project, 'deep', 'down')]) {
    const response = await putOne('BAZILION_BACKUP_DIR', folder)
    expect(response.status).toBe(400)
    expect((await refusal(response)).error).toMatch(
      /BAZILION_BACKUP_DIR must be outside the folder the Team Client works in/,
    )
  }
  expect(openConfig(env.db).get('BAZILION_BACKUP_DIR')).toBeUndefined()
  // Beside the project is fine.
  expect((await putOne('BAZILION_BACKUP_DIR', `${project}-backups`)).status).toBe(200)

  // A Team linked to the folder after it was named: the next run refuses, and writes nothing.
  const later = join(outside, 'later')
  mkdirSync(later)
  configure({ BAZILION_BACKUP_DIR: join(later, 'backups'), BAZILION_BACKUP_SCHEDULE: 'daily' })
  registerTeam(env.db, { id: 'late', name: 'Late', link: later }, env.paths)
  await lookForBackup(T0)
  expect(scheduledBackupFailure()?.message).toMatch(/inside the folder the Team Late works in/)
  expect(existsSync(join(later, 'backups'))).toBe(false)
})
