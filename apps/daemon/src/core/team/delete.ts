import { randomUUID } from 'node:crypto'
import { existsSync, renameSync, rmSync } from 'node:fs'
import type { Agent } from '@bazilion/api-types'
import { removeAgentRows } from '../agent/delete.ts'
import type { BazilionDb } from '../db/client.ts'
import { DomainError } from '../errors.ts'
import type { Paths } from '../paths.ts'
import * as agentRepo from '../repos/agents.ts'
import * as resultRepo from '../repos/results.ts'
import * as teamRepo from '../repos/teams.ts'
import { removeSlot } from './slot.ts'

/** Every Agent of a Team, the archived ones too: what goes when the Team is deleted with them. */
export function teamAgents(db: BazilionDb, teamId: string): Agent[] {
  return agentRepo.list(db, { includeArchived: true }).filter((agent) => agent.teamId === teamId)
}

/** Names as a sentence lists them: "Mira", "Mira and Dev", "Mira, Dev and Quill". */
export function namesInWords(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/**
 * Whether a Team may be deleted as it was asked: without Agents, or with exactly the Agents
 * named. Those are the ones its owner was shown, so an Agent that joined the Team since is
 * never deleted unseen, and one that left it is not missed. Returns the Agents that go.
 */
export function teamDeleteAgents(
  db: BazilionDb,
  paths: Paths,
  id: string,
  named?: readonly string[],
): Agent[] {
  const team = teamRepo.get(db, id, paths)
  if (!team) throw new DomainError(404, `team not found: ${id}`)
  const members = teamAgents(db, id)
  if (named === undefined) {
    if (members.length === 0) return []
    const names = namesInWords(members.map((agent) => agent.name))
    throw new DomainError(
      400,
      members.length === 1
        ? `${team.name} still has an Agent: ${names}. Delete it with the Team, or move it to another Team first.`
        : `${team.name} still has ${members.length} Agents: ${names}. Delete them with the Team, or move them to another Team first.`,
      'team_has_agents',
    )
  }
  const asked = new Set(named)
  if (asked.size !== members.length || members.some((agent) => !asked.has(agent.id))) {
    throw new DomainError(
      409,
      `The Agents of ${team.name} are no longer the ones named. Look at the Team again, then delete it.`,
      'team_agents_changed',
    )
  }
  return members
}

/**
 * Delete a Team: its row, its folder, its memory and the files saved for it. With `agents`,
 * the Agents named go with it (`teamDeleteAgents` says which it takes), in the same
 * transaction as the Team: all of it goes, or nothing does.
 */
export function deleteTeam(
  db: BazilionDb,
  paths: Paths,
  id: string,
  options: { agents?: readonly string[] } = {},
): void {
  const members = teamDeleteAgents(db, paths, id, options.agents)
  const team = teamRepo.get(db, id, paths)
  if (!team) throw new DomainError(404, `team not found: ${id}`)
  // Its results go with it, and their files after them; its memory too.
  const results = resultRepo.idsOfTeam(db, id)
  const aside = (path: string) => ({ path, staged: `${path}.deleting-${randomUUID()}` })
  const ofAgents = members
    .map((agent) => agent.dir)
    .filter((path) => existsSync(path))
    .map(aside)
  const ofTeam = [team.path, team.memoryPath].filter((path) => existsSync(path)).map(aside)
  const moved: { path: string; staged: string }[] = []
  try {
    for (const folder of [...ofAgents, ...ofTeam]) {
      renameSync(folder.path, folder.staged)
      moved.push(folder)
    }
    db.raw.transaction(() => {
      for (const agent of members) removeAgentRows(db, agent)
      teamRepo.remove(db, id)
    })()
  } catch (error) {
    // What was set aside goes back, so a Team that is still there keeps its Agents' folders,
    // its own and its memory.
    for (const { path, staged } of moved) if (existsSync(staged)) renameSync(staged, path)
    throw error
  }
  for (const { staged } of ofAgents) rmSync(staged, { recursive: true, force: true })
  // For linked Teams this removes the renamed link only, never its target.
  for (const { staged } of ofTeam) removeSlot(staged)
  for (const result of results) resultRepo.removeFile(db, result)
}
