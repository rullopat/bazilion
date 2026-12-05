import type { ReasoningLevel } from './entities.ts'

export interface SpawnAgentRequest {
  profileId: string
  name?: string
  model?: string
  reasoningLevel?: ReasoningLevel
  /** Team the new agent joins; defaults to `default`. */
  teamId?: string
  /**
   * What it is for: written at the top of its SOUL.md, so it starts knowing its job, without the
   * get-to-know questions of a first conversation. Empty: it asks them.
   */
  role?: string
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
