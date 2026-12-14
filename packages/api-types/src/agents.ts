import type { ReasoningLevel } from './entities.ts'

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
 * The files of an Agent's own home that it reads on every turn and keeps up to date itself: its
 * role, rules and personality, and its name and look. The owner reads and edits them too
 * (`GET`/`PUT /api/agents/:id/home/:file`, `bazilion agent file`).
 */
export const AGENT_HOME_FILES = ['SOUL.md', 'IDENTITY.md'] as const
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
