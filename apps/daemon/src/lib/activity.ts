// The activity feed: for every Agent, whether a turn runs and what it is at (its model asked,
// reading, thinking or writing, or the call that runs: BAZ-164), what waits for the operator, and
// what it has produced. The workspace polls it instead of asking each Agent's queue. What a
// running turn is at lives in memory only.

import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import {
  type ActivityNow,
  type AgentActivity,
  type CallModel,
  type ChatFrame,
  type ReplyModel,
  scriptTitle,
  stepTarget,
  type ToolStep,
} from '@bazilion/api-types'
import type { BazilionDb } from '../core/db/client.ts'
import type { Paths } from '../core/paths.ts'
import * as agentRepo from '../core/repos/agents.ts'
import * as conversations from '../core/repos/conversations.ts'
import * as results from '../core/repos/results.ts'
import * as queue from '../core/repos/user-queue.ts'
import { isActiveAgent } from './agent-cancel.ts'
import { commandApprovalRegistry } from './bash-approval.ts'
import { runningHelperCount } from './helpers.ts'
import { runningJobCount } from './jobs.ts'
import { signalActivityChange, signalLiveChange } from './live-signal.ts'
import { questionRegistry } from './questions.ts'
import { summarizing } from './summaries-ahead.ts'

/** What a running turn is at, as its frames said it. */
interface Following {
  /** The latest its frames said; null until the first of them that says. */
  now: ActivityNow | null
  /** When its model was asked, while nothing of the reply has come: the wait counts from there. */
  askedAt: number | null
  /** The model that wait is for. */
  asked: ReplyModel | null
  /** The calls that run, in the order they started: the latest is the one the turn is at. */
  running: Map<string, ToolStep & { inside?: ToolStep }>
  /** The model each call asks, for a call with one of its own: said by the host that asks it. */
  asks: Map<string, CallModel>
}

// Pinned to globalThis like the turn registry, so a split bundle still has one map.
const TURNS_KEY = Symbol.for('bazilion.activity.turns')

function turns(): Map<string, Following> {
  const holder = globalThis as unknown as Record<symbol, Map<string, Following> | undefined>
  let map = holder[TURNS_KEY]
  if (!map) {
    map = new Map()
    holder[TURNS_KEY] = map
  }
  return map
}

function following(agentId: string): Following {
  let turn = turns().get(agentId)
  if (!turn) {
    turn = { now: null, askedAt: null, asked: null, running: new Map(), asks: new Map() }
    turns().set(agentId, turn)
  }
  return turn
}

/** What a call works on: a script by what it says it is for, any other by its arguments. */
function targetOf(tool: string, rawArguments: string): string | null {
  if (tool !== 'codemode') return stepTarget(rawArguments)
  try {
    const code = (JSON.parse(rawArguments) as { code?: unknown } | null)?.code
    return typeof code === 'string' ? scriptTitle(code) : null
  } catch {
    return null
  }
}

const sameStep = (a: ToolStep | undefined, b: ToolStep | undefined) =>
  a?.tool === b?.tool && a?.target === b?.target

const sameModel = (a: ReplyModel | null, b: ReplyModel) =>
  a?.provider === b.provider && a?.model === b.model

/**
 * Follow a running turn's frames: what its model is at, and the call that runs. A signal for
 * the live feed follows each change; only a call that starts is one everything else that
 * listens hears too, as before.
 */
export function noteTurnFrame(agentId: string, frame: ChatFrame, at = Date.now()): void {
  if (frame.kind !== 'event') return
  const event = frame.event
  switch (event.type) {
    case 'model': {
      const turn = following(agentId)
      const step = event.step
      if (step.at === 'asked') {
        // A load is part of the wait that started when the model was asked: once it has
        // ended, the same model is waited for as before, from the same moment.
        const goesOn =
          turn.now?.at === 'loading' && turn.askedAt !== null && sameModel(turn.asked, step.model)
        if (!goesOn) turn.askedAt = at
        turn.asked = step.model
      } else if (step.at !== 'loading') turn.askedAt = null
      turn.now = step
      signalActivityChange()
      return
    }
    case 'tool_call': {
      const turn = following(agentId)
      const step = { tool: event.name, target: targetOf(event.name, event.arguments) }
      turn.running.set(event.id, step)
      turn.askedAt = null
      turn.now = { at: 'tool', ...step }
      signalLiveChange()
      return
    }
    case 'tool_progress': {
      // The call a script is making now.
      const turn = turns().get(agentId)
      const call = turn?.running.get(event.id)
      if (!turn || !call || !event.calls) return
      const made = event.calls.findLast((entry) => entry.status === 'running')
      const inside = made ? { tool: made.name, target: made.target ?? null } : undefined
      if (sameStep(call.inside, inside)) return
      if (inside) call.inside = inside
      else delete call.inside
      if ([...turn.running.keys()].at(-1) !== event.id) return
      turn.now = { at: 'tool', ...call }
      signalActivityChange()
      return
    }
    case 'tool_result':
    case 'tool_error': {
      const turn = turns().get(agentId)
      turn?.asks.delete(event.id)
      if (!turn?.running.delete(event.id)) return
      // A call made beside it still runs: the turn is at that one. After the last, what the
      // turn says next is what it is at.
      const still = [...turn.running.values()].at(-1)
      if (!still) return
      turn.now = { at: 'tool', ...still }
      signalActivityChange()
      return
    }
    case 'compaction': {
      const turn = following(agentId)
      turn.askedAt = null
      turn.now = event.state === 'running' ? { at: 'summary' } : null
      signalActivityChange()
      return
    }
    default:
      return
  }
}

export function noteTurnEnd(agentId: string): void {
  turns().delete(agentId)
  signalLiveChange()
}

/**
 * The model a running call of the Agent's own turn asks, said by the host that asks it (a
 * picture's, a voice's: `lib/call-model.ts`); null once the call has its answer. The host hears
 * of the call over the worker's channel and the feed of it in the turn's frames, so one may
 * come before the other: what is said waits here for its call.
 */
export function noteCallModel(agentId: string, callId: string, asks: CallModel | null): void {
  const turn = turns().get(agentId)
  // No turn of the Agent's own is followed: nothing would show it.
  if (!turn) return
  if (asks) turn.asks.set(callId, asks)
  else if (!turn.asks.delete(callId)) return
  signalActivityChange()
}

/**
 * What a working Agent's turn is at now: with how long its model has been waited for, and with
 * the model its running call asks.
 */
function nowOf(agentId: string, at: number): ActivityNow | null {
  const turn = turns().get(agentId)
  if (!turn?.now) return null
  const now = turn.now
  if (now.at === 'tool') {
    // The call the turn is at is the latest that still runs.
    const running = [...turn.running.keys()].at(-1)
    const asks = running === undefined ? undefined : turn.asks.get(running)
    return asks ? { ...now, asks } : now
  }
  if ((now.at !== 'asked' && now.at !== 'loading') || turn.askedAt === null) return now
  return { ...now, waited: Math.max(0, Math.floor((at - turn.askedAt) / 1000)) }
}

/** When the Agent's selected conversation last changed; null before its first turn. */
function lastActivityAt(db: BazilionDb, paths: Paths, agentId: string): number | null {
  const conversationId = conversations.selectedId(db, agentId)
  if (!conversationId) return null
  try {
    const file = join(paths.agentDir(agentId), 'sessions', `${conversationId}.jsonl`)
    return Math.floor(statSync(file).mtimeMs)
  } catch {
    return null
  }
}

// What the roster digest covers: the rows behind the workspace's lists of Teams, Agents and
// templates, from the web, the CLI or an Agent, and what each Agent says of itself in its
// IDENTITY.md (its emoji, its picture), which the lists show beside its name. Not what changes
// on its own as turns run (an Agent's Telegram topic, the USER.md Agents keep up to date, which
// the Team panel loads again when a turn ends).
const ROSTER_QUERIES = [
  'SELECT id, name, policy_mode, telegram_icon_color, telegram_topic_name_format, position, reads_about_you FROM teams ORDER BY id',
  `SELECT id, profile_id, name, model_override, status, reasoning_level, team_id,
     telegram_icon_emoji, telegram_mirror_mode, position FROM agents ORDER BY id`,
  'SELECT id, name, updated_at FROM profiles ORDER BY id',
  'SELECT id, name, updated_at FROM team_templates ORDER BY id',
] as const

/**
 * An Agent's IDENTITY.md as it stands: when it was last written, and its size. The Agent writes
 * the file itself as it works (`home_write`, `home_edit`, its shell), with no write through the
 * API to signal it, so the look of every second is what finds it changed.
 */
function identityStamp(paths: Paths, agentId: string): string {
  try {
    const file = statSync(join(paths.agentDir(agentId), 'IDENTITY.md'))
    return `${file.mtimeMs}:${file.size}`
  } catch {
    return '-'
  }
}

/** A short digest of the Teams, Agents and templates as they are now. */
export function rosterRevision(db: BazilionDb, paths: Paths): string {
  const hash = createHash('sha256')
  for (const sql of ROSTER_QUERIES) {
    hash.update(JSON.stringify(db.raw.query<Record<string, unknown>, []>(sql).all()))
    hash.update('\n')
  }
  for (const { id } of db.raw.query<{ id: string }, []>('SELECT id FROM agents ORDER BY id').all())
    hash.update(`${id} ${identityStamp(paths, id)}\n`)
  return hash.digest('hex').slice(0, 16)
}

/** One entry per Agent that is not archived. */
export function readActivity(db: BazilionDb, paths: Paths, at = Date.now()): AgentActivity[] {
  const saved = results.summaryByAgent(db)
  const questions = questionRegistry.list()
  const approvals = commandApprovalRegistry.list()
  return agentRepo.list(db).map((agent) => {
    const working = isActiveAgent(agent.id)
    const pending = queue.pendingCount(db, agent.id)
    const produced = saved.get(agent.id)
    return {
      agentId: agent.id,
      teamId: agent.teamId,
      working,
      now: working ? nowOf(agent.id, at) : null,
      summarizing: summarizing(agent.id),
      questions: questions.filter((question) => question.agentId === agent.id).length,
      approvals: approvals.filter((approval) => approval.agentId === agent.id).length,
      queuePaused: queue.isPaused(db, agent.id) && pending > 0,
      followUps: pending,
      jobs: runningJobCount(agent.id),
      helpers: runningHelperCount(agent.id),
      lastActivityAt: lastActivityAt(db, paths, agent.id),
      results: produced?.count ?? 0,
      lastResultAt: produced?.lastAt ?? null,
    }
  })
}
