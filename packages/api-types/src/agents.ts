import type { AgentIdentityFile, ReasoningLevel } from './entities.ts'

export interface SpawnAgentRequest {
  profileId: string
  name?: string
  model?: string
  reasoningLevel?: ReasoningLevel
  /** Team the new agent joins; defaults to `default`. */
  teamId?: string
}

/** Body for `PATCH /api/agents/:id/team`: move the agent to a new team. */
export interface MoveAgentRequest {
  teamId: string
}

/**
 * `GET /api/agents/:id/counts`: what the Agent tab says at a glance, without the lists behind it
 * (they are read when their section opens).
 */
export interface AgentCountsResponse {
  /** Its schedules that run, and those paused. */
  schedules: number
  schedulesOff: number
  /** Messages to it that it has not read. */
  unread: number
  /** Secrets stored for it. */
  secrets: number
}

/**
 * The files of an Agent's own home that it reads on every turn and keeps up to date itself: who it
 * is (SOUL.md), what it does and the rules it works by (ROLE.md), and its name and look
 * (IDENTITY.md). The owner reads and edits them too (`GET`/`PUT /api/agents/:id/home/:file`,
 * `bazilion agent file`). Its teammates read ROLE.md and IDENTITY.md as its card, never SOUL.md.
 */
export const AGENT_HOME_FILES = ['SOUL.md', 'ROLE.md', 'IDENTITY.md'] as const
export type AgentHomeFile = (typeof AGENT_HOME_FILES)[number]

/** Body for `PUT /api/agents/:id/home/:file`; `GET` answers a `FileContentResponse`. */
export interface PutAgentHomeFileRequest {
  content: string
  /**
   * The text the editor started from. When given, the save is refused (409, code
   * `home_file_changed`) if the file no longer reads so: the Agent wrote to it meanwhile.
   */
  expected?: string
}

/**
 * `GET /api/agents/:id/card`: what other Agents learn about this one before asking it for something
 * (their `agent_card` tool). Its teammates read its name and look (IDENTITY.md) and its ROLE.md;
 * Agents of other Teams read only the role at the top of ROLE.md, not the rules under it, which
 * may be meant for its own Team.
 */
export interface AgentCardResponse {
  agentId: string
  name: string
  teamId: string
  teamName: string
  /** The lines of its IDENTITY.md that are filled in. */
  identity: Pick<AgentIdentityFile, 'name' | 'creature' | 'vibe' | 'emoji'>
  /** Its ROLE.md as its teammates read it: empty when it has none. */
  role: string
  /** What Agents of other Teams read: the `# Your role` section alone, or empty. */
  roleForOtherTeams: string
}
