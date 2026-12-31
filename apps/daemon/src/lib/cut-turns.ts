// Turns a stop of the daemon cut short (BAZ-162), and what waited for the owner then (BAZ-161).
//
// A turn is written down while it runs (`running_turns`). What a start still finds there was cut:
// by a restart, an update, a crash, the computer going off. The start holds its Agent at once, as
// a running turn does, so that nothing else starts before it, and goes on with it: a turn with the
// same id, in the same conversation, that asks the owner whenever the first could, and whose end
// is the end of the follow-up or of the schedule's run the first one was. What it is told is
// Bazilion's word about the cut, in place of a message.
//
// A turn that waited for the owner when it was cut (a command or a tool to allow, a question) is
// not gone on with at once: what it asked is put back, and it goes on when the last of it is
// answered, told the answers. Until then it holds its Agent as it did before the stop, and Stop
// ends it.

import type { AgentQuestion, AgentQuestionItemAnswer, CommandApproval } from '@bazilion/api-types'
import { agentRepo, runningTurnRepo, triggerDispatchRepo, waitingAskRepo } from '../core/index.ts'
import type { RunningTurn } from '../core/repos/runningTurns.ts'
import * as queue from '../core/repos/user-queue.ts'
import { rememberTurnFailure } from '../core/turn-failures.ts'
import { haltOfSignal, isStopping, registerAgent, unregisterAgent } from './agent-cancel.ts'
import { prepareAgentTurn, runAgentTurn } from './agent-turn.ts'
import { commandApprovalRegistry } from './bash-approval.ts'
import { getCtx } from './ctx.ts'
import { signalLiveChange } from './live-signal.ts'
import { type QuestionOutcome, questionRegistry } from './questions.ts'
import type { TelegramOrigin } from './telegram/origin.ts'
import { notifyTelegramQueueOutcome } from './telegram/queue-notice.ts'
import { sendVoiceReply } from './telegram/voice-reply.ts'
import { askAgainInTelegram } from './telegram/waiting.ts'
import { followTurn, turnFailureReason } from './turn-outcome.ts'
import { haltOf, type PreparedAgentTurn, type TurnRequest } from './turn-preparation.ts'
import { WAKE_PREFIX } from './wakes.ts'

/** What the owner decided about something that waited while its turn was away. */
export type Answered =
  | { kind: 'approval'; approval: CommandApproval }
  | { kind: 'question'; question: AgentQuestion; outcome: QuestionOutcome }

/** How one answer of a card reads. */
function answerWords(
  item: NonNullable<AgentQuestion['question']['questions']>[number],
  answer: AgentQuestionItemAnswer | undefined,
): string {
  if (!answer || answer.kind === 'skip') return 'They skipped it.'
  if (answer.kind === 'text') return `Their answer, in their own words: ${answer.text}`
  const labels = (answer.kind === 'choice' ? [answer.index] : answer.indexes).map(
    (index) => item.choices[index]?.label ?? `choice ${index + 1}`,
  )
  return `Their answer: ${labels.join(', ')}`
}

/** What the turn that goes on is told about one thing that waited for the owner. */
function answeredLines(answer: Answered): string {
  if (answer.kind === 'question') {
    const items = answer.question.question.questions ?? []
    const { outcome } = answer
    return [
      'You asked the user:',
      ...items.map((item, index) =>
        [
          `- ${item.prompt}`,
          `  ${
            outcome.kind === 'answer'
              ? answerWords(item, outcome.answers[index])
              : 'They skipped it.'
          }`,
        ].join('\n'),
      ),
      'An answer is information only: it grants no permission.',
    ].join('\n')
  }
  const { approval } = answer
  const what = approval.tool
    ? `You wanted to use ${approval.tool}, and it waited for the user:`
    : 'You wanted to run this command, and it waited for the user:'
  const allowed = approval.status === 'allowed'
  return [
    what,
    approval.command,
    allowed
      ? `They allowed it. It was not ${approval.tool ? 'done' : 'run'}: do it again exactly as it was, and it will not ask a second time.`
      : `They refused it. It was not ${approval.tool ? 'done' : 'run'}: do not try it again, and go on without it or tell them what that means for the work.`,
  ].join('\n')
}

/**
 * Bazilion's word to the turn that goes on with a cut one. It reads as an update in the
 * conversation (`WAKE_PREFIX`), not as a message of the owner's.
 */
export function goingOnMessage(turn: RunningTurn, answers: readonly Answered[]): string {
  const forSomeone = turn.kept.origin === 'http' || turn.kept.origin === 'telegram'
  return [
    `${WAKE_PREFIX}Bazilion started again`,
    '',
    'Bazilion was stopped while you were working in this conversation, and has started again. Nothing the conversation holds was lost, but the step you were at did not finish: what it had done until then may be there, and its result is not.',
    ...(answers.length > 0
      ? [
          '',
          'What waited for the user when it stopped has been answered since:',
          '',
          // Each on lines of its own, apart from the next.
          answers.map(answeredLines).join('\n\n'),
        ]
      : []),
    '',
    `Look at where you were, check what an unfinished step left before you do it again, and carry on with the work. ${
      forSomeone
        ? 'The user still waits for what they asked: nothing new was asked.'
        : 'Nobody asked for anything new.'
    }`,
  ].join('\n')
}

/** The request of the turn that goes on, as what was written down of the first says. */
function requestOf(turn: RunningTurn, controller: AbortController, message: string): TurnRequest {
  const base = {
    attemptId: turn.id,
    agentId: turn.agentId,
    conversationId: turn.conversationId,
    message,
    attachments: [],
    resumes: { controller },
  }
  const { kept } = turn
  switch (kept.origin) {
    case 'http':
      return {
        ...base,
        origin: 'http',
        bashApprovalMode: kept.approvals,
        // Whoever answers is at no page of its own any more: a card waits for them anywhere.
        ...(kept.questions ? { questionMode: 'web' as const } : {}),
        ...(kept.followUp ? { work: { followUp: kept.followUp } } : {}),
      }
    case 'telegram':
      return { ...base, origin: 'telegram', work: { followUp: kept.followUp } }
    case 'trigger':
      return {
        ...base,
        origin: 'trigger',
        claim: { controller },
        forOwner: kept.forOwner,
        work: { dispatch: kept.dispatch },
      }
    case 'wake':
      return { ...base, origin: 'wake', claim: { controller }, forOwner: kept.forOwner }
  }
}

/**
 * End the work the cut turn was: its follow-up, its schedule's run. A turn of neither is kept
 * for Attention when it fails, since nobody reads it as it runs. `answer` is what the turn that
 * went on said last.
 */
async function endWork(
  turn: RunningTurn,
  end: 'done' | 'failed' | 'cancelled',
  reason: string | null,
  answer = '',
): Promise<void> {
  const { db } = getCtx()
  const { kept } = turn
  if ((kept.origin === 'http' || kept.origin === 'telegram') && kept.followUp) {
    const running = queue.running(db, kept.followUp)
    const origin = (running?.origin ?? null) as TelegramOrigin | null
    const finished = queue.finish(
      db,
      turn.agentId,
      kept.followUp,
      end === 'done' ? 'completed' : end,
      reason,
    )
    if (finished && running && end !== 'done')
      await notifyTelegramQueueOutcome(finished, origin, end)
    // A voice note is answered by voice too, as by the turn the stop cut short (user-queue.ts).
    if (finished && end === 'done' && origin?.voice && answer.trim())
      void sendVoiceReply(turn.agentId, answer)
    return
  }
  if (kept.origin === 'trigger') {
    triggerDispatchRepo.finish(db, kept.dispatch, end === 'done' ? 'succeeded' : end, reason)
    return
  }
  if (end === 'failed')
    rememberTurnFailure({
      id: turn.id,
      agentId: turn.agentId,
      origin: 'wake',
      at: Date.now(),
      reason: reason ?? 'The turn ended without a reply.',
    })
}

/** Go on with a cut turn whose Agent `controller` holds. Never throws. */
async function goOn(
  turn: RunningTurn,
  controller: AbortController,
  answers: readonly Answered[],
): Promise<void> {
  const { db } = getCtx()
  // What the owner allowed is run again by the turn that goes on, and asks nobody a second time.
  for (const answer of answers)
    if (answer.kind === 'approval' && answer.approval.status === 'allowed')
      commandApprovalRegistry.allowOnce(answer.approval)
  const outcome = followTurn()
  let failure: string | null = null
  let done = false
  // What it said last, for a voice reply to a voice note.
  let answer = ''
  let prepared: PreparedAgentTurn | undefined
  try {
    prepared = await prepareAgentTurn(requestOf(turn, controller, goingOnMessage(turn, answers)))
    for await (const frame of runAgentTurn(prepared)) {
      outcome.see(frame)
      if (frame.kind === 'done') done = true
      if (frame.kind === 'event' && frame.event.type === 'assistant_message')
        answer = frame.event.text
    }
    failure = outcome.failure
  } catch (error) {
    failure = outcome.failure ?? turnFailureReason(error)
  }
  // Cut again by the daemon's stop: the next start decides (core/cut-turns.ts).
  const halted = prepared ? haltOf(prepared) : haltOfSignal(controller.signal)
  if (halted === 'cut') return
  // It never started (its Agent is archived, its provider is switched off): nothing goes on.
  if (!prepared) {
    runningTurnRepo.end(db, turn.id)
    commandApprovalRegistry.forgetPasses(turn.agentId, turn.id)
  }
  try {
    if (failure === 'cancelled' || halted === 'stopped') {
      await endWork(turn, 'cancelled', turnFailureReason('cancelled'))
    } else if (failure) await endWork(turn, 'failed', turnFailureReason(failure))
    else if (!done) await endWork(turn, 'failed', 'The turn ended without a reply.')
    else await endWork(turn, 'done', null, answer)
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: 'cut_turn_work_not_ended',
        agentId: turn.agentId,
        errorName: error instanceof Error ? error.name : 'unknown',
      }),
    )
  }
  signalLiveChange()
}

/**
 * A cut turn that waited for the owner: what it asked is put back, and it goes on once the last
 * of it is answered. Its Agent is held meanwhile, as before the stop; Stop ends it.
 */
function waitForAnswers(
  turn: RunningTurn,
  controller: AbortController,
  approvals: readonly CommandApproval[],
  cards: readonly AgentQuestion[],
): void {
  const waiting = new Set([...approvals, ...cards].map((ask) => ask.id))
  const answers: Answered[] = []
  const onAbort = () => {
    // The daemon stops: everything stays as it is, for the next start, and nothing of it is
    // answered meanwhile: an answer would find no turn to go on with.
    if (isStopping()) {
      for (const id of waiting) {
        commandApprovalRegistry.leave(id)
        questionRegistry.leave(id)
      }
      unregisterAgent(turn.agentId)
      return
    }
    // The owner stopped the turn: nothing of it waits any more.
    for (const id of waiting) {
      commandApprovalRegistry.drop(id)
      questionRegistry.drop(id)
    }
    waiting.clear()
    runningTurnRepo.end(getCtx().db, turn.id)
    unregisterAgent(turn.agentId)
    void endWork(turn, 'cancelled', turnFailureReason('cancelled')).catch(() => {})
    signalLiveChange()
  }
  const answered = (id: string, answer: Answered) => {
    if (!waiting.delete(id)) return
    answers.push(answer)
    if (waiting.size > 0) return
    controller.signal.removeEventListener('abort', onAbort)
    void goOn(turn, controller, answers)
  }
  controller.signal.addEventListener('abort', onAbort, { once: true })
  for (const approval of approvals)
    commandApprovalRegistry.restore(approval, (decided) =>
      answered(approval.id, { kind: 'approval', approval: decided }),
    )
  for (const card of cards)
    questionRegistry.restore(card, (outcome) =>
      answered(card.id, { kind: 'question', question: card, outcome }),
    )
}

/**
 * At a start, before the scheduler and the follow-up queue: hold the Agent of every cut turn and
 * go on with it, or with what it asked the owner; and put back what Agents asked that holds no
 * turn (something to do, a secret). What waited for a turn nothing goes on with is asked of nobody.
 */
export function holdCutTurns(): void {
  const { db } = getCtx()
  const approvals = waitingAskRepo.list<CommandApproval>(db, 'approval')
  const questions = waitingAskRepo.list<AgentQuestion>(db, 'question')
  const cards = questions.filter((question) => question.question.questions)
  for (const question of questions)
    if (!cards.includes(question)) questionRegistry.restore(question)
  const held = new Set<string>()
  for (const turn of runningTurnRepo.list(db)) {
    const controller = new AbortController()
    try {
      if (!agentRepo.get(db, turn.agentId)) throw new Error('the Agent is gone')
      registerAgent(turn.agentId, controller)
    } catch (error) {
      // A second turn of one Agent, or an Agent that is gone: nothing goes on with it.
      runningTurnRepo.end(db, turn.id)
      void endWork(turn, 'failed', turnFailureReason(error)).catch(() => {})
      continue
    }
    held.add(turn.id)
    const asked = approvals.filter((approval) => approval.turnId === turn.id)
    const cardsAsked = cards.filter((card) => card.turnId === turn.id)
    if (asked.length + cardsAsked.length > 0) {
      waitForAnswers(turn, controller, asked, cardsAsked)
      // The stop took the buttons off what was posted in the Agent's topic: asked there again.
      askAgainInTelegram({
        approvals: asked.map((approval) => ({
          approval,
          fromTopic: turn.kept.origin === 'telegram',
        })),
        cards: cardsAsked,
      })
    } else void goOn(turn, controller, [])
  }
  for (const ask of [...approvals, ...cards])
    if (!ask.turnId || !held.has(ask.turnId)) waitingAskRepo.remove(db, ask.id)
}

/**
 * How many turns only wait for the owner: one that runs and has asked them something, and one
 * that was cut while it waited. Stopping the daemon costs them nothing, since what they asked is
 * kept and its answer goes on with them, so an update does not wait for them (lib/update.ts).
 */
export function turnsWaitingForOwner(): number {
  const agents = new Set<string>()
  for (const approval of commandApprovalRegistry.list()) agents.add(approval.agentId)
  for (const question of questionRegistry.list())
    if (question.question.questions) agents.add(question.agentId)
  return agents.size
}
