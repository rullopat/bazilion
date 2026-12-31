// The turns that run now (BAZ-162). One is written down when it starts and removed when it ends:
// what a start finds here was cut short by a stop of the daemon, and is gone on with.

import type { BazilionDb } from '../db/client.ts'

/** What the turn that goes on with a cut one needs to know of it. */
export type KeptTurn =
  /**
   * A web or terminal chat, or a follow-up queued from one (`followUp`: its item). `questions`:
   * it could ask the owner with a card, and so can the turn that goes on.
   */
  | { origin: 'http'; approvals: 'interactive' | 'auto_deny'; questions?: true; followUp?: string }
  /** A Telegram message, which is always a queued item. */
  | { origin: 'telegram'; followUp: string }
  /** A schedule's run (`dispatch`), told to the owner's devices or not. */
  | { origin: 'trigger'; dispatch: string; forOwner: boolean }
  /** Something the Agent started had an update. */
  | { origin: 'wake'; forOwner: boolean }

export interface RunningTurn {
  /** The turn's attempt id, which the turn that goes on with it keeps. */
  id: string
  agentId: string
  conversationId: string
  kept: KeptTurn
  /** It already goes on with a turn that was cut. */
  resumed: boolean
  /** It has made a step since it started or went on: a tool of its own ended. */
  progressed: boolean
  /** The tool calls that run now, each by a digest of what it is (`stepDigest`). */
  steps: string[]
  /** Those that ran when a stop of the daemon cut the turn before. */
  cutAt: string[]
  startedAt: number
}

interface Raw {
  id: string
  agent_id: string
  conversation_id: string
  request_json: string
  resumed: number
  progressed: number
  steps_json: string
  cut_json: string
  started_at: number
}

function digests(json: string): string[] {
  const value: unknown = JSON.parse(json)
  return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : []
}

function toTurn(raw: Raw): RunningTurn | null {
  try {
    return {
      id: raw.id,
      agentId: raw.agent_id,
      conversationId: raw.conversation_id,
      kept: JSON.parse(raw.request_json) as KeptTurn,
      resumed: raw.resumed === 1,
      progressed: raw.progressed === 1,
      steps: digests(raw.steps_json),
      cutAt: digests(raw.cut_json),
      startedAt: raw.started_at,
    }
  } catch {
    return null
  }
}

/**
 * The turn is written down, or goes on with a cut one of the same id: that one keeps when it
 * started and what it was at when it was cut, and nothing of it runs yet. An id that another
 * Agent's turn holds is left to that turn, and the answer is false: the row is not this turn's.
 */
export function start(
  db: BazilionDb,
  turn: Pick<RunningTurn, 'id' | 'agentId' | 'conversationId' | 'kept' | 'resumed'>,
): boolean {
  const { changes } = db.raw.run(
    `INSERT INTO running_turns (id, agent_id, conversation_id, request_json, resumed, progressed, started_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT (id) DO UPDATE SET request_json = excluded.request_json,
       resumed = excluded.resumed, progressed = 0, steps_json = '[]'
       WHERE running_turns.agent_id = excluded.agent_id
         AND running_turns.conversation_id = excluded.conversation_id`,
    [
      turn.id,
      turn.agentId,
      turn.conversationId,
      JSON.stringify(turn.kept),
      turn.resumed ? 1 : 0,
      Date.now(),
    ],
  )
  return changes > 0
}

/** The turn has made a step: a tool of its own ended, whatever came of it. */
export function progressed(db: BazilionDb, id: string): void {
  db.raw.run('UPDATE running_turns SET progressed = 1 WHERE id = ? AND progressed = 0', [id])
}

function stepsOf(db: BazilionDb, id: string): string[] | null {
  const raw = db.raw
    .query<Pick<Raw, 'steps_json'>, [string]>('SELECT steps_json FROM running_turns WHERE id = ?')
    .get(id)
  if (!raw) return null
  try {
    return digests(raw.steps_json)
  } catch {
    return []
  }
}

/** A tool call of the turn starts: `digest` says what it is, so that the same call is known again. */
export function stepStarts(db: BazilionDb, id: string, digest: string): void {
  const steps = stepsOf(db, id)
  if (!steps) return
  db.raw.run('UPDATE running_turns SET steps_json = ? WHERE id = ?', [
    JSON.stringify([...steps, digest]),
    id,
  ])
}

/** That call ended, whatever came of it. */
export function stepEnds(db: BazilionDb, id: string, digest: string): void {
  const steps = stepsOf(db, id)
  const at = steps?.indexOf(digest) ?? -1
  if (!steps || at < 0) return
  steps.splice(at, 1)
  db.raw.run('UPDATE running_turns SET steps_json = ? WHERE id = ?', [JSON.stringify(steps), id])
}

/**
 * A start goes on with the turn: nothing of it runs any more, and with `remember` the calls that
 * ran when it was cut join those it was cut at before.
 */
export function cut(db: BazilionDb, turn: RunningTurn, remember: boolean): void {
  const cutAt = remember ? [...new Set([...turn.cutAt, ...turn.steps])] : turn.cutAt
  db.raw.run(`UPDATE running_turns SET steps_json = '[]', cut_json = ? WHERE id = ?`, [
    JSON.stringify(cutAt),
    turn.id,
  ])
}

/** The turn ended, or is given up. */
export function end(db: BazilionDb, id: string): void {
  db.raw.run('DELETE FROM running_turns WHERE id = ?', [id])
}

export function get(db: BazilionDb, id: string): RunningTurn | null {
  const raw = db.raw.query<Raw, [string]>('SELECT * FROM running_turns WHERE id = ?').get(id)
  return raw ? toTurn(raw) : null
}

/** Every turn written down, oldest first; one whose record cannot be read is removed. */
export function list(db: BazilionDb): RunningTurn[] {
  const turns: RunningTurn[] = []
  for (const raw of db.raw
    .query<Raw, []>('SELECT * FROM running_turns ORDER BY started_at, rowid')
    .all()) {
    const turn = toTurn(raw)
    if (turn) turns.push(turn)
    else end(db, raw.id)
  }
  return turns
}
