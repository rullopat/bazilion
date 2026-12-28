// /api/config/memory-search: how Team memory is searched (Setup → What Agents can do → Memory search), and the
// downloads of the models that search by meaning runs on.

import type { MemorySearchStatus } from '@bazilion/api-types'
import { getCtx } from '../lib/ctx.ts'
import {
  memorySearchStatus,
  memorySettingsChanged,
  removeUnusedMemoryModels,
} from '../lib/memory/service.ts'
import { newRouter } from './http.ts'

export const memorySearchRouter = newRouter()

memorySearchRouter.get('/', async (c) => {
  const { db, paths } = getCtx()
  return c.json((await memorySearchStatus(db, paths)) satisfies MemorySearchStatus)
})

// The model files the search does not use now (the reranker's, once reranking is off) go, when
// the owner says so.
memorySearchRouter.delete('/models', async (c) => {
  const { db, paths } = getCtx()
  return c.json((await removeUnusedMemoryModels(db, paths)) satisfies MemorySearchStatus)
})

// Try again: a download that failed starts again, from where it stopped.
memorySearchRouter.post('/models', async (c) => {
  const { db, paths } = getCtx()
  memorySettingsChanged(db, paths)
  return c.json((await memorySearchStatus(db, paths)) satisfies MemorySearchStatus)
})
