// Deleting an Agent, and a Team with the Agents it has: what both routes ask. An Agent is held
// while it goes, as a turn holds it, so one that is working is refused with nothing touched;
// what it started on the side (helpers, background jobs) stops first; and what the home keeps
// about it outside the database (the search index, its browser) goes after its rows.

import type { Agent } from '@bazilion/api-types'
import type { BazilionDb } from '../core/db/client.ts'
import { DomainError } from '../core/errors.ts'
import { deleteAgent, deleteTeam, namesInWords, teamDeleteAgents } from '../core/index.ts'
import type { Paths } from '../core/paths.ts'
import { isActiveAgent, runAgentLifecycleMutation, yieldingHold } from './agent-cancel.ts'
import { removeBrowserProfile } from './browser/pool.ts'
import { stopAgentHelpers } from './helpers.ts'
import { stopAgentJobs } from './jobs.ts'
import { forgetAgentConversations } from './memory/conversations.ts'
import { forgetTeamMemory } from './memory/service.ts'
import { notifyDirectoryDirty } from './telegram/directory.ts'

/** What an Agent started beside its turns, stopped before it goes: nothing of it runs on. */
async function stopItsWork(paths: Paths, agentId: string): Promise<void> {
  await stopAgentHelpers(agentId)
  await stopAgentJobs(paths, agentId)
}

/** What the home keeps about a deleted Agent outside the database. */
async function forgetAgent(db: BazilionDb, paths: Paths, agentId: string): Promise<void> {
  // What its conversations said leaves the home's search index too.
  await forgetAgentConversations(db, paths, agentId).catch((error) =>
    console.warn(
      `memory: the conversations of deleted agent ${agentId} stay in the index: ${(error as Error).message}`,
    ),
  )
  // The agent's browser and profile go with it.
  await removeBrowserProfile(agentId, paths).catch((error) =>
    console.warn(`browser: could not remove the profile of deleted agent ${agentId}:`, error),
  )
}

/** Delete an Agent with its conversations, its files and what it had running. */
export async function deleteAgentForGood(db: BazilionDb, paths: Paths, id: string): Promise<void> {
  // Its work stops only once the Agent is free: a busy Agent is refused with it untouched.
  await runAgentLifecycleMutation(id, async () => {
    await stopItsWork(paths, id)
    deleteAgent(db, id)
  })
  notifyDirectoryDirty()
  await forgetAgent(db, paths, id)
}

/**
 * Hold every Agent named, or none: one that is working refuses the whole change before any of
 * them is held, and the refusal names all that are, so that their owner knows what to stop.
 * Work that gives way (a summary made ahead of time) is no such work: the change takes its place.
 */
async function holdingAll<T>(agents: readonly Agent[], change: () => Promise<T>): Promise<T> {
  const working = agents.filter((agent) => isActiveAgent(agent.id) && !yieldingHold(agent.id))
  if (working.length > 0) throw new AgentsAtWork(working)
  // Each hold is taken before anything is waited for, so all of them are, at once.
  const held = agents.reduceRight<() => Promise<T>>(
    (inner, agent) => () => runAgentLifecycleMutation(agent.id, inner),
    change,
  )
  return await held()
}

class AgentsAtWork extends DomainError {
  constructor(agents: readonly Agent[]) {
    const names = namesInWords(agents.map((agent) => agent.name))
    super(
      409,
      agents.length === 1
        ? `${names} is working. Stop it or wait until it is done, then delete the Team.`
        : `${names} are working. Stop them or wait until they are done, then delete the Team.`,
      'agent_turn_active',
    )
  }
}

/**
 * Delete a Team. `agents` names the Agents that go with it, all of those it has: they are
 * deleted as each would be alone, in one step with the Team, so that it goes whole or stays
 * whole. Without `agents`, only a Team that has none is deleted.
 */
export async function deleteTeamForGood(
  db: BazilionDb,
  paths: Paths,
  id: string,
  agents?: readonly string[],
): Promise<void> {
  // Refused before anything of theirs is stopped.
  const members = teamDeleteAgents(db, paths, id, agents)
  await holdingAll(members, async () => {
    await Promise.all(members.map((agent) => stopItsWork(paths, agent.id)))
    deleteTeam(db, paths, id, { agents })
  })
  if (members.length > 0) notifyDirectoryDirty()
  await Promise.all(members.map((agent) => forgetAgent(db, paths, agent.id)))
  // Its notes leave the home's search index too.
  await forgetTeamMemory(db, paths, id).catch((error) =>
    console.warn(`memory: the deleted Team ${id} stays in the index: ${(error as Error).message}`),
  )
}
