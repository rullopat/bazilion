// What a start put back for the turns it goes on with (lib/cut-turns.ts) is asked again in their
// Agents' topics. The daemon's stop replaced the buttons of what was posted there with a line that
// says so, and the turn that asked is not there to post anything: without this, an owner who
// answers from Telegram would have nothing left to answer on. Something to do and a request for a
// secret keep the message they have: they hold no turn, so the stop left their buttons alone.

import type { AgentQuestion, CommandApproval } from '@bazilion/api-types'
import { agentRepo } from '../../core/index.ts'
import { redactJsonValue } from '../../runtime/worker/runtime.ts'
import { commandApprovalRegistry } from '../bash-approval.ts'
import { secretsOf } from '../memory/conversations.ts'
import { questionRegistry } from '../questions.ts'
import { APPROVAL_TELEGRAM_DELAY_MS, scheduleApprovalPrompt } from './approvals.ts'
import { telegramLive } from './live.ts'
import { sendQuestionPrompt } from './questions.ts'

interface Kept {
  /** `fromTopic`: its turn answers a message from the topic, so it is asked there at once. */
  approvals: { approval: CommandApproval; fromTopic: boolean }[]
  cards: AgentQuestion[]
}

let kept: Kept = { approvals: [], cards: [] }

/** At a start: what waits for the owner again, to be asked in Telegram once the bot runs. */
export function askAgainInTelegram(asks: Kept): void {
  kept.approvals.push(...asks.approvals)
  kept.cards.push(...asks.cards)
  postWaitingAsks()
}

/**
 * The bot runs: ask what a start kept for it, each once, and only what still waits. A command of
 * a web or terminal chat goes there as it would have: once it has waited half a minute in all.
 */
export function postWaitingAsks(): void {
  const live = telegramLive()
  if (!live) return
  const { approvals, cards } = kept
  kept = { approvals: [], cards: [] }
  for (const { approval, fromTopic } of approvals) {
    if (!commandApprovalRegistry.get(approval.id)) continue
    const waited = Date.now() - approval.createdAt
    scheduleApprovalPrompt(
      // As the turn's own frame was: without the credentials a command may have spelled out.
      redactJsonValue(approval, secretsOf(live.db, approval.agentId)),
      fromTopic ? 0 : Math.max(0, APPROVAL_TELEGRAM_DELAY_MS - waited),
    )
  }
  for (const card of cards) {
    if (!questionRegistry.get(card.id)) continue
    const topicId = agentRepo.getTelegramTopicId(live.db, card.agentId)
    if (topicId === null) continue
    void sendQuestionPrompt(live, topicId, card).catch((error) =>
      console.warn(
        JSON.stringify({
          event: 'telegram_waiting_question_failed',
          agentId: card.agentId,
          errorName: error instanceof Error ? error.name : 'unknown',
        }),
      ),
    )
  }
}

/** Test-only. */
export function _resetWaitingAsksForTest(): void {
  kept = { approvals: [], cards: [] }
}
