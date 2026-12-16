import { statSync } from 'node:fs'
import { expect } from 'vitest'

/**
 * That `path` has the permission bits `mode`, where the system keeps them. Windows keeps none (a
 * file there reads 666 or 444): what closes a file to other users is its place in the user's own
 * folder.
 */
export function expectMode(path: string, mode: number): void {
  if (process.platform === 'win32') return
  expect(statSync(path).mode & 0o777).toBe(mode)
}
