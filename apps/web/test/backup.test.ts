import type { BackupStatus } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import { archiveSize, keptLabel, lastBackupLabel, nextBackupLabel } from '../src/lib/backup.ts'
import { timeOfDay } from '../src/lib/message-time.ts'

// Local times, so that "Today" holds in whatever zone the tests run.
const NOW = new Date(2026, 10, 30, 15, 0, 0).getTime()
const AT = new Date(2026, 10, 30, 14, 22, 33).getTime()
const DAY = 86_400_000

const status: BackupStatus = {
  schedule: 'daily',
  dir: '/mnt/backups/bazilion',
  keep: 7,
  encrypted: false,
  recipient: null,
  running: false,
  archives: [],
  nextAt: NOW,
  failure: null,
}

test('an archive is sized up to gigabytes', () => {
  expect(archiveSize(512)).toBe('512 B')
  expect(archiveSize(2_048)).toBe('2.0 KB')
  expect(archiveSize(5 * 1024 ** 2)).toBe('5.0 MB')
  expect(archiveSize(3.5 * 1024 ** 3)).toBe('3.50 GB')
})

test('the last backup says when, how big and whether it is encrypted', () => {
  expect(lastBackupLabel(undefined, NOW)).toBe('None yet')
  const archive = {
    file: 'bazilion-scheduled-2026-11-30T142233Z.tar.gz',
    at: AT,
    bytes: 5 * 1024 ** 2,
    encrypted: false,
  }
  expect(lastBackupLabel(archive, NOW)).toBe(`Today, ${timeOfDay(AT)} · 5.0 MB`)
  expect(lastBackupLabel({ ...archive, encrypted: true, at: AT - DAY }, NOW)).toBe(
    `Yesterday, ${timeOfDay(AT)} · 5.0 MB · encrypted`,
  )
})

test('the next backup is a time, due now, being written, or nothing while off', () => {
  expect(nextBackupLabel({ ...status, schedule: 'off', nextAt: null }, NOW)).toBeNull()
  expect(nextBackupLabel(status, NOW)).toBe('Due now')
  expect(nextBackupLabel({ ...status, nextAt: NOW - DAY }, NOW)).toBe('Due now')
  const tomorrow = nextBackupLabel({ ...status, nextAt: AT + DAY }, NOW) ?? ''
  expect(tomorrow.endsWith(`, ${timeOfDay(AT + DAY)}`)).toBe(true)
  expect(tomorrow).not.toMatch(/^(Today|Yesterday)/)
  expect(nextBackupLabel({ ...status, running: true }, NOW)).toBe('Being written now…')
})

test('what the folder holds is counted and summed', () => {
  const archive = { file: 'a', at: AT, bytes: 1024 ** 3, encrypted: false }
  expect(keptLabel({ ...status, archives: [archive] })).toBe('1 archive, 1.00 GB in all')
  expect(
    keptLabel({ ...status, archives: [archive, { ...archive, bytes: 512 * 1024 ** 2 }] }),
  ).toBe('2 archives, 1.50 GB in all')
})
