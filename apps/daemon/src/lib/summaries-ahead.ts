// A long conversation's summary, made ahead of time (BAZ-163).
//
// Pi compacts a conversation when a turn nears the model's window, and the turn waits while its
// model writes the summary: minutes, with a large window. So once a conversation's next turn is
// likely to get there (`nearsCompaction`: a turn as long as its longest since the latest
// compaction would), the summary is made here, in the daemon, right after the turn that got it
// that far, when nothing else waits for the Agent: by Pi's own compaction, as the owner's Compact
// makes one.
//
// The Agent is held meanwhile, as a turn holds it, and shows as summarizing. A message for it
// waits as it would behind a turn, and is read from the summary on: that wait is the one its
// turn would have had in its middle. Stop ends the summary, and so does a change the owner makes
// to the Agent (another conversation, an edit, an archive), which takes its place: nobody asked
// for it. It is written on a copy of the conversation held in memory and joins the file whole, in
// one step, only while this module still holds the Agent.
//
// A model on the owner's own server answers one request after another: there a summary starts
// only while nothing else runs on that server, with the model the turn left loaded, and gives way
// to whatever starts there. What is given up is not started again: the conversation's next turn
// asks, when it ends.
//
// Nothing of this is kept in the home.

import { join } from 'node:path'
import { SUMMARIES_AHEAD_SETTING } from '@bazilion/api-types'
import type { Usage } from '@earendil-works/pi-ai'
import { mergeSecretsIntoEnv, resolveAgent } from '../core/index.ts'
import { LLAMA_SWAP } from '../core/llama-swap.ts'
import { findProvider, parseModelString, piProviderName } from '../core/providers.ts'
import * as messageRepo from '../core/repos/messages.ts'
import * as triggerDispatchRepo from '../core/repos/triggerDispatches.ts'
import * as queue from '../core/repos/user-queue.ts'
import { findFieldByEnvVar } from '../core/services.ts'
import {
  contextUse,
  createBazilionSession,
  localServerModel,
  nearsCompaction,
  openConversation,
  readSessionFile,
  readTurnGrowth,
  turnContextWindow,
} from '../runtime/index.ts'
import {
  isStopping,
  ownsActiveAgent,
  registerAgent,
  releaseAgent,
  type YieldingHold,
  yieldingHold,
} from './agent-cancel.ts'
import { assertProviderReady, resolveAgentApiKey } from './api-key.ts'
import { resolveConversationTarget } from './conversation-target.ts'
import { getCtx } from './ctx.ts'
import { onLiveChange, signalLiveChange } from './live-signal.ts'
import { answersLoaded } from './llama-swap.ts'
import { conversationChanged } from './memory/conversations.ts'
import { teamMemory } from './memory/service.ts'
import { createDbMessagingHost } from './messaging-host.ts'
import { modelWorkStarts, onModelWork, providerAtWork } from './model-work.ts'
import { effectiveValue } from './setting-fields.ts'
import { agentsWithWakes } from './wakes.ts'

/** What the Agent is busy with meanwhile, as a refusal says it. */
const HOLD: YieldingHold = { busy: 'summarizing its conversation' }

/** A conversation whose summary is worth making. */
interface Wanted {
  agentId: string
  conversationId: string
  /** The model that writes it, the Agent's own, and its provider. */
  model: string
  provider: string
  /** A server of the owner's own. */
  local: boolean
}

interface Making extends Wanted {
  /** This module's hold on the Agent: aborted, the summary is given up. */
  hold: AbortController
}

/** A summary as Pi's compaction made it, of the conversation as it was read. */
interface Made extends Wanted {
  summary: string
  /** The first entry the summary does not stand for: kept as it is, with all that follows. */
  firstKeptEntryId: string
  tokensBefore: number
  details: unknown
  usage: Usage | undefined
  /** The conversation's latest compaction when it was made. */
  after: string | null
}

interface State {
  /** The summaries being made, by Agent: an Agent is held for one at a time. */
  making: Map<string, Making>
  /** A look at the setting is on its way. */
  looking: boolean
  /** Listening, from the daemon's start to its stop; null outside of that. */
  unlisten: Array<() => void> | null
}

// One state per process, whatever a bundler makes of this module.
const STATE_KEY = Symbol.for('bazilion.summaries-ahead')

function state(): State {
  const g = globalThis as unknown as Record<symbol, State | undefined>
  let current = g[STATE_KEY]
  if (!current) {
    current = { making: new Map(), looking: false, unlisten: null }
    g[STATE_KEY] = current
  }
  return current
}

/** Whether summaries are made ahead: the setting as the environment, secrets and config say. */
function switchedOn(): boolean {
  const { db, authToken } = getCtx()
  const input = findFieldByEnvVar(SUMMARIES_AHEAD_SETTING)?.input
  if (!input) return true
  const raw = mergeSecretsIntoEnv(db, authToken)[SUMMARIES_AHEAD_SETTING] ?? ''
  return effectiveValue(input, raw) === 'true'
}

/**
 * Whether the Agent's conversation is being summarized ahead of time now: read from what holds
 * the Agent, so that whoever hears it is held hears in the same moment what by.
 */
export function summarizing(agentId: string): boolean {
  return yieldingHold(agentId)?.busy === HOLD.busy
}

/**
 * A turn of the Agent's own ran to its end in this conversation, and the Agent was released: its
 * summary is made now when the next turn is likely to need it.
 */
export function turnEndedIn(agentId: string, conversationId: string): void {
  if (!state().unlisten || isStopping()) return
  try {
    const wanted = switchedOn() ? want(agentId, conversationId) : null
    if (wanted) make(wanted)
  } catch (error) {
    // A conversation that cannot be read, an Agent that is gone: nothing is made ahead.
    console.warn(`No summary ahead for ${agentId}: ${(error as Error).message}`)
  }
}

/** Something is about to start a turn of the Agent: that comes first, and its end asks again. */
function workWaits(agentId: string): boolean {
  const { db } = getCtx()
  return (
    queue.agentsWithPending(db).includes(agentId) ||
    triggerDispatchRepo.listPending(db).some((dispatch) => dispatch.agentId === agentId) ||
    messageRepo.listRecipientsWithUnread(db).includes(agentId) ||
    agentsWithWakes().includes(agentId)
  )
}

/** The conversation's summary as it would be made now; null when none is due, or none may start. */
function want(agentId: string, conversationId: string): Wanted | null {
  const { db, paths } = getCtx()
  const agent = resolveAgent(db, paths, agentId)
  if (agent.agent.status === 'archived') return null
  const { providerName: provider } = parseModelString(agent.model)
  const window = turnContextWindow(agent.model, agent.contextWindowSetting)
  if (window === null) return null
  const growth = readTurnGrowth(join(paths.agentDir(agentId), 'sessions'), conversationId)
  if (!nearsCompaction(growth, window)) return null
  if (workWaits(agentId)) return null
  const local = findProvider(provider)?.local !== undefined
  // One request after another there: beside other work it would only slow that work down.
  if (local && providerAtWork(provider)) return null
  return { agentId, conversationId, model: agent.model, provider, local }
}

function make(wanted: Wanted): void {
  const current = state()
  const hold = new AbortController()
  try {
    registerAgent(wanted.agentId, hold, { hold: HOLD })
  } catch {
    // Its next turn has begun already, or the daemon is stopping.
    return
  }
  // Said before the summary is listed: work that starts on a server ends the summaries listed
  // for it, and this is the summary's own.
  const workEnds = modelWorkStarts([wanted.model])
  current.making.set(wanted.agentId, { ...wanted, hold })
  let over = false
  const end = () => {
    if (over) return
    over = true
    workEnds()
    current.making.delete(wanted.agentId)
    // Not when a change of the owner's took the Agent: it is that change's by now.
    releaseAgent(wanted.agentId, hold)
  }
  // Given up: the Agent is free at once, whatever its request still has to hear.
  hold.signal.addEventListener('abort', end, { once: true })
  void summarize(wanted, hold.signal)
    .then((made) => {
      if (made) apply(made, hold)
    })
    .catch((error) => {
      if (!hold.signal.aborted && !nothingToSummarize(error))
        console.warn(
          `The summary of a conversation of ${wanted.agentId} was not made ahead of time: ${(error as Error).message}`,
        )
    })
    .finally(end)
}

/** Pi's own words for a conversation too short to compact, or compacted a moment ago. */
function nothingToSummarize(error: unknown): boolean {
  const message = error instanceof Error ? error.message : ''
  return message.startsWith('Nothing to compact') || message === 'Already compacted'
}

/**
 * Whether the conversation's latest reply is the model's own: a turn that ended on its fallback
 * left a model that refuses, or one its server would have to load again.
 */
function endedOnOwnModel(copy: ReturnType<typeof readSessionFile>, wanted: Wanted): boolean {
  const { modelId } = parseModelString(wanted.model)
  for (let i = copy.length - 1; i >= 0; i--) {
    const entry = copy[i]
    if (entry?.type !== 'message' || entry.message.role !== 'assistant') continue
    return (
      entry.message.provider === piProviderName(wanted.provider) && entry.message.model === modelId
    )
  }
  return false
}

/** The summary Pi's compaction makes of the conversation as it is now; null when none is made. */
async function summarize(wanted: Wanted, signal: AbortSignal): Promise<Made | null> {
  const { db, paths, authToken } = getCtx()
  const agent = resolveAgent(db, paths, wanted.agentId)
  const target = resolveConversationTarget(db, paths, wanted.agentId, wanted.conversationId)
  assertProviderReady(db, authToken, agent.model)
  const env = mergeSecretsIntoEnv(db, authToken)
  // Its pictures' bytes are left out: a summary is made of words, and Pi counts a picture alike.
  const copy = readSessionFile(join(paths.agentDir(wanted.agentId), 'sessions'), target.id)
  if (!endedOnOwnModel(copy, wanted)) return null
  if (wanted.local) {
    // Never loaded for a summary: the server takes minutes over it, and puts another model away.
    const { modelId } = parseModelString(wanted.model)
    const said = await localServerModel(wanted.provider, modelId, env, { fresh: true })
    if (signal.aborted || said.window === 'not loaded') return null
    // llama-swap states a model's window loaded or not: which models run is asked of it apart.
    if (wanted.provider === LLAMA_SWAP && !(await answersLoaded(modelId, env, { signal })))
      return null
    if (signal.aborted) return null
  }
  const key = await resolveAgentApiKey(db, authToken, agent, signal)
  // Given up while it waited: its Agent may be gone, and nothing is made for one that is.
  if (signal.aborted) return null
  const handle = await createBazilionSession({
    agent,
    conversation: target,
    copy,
    paths,
    env,
    memory: teamMemory(db, paths, agent.team),
    messagingHost: createDbMessagingHost(db, { agentId: agent.agent.id }),
    ...key,
  })
  const giveUp = () => handle.session.abortCompaction()
  signal.addEventListener('abort', giveUp, { once: true })
  // Pi makes a compaction's own stop a moment after `compact()` is called, once it has ended what
  // ran before: given up in between, it is told again when that stop exists.
  const unsubscribe = handle.session.subscribe((event) => {
    if (event.type === 'compaction_start' && signal.aborted) giveUp()
  })
  try {
    if (signal.aborted) return null
    const before = handle.session.sessionManager
      .getBranch()
      .findLast((entry) => entry.type === 'compaction')
    const result = await handle.session.compact()
    const written = handle.session.sessionManager
      .getBranch()
      .findLast((entry) => entry.type === 'compaction')
    return {
      ...wanted,
      summary: result.summary,
      firstKeptEntryId: result.firstKeptEntryId,
      tokensBefore: result.tokensBefore,
      details: result.details,
      usage: written?.type === 'compaction' ? written.usage : undefined,
      after: before?.id ?? null,
    }
  } finally {
    signal.removeEventListener('abort', giveUp)
    unsubscribe()
    handle.dispose()
  }
}

/**
 * Put the summary into its conversation, as the compaction Pi would have appended: in one step,
 * and only while this module still holds the Agent, so nothing else writes the file meanwhile.
 * One whose conversation is no longer as it was read is dropped, not fitted in.
 */
function apply(made: Made, hold: AbortController): void {
  if (hold.signal.aborted || !ownsActiveAgent(made.agentId, hold) || isStopping()) return
  // Switched off while it was made: the owner wants none.
  if (!switchedOn()) return
  const { db, paths } = getCtx()
  const agent = resolveAgent(db, paths, made.agentId)
  const target = resolveConversationTarget(db, paths, made.agentId, made.conversationId)
  const conversation = openConversation(agent, paths, target)
  const branch = conversation.getBranch()
  const latest = branch.findLast((entry) => entry.type === 'compaction')?.id ?? null
  if (latest !== made.after || !branch.some((entry) => entry.id === made.firstKeptEntryId)) return
  conversation.appendCompaction(
    made.summary,
    made.firstKeptEntryId,
    // How full the window is now, which is what the summary takes the conversation from.
    contextUse(branch, null).tokens ?? made.tokensBefore,
    made.details,
    false,
    made.usage,
  )
  // The messages the summary stands for are found by the Agent's memory search from now on, and
  // a page that shows the conversation reads it again.
  conversationChanged(db, paths, made.agentId, made.conversationId)
  signalLiveChange()
}

/** Start listening to what a summary gives way to: called once, when the daemon starts. */
export function startSummariesAhead(): void {
  const current = state()
  if (current.unlisten) return
  current.unlisten = [
    // Work starts on a server of the owner's: a summary being made there gives way to it.
    onModelWork((providers) => {
      for (const making of [...current.making.values()])
        if (making.local && providers.has(making.provider)) making.hold.abort()
    }),
    // The setting may be what changed: switched off, what is being made is given up. Looked at
    // once for all that changed in the same moment.
    onLiveChange(() => {
      if (current.making.size === 0 || current.looking) return
      current.looking = true
      setImmediate(() => {
        current.looking = false
        if (current.making.size === 0) return
        let on = true
        try {
          on = switchedOn()
        } catch {
          // The home is closing: the daemon's stop gives them up.
        }
        if (!on) for (const making of [...current.making.values()]) making.hold.abort()
      })
    }),
  ]
}

/**
 * Give up every summary being made. Nothing is waited for: each let go of its Agent as it was
 * given up, and what its request still does touches nothing.
 */
export function stopSummariesAhead(): void {
  const current = state()
  for (const unlisten of current.unlisten ?? []) unlisten()
  current.unlisten = null
  for (const making of [...current.making.values()]) making.hold.abort()
}

/** How many summaries are being made, for tests. */
export function _summariesAheadForTest(): { making: number } {
  return { making: state().making.size }
}
