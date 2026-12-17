// Scheduled backups (BAZ-117) from a terminal, against the real daemon: the settings are set
// with `bazilion config set`, the daemon acts on them without a restart, `backup status` says
// what is there, and `backup restore` opens what the schedule wrote.

import { randomUUID } from 'node:crypto'
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { BackupStatus, HealthReport } from '@bazilion/api-types'
import { generateIdentity, identityToRecipient } from 'age-encryption'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { openDb, resolvePaths, webTokenRepo } from '../../daemon/src/core/index.ts'
import { backupStatusLines } from '../src/commands/backup.ts'
import { backupDoctorLines } from '../src/commands/doctor.ts'
import { runCli } from './helpers.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

// The canonical temporary directory: on macOS /var is a link to /private/var.
const tmp = realpathSync(tmpdir())

let server: TestServer
let outside: string
beforeAll(async () => {
  server = await startTestServer({
    BAZILION_SCHEDULER: 'off',
    BAZILION_BROWSER_ENABLED: 'false',
    BAZILION_BACKUP_SCHEDULE: undefined,
    BAZILION_BACKUP_DIR: undefined,
    BAZILION_BACKUP_KEEP: undefined,
    BAZILION_BACKUP_RECIPIENT: undefined,
  })
  outside = mkdtempSync(join(tmp, 'bz-scheduled-cli-'))
})
afterAll(async () => {
  await server?.stop()
  rmSync(outside, { recursive: true, force: true })
})
beforeEach(() => server.reset())

const set = (name: string, value: string) => server.cli(['config', 'set', name, value])

async function status(): Promise<BackupStatus> {
  const answer = await server.cli(['backup', 'status', '--json'])
  expect(answer.exitCode, answer.stderr).toBe(0)
  return JSON.parse(answer.stdout) as BackupStatus
}

/** Wait for the daemon to have written `count` archives and to be at rest. */
async function written(count: number): Promise<BackupStatus> {
  for (let i = 0; i < 300; i++) {
    const now = await status()
    if (now.archives.length >= count && !now.running && !now.failure) return now
    await delay(100)
  }
  throw new Error(`no scheduled backup after 30 s: ${JSON.stringify(await status())}`)
}

test('a schedule set from a terminal makes an encrypted backup at once, and restore opens it', async () => {
  const marker = `scheduled-marker-${randomUUID()}`
  writeFileSync(join(server.home, 'scheduled-proof.txt'), marker)
  const live = openDb(resolvePaths(server.home).db)
  const device = webTokenRepo.create(live, 'preserved-device')
  live.close()
  const dir = join(outside, 'encrypted')
  const identity = await generateIdentity()
  const recipient = await identityToRecipient(identity)
  const mistyped = `${recipient.slice(0, -1)}${recipient.endsWith('x') ? 'y' : 'x'}`
  const identityFile = join(outside, 'identity.txt')
  writeFileSync(identityFile, `${identity}\n`, { mode: 0o600 })

  const before = await server.cli(['backup', 'status'])
  expect(before.exitCode, before.stderr).toBe(0)
  expect(before.stdout).toContain('schedule:   off')
  expect(before.stdout).toContain('bazilion config set BAZILION_BACKUP_SCHEDULE daily')

  // What the web refuses, the terminal is refused too, and nothing of it is stored.
  for (const [name, value, why] of [
    ['BAZILION_BACKUP_SCHEDULE', 'daily', /BAZILION_BACKUP_DIR is needed for a schedule/],
    ['BAZILION_BACKUP_DIR', join(server.home, 'backups'), /must be outside the Bazilion home/],
    ['BAZILION_BACKUP_DIR', 'backups', /must be the full path of a folder/],
    ['BAZILION_BACKUP_RECIPIENT', mistyped, /is not an age recipient/],
  ] as const) {
    const refused = await set(name, value)
    expect(refused.exitCode, `${name}=${value}`).not.toBe(0)
    expect(refused.stderr).toMatch(why)
  }
  expect(await status()).toMatchObject({ schedule: 'off', dir: null, archives: [] })

  for (const [name, value] of [
    ['BAZILION_BACKUP_DIR', dir],
    ['BAZILION_BACKUP_RECIPIENT', recipient],
    ['BAZILION_BACKUP_SCHEDULE', 'daily'],
  ] as const) {
    const stored = await set(name, value)
    expect(stored.exitCode, stored.stderr).toBe(0)
  }
  // No restart: the daemon heard the setting and the folder was empty.
  const after = await written(1)
  expect(after).toMatchObject({ schedule: 'daily', dir, keep: 7, encrypted: true, failure: null })
  const [archive] = after.archives
  expect(archive?.file).toMatch(/^bazilion-scheduled-.*Z\.tar\.gz\.age$/)
  expect(readdirSync(dir)).toEqual([archive?.file])
  expect(after.nextAt).toBe((archive?.at ?? 0) + 24 * 60 * 60 * 1_000)

  const shown = await server.cli(['backup', 'status'])
  expect(shown.stdout).toContain('schedule:   every day')
  expect(shown.stdout).toContain(`folder:     ${dir}`)
  expect(shown.stdout).toContain('keeps:      the 7 newest')
  expect(shown.stdout).toContain('encrypted:  yes')
  expect(shown.stdout).toContain(`last:       ${archive?.file}`)
  expect(shown.stdout).not.toContain('failed:')

  // The archive is what `backup restore` takes, with the identity alone.
  const sealed = readFileSync(join(dir, archive?.file ?? ''))
  expect(sealed.includes(Buffer.from(marker))).toBe(false)
  const target = join(outside, 'restored')
  const refused = await runCli(
    ['backup', 'restore', join(dir, archive?.file ?? ''), '--home', target],
    target,
  )
  expect(refused.exitCode).not.toBe(0)
  expect(refused.stderr).toContain('this backup is encrypted; pass --identity')
  const restored = await runCli(
    [
      'backup',
      'restore',
      join(dir, archive?.file ?? ''),
      '--identity',
      identityFile,
      '--home',
      target,
    ],
    target,
  )
  expect(restored.exitCode, restored.stderr).toBe(0)
  expect(readFileSync(join(target, 'scheduled-proof.txt'), 'utf8')).toBe(marker)
  const restoredDb = openDb(resolvePaths(target).db)
  expect(webTokenRepo.findActiveByToken(restoredDb, device.token)?.label).toBe('preserved-device')
  restoredDb.close()
})

test('a run that fails is said by status, health and doctor, and made good by naming a folder that works', async () => {
  writeFileSync(join(outside, 'a-file'), 'not a folder')
  const broken = join(outside, 'a-file', 'backups')
  expect((await set('BAZILION_BACKUP_DIR', broken)).exitCode).toBe(0)
  expect((await set('BAZILION_BACKUP_SCHEDULE', 'weekly')).exitCode).toBe(0)

  let failed = await status()
  for (let i = 0; i < 100 && !failed.failure; i++) {
    await delay(100)
    failed = await status()
  }
  expect(failed.failure?.message).toMatch(/ENOTDIR|EEXIST/)
  const shown = await server.cli(['backup', 'status'])
  expect(shown.stdout).toMatch(/failed: {5}.*(ENOTDIR|EEXIST)/)
  const health = async () =>
    (await (
      await fetch(`${server.url}/api/health/details`, {
        headers: { authorization: `Bearer ${server.token}` },
      })
    ).json()) as HealthReport
  expect(await health()).toMatchObject({ ok: false, backup: { schedule: 'weekly' } })
  expect((await health()).problems.join('\n')).toMatch(/^The scheduled backup failed: /)
  const doctor = await server.cli(['doctor'])
  expect(doctor.exitCode).toBe(1)
  expect(doctor.stdout).toMatch(/✗ scheduled backup \(weekly\) — .*(ENOTDIR|EEXIST)/)

  // Another folder is an empty one: the backup is made at once, and nothing fails any more.
  const dir = join(outside, 'plain')
  expect((await set('BAZILION_BACKUP_DIR', dir)).exitCode).toBe(0)
  const after = await written(1)
  expect(after).toMatchObject({ encrypted: false, failure: null })
  expect(after.archives[0]?.file).toMatch(/^bazilion-scheduled-.*Z\.tar\.gz$/)
  expect((await health()).ok).toBe(true)
  const healthy = await server.cli(['doctor'])
  expect(healthy.exitCode, healthy.stdout).toBe(0)
  expect(healthy.stdout).toContain('✓ scheduled backup (weekly)')
})

test('what status prints', () => {
  const now = Date.UTC(2026, 10, 30, 15, 0, 0)
  const at = Date.UTC(2026, 10, 30, 14, 22, 33)
  const base: BackupStatus = {
    schedule: 'daily',
    dir: '/mnt/backups/bazilion',
    keep: 7,
    encrypted: false,
    recipient: null,
    running: false,
    archives: [
      {
        file: 'bazilion-scheduled-2026-11-30T142233Z.tar.gz',
        at,
        bytes: 3 * 1024 ** 3,
        encrypted: false,
      },
      {
        file: 'bazilion-scheduled-2026-11-29T142233Z.tar.gz',
        at: at - 86_400_000,
        bytes: 1024 ** 3,
        encrypted: false,
      },
    ],
    nextAt: at + 86_400_000,
    failure: null,
  }
  expect(backupStatusLines(base, now)).toEqual([
    'schedule:   every day',
    'folder:     /mnt/backups/bazilion',
    'keeps:      the 7 newest',
    'encrypted:  no: each archive holds every stored credential',
    'last:       bazilion-scheduled-2026-11-30T142233Z.tar.gz  3.00 GiB  2026-11-30 14:22 UTC',
    'next:       2026-12-01 14:22 UTC',
    'archives:   2 (4.00 GiB)',
  ])
  expect(backupStatusLines({ ...base, archives: [], nextAt: now, running: false }, now)).toEqual(
    expect.arrayContaining(['last:       none yet', 'next:       due now']),
  )
  expect(backupStatusLines({ ...base, running: true }, now)).toContain(
    'next:       being written now',
  )
  expect(backupStatusLines({ ...base, failure: { at, message: 'the disk is full' } }, now)).toEqual(
    expect.arrayContaining([
      'failed:     2026-11-30 14:22 UTC: the disk is full',
      '            It is tried again by itself.',
    ]),
  )
  // Off, with the archives of an earlier schedule still in the folder.
  const off = backupStatusLines({ ...base, schedule: 'off', nextAt: null }, now)
  expect(off[0]).toBe('schedule:   off')
  expect(off).toContain(
    'last:       bazilion-scheduled-2026-11-30T142233Z.tar.gz  3.00 GiB  2026-11-30 14:22 UTC',
  )
  expect(off.join('\n')).not.toContain('next:')
  expect(off.at(-1)).toBe('  bazilion config set BAZILION_BACKUP_SCHEDULE daily')
  // Nothing set up at all.
  expect(
    backupStatusLines(
      { ...base, schedule: 'off', dir: null, archives: [], nextAt: null },
      now,
    ).slice(0, 3),
  ).toEqual(['schedule:   off', 'folder:     none named (BAZILION_BACKUP_DIR)', ''])
})

test('status against a daemon from before 0.71.0 says that it makes no backups by itself', async () => {
  // Such a daemon has the download at /api/backup and nothing under it.
  const older = createServer((_request, response) => {
    response.writeHead(404, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'not found' }))
  })
  await new Promise<void>((resolve) => older.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = older.address() as AddressInfo
    const answer = await runCli(['backup', 'status'], server.home, {
      BAZILION_SERVER: `http://127.0.0.1:${port}`,
      BAZILION_TOKEN: 'any',
    })
    expect(answer.exitCode).not.toBe(0)
    expect(answer.stderr).toContain(
      'this Bazilion makes no backups by itself: its daemon is older than 0.71.0',
    )
  } finally {
    await new Promise((resolve) => older.close(resolve))
  }
})

test('doctor names the scheduled backup, and says nothing of it for an older daemon', () => {
  expect(backupDoctorLines({})).toEqual([])
  expect(backupDoctorLines({ backup: { schedule: 'off', failure: null } })).toEqual([
    '  - scheduled backup (BAZILION_BACKUP_SCHEDULE=off): bazilion backup status',
  ])
  expect(backupDoctorLines({ backup: { schedule: 'daily', failure: null } })).toEqual([
    '  ✓ scheduled backup (daily)',
  ])
  expect(backupDoctorLines({ backup: { schedule: 'daily', failure: 'the disk is full' } })).toEqual(
    ['  ✗ scheduled backup (daily) — the disk is full'],
  )
})

test('a failure that names a file an Agent named cannot drive the terminal', () => {
  // tar says which file it could not read, and an Agent names the files of its Team.
  const message = "EACCES: permission denied, open 'teams/x/\u001b[2J\u001b]0;gone\u0007.txt'"
  const shown = [
    ...backupDoctorLines({ backup: { schedule: 'daily', failure: message } }),
    ...backupStatusLines(
      {
        schedule: 'daily',
        dir: '/mnt/backups',
        keep: 7,
        encrypted: false,
        recipient: null,
        running: false,
        archives: [],
        nextAt: 0,
        failure: { at: 0, message },
      },
      0,
    ),
  ].join('\n')
  expect(shown).toContain('permission denied')
  // No escape and no bell reaches the terminal.
  expect(shown).not.toContain('\u001b')
  expect(shown).not.toContain('\u0007')
})
