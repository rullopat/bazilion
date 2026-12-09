import type { ResolvedAgent } from '@bazilion/api-types'
import type { BazilionDb } from '../core/index.ts'
import { getCodingEnvironment } from '../core/repos/coding-environment.ts'
import { type AgentFilePlaces, agentFilePlaces } from '../runtime/agent-files.ts'
import { resolveShellSecurityConfig } from '../runtime/shell/security.ts'

/**
 * Where an Agent's files are (`runtime/agent-files.ts`): its Team's coding folder too while turns
 * run in Docker, which work there.
 */
export function placesOf(
  db: BazilionDb,
  agent: ResolvedAgent,
  env: NodeJS.ProcessEnv = process.env,
): AgentFilePlaces {
  if (resolveShellSecurityConfig(env).sandboxMode !== 'docker') return agentFilePlaces(agent)
  return agentFilePlaces(agent, getCodingEnvironment(db, agent.team.id).cwd)
}
