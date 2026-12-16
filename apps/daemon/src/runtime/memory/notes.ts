// A Team's memory notes on disk: Markdown files under one root, read and written without following a
// link out of it. The search index over them is `qmd.ts`.
import type { Stats } from 'node:fs'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { MemoryEntry } from '@bazilion/api-types'
import { DomainError } from '../../core/errors.ts'
import { windowsNameProblem } from '../../core/windows-names.ts'

export function unsafeMemoryPath(path: string, reason: string): Error {
  return new Error(`unsafe memory path "${path}": ${reason}`)
}

export function lstatIfPresent(path: string): Stats | undefined {
  try {
    return lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export function isContained(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

export function assertContained(root: string, candidate: string): void {
  if (!isContained(root, candidate)) {
    throw unsafeMemoryPath(candidate, `resolved outside memory root "${root}"`)
  }
}

/**
 * Create and canonicalize the memory root without accepting a final symlink.
 * A Team itself may intentionally be registered through a symlink, so only
 * the memory root and descendants are treated as the capability boundary.
 */
export function initializeSafeRoot(root: string): string {
  mkdirSync(root, { recursive: true })
  const info = lstatSync(root)
  if (info.isSymbolicLink()) {
    throw unsafeMemoryPath(root, 'memory root must not be a symbolic link')
  }
  if (!info.isDirectory()) {
    throw unsafeMemoryPath(root, 'memory root is not a directory')
  }
  return realpathSync(root)
}

export function assertRootUnchanged(root: string, canonicalRoot: string): void {
  const info = lstatIfPresent(root)
  if (!info) throw unsafeMemoryPath(root, 'memory root disappeared')
  if (info.isSymbolicLink()) {
    throw unsafeMemoryPath(root, 'memory root must not be a symbolic link')
  }
  if (!info.isDirectory()) {
    throw unsafeMemoryPath(root, 'memory root is not a directory')
  }
  const current = realpathSync(root)
  if (relative(canonicalRoot, current) !== '' || relative(current, canonicalRoot) !== '') {
    throw unsafeMemoryPath(root, 'memory root changed after initialization')
  }
}

export function safeKey(root: string, key: string): string {
  const segments = key.split(/[\\/]/)
  if (
    key.length === 0 ||
    key.includes('\0') ||
    isAbsolute(key) ||
    /^[A-Za-z]:[\\/]/.test(key) ||
    key.startsWith('\\\\') ||
    segments.includes('..')
  ) {
    throw new DomainError(400, `unsafe memory key: ${key}`)
  }

  // Only markdown files are indexed, so any other key would be stored but never listed or found.
  if (!key.endsWith('.md')) throw new DomainError(400, `memory keys end in .md: ${key}`)
  for (const segment of segments) {
    const problem = windowsNameProblem(segment)
    if (problem) throw new DomainError(400, `unsafe memory key: ${key} (${problem})`)
  }
  const candidate = resolve(root, key)
  if (candidate === root) throw new DomainError(400, `unsafe memory key: ${key}`)
  assertContained(root, candidate)
  return candidate
}

/**
 * Inspect every existing component of a key without following symlinks.
 * Returns the final lstat, or undefined when the final path does not exist.
 */
export function inspectSafePath(root: string, path: string): Stats | undefined {
  assertContained(root, path)
  const rel = relative(root, path)
  let current = root
  const components = rel.split(sep).filter(Boolean)

  for (let index = 0; index < components.length; index += 1) {
    current = join(current, components[index] as string)
    const info = lstatIfPresent(current)
    if (!info) return undefined
    if (info.isSymbolicLink()) {
      throw unsafeMemoryPath(current, 'symbolic links are not allowed')
    }
    if (index < components.length - 1 && !info.isDirectory()) {
      throw unsafeMemoryPath(current, 'path ancestor is not a directory')
    }
    assertContained(root, realpathSync(current))
  }

  return lstatIfPresent(path)
}

export function ensureSafeParentDirectories(root: string, path: string): void {
  const parent = dirname(path)
  assertContained(root, parent)
  const rel = relative(root, parent)
  let current = root

  for (const component of rel.split(sep).filter(Boolean)) {
    current = join(current, component)
    let info = lstatIfPresent(current)
    if (!info) {
      mkdirSync(current)
      info = lstatSync(current)
    }
    if (info.isSymbolicLink()) {
      throw unsafeMemoryPath(current, 'symbolic-link ancestors are not allowed')
    }
    if (!info.isDirectory()) {
      throw unsafeMemoryPath(current, 'path ancestor is not a directory')
    }
    assertContained(root, realpathSync(current))
  }
}

export function readSafeFile(root: string, path: string): { content: string; stats: Stats } {
  const info = inspectSafePath(root, path)
  if (!info) throw new DomainError(404, `memory entry not found: ${relative(root, path)}`)
  if (!info.isFile()) throw unsafeMemoryPath(path, 'memory entry is not a regular file')

  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    const stats = fstatSync(fd)
    if (!stats.isFile()) throw unsafeMemoryPath(path, 'memory entry is not a regular file')
    return { content: readFileSync(fd, 'utf8'), stats }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') {
      throw unsafeMemoryPath(path, 'symbolic links are not allowed')
    }
    throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export function writeSafeFile(root: string, path: string, content: string): Stats {
  ensureSafeParentDirectories(root, path)
  const existing = inspectSafePath(root, path)
  if (existing?.isSymbolicLink()) {
    throw unsafeMemoryPath(path, 'symbolic links are not allowed')
  }
  if (existing && !existing.isFile()) {
    throw unsafeMemoryPath(path, 'memory entry is not a regular file')
  }

  let fd: number | undefined
  try {
    fd = openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
      0o666,
    )
    const stats = fstatSync(fd)
    if (!stats.isFile()) throw unsafeMemoryPath(path, 'memory entry is not a regular file')
    writeFileSync(fd, content)
    return fstatSync(fd)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') {
      throw unsafeMemoryPath(path, 'symbolic links are not allowed')
    }
    throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export function assertSafeTree(root: string, dir = root): void {
  assertContained(root, realpathSync(dir))
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    const info = lstatSync(full)
    if (info.isSymbolicLink()) {
      throw unsafeMemoryPath(full, 'symbolic links are not allowed in memory storage')
    }
    if (info.isDirectory()) {
      assertSafeTree(root, full)
    } else if (!info.isFile()) {
      throw unsafeMemoryPath(full, 'special files are not allowed in memory storage')
    }
  }
}

export function walkMd(root: string, dir: string, prefix: string, out: MemoryEntry[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    const info = lstatSync(full)
    if (info.isSymbolicLink()) {
      throw unsafeMemoryPath(full, 'symbolic links are not allowed in memory storage')
    }
    if (entry.name.startsWith('.')) continue // skip .qmd-index.sqlite and friends

    const key = prefix ? `${prefix}/${entry.name}` : entry.name
    if (info.isDirectory()) {
      walkMd(root, full, key, out)
    } else if (info.isFile() && entry.name.endsWith('.md')) {
      const { content, stats } = readSafeFile(root, full)
      out.push({ key, content, updatedAt: stats.mtimeMs })
    } else if (!info.isFile()) {
      throw unsafeMemoryPath(full, 'special files are not allowed in memory storage')
    }
  }
}
