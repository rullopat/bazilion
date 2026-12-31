// At a start, before anything else works on the home: which of the turns a stop of the daemon cut
// short are gone on with (BAZ-162), and so which follow-ups and schedule runs stay as they are.

import { createHash } from 'node:crypto'
import type { BazilionDb } from './db/client.ts'
import * as runningTurns from './repos/runningTurns.ts'
import * as waitingAsks from './repos/waitingAsks.ts'

/** A value as JSON whose objects name their keys in order: the same call reads the same. */
function inOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(inOrder)
  if (value === null || typeof value !== 'object') return value
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(value).sort())
    sorted[key] = inOrder((value as Record<string, unknown>)[key])
  return sorted
}

/**
 * What a tool call is, as a digest: the tool and what it was given. The same call made again has
 * the same one, which is how a turn is known to be at the step it was cut at before; the call
 * itself, a command or a text, is not written down.
 */
export function stepDigest(tool: string, argumentsJson: string): string {
  let given = argumentsJson
  try {
    given = JSON.stringify(inOrder(JSON.parse(argumentsJson)))
  } catch {}
  return createHash('sha256').update(`${tool}\n${given}`).digest('hex')
}

/** What an ask says of the turn that holds for it: a command or a tool to allow, a card. */
interface HoldingAsk {
  turnId?: string
  question?: { questions?: unknown }
}

/** The turns something still waits for the owner of: they do nothing until it is answered. */
function turnsAsking(db: BazilionDb): Set<string> {
  const turns = new Set<string>()
  for (const approval of waitingAsks.list<HoldingAsk>(db, 'approval'))
    if (approval.turnId) turns.add(approval.turnId)
  // Something to do and a secret to give hold no turn: a card does.
  for (const question of waitingAsks.list<HoldingAsk>(db, 'question'))
    if (question.turnId && question.question?.questions) turns.add(question.turnId)
  return turns
}

/**
 * A turn written down and still there at a start was cut short, and is gone on with
 * (lib/cut-turns.ts). All but one that may be what stops the daemon, which is not taken up
 * again, and what it left is interrupted work, as before:
 *
 * - one that already went on with a cut turn and was cut again before a step of its own ended;
 * - one that was at the same tool call when it was cut as when it was cut before, whatever it
 *   did between the two.
 *
 * One that waits for the owner is kept whatever it did: it does nothing until they answer, and
 * what it asked is theirs to answer still. Returns the follow-ups and the schedule runs that end
 * with the turns that go on.
 */
export function keepCutTurns(db: BazilionDb): { followUps: string[]; dispatches: string[] } {
  const followUps: string[] = []
  const dispatches: string[] = []
  const asking = turnsAsking(db)
  for (const turn of runningTurns.list(db)) {
    const waits = asking.has(turn.id)
    const sameStep = turn.steps.some((step) => turn.cutAt.includes(step))
    if (!waits && ((turn.resumed && !turn.progressed) || sameStep)) {
      runningTurns.end(db, turn.id)
      continue
    }
    // Remembered for the next cut. A call that only waited to be allowed had not run.
    if (turn.steps.length > 0) runningTurns.cut(db, turn, !waits)
    if ('followUp' in turn.kept && turn.kept.followUp) followUps.push(turn.kept.followUp)
    if (turn.kept.origin === 'trigger') dispatches.push(turn.kept.dispatch)
  }
  return { followUps, dispatches }
}
