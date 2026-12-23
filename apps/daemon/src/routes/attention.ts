// /api/attention: what needs the operator's attention (questions and commands Agents are waiting
// on, failed schedules and background turns, stopped message chains, interrupted follow-ups),
// acknowledging what only informs, and trying again what failed.

import type { AttentionKind, AttentionState } from '@bazilion/api-types'
import {
  ATTENTION_KINDS,
  acknowledgeAllAttention,
  acknowledgeAttention,
  attentionSummary,
  projectAttention,
} from '../core/index.ts'
import { retryAttention } from '../lib/attention-retry.ts'
import { waitingAttention } from '../lib/attention-waiting.ts'
import { getCtx } from '../lib/ctx.ts'
import { signalLiveChange } from '../lib/live-signal.ts'
import { newRouter } from './http.ts'

export const attentionRouter = newRouter()

attentionRouter.get('/', (c) => {
  const state = (c.req.query('state') ?? 'open') as AttentionState
  if (!['open', 'acknowledged', 'all'].includes(state))
    return c.json({ error: 'invalid attention state' }, 400)
  const kind = c.req.query('kind') as AttentionKind | undefined
  if (kind && !ATTENTION_KINDS.includes(kind))
    return c.json({ error: 'invalid attention kind' }, 400)
  const rawLimit = c.req.query('limit')
  const limit = rawLimit === undefined ? 100 : Number(rawLimit)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
    return c.json({ error: 'attention limit must be between 1 and 200' }, 400)
  const db = getCtx().db
  return c.json(projectAttention(db, { state, kind, limit }, waitingAttention(db)))
})

attentionRouter.get('/summary', (c) => {
  const db = getCtx().db
  return c.json(attentionSummary(db, waitingAttention(db)))
})

attentionRouter.post('/acknowledge-all', (c) => {
  const acknowledged = acknowledgeAllAttention(getCtx().db)
  signalLiveChange()
  return c.json({ acknowledged })
})

attentionRouter.post('/:key/acknowledge', (c) => {
  const item = acknowledgeAttention(getCtx().db, c.req.param('key'), true)
  signalLiveChange()
  return c.json({ item })
})
/** Try again what the item stands for, where it can be (its `retry`). */
attentionRouter.post('/:key/retry', (c) => {
  const ctx = getCtx()
  return c.json(retryAttention(ctx.db, ctx.paths, c.req.param('key')))
})

attentionRouter.delete('/:key/acknowledgement', (c) => {
  const item = acknowledgeAttention(getCtx().db, c.req.param('key'), false)
  signalLiveChange()
  return c.json({ item })
})
