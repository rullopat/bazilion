// `deliver_file` — the agent's outbound document channel.
//
// The tool reads a file the Agent names, as its file tools do (its workspace and its uploads, where
// Bazilion's own tools save pages, downloads and PDFs; container paths in Docker), and hands it to
// the daemon, which saves it as a result; the tool result and the chat's `file` event carry the
// saved result's id.

import { basename, extname } from 'node:path'
import type { ResultReference } from '@bazilion/api-types'
import { ContainedFileError, type ContainedFileRefusal } from '../safe-files.ts'
import type { ToolHandler } from './types.ts'

const MAX_DELIVER_BYTES = 25 * 1024 * 1024

const REFUSALS: Record<ContainedFileRefusal, string> = {
  outside: 'path must stay within your workspace or uploads',
  not_file: 'not a regular file',
  changed: 'path changed during validation',
  too_large: 'file exceeds 25 MiB',
}

const MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.html': 'text/html',
  '.zip': 'application/zip',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
}

export interface DeliveredFile {
  name: string
  mimeType: string
  /** base64 */
  data: string
}
/** Save a delivered file for the tool call that delivered it. */
export type FileSink = (file: DeliveredFile, toolCallId: string) => Promise<ResultReference>
/** Show one of the Agent's saved results again (a picture made in the background). */
export type ShowResult = (
  resultId: string,
) => Promise<{ result: ResultReference; name: string; mimeType: string }>

/**
 * A file the Agent names, read as its file tools would, at most `maxBytes`: on the host its
 * workspace and its uploads only, links resolved (`readFromRoots`); in Docker a container path
 * under /workspace, /inputs or /skills (`ContainerPaths`). Throws when it is not one it may read.
 */
export type AgentFileReader = (path: string, maxBytes: number) => Buffer

export function deliverFileTool(
  readFile: AgentFileReader,
  sink: FileSink,
  show?: ShowResult,
): ToolHandler {
  return {
    def: {
      name: 'deliver_file',
      description:
        'Send a file from your workspace or uploads to the user so they can download it (web), receive it as a document (Telegram), or save it (CLI). Use this to deliver reports, exports, or any artifact you produced, and the files your tools saved for you (a page saved as a PDF, a download). Max 25 MiB. With `result` instead of `path`, show one of your saved results again (a picture made in the background, say).',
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

      let bytes: Buffer
      try {
        bytes = readFile(p, MAX_DELIVER_BYTES)
      } catch (error) {
        if (error instanceof ContainedFileError)
          throw new Error(`deliver_file: ${REFUSALS[error.reason]}: ${p}`)
        // A file system error names the host path, which a Docker Agent is not told.
        const code = (error as NodeJS.ErrnoException).code
        if (typeof code === 'string')
          throw new Error(
            code === 'ENOENT' || code === 'ENOTDIR'
              ? `deliver_file: no such file: ${p}`
              : `deliver_file: cannot read ${p} (${code})`,
          )
        // The reader's own refusal: a path outside the workspace and uploads.
        throw new Error(`deliver_file: ${error instanceof Error ? error.message : String(error)}`)
      }
      const data = bytes.toString('base64')

      const name = basename(p)
      const mimeType = MIME[extname(p).toLowerCase()] ?? 'application/octet-stream'
      if (!context?.toolCallId) throw new Error('deliver_file: missing tool call id')
      const result = await sink({ name, mimeType, data }, context.toolCallId)
      return {
        content: [
          { type: 'text', text: `Saved "${name}" (${mimeType}) as result ${result.resultId}.` },
        ],
        details: { results: [result] },
      }
    },
  }
}
