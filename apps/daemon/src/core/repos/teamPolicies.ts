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

export function edges(db: BazilionDb, teamId: string): TeamPolicyEdge[] {
  return db.raw
    .query<{ source: string; target: string; answers_only: number }, [string]>(
      'SELECT source, target, answers_only FROM team_policy_edges WHERE team_id = ? ORDER BY source, target',
    )
    .all(teamId)
    .map((row) => ({
      from: row.source,
      to: row.target,
      ...(row.answers_only === 1 ? { answersOnly: true } : {}),
    }))
}

/** What an edge lets its sender write: any message, or only answers. */
export type EdgeReach = 'message' | 'answer'

/** What the Team's edge from `from` to `to` allows, or null when it has none. */
export function edgeReach(
  db: BazilionDb,
  teamId: string,
  from: string,
  to: string,
): EdgeReach | null {
  const row = db.raw
    .query<{ answers_only: number }, [string, string, string]>(
      'SELECT answers_only FROM team_policy_edges WHERE team_id = ? AND source = ? AND target = ?',
    )
    .get(teamId, from, to)
  if (!row) return null
  return row.answers_only === 1 ? 'answer' : 'message'
}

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
      db.raw.run('DELETE FROM team_policy_edges WHERE team_id = ?', [teamId])
      insertEdges(db, teamId, valid)
    }
    const updated = get(db, teamId)
    if (!updated) throw new Error(`team not found: ${teamId}`)
    return updated
  })()
}

/** Add edges whose endpoints were already checked against the Team's members. */
export function insertEdges(db: BazilionDb, teamId: string, list: TeamPolicyEdge[]): void {
  for (const edge of list) {
    db.raw.run(
      'INSERT OR IGNORE INTO team_policy_edges (team_id, source, target, answers_only) VALUES (?, ?, ?, ?)',
      [teamId, edge.from, edge.to, edge.answersOnly ? 1 : 0],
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
    const pair = JSON.stringify([edge.from, edge.to])
    if (said.has(pair) && said.get(pair) !== answersOnly) {
      throw new InvalidTeamPolicyError(
        `edge ${index} is given twice: once for any message and once for answers only`,
      )
    }
    said.set(pair, answersOnly)
    return { from: edge.from, to: edge.to, ...(answersOnly ? { answersOnly } : {}) }
  })
}
