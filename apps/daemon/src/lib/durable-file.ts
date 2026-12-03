// A small file that must be whole after a power cut: written beside its place, synced, renamed,
// and its folder synced, so that it is there as before or as after, never empty or half.

import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'

export function writeFileDurably(file: string, content: string): void {
  const partial = `${file}.${process.pid}.partial`
  try {
    const fd = openSync(partial, 'w', 0o600)
    try {
      writeSync(fd, content)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(partial, file)
  } catch (error) {
    rmSync(partial, { force: true })
    throw error
  }
  let folder: number | undefined
  try {
    folder = openSync(dirname(file), 'r')
    fsyncSync(folder)
  } catch {
    // A folder cannot be synced everywhere; the rename is what readers see.
  } finally {
    if (folder !== undefined) closeSync(folder)
  }
}
