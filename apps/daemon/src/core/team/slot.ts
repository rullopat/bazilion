import { lstatSync, readdirSync, rmdirSync, rmSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Remove a Team's folder in the home; for a linked Team, the link alone, never the project it
 * leads to. On Windows that link is a junction (`register.ts`), which Windows takes for a folder:
 * it is removed as an empty one, so nothing walks into it.
 */
export function removeSlot(path: string): void {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return
  if (info.isSymbolicLink()) {
    if (process.platform === 'win32') rmdirSync(path)
    else unlinkSync(path)
    return
  }
  rmSync(path, { recursive: true, force: true })
}

/** Remove the home's `teams/` folder, each Team's as `removeSlot` does. */
export function removeTeamsDir(teamsDir: string): void {
  const info = lstatSync(teamsDir, { throwIfNoEntry: false })
  if (info?.isDirectory()) {
    for (const entry of readdirSync(teamsDir)) removeSlot(join(teamsDir, entry))
  }
  removeSlot(teamsDir)
}
