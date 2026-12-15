// /api/teams/:id/memory: the Team's shared memory store, the same one every member Agent's
// memory_* tools use.

import type {
  DescribeMemoryFolderRequest,
  MemoryNewestResponse,
  MemoryWhere,
} from '@bazilion/api-types'
import type { Context } from 'hono'
import { getCtx } from '../lib/ctx.ts'
import { teamMemory } from '../lib/memory/service.ts'
import { sanitizeNativeModuleError } from '../lib/native-module-error.ts'
import { jsonBody, newRouter, onRouteError, routeTeam } from './http.ts'

export const teamMemoryRouter = newRouter()

// qmd's native SQLite diagnostics can contain absolute checkout paths. The memory index already
// sanitizes them; repeat it here so no route error can expose one.
teamMemoryRouter.onError((error, c) => {
  const safe = sanitizeNativeModuleError(error, { subject: 'Bazilion memory' })
  if (!(safe instanceof Error)) return c.json({ error: String(safe) }, 500)
  return onRouteError(safe, c)
})

async function openMemory(c: Context) {
  const { db, paths } = getCtx()
  return teamMemory(db, paths, routeTeam(c))
}

/**
 * `where=field=value`, repeatable: the front-matter fields every note found has. A field named
 * more than once matches any of its values; a value that reads as a number or true/false also
 * matches the text it was written as.
 */
export function parseWhere(
  pairs: readonly string[],
): { where: MemoryWhere | undefined } | { error: string } {
  const where: Record<string, (string | number | boolean)[]> = {}
  for (const pair of pairs) {
    const split = pair.indexOf('=')
    const field = split > 0 ? pair.slice(0, split).trim() : ''
    if (field === '') return { error: `where must be field=value: ${pair}` }
    const text = pair.slice(split + 1).trim()
    const typed = text === 'true' || text === 'false' ? text === 'true' : Number(text)
    const values =
      typeof typed === 'boolean' || (text !== '' && Number.isFinite(typed)) ? [text, typed] : [text]
    where[field] = [...(where[field] ?? []), ...values]
  }
  if (Object.keys(where).length === 0) return { where: undefined }
  return {
    where: Object.fromEntries(
      Object.entries(where).map(([field, values]) => [
        field,
        values.length === 1 ? (values[0] as string) : values,
      ]),
    ),
  }
}

teamMemoryRouter.get('/:id/memory', async (c) => c.json(await (await openMemory(c)).list()))

// The notes changed last, and how many there are: what the Team tab shows after every turn, without
// every note's text.
teamMemoryRouter.get('/:id/memory/newest', async (c) => {
  const limit = Number.parseInt(c.req.query('limit') ?? '5', 10)
  if (!Number.isInteger(limit) || limit < 1)
    return c.json({ error: 'limit must be 1 or more' }, 400)
  const notes = await (await openMemory(c)).list()
  return c.json({
    notes: notes.toSorted((a, b) => b.updatedAt - a.updatedAt).slice(0, limit),
    total: notes.length,
  } satisfies MemoryNewestResponse)
})

teamMemoryRouter.get('/:id/memory/search', async (c) => {
  const q = c.req.query('q')
  if (!q) return c.json({ error: 'q is required' }, 400)
  const limit = Number.parseInt(c.req.query('limit') ?? '10', 10)
  const parsed = parseWhere(c.req.queries('where') ?? [])
  if ('error' in parsed) return c.json({ error: parsed.error }, 400)
  const { where } = parsed
  return c.json(await (await openMemory(c)).search(q, { limit, ...(where ? { where } : {}) }))
})

// What each folder of the memory holds: given with every search hit in it.
teamMemoryRouter.get('/:id/memory-folders', async (c) =>
  c.json(await (await openMemory(c)).folders()),
)

teamMemoryRouter.put('/:id/memory-folders', async (c) => {
  const body = await jsonBody<DescribeMemoryFolderRequest>(c)
  if (
    typeof body?.path !== 'string' ||
    !(typeof body.description === 'string' || body.description === null)
  ) {
    return c.json(
      { error: 'body must be {"path": "<folder>/", "description": "<text>" | null}' },
      400,
    )
  }
  return c.json(await (await openMemory(c)).describeFolder(body.path, body.description))
})

// `:key{.+}` matches multi-segment keys (e.g. `notes/2026-04-25.md`); a plain param would only
// capture one segment.
teamMemoryRouter.get('/:id/memory/:key{.+}', async (c) =>
  c.json(await (await openMemory(c)).read(c.req.param('key'))),
)

teamMemoryRouter.put('/:id/memory/:key{.+}', async (c) => {
  const body = await jsonBody<{ content: string }>(c)
  if (typeof body?.content !== 'string') return c.json({ error: 'content is required' }, 400)
  return c.json(await (await openMemory(c)).write(c.req.param('key'), body.content))
})

teamMemoryRouter.delete('/:id/memory/:key{.+}', async (c) => {
  await (await openMemory(c)).remove(c.req.param('key'))
  return c.body(null, 204)
})
