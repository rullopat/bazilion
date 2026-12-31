// In-process scheduler for interval/cron agent triggers and inbox
// auto-delivery.
//
// Each tick does two jobs:
//
//   1. Scheduled-trigger delivery. Loads enabled `agent_triggers` rows and
//      records whichever occurrences are due in `trigger_dispatches`. A
//      trigger is "due" when:
//        - interval: last_fired_at + intervalSec*1000 ≤ now (never-fired
//          uses created_at as the baseline)
//        - cron:     current minute's wall-clock matches expression AND
//          last_fired_at's minute < current minute (a minute that passed
//          while the daemon was down is not caught up)
//        - once:     run_at ≤ now and it has not run since (a time that passed
//          while the daemon was down runs at the next start, as an interval does)
//      A schedule runs in its own conversation when it has one (an Agent's
//      schedule_add sets the one it was set in), else in the selected one.
//      While a trigger has an open occurrence, later ones coalesce. Each
//      occurrence runs at most once: it stays pending while its Agent is busy,
//      then runs and ends succeeded, failed or cancelled. Nothing is retried;
//      a run cut short by a daemon stop is marked failed at the next boot.
//
//   2. Inbox auto-delivery (always on). Scans `messages` for recipients
//      with unread mail. For each idle recipient (not already running /
//      firing), drains all their unread messages in one transaction and
//      fires a turn whose prompt embeds the messages. Marking read happens
//      *inside* the drain transaction so two concurrent ticks can't
//      double-dispatch. A wake whose turn cannot start puts the messages
//      back to unread and that Agent's wakes back off (10 s, doubling to
//      5 min) until a turn starts. To disable both triggers AND auto-delivery, set
//      `BAZILION_SCHEDULER=off` — there is no separate inbox-only knob
//      because free inter-agent messaging is a baseline Bazilion promise.
//
// Concurrency: each dispatch gets an in-memory "firing" guard so one process
// cannot start it twice. Auto-delivery uses the same mechanism keyed on
// `msg-wake:<agentId>`. last_fired_at is the occurrence watermark and
// read_at owns inbox-delivery state.

import type { AgentTrigger, Message, TriggerDispatch } from '@bazilion/api-types'
import {
  agentRepo,
  mergeSecretsIntoEnv,
  messageReach,
  messageRepo,
  triggerDispatchRepo,
  triggerRepo,
} from '../core/index.ts'
import * as conversations from '../core/repos/conversations.ts'
import { forgetTurnFailure, rememberTurnFailure } from '../core/turn-failures.ts'
import { resolveShellSecurityConfig } from '../runtime/shell/security.ts'
import { haltOfSignal, isActiveAgent, registerAgent, unregisterAgent } from './agent-cancel.ts'
import { selectCausalParent } from './agent-loop-guard.ts'
import { prepareAgentTurn, runAgentTurn } from './agent-turn.ts'
import { openRequestConversation, readableConversation } from './conversation-target.ts'
import { matchesCron, type ParsedCron, parseCron } from './cron.ts'
import { getCtx } from './ctx.ts'
import { endExchangeTurn, exchangeSoFar, noteExchangeTurn } from './exchanges.ts'
import { signalLiveChange } from './live-signal.ts'
import { messageFileLines } from './message-files.ts'
import { repliesToOwnerWork } from './owner-work.ts'
import { forgetWokenTurn, noteWokenTurn } from './request-states.ts'
import { floorToMinute } from './trigger-timing.ts'
import { followTurn, turnFailureReason } from './turn-outcome.ts'
import { haltOf, type PreparedAgentTurn } from './turn-preparation.ts'
import { agentsWithWakes, queueWake, returnWakes, takeWakes, wakeMessage } from './wakes.ts'

const SCHEDULER_KEY = Symbol.for('bazilion.scheduler')
const TICK_MS = Number(process.env.BAZILION_SCHEDULER_TICK_MS ?? 5_000)
/** Delay before retrying an inbox wake whose turn could not start; doubles up to the max. */
const INBOX_RETRY_BASE_MS = 10_000
const INBOX_RETRY_MAX_MS = 5 * 60_000

interface SchedulerState {
  timer: NodeJS.Timeout | null
  firing: Set<string>
  cronCache: Map<string, ParsedCron>
  /** Running ticks, including their lifecycle-lease waits before Agent-turn registration. */
  inFlight: Set<Promise<void>>
  /** Agents whose last inbox wake could not start a turn; cleared once one starts. */
  inboxBackoff: Map<string, { delayMs: number; nextAttemptAt: number }>
  /** The same for wakes (a job's end, a picture, an answer). */
  wakeBackoff: Map<string, { delayMs: number; nextAttemptAt: number }>
  stopped: boolean
  stopPromise?: Promise<void>
}

function state(): SchedulerState {
  const g = globalThis as unknown as Record<symbol, SchedulerState | undefined>
  let s = g[SCHEDULER_KEY]
  if (!s) {
    s = {
      timer: null,
      firing: new Set(),
      cronCache: new Map(),
      inFlight: new Set(),
      inboxBackoff: new Map(),
      wakeBackoff: new Map(),
      stopped: false,
    }
    g[SCHEDULER_KEY] = s
  }
  return s
}

function isDue(t: AgentTrigger, now: number, cronCache: Map<string, ParsedCron>): boolean {
  if (!t.enabled) return false
  if (t.kind === 'once') return t.runAt !== null && now >= t.runAt && !triggerRepo.onceDone(t)
  if (t.kind === 'interval') {
    const every = (t.intervalSec ?? 0) * 1000
    if (every <= 0) return false
    const baseline = t.lastFiredAt ?? t.createdAt
    return now - baseline >= every
  }
  if (t.kind === 'cron') {
    if (!t.cronExpr) return false
    let parsed = cronCache.get(t.cronExpr)
    if (!parsed) {
      try {
        parsed = parseCron(t.cronExpr)
      } catch {
        return false
      }
      cronCache.set(t.cronExpr, parsed)
    }
    const nowFloor = floorToMinute(now)
    if (t.lastFiredAt && floorToMinute(t.lastFiredAt) === nowFloor) return false
    return matchesCron(parsed, new Date(nowFloor))
  }
  return false
}

function scheduledOccurrence(t: AgentTrigger, now: number): number {
  if (t.kind === 'cron') return floorToMinute(now)
  if (t.kind === 'once') return t.runAt ?? now
  const baseline = t.lastFiredAt ?? t.createdAt
  const every = (t.intervalSec ?? 0) * 1000
  if (every <= 0) return now
  return baseline + Math.floor((now - baseline) / every) * every
}

async function fireTrigger(dispatch: TriggerDispatch): Promise<void> {
  const s = state()
  const key = `trigger-dispatch:${dispatch.id}`
  if (s.stopped || s.firing.has(key)) return
  s.firing.add(key)
  try {
    const ctx = getCtx()
    const t = triggerRepo.get(ctx.db, dispatch.triggerId)
    if (!t?.enabled) {
      triggerDispatchRepo.finish(ctx.db, dispatch.id, 'cancelled', 'trigger is disabled or deleted')
      return
    }
    if (agentRepo.get(ctx.db, t.agentId)?.status === 'archived') {
      triggerDispatchRepo.finish(ctx.db, dispatch.id, 'cancelled', 'agent is archived')
      return
    }
    // A busy Agent keeps the occurrence pending; a later tick runs it.
    if (isActiveAgent(t.agentId)) return
    if (!triggerDispatchRepo.start(ctx.db, dispatch.id)) return

    // Preparation takes over the registration (and drops it if it refuses the turn).
    const controller = new AbortController()
    registerAgent(t.agentId, controller)

    const outcome = followTurn()
    let failure: string | null = null
    let preparedTurn: PreparedAgentTurn | undefined
    try {
      preparedTurn = await prepareAgentTurn({
        origin: 'trigger',
        attemptId: `${t.id}:${dispatch.scheduledAt}`,
        agentId: t.agentId,
        conversationId: dispatch.conversationId,
        message: t.setBy === 'agent' ? ownScheduleMessage(t) : t.message,
        attachments: [],
        claim: { controller },
        // Its end is told to the owner's devices, and so is the end of what it starts.
        forOwner: t.notify,
        // The run ends with its turn, or with the one that goes on with it after a restart.
        work: { dispatch: dispatch.id },
      })
      // Drain the turn; we don't stream to anyone. The dispatch row carries the
      // outcome, while pi's session JSONL remains the transcript.
      for await (const frame of runAgentTurn(preparedTurn)) outcome.see(frame)
      if (outcome.failure !== null) {
        console.warn(
          JSON.stringify({
            event: 'scheduled_trigger_failed',
            triggerId: t.id,
            dispatchId: dispatch.id,
          }),
        )
        failure = turnFailureReason(outcome.failure)
      }
    } catch (err) {
      console.warn(
        JSON.stringify({
          event: 'scheduled_trigger_unavailable',
          triggerId: t.id,
          dispatchId: dispatch.id,
          errorName: err instanceof Error ? err.name : 'unknown',
        }),
      )
      failure = turnFailureReason(err)
    } finally {
      const halted = preparedTurn ? haltOf(preparedTurn) : haltOfSignal(controller.signal)
      if (halted === null) {
        triggerDispatchRepo.finish(ctx.db, dispatch.id, failure ? 'failed' : 'succeeded', failure)
      } else if (halted === 'cut') {
        // The daemon's stop cut the turn short: the run still runs, and the next start goes on
        // with its turn (lib/cut-turns.ts) or, when it does not, fails the run as interrupted.
      } else {
        triggerDispatchRepo.finish(ctx.db, dispatch.id, 'cancelled', 'agent turn cancelled')
      }
    }
  } finally {
    s.firing.delete(key)
  }
}

/**
 * The message of a schedule the Agent set itself, framed so it knows the time came rather than
 * the owner writing to it now.
 */
export function ownScheduleMessage(t: AgentTrigger): string {
  const set = new Date(t.createdAt).toLocaleString()
  return `[A schedule you set on ${set} (schedule ${t.id}) is due. What you wrote for this time:]\n\n${t.message}`
}

function decodeText(payload: string): string {
  try {
    const obj = JSON.parse(payload) as { text?: unknown }
    if (typeof obj.text === 'string') return obj.text
  } catch {}
  return payload
}

// Sentinel prepended to every inbox-wake prompt. The web chat UI detects it
// to render the bubble with a distinct "inter-agent" style instead of the
// default user-message styling. Kept in sync by copy with `chat.ts`'s
// INBOX_WAKE_PREFIX constant.
const INBOX_WAKE_PREFIX = '[[bazilion:inbox-wake]]\n'

/**
 * Build a wake-up prompt for an agent that has unread mail. The prompt is
 * framed as a user-side system notice — not an agent-style message — so the
 * recipient's LLM understands this is the runtime telling it "here's what
 * arrived for you".
 *
 * Loop prevention: we differentiate by `replyTo`. A NEW message (no
 * `replyTo`) opens a thread, and the sender is waiting for an answer — the
 * agent must respond at least once. A REPLY (`replyTo` set) is already
 * closing a round-trip, so the agent sends nothing back. This single
 * asymmetry is enough to terminate conversations after one exchange instead
 * of ping-ponging forever ("you have to answer me" → "no you have to
 * answer me" → …). A request is worked on in a conversation of its own; a reply in the one its
 * question was sent from, which the user reads, so what it brought back is told to them there,
 * with the files it names. A notice says a request of the Agent's failed.
 */
function buildInboxPrompt(
  agentId: string,
  messages: Message[],
  fromNames: Map<string, string>,
  soFar: string | null = null,
  /** The senders Team Policy lets this Agent only answer. */
  onlyAnswered: ReadonlySet<string> = new Set(),
  /** Where the files a message brought are, as the Agent's tools name them. */
  fileLines: (message: Message) => string[] = () => [],
): string {
  const lines: string[] = [INBOX_WAKE_PREFIX.trimEnd()]
  lines.push(
    `You have ${messages.length} new message${messages.length === 1 ? '' : 's'} in your inbox:`,
  )
  lines.push('')
  const newThread: Message[] = []
  const noReply: Message[] = []
  const notices: Message[] = []
  for (const m of messages) {
    const name = fromNames.get(m.fromAgentId)
    const fromLabel = name ? `${name} (${m.fromAgentId})` : m.fromAgentId
    // A line of the message shaped like a header would start a message of its own (and the web
    // would show it as from that Agent): indented, it is the message's text.
    const text = decodeText(m.payload).replace(/^--- from /gm, ' --- from ')
    // A message whose sender asked for no answer says so in its own header, so each message of a
    // wake that brings several is read the way it was sent.
    const silent = !m.replyTo && !messageRepo.deliveryOf(m.payload).reply
    const header =
      m.notice === 'failed'
        ? `--- from Bazilion (message ${m.id}, notice about ${m.replyTo}) ---`
        : m.replyTo
          ? `--- from ${fromLabel} (message ${m.id}, reply to ${m.replyTo}) ---`
          : silent
            ? `--- from ${fromLabel} (message ${m.id}, no reply asked) ---`
            : `--- from ${fromLabel} (message ${m.id}) ---`
    lines.push(header)
    lines.push(text)
    lines.push(...fileLines(m))
    lines.push('')
    if (m.notice !== null) notices.push(m)
    else if (silent) noReply.push(m)
    else if (!m.replyTo) newThread.push(m)
  }
  if (newThread.length > 0) {
    lines.push(
      `You MUST reply to the ${newThread.length} new message${newThread.length === 1 ? '' : 's'} above ` +
        '(the ones that are NOT marked as a reply). For each, call ' +
        '`send_message(to=<sender agent id>, text=<your reply>, reply_to=<the message id shown in the header>)`. ' +
        'Give a concrete answer if you can; a brief acknowledgement is fine if the message is purely informational. ' +
        'Avoid asking follow-up questions — answer with what you already know. ' +
        'IMPORTANT: do NOT demand a response from the sender in your reply — they already got what they asked for, ' +
        'and asking them back to reply just creates infinite loops.',
    )
    const answered = [
      ...new Set(
        newThread
          .filter((m) => onlyAnswered.has(m.fromAgentId))
          .map((m) => fromNames.get(m.fromAgentId) ?? m.fromAgentId),
      ),
    ]
    if (answered.length > 0) {
      lines.push(
        `Team Policy lets you only answer ${answered.join(', ')}: for each of these messages your reply is the one message you can send its sender. ` +
          'When it asks for work, do the work first and send the reply with the result, not an acknowledgement.',
      )
    }
  }
  if (noReply.length > 0) {
    const one = noReply.length === 1
    lines.push(
      `No reply was asked for the message${one ? '' : 's'} marked "no reply asked": read ${one ? 'it' : 'them'} ` +
        `and do what ${one ? 'it says' : 'they say'}, but do not send ${one ? 'its' : 'their'} sender anything back ` +
        'unless something new needs them. The user reads this conversation, so tell them here in a line or two what ' +
        `came and what you did about it.`,
    )
  }
  if (notices.length > 0) {
    const one = notices.length === 1
    lines.push(
      `${one ? 'The message from Bazilion says' : 'The messages from Bazilion say'} that the turn working on ${one ? 'a request' : 'requests'} you sent failed. ` +
        'The user reads this conversation: tell them in a line what failed, and that they can try it again. Do not send it again yourself: when they try it again, its answer comes to you here.',
    )
  }
  const replies = messages.filter((m) => m.replyTo && m.notice === null)
  if (replies.length > 0) {
    const which =
      newThread.length + noReply.length + notices.length > 0
        ? `The other message${replies.length === 1 ? ' is a reply' : 's are replies'}`
        : replies.length === 1
          ? 'This message is a reply'
          : 'These messages are replies'
    lines.push(
      `${which} to something you sent. Do not message the sender back: that thread is closed, ` +
        'unless the reply raises a genuinely new question or action. ' +
        'The user reads this conversation, so your answer here is for them. ' +
        'When a reply brings back the result of something you handed out, tell the user in a few lines what came back, ' +
        'and send them with `deliver_file` each file it names that they should see. ' +
        'When it is only an acknowledgement, one line is enough.',
    )
  }
  if (soFar) lines.push('', soFar)
  // reference the recipient id so the agent knows which mailbox this is for
  // in case it was spawned without persona context
  lines.push(`(recipient: ${agentId})`)
  return lines.join('\n')
}

async function fireInboxWake(agentId: string): Promise<void> {
  const s = state()
  const key = `msg-wake:${agentId}`
  if (s.stopped || s.firing.has(key)) return
  const backoff = s.inboxBackoff.get(agentId)
  if (backoff && Date.now() < backoff.nextAttemptAt) return
  const ctx = getCtx()
  // Skip agents with an active turn — they'll pick up the messages on their
  // next natural turn or via the next tick after the current one ends.
  if (isActiveAgent(agentId)) return
  s.firing.add(key)
  const controller = new AbortController()
  let registered = false
  let handoffStarted = false
  let turnStarted = false
  let woken: string | undefined
  try {
    // A reply is handled in the conversation its question was sent from; a request in its
    // exchange's own conversation, opened for its first message. One conversation's mail per
    // wake: the rest waits for the next.
    const next = messageRepo.nextInboxConversation(ctx.db, agentId)
    if (next === undefined) return
    if (agentRepo.get(ctx.db, agentId)?.status === 'archived') return
    const handledIn =
      'opens' in next
        ? openRequestConversation(ctx.db, ctx.paths, agentId, next.opens).id
        : next.conversationId
    const conversation = readableConversation(ctx.db, ctx.paths, agentId, handledIn)
    // The wake's mail is its turn's to work on (lib/request-states.ts).
    const attemptId = `inbox:${'opens' in next ? next.opens.id : next.first.id}`
    // Registering inside the drain transaction puts the messages back if it fails.
    // An Agent archived since the tick listed it keeps its mail unread until unarchived.
    const msgs = ctx.db.raw.transaction(() => {
      if (agentRepo.get(ctx.db, agentId)?.status === 'archived') return []
      const drained = messageRepo.drainUnreadForAgent(ctx.db, agentId, handledIn, attemptId)
      if (drained.length > 0) {
        registerAgent(agentId, controller)
        registered = true
      }
      return drained
    })()
    // Raced with another consumer, or the Agent was archived: nothing to do.
    if (msgs.length === 0) return
    // Its sender withdrawing a message stops this turn.
    noteWokenTurn(attemptId, controller)
    woken = attemptId
    const fromIds = new Set(msgs.map((m) => m.fromAgentId))
    const fromNames = new Map<string, string>()
    for (const fid of fromIds) {
      const sender = agentRepo.get(ctx.db, fid)
      if (sender) fromNames.set(fid, sender.name)
    }
    const causalParentMessageId = selectCausalParent(msgs)
    const dir = agentRepo.get(ctx.db, agentId)?.dir
    const docker =
      resolveShellSecurityConfig(mergeSecretsIntoEnv(ctx.db, ctx.authToken)).sandboxMode ===
      'docker'
    const message = buildInboxPrompt(
      agentId,
      msgs,
      fromNames,
      exchangeSoFar(ctx.db, msgs, causalParentMessageId),
      new Set([...fromIds].filter((fid) => messageReach(ctx.db, agentId, fid).may === 'answer')),
      (m) => (dir ? messageFileLines(dir, m.id, m.files, docker) : []),
    )
    const exchange = msgs.find((m) => m.id === causalParentMessageId)?.causalChainId
    // Preparation now owns the registration.
    handoffStarted = true
    let preparedTurn: Awaited<ReturnType<typeof prepareAgentTurn>>
    try {
      preparedTurn = await prepareAgentTurn({
        origin: 'inbox',
        attemptId,
        agentId,
        conversationId: conversation.id,
        message,
        attachments: [],
        causalParentMessageId,
        claim: { controller },
        // A reply to what the Agent asked while working for the owner: its end is told to them.
        forOwner: repliesToOwnerWork(msgs),
      })
    } catch (error) {
      // No turn started (e.g. an invalid shell configuration): unread again,
      // retried after the backoff recorded below.
      messageRepo.release(
        ctx.db,
        msgs.map((message) => message.id),
      )
      throw error
    }
    turnStarted = true
    s.inboxBackoff.delete(agentId)
    if (forgetTurnFailure(`inbox-start:${agentId}`)) signalLiveChange()
    const outcome = followTurn()
    let failure: string | null = null
    // The Connections tab shows the exchange going on, and stopping it stops this turn.
    if (exchange) noteExchangeTurn(agentId, exchange)
    try {
      for await (const frame of runAgentTurn(preparedTurn)) outcome.see(frame)
      if (outcome.failure !== null) failure = turnFailureReason(outcome.failure)
    } catch (error) {
      failure = turnFailureReason(outcome.failure ?? error)
    } finally {
      endExchangeTurn(agentId)
    }
    // Cut short by the daemon stopping, the turn gave its mail back for the next start.
    const halted = haltOf(preparedTurn)
    if (halted === 'cut') return
    // Stopped by the operator (or the Agent archived): cancelled, not failed.
    if (failure && halted === null) {
      console.warn(JSON.stringify({ event: 'inbox_wake_failed', agentId, failure: 'turn_failed' }))
      // The mail was read by a turn that failed: Attention says so, as for a failed follow-up.
      rememberTurnFailure({
        id: attemptId,
        agentId,
        origin: 'inbox',
        at: Date.now(),
        reason: failure,
      })
      signalLiveChange()
    }
  } catch (err) {
    if (!handoffStarted && registered) unregisterAgent(agentId)
    let retryInMs: number | undefined
    if (!turnStarted) {
      retryInMs = backoff ? Math.min(backoff.delayMs * 2, INBOX_RETRY_MAX_MS) : INBOX_RETRY_BASE_MS
      s.inboxBackoff.set(agentId, { delayMs: retryInMs, nextAttemptAt: Date.now() + retryInMs })
      // The mail stays unread and is tried again; one item says why it cannot start.
      rememberTurnFailure({
        id: `inbox-start:${agentId}`,
        agentId,
        origin: 'inbox',
        at: Date.now(),
        reason: turnFailureReason(err),
      })
      signalLiveChange()
    }
    console.warn(
      JSON.stringify({
        event: 'inbox_wake_unavailable',
        agentId,
        errorName: err instanceof Error ? err.name : 'unknown',
        retryInMs,
      }),
    )
  } finally {
    if (woken) forgetWokenTurn(woken)
    s.firing.delete(key)
  }
}

/** Run a wake turn: what the Agent started has an update (see wakes.ts). */
async function fireWake(agentId: string): Promise<void> {
  const s = state()
  const key = `wake:${agentId}`
  if (s.stopped || s.firing.has(key) || isActiveAgent(agentId)) return
  const backoff = s.wakeBackoff.get(agentId)
  if (backoff && Date.now() < backoff.nextAttemptAt) return
  const ctx = getCtx()
  const agent = agentRepo.get(ctx.db, agentId)
  // A deleted Agent's wakes go; an archived one's wait until it is restored.
  if (!agent) {
    while (takeWakes(agentId).length > 0) {}
    // What waited for these wakes (an update, lib/update.ts) hears that they are gone.
    signalLiveChange()
    return
  }
  if (agent.status !== 'idle') return
  s.firing.add(key)
  const controller = new AbortController()
  const wakes = takeWakes(agentId)
  const first = wakes[0]
  if (!first) {
    // None was still wanted.
    s.firing.delete(key)
    signalLiveChange()
    return
  }
  registerAgent(agentId, controller)
  const attemptId = `wake:${first.id}`
  let turnStarted = false
  let preparing = false
  try {
    const conversationId = readableConversation(ctx.db, ctx.paths, agentId, first.conversationId).id
    preparing = true
    const preparedTurn = await prepareAgentTurn({
      origin: 'wake',
      attemptId,
      agentId,
      conversationId,
      message: wakeMessage(wakes),
      attachments: [],
      claim: { controller },
      // The turn's end is told to the owner's devices when any of this work was theirs.
      forOwner: wakes.some((wake) => wake.forOwner === true),
    })
    turnStarted = true
    s.wakeBackoff.delete(agentId)
    if (forgetTurnFailure(`wake-start:${agentId}`)) signalLiveChange()
    for (const wake of wakes) wake.onFired?.()
    const outcome = followTurn()
    let failure: string | null = null
    try {
      for await (const frame of runAgentTurn(preparedTurn)) outcome.see(frame)
      if (outcome.failure !== null) failure = turnFailureReason(outcome.failure)
    } catch (error) {
      failure = turnFailureReason(outcome.failure ?? error)
    }
    // One the daemon's stop cut short goes on at the next start, and one stopped is no failure.
    if (failure && haltOf(preparedTurn) === null) {
      rememberTurnFailure({
        id: attemptId,
        agentId,
        origin: 'wake',
        at: Date.now(),
        reason: failure,
        // Try again gives the same updates once more. Their turn has started, so what they asked
        // when it was due (a job's end not seen yet) and did then is done: they go without it.
        retry: () => {
          for (const { stillWanted: _, onFired: __, ...wake } of wakes) queueWake(wake)
          signalLiveChange()
        },
      })
      signalLiveChange()
    }
  } catch (error) {
    if (!turnStarted) {
      // Preparation releases the registration it was handed; before it, nothing has.
      if (!preparing) unregisterAgent(agentId)
      // The wakes wait, and are tried after a pause.
      returnWakes(wakes)
      const delayMs = backoff
        ? Math.min(backoff.delayMs * 2, INBOX_RETRY_MAX_MS)
        : INBOX_RETRY_BASE_MS
      s.wakeBackoff.set(agentId, { delayMs, nextAttemptAt: Date.now() + delayMs })
      rememberTurnFailure({
        id: `wake-start:${agentId}`,
        agentId,
        origin: 'wake',
        at: Date.now(),
        reason: turnFailureReason(error),
      })
      signalLiveChange()
    }
    console.warn(
      JSON.stringify({
        event: 'wake_unavailable',
        agentId,
        errorName: error instanceof Error ? error.name : 'unknown',
      }),
    )
  } finally {
    s.firing.delete(key)
  }
}

/**
 * How many Agents have a wake that this scheduler will make a turn of: the Agent is there and
 * not archived, and the last try to start its turn did not fail. An update waits for them as
 * it waits for running turns (lib/update.ts): wakes do not outlive the daemon, so what a helper
 * answered would never reach its Agent.
 */
export function wakesDue(): number {
  const s = state()
  if (s.stopped || !s.timer) return 0
  const { db } = getCtx()
  return agentsWithWakes().filter(
    (agentId) => !s.wakeBackoff.has(agentId) && agentRepo.get(db, agentId)?.status === 'idle',
  ).length
}

async function runTick(): Promise<void> {
  const s = state()
  if (s.stopped) return
  const now = Date.now()
  const ctx = getCtx()
  let triggers: AgentTrigger[]
  let recipients: string[] = []
  try {
    triggers = triggerRepo.listEnabled(ctx.db)
    recipients = messageRepo.listRecipientsWithUnread(ctx.db)
  } catch (err) {
    console.error('[scheduler] tick read failed:', err)
    return
  }
  for (const t of triggers) {
    if (s.stopped) return
    if (isDue(t, now, s.cronCache)) {
      const occurrence = scheduledOccurrence(t, now)
      try {
        if (!triggerDispatchRepo.hasOpenForTrigger(ctx.db, t.id)) {
          // Its own conversation while it still exists, else the selected one.
          const pinned =
            t.conversationId && conversations.get(ctx.db, t.agentId, t.conversationId)
              ? t.conversationId
              : undefined
          const conversation = readableConversation(ctx.db, ctx.paths, t.agentId, pinned)
          ctx.db.raw.transaction(() => {
            triggerDispatchRepo.materialize(ctx.db, {
              triggerId: t.id,
              agentId: t.agentId,
              conversationId: conversation.id,
              scheduledAt: occurrence,
            })
            triggerRepo.markFired(ctx.db, t.id, occurrence)
          })()
        } else if (t.kind !== 'once') triggerRepo.markFired(ctx.db, t.id, occurrence)
        // A one-time schedule moved while its earlier run is open stays due for when it ends.
      } catch (error) {
        console.warn(
          JSON.stringify({
            event: 'trigger_conversation_unavailable',
            triggerId: t.id,
            errorName: error instanceof Error ? error.name : 'unknown',
          }),
        )
      }
    }
  }
  if (s.stopped) return
  const work: Promise<void>[] = []
  for (const dispatch of triggerDispatchRepo.listPending(ctx.db)) {
    work.push(fireTrigger(dispatch))
  }
  for (const agentId of recipients) {
    // Same fire-and-forget shape as triggers; `fireInboxWake` internally
    // dedup-gates and bails if the agent already has an active run.
    work.push(fireInboxWake(agentId))
  }
  for (const agentId of agentsWithWakes()) work.push(fireWake(agentId))
  await Promise.allSettled(work)
}

function tick(): Promise<void> {
  const s = state()
  if (s.stopped) return Promise.resolve()
  const pending = runTick()
  s.inFlight.add(pending)
  const settled = () => {
    s.inFlight.delete(pending)
  }
  void pending.then(settled, settled)
  return pending
}

export function startScheduler(): void {
  const s = state()
  // Replace any existing timer unconditionally so a duplicate startScheduler
  // call (e.g. a test calling getCtx twice) doesn't leave stale loops.
  if (s.timer) clearInterval(s.timer)
  s.stopped = false
  s.stopPromise = undefined
  s.timer = setInterval(() => {
    void tick().catch(() => console.warn(JSON.stringify({ event: 'scheduler_tick_failed' })))
  }, TICK_MS)
  // Unref so the scheduler never blocks process exit in tests.
  if (typeof s.timer.unref === 'function') s.timer.unref()
}

/** Fence admissions synchronously; settle dispatch finalizers before DB close. */
export function stopScheduler(): Promise<void> {
  const s = state()
  if (s.stopPromise) return s.stopPromise
  s.stopped = true
  if (s.timer) {
    clearInterval(s.timer)
    s.timer = null
  }
  s.stopPromise = Promise.allSettled([...s.inFlight]).then(() => {})
  return s.stopPromise
}

// Exposed for tests that want to drive the loop manually rather than wait
// on wall-clock intervals.
export async function _tickOnce(): Promise<void> {
  await tick()
}

export function _resetSchedulerForTest(): void {
  const s = state()
  if (s.timer) clearInterval(s.timer)
  s.timer = null
  s.firing.clear()
  s.cronCache.clear()
  s.inFlight.clear()
  s.inboxBackoff.clear()
  s.stopPromise = undefined
  s.stopped = false
}
