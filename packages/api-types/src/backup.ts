// Scheduled backups (BAZ-117): what `GET /api/backup/status` answers, for the Backup card of the
// System page and for `bazilion backup status`.

/** How often Bazilion makes a backup by itself. */
export type BackupSchedule = 'off' | 'daily' | 'weekly'

export const BACKUP_SCHEDULES: readonly BackupSchedule[] = ['off', 'daily', 'weekly']

/** One archive the schedule made, as it lies in the folder. */
export interface ScheduledArchive {
  /** Its name in the folder: `bazilion-scheduled-<UTC time>.tar.gz`, plus `.age` when encrypted. */
  file: string
  /** When it was made (epoch ms), as its name says. */
  at: number
  bytes: number
  encrypted: boolean
}

/** `GET /api/backup/status` */
export interface BackupStatus {
  schedule: BackupSchedule
  /** The folder scheduled archives go to; null while none is named. */
  dir: string | null
  /** How many scheduled archives are kept; older ones go after a new one is written. */
  keep: number
  /** New archives are encrypted to an age recipient. */
  encrypted: boolean
  /**
   * The age recipient they are encrypted to, and a download from the web UI too
   * (`GET /api/backup?encrypted=true`); null while none is saved.
   */
  recipient: string | null
  /** A backup is being written now. */
  running: boolean
  /** The scheduled archives in the folder, the newest first. */
  archives: ScheduledArchive[]
  /**
   * When the next one is due (epoch ms): now or earlier when it is overdue, as it is while the
   * folder holds none. Null while the schedule is off.
   */
  nextAt: number | null
  /** The last run, when it failed: it is tried again, and this goes with the next one that works. */
  failure: { at: number; message: string } | null
}
