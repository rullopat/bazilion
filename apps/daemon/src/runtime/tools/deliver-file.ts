// `deliver_file` — the agent's outbound document channel.
//
// The tool copies a file the Agent names, as its file tools read it (its workspace and its uploads,
// where Bazilion's own tools save pages, downloads and PDFs; container paths in Docker), a piece at
// a time into the home, and hands the copy to the daemon, which saves it as a result: a file of any
// size, never sent whole in one message. The tool result and the chat's `file` event carry the
// saved result's id.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { mimeTypeOf, type ResultReference } from '@bazilion/api-types'
import { ContainedFileError, type ContainedFileRefusal } from '../safe-files.ts'
import type { ToolHandler } from './types.ts'

const REFUSALS: Record<Exclude<ContainedFileRefusal, 'too_large'>, string> = {
  outside: 'path must stay within your workspace or uploads',
  not_file: 'not a regular file',
  changed: 'path changed while it was read: try again',
}

export interface DeliveredFile {
  name: string
  mimeType: string
  /** The copy to save, in its own folder of `DeliveryFiles.dir`; the daemon moves it out. */
  file: string
}
/** Save a delivered file for the tool call that delivered it. */
export type FileSink = (file: DeliveredFile, toolCallId: string) => Promise<ResultReference>
/** Show one of the Agent's saved results again (a picture made in the background). */
export type ShowResult = (
  resultId: string,
) => Promise<{ result: ResultReference; name: string; mimeType: string }>

/** How `deliver_file` gets at the Agent's files. */
export interface DeliveryFiles {
  /**
   * A file the Agent names, copied whole to a new file on the host, as its file tools read it: on
   * the host its workspace and uploads only, links resolved; in Docker a container path under
   * /workspace, /inputs or /skills (`SessionShellTools.copyFile`). Stopped with `signal`.
   */
  copy: (path: string, destination: string, signal?: AbortSignal) => Promise<number>
  /** Where the copies go, a folder per delivery: `Paths.resultsIncomingDir`. */
  dir: string
}

/** How the folders of one process's deliveries start: its PID says whose they are. */
export function deliveryFolderPrefix(pid: number): string {
  return `${pid}-`
}

/**
 * Hand a file to the daemon to save as a result: `write` puts it at the path it is given, alone in
 * a new folder of `dir` named after this process, and `save` hands that path on. The daemon moves
 * the file out; whatever is left, of a refusal or a stop, is removed here. A worker ended before
 * that leaves the folder to the daemon (`removeDeliveriesLeftBy`).
 */
export async function handOver<T>(
  dir: string,
  name: string,
  write: (path: string) => Promise<unknown> | unknown,
  save: (path: string) => Promise<T>,
): Promise<T> {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const folder = mkdtempSync(join(dir, deliveryFolderPrefix(process.pid)))
  try {
    const path = join(folder, name)
    await write(path)
    return await save(path)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

/**
 * Hand several files over at once, as `handOver` hands one: each copied alone into a folder of its
 * own, then all saved together. Whatever is left afterwards is removed.
 */
export async function handOverAll<T>(
  dir: string,
  names: readonly string[],
  write: (index: number, path: string) => Promise<unknown> | unknown,
  save: (paths: string[]) => Promise<T>,
): Promise<T> {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const folders: string[] = []
  try {
    const paths: string[] = []
    for (const [index, name] of names.entries()) {
      const folder = mkdtempSync(join(dir, deliveryFolderPrefix(process.pid)))
      folders.push(folder)
      const path = join(folder, name)
      await write(index, path)
      paths.push(path)
    }
    return await save(paths)
  } finally {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true })
  }
}

/** Why a file the Agent named is not delivered, in its own words for the path. */
export function whyNot(error: unknown, path: string): string {
  if (error instanceof ContainedFileError && error.reason !== 'too_large')
    return `${REFUSALS[error.reason]}: ${path}`
  // A file system error names the host path, which a Docker Agent is not told.
  const code = (error as NodeJS.ErrnoException).code
  if (typeof code === 'string') {
    if (code === 'ENOENT' || code === 'ENOTDIR') return `no such file: ${path}`
    if (code === 'ENOSPC' || code === 'EDQUOT') return `the disk has no room for ${path}`
    return `cannot read ${path} (${code})`
  }
  // The copier's own refusal: a path outside the workspace and uploads.
  return error instanceof Error ? error.message : String(error)
}

export function deliverFileTool(
  files: DeliveryFiles,
  sink: FileSink,
  show?: ShowResult,
): ToolHandler {
  return {
    def: {
      name: 'deliver_file',
      description:
        'Send a file from your workspace or uploads to the user so they can download it (web), receive it as a document (Telegram), or save it (CLI). Use this to deliver reports, exports, or any artifact you produced, and the files your tools saved for you (a page saved as a PDF, a download). Any size. With `result` instead of `path`, show one of your saved results again (a picture made in the background, say).',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description:
              'A file in your workspace or uploads, as your file tools name it: relative to your working directory, or the path a tool gave you.',
          },
          result: {
            type: 'string',
            description: 'The id of one of your saved results, instead of a path.',
          },
        },
        additionalProperties: false,
      },
    },
    async invoke(args, context) {
      if (typeof args.result === 'string' && args.result) {
        if (!show) throw new Error('deliver_file: saved results cannot be shown in this turn')
        const shown = await show(args.result)
        return {
          content: [
            { type: 'text', text: `Showed "${shown.name}" (result ${shown.result.resultId}).` },
          ],
          details: { results: [shown.result] },
        }
      }
      const p = String(args.path ?? '')
      if (!p) throw new Error('deliver_file: path is required')

      if (!context?.toolCallId) throw new Error('deliver_file: missing tool call id')
      const signal = context.signal
      const name = basename(p)
      const mimeType = mimeTypeOf(name)
      const result = await handOver(
        files.dir,
        name,
        async (copy) => {
          try {
            // A piece at a time, stopped with the turn: a video takes a while.
            await files.copy(p, copy, signal)
          } catch (error) {
            if (signal?.aborted) throw error
            throw new Error(`deliver_file: ${whyNot(error, p)}`)
          }
        },
        (copy) => sink({ name, mimeType, file: copy }, context.toolCallId as string),
      )
      return {
        content: [
          { type: 'text', text: `Saved "${name}" (${mimeType}) as result ${result.resultId}.` },
        ],
        details: { results: [result] },
      }
    },
  }
}
