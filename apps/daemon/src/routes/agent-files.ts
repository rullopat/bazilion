import { closeSync } from 'node:fs'
import { type AgentFileResponse, inlineType } from '@bazilion/api-types'
import type { Context } from 'hono'
import { resolveAgent } from '../core/agent/resolve.ts'
import { placesOf } from '../lib/agent-files.ts'
import { getCtx } from '../lib/ctx.ts'
import { fileAnswer } from '../lib/file-response.ts'
import { openNamedFile } from '../runtime/agent-files.ts'
import { newRouter, routeAgent } from './http.ts'

// An Agent's own files, by the path it named them by (a reply, a file the owner sent): what one
// is, the file shown in the page, and the file to save. Its workspace and uploads only, as its
// file tools reach them (`runtime/agent-files.ts`).

export const agentFilesRouter = newRouter()

function opened(c: Context) {
  const { db, paths } = getCtx()
  const agent = resolveAgent(db, paths, routeAgent(c).id)
  return openNamedFile(placesOf(db, agent), c.req.query('path') ?? '')
}

const NOT_FOUND = { error: 'No such file in this Agent’s workspace or uploads' }

agentFilesRouter.get('/:id/files', (c) => {
  const found = opened(c)
  if (!found) return c.json(NOT_FOUND, 404)
  closeSync(found.fd)
  return c.json({ file: found.file } satisfies AgentFileResponse)
})

function send(c: Context, disposition: 'inline' | 'attachment'): Response {
  const found = opened(c)
  if (!found) return c.json(NOT_FOUND, 404)
  return fileAnswer(
    c,
    { fd: found.fd, size: found.size },
    { type: inlineType(found.file), name: found.file.name, disposition, cache: 'none' },
  )
}

// The file shown in the page, whole or in parts (`Range`).
agentFilesRouter.get('/:id/files/content', (c) => send(c, 'inline'))

// The file, saved to disk by the browser.
agentFilesRouter.get('/:id/files/download', (c) => send(c, 'attachment'))
