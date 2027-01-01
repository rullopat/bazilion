// Wire shapes of the activity feed (`GET /api/activity`): what every Agent is doing right now
// and what it has produced, in one response the workspace polls.

import type { ActivityNow } from './working.ts'

export interface AgentActivity {
  agentId: string
  teamId: string
  /** A turn is running: a chat, a follow-up, Telegram, a schedule or an inbox wake. */
  working: boolean
  /**
   * What the running turn is at (BAZ-164): its model asked, reading, thinking or writing, or the
   * call that runs. Null while idle, and for the moment before a turn's model is first asked.
   */
  now: ActivityNow | null
  /** What it works on is a summary of its conversation made ahead of time, not a turn. */
  summarizing: boolean
  /** Questions (`ask_user`) waiting for the operator. */
  questions: number
  /** Shell commands waiting for approval. */
  approvals: number
  /** Follow-ups are waiting behind a paused queue. */
  queuePaused: boolean
  /** Follow-ups waiting in the queue. */
  followUps: number
  /** Background jobs running (started with bash's `background: true`). */
  jobs: number
  /** Helpers running (`helper_start`). */
  helpers: number
  /** When the selected conversation last changed (epoch ms); null before the first turn. */
  lastActivityAt: number | null
  /** Saved results of this Agent. */
  results: number
  /** When its newest result was saved (epoch ms); null when it has none. */
  lastResultAt: number | null
}

export interface ActivityResponse {
  agents: AgentActivity[]
  /**
   * The revision of the Teams, Agents and templates: it changes when one is added, renamed, moved,
   * archived or removed, from anywhere (the web, the CLI, an Agent), also when a later change puts
   * things back as they were. Pages load their lists again.
   */
  roster: string
}
