// /api/config/memory-search: how Team memory is searched (Setup → What Agents can do → Memory
// search): the search in use, the provider's models it runs on, and what it still waits for.

import type { MemorySearchStatus } from '@bazilion/api-types'
import { getCtx } from '../lib/ctx.ts'
import { embedWaitingNotes, memorySearchStatus } from '../lib/memory/service.ts'
import { newRouter } from './http.ts'

export const memorySearchRouter = newRouter()

memorySearchRouter.get('/', async (c) => {
  const { db, paths } = getCtx()
  const status = await memorySearchStatus(db, paths, c.req.raw.signal)
  return c.json(status satisfies MemorySearchStatus)
})

/** Embeds the notes that wait, now: for after a run failed and its cause was put right. */
memorySearchRouter.post('/embed', async (c) => {
  const { db, paths } = getCtx()
  const status = await embedWaitingNotes(db, paths, c.req.raw.signal)
  return c.json(status satisfies MemorySearchStatus)
})
