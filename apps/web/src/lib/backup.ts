// The Backup card's view of scheduled backups (BAZ-117): the words for what the daemon says, and
// the status kept current while a backup is being written.

import type { BackupStatus, ScheduledArchive } from '@bazilion/api-types'
import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import { dayLabel, timeOfDay } from './message-time'

/** How often the card asks again while a backup is being written; it only shapes timing. */
const WRITING_POLL_MS = 2_000

/** An archive's size: a home with Team folders runs to gigabytes. */
export function archiveSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`
}

/** A day and a time of day, in the reader's own zone: "Today, 14:22". */
export function when(at: number, now: number = Date.now()): string {
  return `${dayLabel(at, now)}, ${timeOfDay(at)}`
}

/** The newest scheduled archive: when it was made, how big it is, whether it is encrypted. */
export function lastBackupLabel(archive: ScheduledArchive | undefined, now?: number): string {
  if (!archive) return 'None yet'
  return `${when(archive.at, now)} · ${archiveSize(archive.bytes)}${archive.encrypted ? ' · encrypted' : ''}`
}

/** When the next one is made; null while the schedule is off. */
export function nextBackupLabel(status: BackupStatus, now: number = Date.now()): string | null {
  if (status.schedule === 'off') return null
  if (status.running) return 'Being written now…'
  if (status.nextAt === null) return null
  // The daemon looks every few minutes, and at once when a setting is saved.
  return status.nextAt <= now ? 'Due now' : when(status.nextAt, now)
}

/** How many scheduled archives the folder holds, and their size together. */
export function keptLabel(status: BackupStatus): string {
  const total = status.archives.reduce((sum, archive) => sum + archive.bytes, 0)
  const count = status.archives.length
  return `${count} ${count === 1 ? 'archive' : 'archives'}, ${archiveSize(total)} in all`
}

/**
 * The status the page was rendered with, asked for again while a backup is being written (the
 * first one starts the moment a schedule is saved) until it is there or has failed; `onWritten`
 * is then called once.
 */
export function useBackupStatus(
  initial: BackupStatus | null,
  onWritten: () => void,
): BackupStatus | null {
  const [status, setStatus] = useState(initial)
  useEffect(() => setStatus(initial), [initial])
  const written = useRef(onWritten)
  written.current = onWritten
  const running = status?.running === true
  useEffect(() => {
    if (!running) return
    let stopped = false
    const timer = setInterval(() => {
      api<BackupStatus>('/api/backup/status')
        .then((next) => {
          if (stopped) return
          setStatus(next)
          if (!next.running) written.current()
        })
        // The next tick asks again.
        .catch(() => {})
    }, WRITING_POLL_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [running])
  return status
}
