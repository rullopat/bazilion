// Until 0.92.0 a Team's memory was the `memory/` folder in the Team's own folder. For a Team linked
// to a project that is inside the project, whose Git repository took the notes and their search
// index along, and which a backup does not hold (it keeps a linked Team as the link). From 0.92.0
// every Team's memory is in the home (`Paths.teamMemoryDir`), and a `memory/` folder in a Team's
// folder is the project's own, which Bazilion never touches.
//
// So the move is made once, for the Teams the home had when 0.92.0 or a later release first
// started on it (`TEAM_MEMORY_TO_MOVE_KEY`). A Team leaves that list once its move is done; one
// whose folder cannot be reached (a project on a disk that is not there), or whose move failed or
// was cut short by a stop, stays on it for the next start.
//
// - A folder that holds only what Bazilion keeps in it (notes, folders of notes and the index) is
//   moved whole, and the index is left behind to be made again from the notes.
// - A folder that holds anything else is the project's own as much as Bazilion's: its notes are
//   copied and it stays where it is, without the index.
// - Teams that shared one folder (linked to one project) each get its notes.
// - A note the home's memory already holds with other text is kept beside it under a free name,
//   never over it.

import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { dirname, join, parse } from 'node:path'
import type { Team } from '@bazilion/api-types'
import type { BazilionDb } from '../core/db/client.ts'
import type { Paths } from '../core/paths.ts'
import { openConfig, TEAM_MEMORY_TO_MOVE_KEY } from '../core/repos/config.ts'
import * as teamRepo from '../core/repos/teams.ts'
import { INDEX_FILENAME, qmdBackend } from '../runtime/memory/qmd.ts'

/** The qmd index (`INDEX_FILENAME`), and SQLite's files beside it. */
const INDEX = /^\.qmd-index\.sqlite(-shm|-wal|-journal)?$/
/** A copy on its way into the home's memory, at its top; what a cut-short start left is removed. */
const PARTIAL = /^\.moving-[0-9a-f-]+$/

export type MemoryMove = 'none' | 'moved' | 'copied'

/** The memory of each Team still to move, moved into the home; see the top of this file. */
export function moveTeamMemoriesHome(db: BazilionDb, paths: Paths): void {
  const config = openConfig(db)
  const teams = teamRepo.list(db, paths)
  const saved = config.get(TEAM_MEMORY_TO_MOVE_KEY)
  const listed = new Set<string>(
    saved === undefined ? teams.map((team) => team.id) : (JSON.parse(saved) as string[]),
  )
  // Saved before anything moves: a Team made after this start is never on it.
  if (saved === undefined) config.set(TEAM_MEMORY_TO_MOVE_KEY, JSON.stringify([...listed]))
  const left = new Set<string>()
  // Teams that share one folder are moved together, so that each gets its notes.
  const byFolder = new Map<string, Team[]>()
  for (const team of teams) {
    if (!listed.has(team.id)) continue
    if (!existsSync(team.path)) {
      left.add(team.id)
      continue
    }
    const from = join(team.path, 'memory')
    try {
      const folder = lstatOrNull(from)?.isDirectory() ? realpathSync(from) : from
      byFolder.set(folder, [...(byFolder.get(folder) ?? []), team])
    } catch (error) {
      left.add(team.id)
      console.log(
        `bazilion could not look at ${from} to move the memory of ${team.name} into the home, ` +
          `and tries again at the next start: ${(error as Error).message}`,
      )
    }
  }
  for (const group of byFolder.values()) {
    const from = join((group[0] as Team).path, 'memory')
    const names = group.map((team) => team.name).join(', ')
    try {
      const done = moveTeamMemory(
        from,
        group.map((team) => team.memoryPath),
      )
      if (done === 'moved') console.log(`bazilion moved the memory of ${names} into the home`)
      if (done === 'copied')
        console.log(
          `bazilion copied the notes of ${names} into the home: ${from} holds other files ` +
            'too, so it stays where it is',
        )
    } catch (error) {
      for (const team of group) left.add(team.id)
      console.log(
        `bazilion could not move the memory of ${names} from ${from} into the home, and tries ` +
          `again at the next start: ${(error as Error).message}`,
      )
    }
  }
  config.set(TEAM_MEMORY_TO_MOVE_KEY, JSON.stringify([...left]))
}

/**
 * The search index made for each Team's memory that has none: one the move left without it, one
 * restored from a backup (which leaves indexes out), a new Team's. Made here, before the daemon
 * takes requests, because the first turns of several Agents making one index at the same moment
 * can find its database locked.
 */
export async function indexTeamMemories(db: BazilionDb, paths: Paths): Promise<void> {
  for (const team of teamRepo.list(db, paths)) {
    if (existsSync(join(team.memoryPath, INDEX_FILENAME))) continue
    try {
      await qmdBackend(team.memoryPath).init()
    } catch (error) {
      console.log(
        `bazilion could not index the memory of the Team ${team.name}; its first turn tries ` +
          `again: ${(error as Error).message}`,
      )
    }
  }
}

/** The memory at `from` moved into `to` (the one Team's) or its notes copied into each of them. */
export function moveTeamMemory(from: string, to: readonly string[]): MemoryMove {
  const found = lstatOrNull(from)
  if (!found?.isDirectory()) return 'none'
  const onlyNotes = holdsOnlyNotes(from, true)
  const [only] = to
  if (onlyNotes && to.length === 1 && only !== undefined && lstatOrNull(only) === null) {
    mkdirSync(dirname(only), { recursive: true })
    try {
      renameSync(from, only)
      removeIndex(only)
      return 'moved'
    } catch (error) {
      // Another file system: copied below, then removed.
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    }
  }
  for (const target of to) {
    mkdirSync(target, { recursive: true })
    for (const name of readdirSync(target))
      if (PARTIAL.test(name)) rmSync(join(target, name), { force: true })
    copyNotes(from, target, target)
  }
  if (onlyNotes) {
    rmSync(from, { recursive: true, force: true })
    return 'moved'
  }
  removeIndex(from)
  return 'copied'
}

function lstatOrNull(path: string) {
  try {
    return lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** A note as the memory tools read one: a regular `.md` file whose name has no leading dot. */
function isNote(entry: Dirent): boolean {
  return entry.isFile() && entry.name.endsWith('.md') && !entry.name.startsWith('.')
}

/** Whether `dir` holds folders, notes and (at the top) the index, and nothing else. */
function holdsOnlyNotes(dir: string, top: boolean): boolean {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!holdsOnlyNotes(join(dir, entry.name), false)) return false
    } else if (!isNote(entry) && !(top && entry.isFile() && INDEX.test(entry.name))) {
      return false
    }
  }
  return true
}

function removeIndex(dir: string): void {
  for (const name of readdirSync(dir))
    if (INDEX.test(name)) rmSync(join(dir, name), { force: true })
}

/** Each note under `from` into `to`, a whole file at a time (by way of `root`), none replaced. */
function copyNotes(from: string, to: string, root: string): void {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name)
    if (entry.isDirectory()) {
      const into = join(to, entry.name)
      const there = lstatOrNull(into)
      // A file, or a link, where the folder would go: its notes go beside it, as for a note.
      copyNotes(source, there === null || there.isDirectory() ? into : freeName(into), root)
      continue
    }
    if (!isNote(entry)) continue
    let target = join(to, entry.name)
    const there = lstatOrNull(target)
    if (there?.isFile() && readFileSync(target).equals(readFileSync(source))) continue
    if (there !== null) target = freeName(target)
    mkdirSync(dirname(target), { recursive: true })
    const partial = join(root, `.moving-${randomUUID()}`)
    copyFileSync(source, partial)
    renameSync(partial, target)
  }
}

/** `name (2).md`, `name (3).md`, …: the first that is not taken. */
function freeName(path: string): string {
  const { dir, name, ext } = parse(path)
  for (let n = 2; ; n++) {
    const candidate = join(dir, `${name} (${n})${ext}`)
    if (lstatOrNull(candidate) === null) return candidate
  }
}
