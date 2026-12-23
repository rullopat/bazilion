// Files sent with a message between Agents (BAZ-151). The sender's worker copies each file as its
// file tools read it, as `deliver_file` does; the daemon moves the copies among the recipient's
// uploads, in a folder of the message's own, so that an Agent of another Team, or one in Docker
// (`/inputs`), reads them as it reads its own uploads.

import { mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join, posix } from 'node:path'
import type { MessageFile } from '@bazilion/api-types'
import { tildePath } from '../core/home-path.ts'
import { SANDBOX_INPUTS_DIR } from '../runtime/shell/tooling.ts'
import { fmtBytes, safeName } from './attachments.ts'
import { deliveredCopy } from './result-host.ts'

/** A file the sender's worker copied for a message: its name, and the copy in the home. */
export interface MessageFileCopy {
  name: string
  file: string
}

/** Where a message's files are among its recipient's uploads, relative to them. */
function folderOf(messageId: string): string {
  return posix.join('messages', messageId)
}

/** A file's name as its message keeps it: no folders, nothing that leaves its folder. */
export function messageFileName(name: string): string {
  const safe = safeName(name)
  return /^\.+$/.test(safe) ? 'file' : safe
}

/**
 * Move the copies a worker made into the recipient's uploads, for the message `messageId`. Each
 * must be the copy the worker's own tool made (`deliveredCopy`). All or none: whatever was moved
 * is removed when one cannot be.
 */
export function placeMessageFiles(
  recipientDir: string,
  messageId: string,
  copies: readonly MessageFileCopy[],
  incomingDir: string,
): MessageFile[] {
  if (copies.length === 0) return []
  const names = copies.map((copy) => messageFileName(copy.name))
  const twice = names.find((name, index) => names.indexOf(name) !== index)
  if (twice) throw new Error(`send_message: two files are named ${twice}`)
  const folder = join(recipientDir, 'uploads', folderOf(messageId))
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    return copies.map((copy, index) => {
      const name = names[index] as string
      const from = deliveredCopy(copy.file, incomingDir)
      const to = join(folder, name)
      renameSync(from, to)
      return { name, size: statSync(to).size }
    })
  } catch (error) {
    rmSync(folder, { recursive: true, force: true })
    throw error
  }
}

/** Remove the files of a message that was not sent after all. Never throws. */
export function removeMessageFiles(recipientDir: string, messageId: string): void {
  rmSync(join(recipientDir, 'uploads', folderOf(messageId)), { recursive: true, force: true })
}

/**
 * The lines that tell the recipient where a message's files are, as its file tools name them: a
 * path from `~` on this computer, under `/inputs` in Docker.
 */
export function messageFileLines(
  recipientDir: string,
  messageId: string,
  files: readonly MessageFile[],
  docker: boolean,
): string[] {
  return files.map((file) => {
    const path = docker
      ? posix.join(SANDBOX_INPUTS_DIR, folderOf(messageId), file.name)
      : tildePath(join(recipientDir, 'uploads', folderOf(messageId), file.name))
    return `[file sent with it: ${path} (${fmtBytes(file.size)}) — open it with your tools]`
  })
}
