// The settings of scheduled backups (BAZ-117): how they are read, and what they refuse together.
// Each alone is checked like any setting (`normalizeSetting`); these rules look at the settings
// as they would be after a write, so the web and `bazilion config set` are refused alike.

import { realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { BackupSchedule } from '@bazilion/api-types'
import { type BazilionDb, findFieldByEnvVar, openConfig } from '../core/index.ts'
import { effectiveValue } from './setting-fields.ts'

export const BAZILION_BACKUP_SCHEDULE = 'BAZILION_BACKUP_SCHEDULE'
export const BAZILION_BACKUP_DIR = 'BAZILION_BACKUP_DIR'
export const BAZILION_BACKUP_KEEP = 'BAZILION_BACKUP_KEEP'
export const BAZILION_BACKUP_RECIPIENT = 'BAZILION_BACKUP_RECIPIENT'

export const BACKUP_SETTINGS: readonly string[] = [
  BAZILION_BACKUP_SCHEDULE,
  BAZILION_BACKUP_DIR,
  BAZILION_BACKUP_KEEP,
  BAZILION_BACKUP_RECIPIENT,
]

export interface BackupSettings {
  schedule: BackupSchedule
  /** Empty while no folder is named. */
  dir: string
  keep: number
  /** Empty for archives that are not encrypted. */
  recipient: string
}

/** A setting as the daemon reads it: its own environment over what is stored, else the default. */
function effective(name: string, stored: (name: string) => string, env: NodeJS.ProcessEnv): string {
  const raw = env[name]?.trim() || stored(name)
  const input = findFieldByEnvVar(name)?.input
  return input ? effectiveValue(input, raw) : raw.trim()
}

function settingsFrom(
  stored: (name: string) => string,
  env: NodeJS.ProcessEnv = process.env,
): BackupSettings {
  return {
    schedule: effective(BAZILION_BACKUP_SCHEDULE, stored, env) as BackupSchedule,
    dir: effective(BAZILION_BACKUP_DIR, stored, env),
    keep: Number(effective(BAZILION_BACKUP_KEEP, stored, env)),
    recipient: effective(BAZILION_BACKUP_RECIPIENT, stored, env),
  }
}

/** The settings in effect now. */
export function readBackupSettings(
  db: BazilionDb,
  env: NodeJS.ProcessEnv = process.env,
): BackupSettings {
  const config = openConfig(db)
  return settingsFrom((name) => config.get(name) ?? '', env)
}

/**
 * A path as the file system holds it: links resolved, and written as the folders are really
 * called. On a volume that ignores the case of names (the default on a Mac) the home spelled in
 * other capitals is still the home, which only the system's own answer shows. A tail that does
 * not exist yet is kept as given.
 */
function truePath(path: string): string {
  let resolved = resolve(path)
  const tail: string[] = []
  while (true) {
    try {
      return join(realpathSync.native(resolved), ...tail)
    } catch {
      const parent = dirname(resolved)
      if (parent === resolved) return join(resolved, ...tail)
      tail.unshift(basename(resolved))
      resolved = parent
    }
  }
}

/** Whether `dir` is `folder` or lies in it, as the file system holds the two. */
function inside(folder: string, dir: string): boolean {
  const from = relative(truePath(folder), truePath(dir))
  return from !== '..' && !from.startsWith(`..${sep}`) && !isAbsolute(from)
}

/**
 * Whether `dir` is the Bazilion home or lies in it, links resolved: an archive written there
 * would hold itself, and is lost with the home it is a backup of.
 */
export function insideHome(home: string, dir: string): boolean {
  return inside(home, dir)
}

/** A Team and the folder its Agents work in: its own in the home, or the project it links to. */
export interface TeamFolder {
  name: string
  path: string
}

/**
 * The Team whose folder `dir` is or lies in, if any. A project a Team links to is outside the
 * home, and its Agents read and write everything in it (in Docker mode it is what their
 * containers see): an archive there, with `auth.json` and every saved credential, would be
 * theirs to read.
 */
export function teamFolderOf(teams: readonly TeamFolder[], dir: string): TeamFolder | null {
  return teams.find((team) => inside(team.path, dir)) ?? null
}

/**
 * What the backup settings would not allow once `changes` were stored (an empty value removes a
 * setting), by the setting to correct; empty when they may be stored. `stored` reads what is
 * stored now.
 */
export function backupSettingProblems(
  changes: Readonly<Record<string, string>>,
  current: {
    home: string
    stored: (name: string) => string
    env?: NodeJS.ProcessEnv
    /** The Teams' folders, asked for only when a folder is being named. */
    teams?: () => readonly TeamFolder[]
  },
): Record<string, string> {
  const problems: Record<string, string> = {}
  const dir = changes[BAZILION_BACKUP_DIR]
  if (dir && insideHome(current.home, dir)) {
    problems[BAZILION_BACKUP_DIR] =
      `${BAZILION_BACKUP_DIR} must be outside the Bazilion home (${current.home}): a backup kept in the home is lost with it`
    return problems
  }
  const team = dir ? teamFolderOf(current.teams?.() ?? [], dir) : null
  if (team) {
    problems[BAZILION_BACKUP_DIR] =
      `${BAZILION_BACKUP_DIR} must be outside the folder the Team ${team.name} works in (${team.path}): its Agents would read every archive, with the credentials in it`
    return problems
  }
  if (!(BAZILION_BACKUP_SCHEDULE in changes) && !(BAZILION_BACKUP_DIR in changes)) return problems
  const after = settingsFrom(
    (name) => (name in changes ? (changes[name] ?? '') : current.stored(name)),
    current.env,
  )
  if (after.schedule !== 'off' && after.dir === '') {
    problems[BAZILION_BACKUP_DIR] =
      BAZILION_BACKUP_DIR in changes && !(BAZILION_BACKUP_SCHEDULE in changes)
        ? `${BAZILION_BACKUP_DIR} cannot be removed while ${BAZILION_BACKUP_SCHEDULE} is ${after.schedule}: set ${BAZILION_BACKUP_SCHEDULE} to off first`
        : `${BAZILION_BACKUP_DIR} is needed for a schedule: name a folder outside the Bazilion home`
  }
  return problems
}
