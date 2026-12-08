import type { ResolvedAgent } from '@bazilion/api-types'
import type { BazilionDb } from '../core/index.ts'
import { getCodingEnvironment } from '../core/repos/coding-environment.ts'
import { type AgentFilePlaces, agentFilePlaces } from '../runtime/agent-files.ts'

/** Where an Agent's files are (`runtime/agent-files.ts`), its Team's coding folder included. */
export function placesOf(db: BazilionDb, agent: ResolvedAgent): AgentFilePlaces {
  return agentFilePlaces(agent, getCodingEnvironment(db, agent.team.id).cwd)
}
