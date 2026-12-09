import { constants, createReadStream, fstatSync, openSync } from 'node:fs'
import { type AgentResult, inlineType } from '@bazilion/api-types'
import type { Context } from 'hono'
import { DomainError } from '../core/errors.ts'
import * as results from '../core/repos/results.ts'
import { getCtx } from '../lib/ctx.ts'
import { fileAnswer, type OpenedFile } from '../lib/file-response.ts'
import { ZIP_MAX_BYTES, zipSize, zipStream } from '../lib/zip.ts'
import { newRouter, routeAgentRef } from './http.ts'

/** Saved results: list, metadata, the file, download, archive, delete. Agents save them during turns. */
export const resultsRouter = newRouter()

resultsRouter.use('*', async (c, next) => {
  c.header('X-Content-Type-Options', 'nosniff')
  await next()
})

resultsRouter.get('/', (c) => {
  const limit = Number(c.req.query('limit') ?? 50)
  const offset = Number(c.req.query('offset') ?? 0)
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  ) {
    return c.json({ error: 'limit must be 1–100 and offset must be a nonnegative integer' }, 400)
  }
  return c.json(
    results.list(getCtx().db, {
      teamId: c.req.query('teamId'),
      agentId: agentFilter(c.req.query('agentId')),
      conversationId: c.req.query('conversationId'),
      limit,
      offset,
    }),
  )
})

/**
 * An Agent named by id, prefix or unique name, as everywhere else; undefined when none is. A saved
 * file outlives its Agent, so the id of one deleted since still names its files.
 */
function agentFilter(ref: string | undefined): string | undefined {
  if (!ref) return undefined
  try {
    return routeAgentRef(ref).id
  } catch (error) {
    if (error instanceof DomainError && error.message.startsWith('agent not found')) return ref
    throw error
  }
}

// Every saved file of a Team, an Agent or a conversation as one zip, as much as a zip holds: a
// larger selection is refused, never cut silently. Registered before `/:id`.
resultsRouter.get('/archive', (c) => {
  const db = getCtx().db
  const filter = {
    teamId: c.req.query('teamId'),
    agentId: agentFilter(c.req.query('agentId')),
    conversationId: c.req.query('conversationId'),
  }
  if (!filter.teamId && !filter.agentId && !filter.conversationId) {
    return c.json({ error: 'teamId, agentId or conversationId is required' }, 400)
  }
  const selected = results.listForArchive(db, filter)
  if (zipSize(selected) > ZIP_MAX_BYTES) {
    return c.json(
      {
        error:
          'These files are larger than 4 GiB together, more than a zip holds. Narrow the selection.',
      },
      413,
    )
  }
  if (selected.length === 0) return c.json({ error: 'No saved files match' }, 404)
  const name = `bazilion-${filter.teamId ?? 'files'}.zip`.replace(/[^\w.-]/g, '-')
  c.header('Content-Type', 'application/zip')
  c.header('Content-Disposition', `attachment; filename="${name}"`)
  c.header('Content-Security-Policy', "default-src 'none'; sandbox")
  return c.body(
    zipStream(
      selected.map((result) => ({
        name: result.name,
        modifiedAt: result.createdAt,
        byteLength: result.byteLength,
        sha256: result.sha256,
        // Read when the stream reaches the file; a file missing or not as saved ends the download.
        read: () => createReadStream(results.resultFile(db, result.id)),
      })),
    ),
  )
})

resultsRouter.get('/:id', (c) => {
  const result = results.get(getCtx().db, c.req.param('id'))
  if (!result) return c.json({ error: 'Result not found' }, 404)
  return c.json({ result })
})

/** A saved result's file, opened to be sent, or why not. */
function openResult(
  id: string,
): { result: AgentResult; file: OpenedFile } | 'not_found' | 'missing' {
  const db = getCtx().db
  const result = results.get(db, id)
  if (!result) return 'not_found'
  try {
    const fd = openSync(
      results.resultFile(db, result.id),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    )
    return { result, file: { fd, size: fstatSync(fd).size } }
  } catch {
    return 'missing'
  }
}

function sendResult(c: Context, disposition: 'inline' | 'attachment'): Response {
  const opened = openResult(c.req.param('id') ?? '')
  if (opened === 'not_found') return c.json({ error: 'Result not found' }, 404)
  if (opened === 'missing') return c.json({ error: 'The saved file is missing' }, 410)
  return fileAnswer(c, opened.file, {
    type: inlineType(opened.result),
    name: opened.result.name,
    disposition,
    sha256: opened.result.sha256,
    cache: 'immutable',
  })
}

// The file, saved to disk by the browser.
resultsRouter.get('/:id/download', (c) => sendResult(c, 'attachment'))

// The file, shown in the page: a picture, a video or a sound as itself, a PDF for the viewer to
// draw, anything to read as plain text. Whole, or the part a viewer asks for (`Range`).
resultsRouter.get('/:id/file', (c) => sendResult(c, 'inline'))

resultsRouter.delete('/:id', (c) => {
  if (!results.remove(getCtx().db, c.req.param('id'))) {
    return c.json({ error: 'Result not found' }, 404)
  }
  return c.json({ deleted: true })
})
