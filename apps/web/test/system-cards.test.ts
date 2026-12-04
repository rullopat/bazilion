import type {
  BackupStatus,
  HealthReport,
  ServiceCard,
  ServiceFieldState,
} from '@bazilion/api-types'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { BackupCard, HealthCard, RuntimeCard } from '../src/components/setup/SystemCards.tsx'

const host = {
  ok: true,
  sandboxMode: 'off',
  approvalMode: 'ask',
  sandboxImage: 'debian:bookworm-slim',
  hostCodingTools: true,
  network: 'host',
  docker: null,
} satisfies HealthReport['shellSecurity']

function render(shell: HealthReport['shellSecurity']): string {
  return renderToStaticMarkup(createElement(RuntimeCard, { shell }))
}

/** The card's rows, label to value, in order. */
function rows(shell: HealthReport['shellSecurity']): Record<string, string> {
  return Object.fromEntries(
    Array.from(render(shell).matchAll(/<dt[^>]*>(.*?)<\/dt><dd[^>]*>(.*?)<\/dd>/g), (match) => [
      match[1],
      match[2],
    ]),
  )
}

test('host mode shows the sandbox and approval rows without Docker details', () => {
  const card = rows(host)
  expect(Object.keys(card)).toEqual(['Sandbox', 'Dangerous-command approval'])
  expect(card.Sandbox).not.toContain(host.sandboxImage)
  expect(card['Dangerous-command approval']).toMatch(/^On/)
})

test('Docker mode shows the image, readiness and remediation only when Docker needs it', () => {
  const unavailable = rows({
    ...host,
    sandboxMode: 'docker',
    approvalMode: 'off',
    hostCodingTools: false,
    network: 'none',
    docker: {
      ready: false,
      image: 'debian:bookworm-slim',
      reason: 'Docker socket is unavailable',
      remediation: 'Start the local Docker daemon.',
    },
  })
  expect(Object.keys(unavailable)).toEqual([
    'Sandbox',
    'Docker',
    'Remediation',
    'Dangerous-command approval',
  ])
  expect(unavailable.Sandbox).toContain('debian:bookworm-slim')
  expect(unavailable.Docker).toContain('Docker socket is unavailable')
  expect(unavailable.Remediation).toBe('Start the local Docker daemon.')
  expect(unavailable['Dangerous-command approval']).toBe('Off')

  const ready = rows({
    ...host,
    sandboxMode: 'docker',
    docker: { ready: true, image: 'debian:bookworm-slim', reason: null, remediation: null },
  })
  expect(Object.keys(ready)).toEqual(['Sandbox', 'Docker', 'Dangerous-command approval'])
  expect(ready.Docker).toBe('Ready')
})

test('an invalid shell-security configuration is reported, not hidden', () => {
  const html = render({ ok: false, error: 'unknown sandbox mode: podman' })
  expect(html).toContain('role="alert"')
  expect(html).toContain('unknown sandbox mode: podman')
  expect(html).not.toContain('<dl')
})

test('the runtime card repeats what the Commands card says is in effect, and points to it', () => {
  const html = renderToStaticMarkup(
    createElement(RuntimeCard, {
      shell: host,
      state: { label: 'Runs on this computer, asks first', tone: 'on' },
    }),
  )
  expect(html).toContain('Runs on this computer, asks first')
  expect(html).toContain('href="/config/tools#tool-commands"')
  // Without that state the card still stands, without a chip.
  expect(render(host)).not.toContain('Runs on this computer')
  expect(render(host)).toContain('href="/config/tools#tool-commands"')
})

test('the health card says whether the installation is in order and where the report is', () => {
  const healthy = renderToStaticMarkup(createElement(HealthCard, { ok: true, problems: [] }))
  expect(healthy).toContain('Healthy')
  expect(healthy).toContain('<code>bazilion doctor</code>')
  expect(healthy).not.toContain('role="status"')

  const broken = renderToStaticMarkup(
    createElement(HealthCard, {
      ok: false,
      problems: ['The skill pdf-forms cannot be read: description: bad indentation'],
    }),
  )
  expect(broken).toContain('Issues found')
  expect(broken).not.toContain('Healthy')
  expect(broken).toContain('role="status"')
  // It names what is wrong, and where a broken skill is fixed.
  expect(broken).toContain('The skill pdf-forms cannot be read')
  expect(broken).toContain('href="/skills"')
  expect(broken).toContain('<code>bazilion doctor</code>')
})

const AT = Date.UTC(2026, 10, 30, 14, 22, 33)

/** The schedule's settings as the daemon lists them (`core/services.ts`). */
function backupSettings(values: Record<string, string> = {}): ServiceCard {
  const on = [{ envVar: 'BAZILION_BACKUP_SCHEDULE', is: ['daily', 'weekly'] }]
  const field = (
    envVar: string,
    label: string,
    more: Partial<ServiceFieldState> = {},
  ): ServiceFieldState => ({
    envVar,
    kind: 'config',
    label,
    input: { type: 'text' },
    set: envVar in values,
    value: values[envVar] ?? '',
    effective: values[envVar] ?? '',
    ...more,
  })
  return {
    id: 'backup',
    displayName: 'Scheduled backup',
    fields: [
      field('BAZILION_BACKUP_SCHEDULE', 'Back up by itself', {
        input: {
          type: 'choice',
          default: 'off',
          options: [
            { value: 'off', label: 'Off' },
            { value: 'daily', label: 'Every day' },
            { value: 'weekly', label: 'Every week' },
          ],
        },
        effective: values.BAZILION_BACKUP_SCHEDULE ?? 'off',
      }),
      field('BAZILION_BACKUP_DIR', 'Folder', { when: on }),
      field('BAZILION_BACKUP_KEEP', 'Keep', {
        input: { type: 'number', default: 7, min: 1, max: 1000, unit: 'archives' },
        effective: values.BAZILION_BACKUP_KEEP ?? '7',
        when: on,
      }),
      // Shown with the schedule off too: the download is encrypted to it as well.
      field('BAZILION_BACKUP_RECIPIENT', 'Encrypt to'),
    ],
  }
}

const noSchedule: BackupStatus = {
  schedule: 'off',
  dir: null,
  keep: 7,
  encrypted: false,
  recipient: null,
  running: false,
  archives: [],
  nextAt: null,
  failure: null,
}

function backup(status: BackupStatus | null, settings: ServiceCard | null): string {
  return renderToStaticMarkup(
    createElement(BackupCard, {
      status,
      settings,
      justSaved: false,
      onSaved: async () => {},
      onWritten: () => {},
    }),
  )
}

test('the backup card downloads the daemon archive and says what the archive holds', () => {
  // A daemon that says nothing of a schedule: the download is all there is.
  const html = backup(null, null)
  expect(html).toContain('href="/api/backup"')
  expect(html).toContain('download=""')
  expect(html).toContain('not encrypted and holds every stored credential')
  expect(html).not.toContain('On a schedule')
  expect(html).not.toContain('<form')
})

test('with no schedule the card offers one, and asks for a folder only once it is on', () => {
  const html = backup(noSchedule, backupSettings())
  expect(html).toContain('href="/api/backup"')
  expect(html).toContain('On a schedule')
  expect(html).toContain('Back up by itself')
  for (const choice of ['Off', 'Every day', 'Every week']) expect(html).toContain(choice)
  // Nothing was made and nothing is due: no facts, no folder to name yet. The recipient is
  // asked for all the same: the download is encrypted to it too.
  expect(html).not.toContain('<dt')
  expect(html).not.toContain('Folder')
  expect(html).toContain('Encrypt to')
  expect(html).toContain('save an age recipient in Encrypt to below')
  expect(html).not.toContain('role="alert"')
})

test('once an age recipient is saved, the download is encrypted to it and the card says so', () => {
  const recipient = 'age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs3290gq'
  const html = backup({ ...noSchedule, encrypted: true, recipient }, backupSettings())
  expect(html).toContain('href="/api/backup?encrypted=true"')
  expect(html).toContain('Download encrypted backup')
  expect(html).toContain('The download is encrypted to')
  expect(html).toContain(`title="${recipient}"`)
  expect(html).toContain('age1qyqszq…3290gq')
  expect(html).toContain('--identity')
  expect(html).not.toContain('not encrypted')
})

test('a schedule shows its last and next backup, what the folder holds, and its settings', () => {
  const status: BackupStatus = {
    ...noSchedule,
    schedule: 'daily',
    dir: '/mnt/backups/bazilion',
    archives: [
      {
        file: 'bazilion-scheduled-2026-11-30T142233Z.tar.gz',
        at: AT,
        bytes: 3 * 1024 ** 3,
        encrypted: false,
      },
      {
        file: 'bazilion-scheduled-2026-11-29T142233Z.tar.gz',
        at: AT - 86_400_000,
        bytes: 1024 ** 3,
        encrypted: false,
      },
    ],
    nextAt: AT + 86_400_000,
  }
  const html = backup(
    status,
    backupSettings({
      BAZILION_BACKUP_SCHEDULE: 'daily',
      BAZILION_BACKUP_DIR: '/mnt/backups/bazilion',
    }),
  )
  expect(Array.from(html.matchAll(/<dt[^>]*>(.*?)<\/dt>/g), (match) => match[1])).toEqual([
    'Last backup',
    'Next backup',
    'In the folder',
  ])
  expect(html).toContain('bazilion-scheduled-2026-11-30T142233Z.tar.gz')
  expect(html).toContain('2 archives, 4.00 GB in all')
  for (const label of ['Folder', 'Keep', 'Encrypt to']) expect(html).toContain(label)
  expect(html).toContain('value="/mnt/backups/bazilion"')
  expect(html).not.toContain('role="alert"')
  expect(html).not.toContain('Failed')
})

test('a scheduled backup that failed is said on the card, with what went wrong', () => {
  const html = backup(
    {
      ...noSchedule,
      schedule: 'weekly',
      dir: '/mnt/backups/bazilion',
      nextAt: AT,
      failure: { at: AT, message: 'ENOSPC: no space left on device' },
    },
    backupSettings({
      BAZILION_BACKUP_SCHEDULE: 'weekly',
      BAZILION_BACKUP_DIR: '/mnt/backups/bazilion',
    }),
  )
  expect(html).toContain('role="alert"')
  expect(html).toContain('The last scheduled backup failed.')
  expect(html).toContain('ENOSPC: no space left on device')
  expect(html).toContain('Bazilion tries again by itself.')
  expect(html).toContain('Failed')
})
