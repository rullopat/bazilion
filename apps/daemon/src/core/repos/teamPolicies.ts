import {
  OUTSIDE_TEAM,
  type TeamPolicy,
  type TeamPolicyEdge,
  type TeamPolicyMode,
} from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'
import { DomainError } from '../errors.ts'
import * as agentRepo from './agents.ts'

/** A policy edit naming a non-member, a malformed edge or an unknown mode. */
class InvalidTeamPolicyError extends DomainError {
  constructor(message: string) {
    super(400, message)
  }
}

export function mode(db: BazilionDb, teamId: string): TeamPolicyMode | null {
  return (
    db.raw
      .query<{ policy_mode: TeamPolicyMode }, [string]>(
        'SELECT policy_mode FROM teams WHERE id = ?',
      )
      .get(teamId)?.policy_mode ?? null
  )
}

interface EdgeRow {
  source: string
  target: string
  answers_only_since: number | null
}

function edgeRows(db: BazilionDb, teamId: string): EdgeRow[] {
  return db.raw
    .query<EdgeRow, [string]>(
      'SELECT source, target, answers_only_since FROM team_policy_edges WHERE team_id = ? ORDER BY source, target',
    )
    .all(teamId)
}

export function edges(db: BazilionDb, teamId: string): TeamPolicyEdge[] {
  return edgeRows(db, teamId).map((row) => ({
    from: row.source,
    to: row.target,
    ...(row.answers_only_since === null ? {} : { answersOnly: true }),
  }))
}

/**
 * One edge as policy reads it. `answersOnlySince` is when it became one for answers only, null
 * while it allows any message.
 */
export interface StoredEdge {
  answersOnlySince: number | null
}

/** The Team's edge from `from` to `to`, or null when it has none. */
export function edge(db: BazilionDb, teamId: string, from: string, to: string): StoredEdge | null {
  const row = db.raw
    .query<{ answers_only_since: number | null }, [string, string, string]>(
      'SELECT answers_only_since FROM team_policy_edges WHERE team_id = ? AND source = ? AND target = ?',
    )
    .get(teamId, from, to)
  return row ? { answersOnlySince: row.answers_only_since } : null
}

const pairKey = (from: string, to: string) => JSON.stringify([from, to])

export function get(db: BazilionDb, teamId: string): TeamPolicy | null {
  const teamMode = mode(db, teamId)
  if (!teamMode) return null
  return {
    teamId,
    mode: teamMode,
    edges: edges(db, teamId),
    members: agentRepo
      .list(db, { includeArchived: true })
      .filter((agent) => agent.teamId === teamId),
  }
}

/** Last write wins: omitted fields keep their current value. */
export function update(
  db: BazilionDb,
  teamId: string,
  input: { mode?: TeamPolicyMode; edges?: TeamPolicyEdge[] },
): TeamPolicy {
  return db.raw.transaction(() => {
    if (!mode(db, teamId)) throw new DomainError(404, `team not found: ${teamId}`)
    if (input.mode !== undefined) {
      if (input.mode !== 'open' && input.mode !== 'restricted') {
        throw new InvalidTeamPolicyError('mode must be open or restricted')
      }
      db.raw.run('UPDATE teams SET policy_mode = ? WHERE id = ?', [input.mode, teamId])
    }
    if (input.edges !== undefined) {
      const valid = validateEdges(db, teamId, input.edges)
      // The edges are written anew. One that was for answers only and stays so keeps the moment
      // it became it: a save of something else gives its sender nothing more to answer, and
      // takes nothing from it.
      const since = new Map(
        edgeRows(db, teamId).flatMap((row) =>
          row.answers_only_since === null
            ? []
            : [[pairKey(row.source, row.target), row.answers_only_since] as const],
        ),
      )
      db.raw.run('DELETE FROM team_policy_edges WHERE team_id = ?', [teamId])
      insertEdges(db, teamId, valid, since)
    }
    const updated = get(db, teamId)
    if (!updated) throw new Error(`team not found: ${teamId}`)
    return updated
  })()
}

/**
 * Add edges whose endpoints were already checked against the Team's members. One for answers
 * only is so from now on, or since the moment `since` holds for it.
 */
export function insertEdges(
  db: BazilionDb,
  teamId: string,
  list: TeamPolicyEdge[],
  since: ReadonlyMap<string, number> = new Map(),
): void {
  const now = Date.now()
  for (const edge of list) {
    db.raw.run(
      'INSERT OR IGNORE INTO team_policy_edges (team_id, source, target, answers_only_since) VALUES (?, ?, ?, ?)',
      [
        teamId,
        edge.from,
        edge.to,
        edge.answersOnly ? (since.get(pairKey(edge.from, edge.to)) ?? now) : null,
      ],
    )
  }
}

/** Drop every edge that names an Agent leaving the Team. */
export function removeAgentEdges(db: BazilionDb, teamId: string, agentId: string): void {
  db.raw.run('DELETE FROM team_policy_edges WHERE team_id = ? AND (source = ? OR target = ?)', [
    teamId,
    agentId,
    agentId,
  ])
}

function validateEdges(db: BazilionDb, teamId: string, list: unknown): TeamPolicyEdge[] {
  if (!Array.isArray(list)) throw new InvalidTeamPolicyError('edges must be an array')
  const members = new Set(
    db.raw
      .query<{ id: string }, [string]>('SELECT id FROM agents WHERE team_id = ?')
      .all(teamId)
      .map((row) => row.id),
  )
  // One edge for each direction of a pair: given twice, it would have to say the same.
  const said = new Map<string, boolean>()
  return list.map((value, index) => {
    const edge = value as Partial<TeamPolicyEdge> | null
    if (typeof edge?.from !== 'string' || typeof edge.to !== 'string') {
      throw new InvalidTeamPolicyError(`edge ${index} needs string from and to`)
    }
    for (const end of [edge.from, edge.to]) {
      if (end !== OUTSIDE_TEAM && !members.has(end)) {
        throw new InvalidTeamPolicyError(`edge ${index}: ${end} is not a member of ${teamId}`)
      }
    }
    if (edge.from === edge.to) {
      throw new InvalidTeamPolicyError(`edge ${index} must join two different endpoints`)
    }
    if (edge.answersOnly !== undefined && typeof edge.answersOnly !== 'boolean') {
      throw new InvalidTeamPolicyError(`edge ${index}: answersOnly must be true or false`)
    }
    const answersOnly = edge.answersOnly === true
    const pair = pairKey(edge.from, edge.to)
    if (said.has(pair) && said.get(pair) !== answersOnly) {
      throw new InvalidTeamPolicyError(
        `edge ${index} is given twice: once for any message and once for answers only`,
      )
    }
    said.set(pair, answersOnly)
    return { from: edge.from, to: edge.to, ...(answersOnly ? { answersOnly } : {}) }
  })
}
