// Until 0.92.0 a Team's memory was the `memory/` folder in the Team's own folder. For a Team linked
// to a project that is inside the project, whose Git repository took the notes and their search
// index along, and which a backup does not hold (it keeps a linked Team as the link). From 0.92.0
// every Team's memory is in the home (`Paths.teamMemoryDir`). At each start the daemon moves there
// what a Team's folder still holds, so a start cut short goes on with the rest the next time:
//
// - A folder that holds only what Bazilion keeps in it (notes, folders of notes and the index) is
//   moved whole, and the index is left behind to be made again from the notes.
// - A folder that holds anything else is the project's own as much as Bazilion's: its notes are
//   copied and it stays where it is, without the index.
// - A note the home's memory already holds with other text (written there while the Team's folder
//   could not be reached) is kept beside it under a free name, never over it.

import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  type Dirent,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { dirname, join, parse } from 'node:path'
import type { BazilionDb } from '../core/db/client.ts'
import type { Paths } from '../core/paths.ts'
import * as teamRepo from '../core/repos/teams.ts'

/** The qmd index and SQLite's files beside it (`runtime/memory/qmd.ts`). */
const INDEX = /^\.qmd-index\.sqlite(-shm|-wal|-journal)?$/
/** A copy on its way into the home's memory, at its top; what a cut-short start left is removed. */
const PARTIAL = /^\.moving-[0-9a-f-]+$/

export type MemoryMove = 'none' | 'moved' | 'copied'

/** Every Team's memory moved into the home; a Team whose move fails is tried again next start. */
export function moveTeamMemoriesHome(db: BazilionDb, paths: Paths): void {
  for (const team of teamRepo.list(db, paths)) {
    const from = join(team.path, 'memory')
    try {
      const done = moveTeamMemory(from, team.memoryPath)
      if (done === 'moved')
        console.log(`bazilion moved the memory of the Team ${team.name} to ${team.memoryPath}`)
      if (done === 'copied')
        console.log(
          `bazilion copied the notes of the Team ${team.name} to ${team.memoryPath}: ${from} ` +
            'holds other files too, so it stays where it is',
        )
    } catch (error) {
      console.log(
        `bazilion could not move the memory of the Team ${team.name} from ${from} to ` +
          `${team.memoryPath}, and tries again at the next start: ${(error as Error).message}`,
      )
    }
  }
}

/** The memory at `from` moved, or its notes copied, to `to`. */
export function moveTeamMemory(from: string, to: string): MemoryMove {
  const found = lstatOrNull(from)
  if (!found?.isDirectory()) return 'none'
  const onlyNotes = holdsOnlyNotes(from, true)
  if (onlyNotes && lstatOrNull(to) === null) {
    mkdirSync(dirname(to), { recursive: true })
    try {
      renameSync(from, to)
      removeIndex(to)
      return 'moved'
    } catch (error) {
      // Another file system: copied below, then removed.
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    }
  }
  mkdirSync(to, { recursive: true })
  for (const name of readdirSync(to))
    if (PARTIAL.test(name)) rmSync(join(to, name), { force: true })
  copyNotes(from, to, to)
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
