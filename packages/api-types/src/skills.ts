export type SkillScanSeverity = 'warning' | 'danger'

export interface SkillScanFinding {
  code: string
  severity: SkillScanSeverity
  message: string
  line?: number
}

/** The Agent that wrote a skill for itself (BAZ-104). */
export interface SkillAuthor {
  agentId: string
  /** Its name now; the one it had when it last wrote the skill, once the Agent is gone. */
  name: string
  /** Its Team; null once the Agent is gone. */
  teamName: string | null
  /** When it first wrote the skill. */
  writtenAt: number
}

export interface SkillInfo {
  name: string
  description: string
  source: string | null
  importedAt: number | null
  /** Who wrote it; null for an imported skill. */
  author: SkillAuthor | null
  /** When its text last changed here: its author rewrote it, or it was edited. Null if never. */
  changedAt: number | null
  parseError?: string
  scanFindings?: SkillScanFinding[]
}

/** `GET /api/skills/:name`: the skill with its SKILL.md. */
export interface SkillDetail extends SkillInfo {
  content: string
}

/** Body for `PUT /api/skills/:name`: the whole SKILL.md, frontmatter included. */
export interface SetSkillRequest {
  content: string
  /** Save although the scan has findings (400 with code `skill_scan_blocked` otherwise). */
  force?: boolean
  /**
   * The text the editor started from. When given, the save is refused (409, code
   * `skill_changed`) if the skill no longer reads so: its author rewrote it meanwhile.
   */
  expected?: string
}

/** `GET /api/agents/:id/skills`. */
export interface ResolvedSkillsResponse {
  resolved: SkillInfo[]
  missing: { name: string; reason: string }[]
}

export interface AttachSkillRequest {
  skill: string
  /** Required when attaching a skill whose static scan has findings. */
  allowFindings?: boolean
}

export interface ImportSkillsRequest {
  source: string
  /** Overwrite existing skills and confirm static-scan warnings. */
  force?: boolean
}

export interface ImportSkillsResponse {
  imported: string[]
  skipped: { name: string; reason: string; findings?: SkillScanFinding[] }[]
  findings?: Record<string, SkillScanFinding[]>
}
