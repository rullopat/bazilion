// Try again, on an Attention item: what failed is given once more as it was. A follow-up waits in
// its Agent's queue again, the messages a turn for new mail was given wait for their recipient
// again (request-states.ts), and a schedule's failed run runs once more now, in its conversation
// (the selected one when that is gone, as a run of the schedule would), the failed one set aside,
// and a turn for an update is given its updates again. What keeps nothing to give again (a
// failure from before the daemon's start) stays.

import type { RetryAttentionResponse } from '@bazilion/api-types'
import { parseAttentionKey, projectAttention, turnFailureRetries } from '../core/attention.ts'
import { DomainError } from '../core/errors.ts'
import { type BazilionDb, type Paths, triggerDispatchRepo } from '../core/index.ts'
import * as queue from '../core/repos/user-queue.ts'
import { forgetTurnFailure, retryTurnFailure as retryKeptFailure } from '../core/turn-failures.ts'
import { readableConversation } from './conversation-target.ts'
import { signalLiveChange } from './live-signal.ts'
import { retryMessage } from './request-states.ts'

export function retryAttention(db: BazilionDb, paths: Paths, key: string): RetryAttentionResponse {
  const parsed = parseAttentionKey(key)
  if (!parsed) throw new DomainError(400, 'invalid attention key')
  const item = projectAttention(db, { state: 'all', kind: parsed.kind, limit: 100_000 }).items.find(
    (entry) => entry.sourceId === parsed.sourceId,
  )
  if (!item) throw new DomainError(404, 'attention source not found or no longer eligible')
  if (!item.retry) throw new DomainError(409, 'nothing in this item can be tried again')
  const retried =
    parsed.kind === 'schedule_failure'
      ? retryScheduleRun(db, paths, parsed.sourceId)
      : retryTurnFailure(db, parsed.sourceId)
  signalLiveChange()
  return { retried }
}

function retryTurnFailure(db: BazilionDb, sourceId: string): number {
  const retries = turnFailureRetries(db, sourceId)
  if (!retries) return 0
  let retried = 0
  for (const id of retries.followUps) if (queue.retry(db, retries.agentId, id)) retried++
  for (const id of retries.messages) retryMessage(db, id)
  // Each turn for new mail is one failure, however many messages it was given; the retry of its
  // first message may have forgotten it already. A turn for an update queues its wakes again.
  for (const turn of retries.turns) if (!retryKeptFailure(turn)) forgetTurnFailure(turn)
  return retried + retries.turns.length
}

/** The schedule runs once more now, where the failed run ran; that run leaves Attention. */
function retryScheduleRun(db: BazilionDb, paths: Paths, dispatchId: string): number {
  const failed = triggerDispatchRepo.get(db, dispatchId)
  if (!failed) return 0
  const conversation = readableConversation(db, paths, failed.agentId, failed.conversationId)
  db.raw.transaction(() => {
    triggerDispatchRepo.materialize(db, {
      triggerId: failed.triggerId,
      agentId: failed.agentId,
      conversationId: conversation.id,
      scheduledAt: Date.now(),
    })
    db.raw.run(
      `INSERT INTO attention_acknowledgements (source_kind, source_id, acknowledged_at)
       VALUES ('schedule_failure', ?, ?)
       ON CONFLICT(source_kind, source_id) DO UPDATE SET acknowledged_at = excluded.acknowledged_at`,
      [dispatchId, Date.now()],
    )
  })()
  return 1
}
