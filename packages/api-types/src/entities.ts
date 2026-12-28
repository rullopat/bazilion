// Entity shapes: the daemon reads them from its database and sends them as they are, and the CLI
// and the web consume them.

import type { AbilityChoices } from './config.ts'

export type Timestamp = number

/**
 * A team is a collaboration context: one filesystem root, its own notes about the human, one
 * roster of member agents. Every agent belongs to exactly one team.
 */
export interface Team {
  id: string
  name: string
  path: string
  /** Its memory: the notes its Agents keep with the memory tools, in the home, not in `path`. */
  memoryPath: string
  /**
   * The Team's own notes about the human: what holds in this Team only. In the system prompt of
   * its Agents, who keep it with the human; never a file on disk.
   */
  userMd: string
  /**
   * Whether its Agents are also told About you, the home's notes about the human that every
   * Team shares. Off for a Team that works for someone else.
   */
  readsAboutYou: boolean
  /**
   * Optional Telegram forum-topic name template for this team's agents.
   * `null` = built-in naming (bare name for `default`, `<slug> › <name>`
   * otherwise). When set, rendered with {agent.name}, {team.name},
   * {team.slug}. Must contain {agent.name} so topics stay distinct.
   */
  telegramTopicNameFormat: string | null
  /** Who may message whom inside the Team; see TeamPolicy. */
  policyMode: TeamPolicyMode
  createdAt: Timestamp
}

/** The Team and the Profile first-run setup creates. */
export const DEFAULT_TEAM_ID = 'default'

/** The longest Agent name, the same in the web, the CLI and the API. */
export const AGENT_NAME_MAX = 120

/** The longest role an Agent can be given by the Agent that adds it (`agent_create`). */
export const AGENT_ROLE_MAX = 4_000

/**
 * Why a name cannot be an Agent's, or null. A name is one line of visible text: it is shown in
 * every teammate's instructions, so line breaks and control or format characters are refused.
 */
export function agentNameProblem(name: string): string | null {
  if (!name.trim()) return 'A name cannot be empty.'
  if (name.length > AGENT_NAME_MAX) return `A name is at most ${AGENT_NAME_MAX} characters.`
  if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(name)) {
    return 'A name is one line of text, without control characters.'
  }
  return null
}

/**
 * Why a name cannot be a Team's, or null. It is one line of visible text, as an Agent's is: its
 * Agents' instructions name their Team. No two Teams have the same name, whatever its case (the
 * daemon checks that, on making a Team and on renaming one).
 */
export function teamNameProblem(name: string): string | null {
  if (!name.trim()) return 'A name cannot be empty.'
  if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(name)) {
    return 'A name is one line of text, without control characters.'
  }
  return null
}

/** Whether `name` is the name of one of `teams` (other than `exceptId`), whatever its case. */
export function teamNameTaken(
  teams: readonly { id: string; name: string }[],
  name: string,
  exceptId?: string,
): boolean {
  const wanted = name.trim().toLowerCase()
  return teams.some((team) => team.id !== exceptId && team.name.trim().toLowerCase() === wanted)
}
export const DEFAULT_PROFILE_ID = 'default'

export type SkillsMode = 'all' | 'selected'

export interface Profile {
  id: string
  name: string
  dir: string
  defaultModel: string
  skillsMode: SkillsMode
  /** The reasoning level its Agents start with. */
  reasoningLevel: ReasoningLevel
  /** The fallback model its Agents start with: `provider:model`, `off` for none, null for Setup's. */
  fallbackModel: string | null
  /** The models it chose for images, video, music and sound, transcription and speech. */
  abilityModels: AbilityChoices
  createdAt: Timestamp
  updatedAt: Timestamp
}

/**
 * open: Team members may message each other freely. restricted: a member may message a
 * teammate only along an allow edge. Messages between Teams always need an edge to
 * `outside` in the sender's Team and one from `outside` in the recipient's Team.
 */
export type TeamPolicyMode = 'open' | 'restricted'

/** Edge endpoint standing for every Agent in other Teams. */
export const OUTSIDE_TEAM = 'outside'

/**
 * Directed allow edge between a member Agent id and another member or `outside`. With
 * `answersOnly`, `from` writes to `to` only in answer: one message for each message `to` sent it.
 */
export interface TeamPolicyEdge {
  from: string
  to: string
  /** Present, and true, on an edge that only lets its sender answer. */
  answersOnly?: boolean
}

export interface TeamPolicy {
  teamId: string
  mode: TeamPolicyMode
  edges: TeamPolicyEdge[]
  /** The Team's members, archived Agents included. */
  members: Agent[]
}

export interface TeamTemplateSlot {
  profileId: string
  agentName: string
  modelOverride: string | null
  reasoningLevel: ReasoningLevel | null
  /** Node position in the template's Flow editor. */
  layoutPosition: { x: number; y: number } | null
}

/** A slot position (index into `slots`) or `outside`. */
export type TeamTemplateEndpoint = number | typeof OUTSIDE_TEAM

export interface TeamTemplateEdge {
  from: TeamTemplateEndpoint
  to: TeamTemplateEndpoint
  /** As on a Team's edge: the sender only answers. */
  answersOnly?: boolean
}

/** A reusable roster: spawning it creates one Agent per slot plus the edges between them. */
export interface TeamTemplate {
  id: string
  name: string
  /** The notes about the human a Team made from it starts with. */
  userMd: string | null
  policyMode: TeamPolicyMode
  /** Whether a Team made from it reads About you. */
  readsAboutYou: boolean
  slots: TeamTemplateSlot[]
  edges: TeamTemplateEdge[]
  createdAt: Timestamp
  updatedAt: Timestamp
}

export type AgentStatus = 'idle' | 'archived'

/** A level a model reasons at. */
export type ModelReasoningLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * What an Agent or a template is set to: a level, or `default`, which sends a local server no level
 * so that it reasons as it does by default. A hosted model takes `default` as `medium`.
 */
export type ReasoningLevel = 'default' | ModelReasoningLevel

export const MODEL_REASONING_LEVELS: ModelReasoningLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]

export const REASONING_LEVELS: ReasoningLevel[] = ['default', ...MODEL_REASONING_LEVELS]

export function isReasoningLevel(value: unknown): value is ReasoningLevel {
  return REASONING_LEVELS.includes(value as ReasoningLevel)
}

/**
 * The level a model answers at when an Agent is set to `level`: that one if the model has it, else
 * the next one up it has, else the next one down, as Pi chooses it. `levels` are the model's own.
 */
export function reasoningLevelUsed(
  level: ModelReasoningLevel,
  levels: readonly ModelReasoningLevel[],
): ModelReasoningLevel {
  const at = MODEL_REASONING_LEVELS.indexOf(level)
  const has = (candidate: ModelReasoningLevel) => levels.includes(candidate)
  return (
    MODEL_REASONING_LEVELS.slice(at).find(has) ??
    MODEL_REASONING_LEVELS.slice(0, at).reverse().find(has) ??
    'off'
  )
}

/**
 * Telegram outbound-mirror verbosity per agent.
 *   'minimal' — final assistant message only (default).
 *   'verbose' — also surfaces concise tool-call summary lines.
 */
export type TelegramMirrorMode = 'minimal' | 'verbose'

export interface Agent {
  id: string
  profileId: string
  name: string
  modelOverride: string | null
  /**
   * The model that answers when a provider refuses this Agent's reply (BAZ-128): a
   * `provider:model`, `off` for none, or null for Setup's (BAZILION_FALLBACK_MODEL).
   */
  fallbackModel: string | null
  reasoningLevel: ReasoningLevel
  status: AgentStatus
  dir: string
  /** The team this agent belongs to. Every agent has exactly one. */
  teamId: string
  /**
   * Forum-topic id this agent is bound to in the configured Telegram
   * supergroup, or `null` when unbound. Web UI shows binding state +
   * deep-link based on this.
   */
  telegramTopicId: number | null
  /** Verbosity of the Telegram outbound mirror for this agent. */
  telegramMirrorMode: TelegramMirrorMode
  /**
   * Per-agent override of the forum-topic emoji icon (a single emoji char,
   * e.g. "📚"). `null` falls back to the profile-name default
   * (`BUILTIN_PROFILE_EMOJI`), then to color-only. Resolved to a Telegram
   * custom_emoji_id at topic-creation time.
   */
  telegramIconEmoji: string | null
  createdAt: Timestamp
  archivedAt: Timestamp | null
  /**
   * Structured fields parsed from the agent's own IDENTITY.md (name, emoji,
   * creature, vibe, avatar). File-derived, not a DB column — populated by the
   * agent list + detail routes, omitted (undefined) by the bare repo reads.
   * `null` once parsed means the file has no real values yet (still the
   * placeholder template). Lets the UI show avatar/creature without an extra
   * round-trip.
   */
  identity?: AgentIdentityFile | null
}

export interface AgentSkillAttachment {
  agentId: string
  skillName: string
  attachedAt: Timestamp
}

export type TelegramAclRole = 'owner' | 'member'

/**
 * A Telegram user allowed to use the bot. Presence in this list grants
 * commands + chat. `owner` (the paired person) manages the list and can't be
 * removed; `member` can use the bot but not manage it.
 */
export interface TelegramAllowedUser {
  userId: number
  username: string | null
  label: string | null
  role: TelegramAclRole
  addedAt: Timestamp
}

export interface SkillMeta {
  name: string
  source: string | null
  importedAt: Timestamp | null
  /** The Agent that wrote the skill (which may be gone since); null for an imported one. */
  writtenBy: string | null
  /** That Agent's name when it last wrote the skill. */
  writtenByName: string | null
  writtenAt: Timestamp | null
  /** When its text last changed: its author rewrote it, or the owner edited it. */
  changedAt: Timestamp | null
}

/**
 * Where a message between Agents is (BAZ-151), as the daemon keeps it: waiting to be read, being
 * worked on by the turn that took it, answered, ended without an answer, failed (`stateReason`
 * says why), withdrawn by its sender, or stopped by the owner. Only `waiting` is unread.
 */
export type MessageState =
  'waiting' | 'working' | 'answered' | 'ended' | 'failed' | 'withdrawn' | 'stopped'

/** A file sent with a message, copied among its recipient's uploads. */
export interface MessageFile {
  name: string
  /** Its size in bytes. */
  size: number
}

export interface Message {
  id: string
  fromAgentId: string
  toAgentId: string
  replyTo: string | null
  causalChainId: string
  causalHop: number
  payload: string
  createdAt: Timestamp
  readAt: Timestamp | null
  state: MessageState
  /** Why it failed; null otherwise. */
  stateReason: string | null
  /** When it took its state. */
  stateAt: Timestamp | null
  files: MessageFile[]
  /**
   * `failed`: Bazilion's word to the sender of `replyTo` that its recipient's turn on it failed,
   * not something the Agent wrote. Null for every message an Agent sent.
   */
  notice: 'failed' | null
}

/**
 * Why an exchange between Agents stopped: a message repeated one its sender already sent the same
 * Agent in it, the user stopped it, or (0.61 and earlier) it reached the step limit.
 */
export type ExchangeStopReason = 'repeated_message' | 'stopped' | 'step_limit'

/** An exchange between Agents that stopped. */
export interface AgentLoopBreakEvent {
  id: string
  causalChainId: string
  parentMessageId: string | null
  /** The Agent whose message was refused; for a stop by the user, the exchange's first sender. */
  fromAgentId: string
  toAgentId: string
  sourceTeamId: string
  targetTeamId: string
  /** The step of the exchange it stopped at: 0 is its first message. */
  step: number
  reason: ExchangeStopReason
  origin: string
  createdAt: Timestamp
}

/** Every token has full access. `expiresAt` null means it never expires. */
export interface WebToken {
  id: string
  label: string
  kind: 'bootstrap' | 'device'
  createdAt: Timestamp
  lastUsedAt: Timestamp | null
  expiresAt: Timestamp | null
  revokedAt: Timestamp | null
}

export interface WebSession {
  id: string
  /** The token (bootstrap or device) the browser logged in with. */
  tokenId: string
  tokenLabel: string
  createdAt: Timestamp
  lastSeenAt: Timestamp
  /** Moves forward on every use: a session ends once unused for 30 days. */
  expiresAt: Timestamp
  current: boolean
}

/** `once` runs at `runAt` and is then done. */
export type TriggerKind = 'interval' | 'cron' | 'once'

/** Who set a schedule: the owner (Schedules, `bazilion schedule`) or the Agent (`schedule_add`). */
export type TriggerSetBy = 'owner' | 'agent'

export interface AgentTrigger {
  id: string
  agentId: string
  kind: TriggerKind
  intervalSec: number | null
  cronExpr: string | null
  /** kind `once`: when it runs. */
  runAt: Timestamp | null
  message: string
  enabled: boolean
  lastFiredAt: Timestamp | null
  createdAt: Timestamp
  /** The conversation it runs in; null means the Agent's selected one. */
  conversationId: string | null
  setBy: TriggerSetBy
  /** The end of each run is told to the owner's devices (`docs/phone.md`). */
  notify: boolean
}

/** A repeating schedule: the kinds a template's schedules take. */
export type RepeatingTriggerKind = Exclude<TriggerKind, 'once'>

/**
 * A schedule an Agent template gives every Agent it spawns (BAZ-140): copied as a schedule of the
 * new Agent's, set by the owner and run in its selected conversation.
 */
export interface TemplateSchedule {
  id: string
  profileId: string
  kind: RepeatingTriggerKind
  intervalSec: number | null
  cronExpr: string | null
  message: string
  /** The copy starts on, or paused. */
  enabled: boolean
  notify: boolean
  createdAt: Timestamp
}

/** pending waits for a free Agent; each occurrence runs at most once. */
export type TriggerDispatchStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'

/** One scheduled occurrence of a trigger: the trigger's run history. */
export interface TriggerDispatch {
  conversationId: string
  id: string
  triggerId: string
  agentId: string
  scheduledAt: Timestamp
  status: TriggerDispatchStatus
  startedAt: Timestamp | null
  finishedAt: Timestamp | null
  error: string | null
}

export interface OpenAICodexStatus {
  connected: boolean
  /** Unix ms expiry of the current access token; null if disconnected. */
  expiresAt: number | null
  /** chatgpt_account_id extracted from the JWT, when available. */
  accountId: string | null
}

export interface AgentIdentityFile {
  name?: string
  emoji?: string
  theme?: string
  creature?: string
  vibe?: string
  avatar?: string
}

/**
 * The name an Agent gave itself (its IDENTITY.md, usually in its first conversation), when it is
 * not the name it has in the list: "Trip Planner" that calls itself Juniper. Null otherwise.
 */
export function chosenName(agent: {
  name: string
  identity?: AgentIdentityFile | null
}): string | null {
  const own = agent.identity?.name?.trim()
  // An Agent writes its IDENTITY.md itself: a name that breaks the rule for names is not shown,
  // nor put in its teammates' prompts.
  if (!own || agentNameProblem(own)) return null
  return own.toLowerCase() !== agent.name.trim().toLowerCase() ? own : null
}

export interface ResolvedAgent {
  agent: Agent
  profile: Profile
  model: string
  /** The models it chose itself for its other abilities; the rest follow `profile.abilityModels`. */
  abilityModels: AbilityChoices
  reasoningLevel: ReasoningLevel
  team: Team
  /** About you as this Agent is told it; null when its Team does not read it. */
  aboutYou: string | null
  skills: string[]
  /**
   * The context window set by hand for `model` (Setup → Accounts and apps), used when neither Pi's catalog
   * nor the model's server says it; null when none is set.
   */
  contextWindowSetting: number | null
}

export type McpTransport = 'stdio' | 'http'

/** A configured MCP server. The HTTP bearer token is never returned. */
export interface McpServer {
  id: string
  name: string
  transport: McpTransport
  /** stdio only — executable to spawn. */
  command: string | null
  /** stdio only — arguments. */
  args: string[]
  /** Streamable HTTP only — endpoint URL. */
  url: string | null
  /** Whether an HTTP bearer token is stored for this server. */
  hasAuthToken: boolean
  /** stdio: the names of its own environment variables (a token, a client id); never the values. */
  envNames?: string[]
  /**
   * The operator's choices for single tools: true asks before each call, false never does. Every
   * other tool asks when its name says it sends, posts, shares, creates, changes or deletes
   * something.
   */
  ask?: Record<string, boolean>
  enabled: boolean
  createdAt: number
  updatedAt: number
  /** How it was when it was last used or looked at; absent until then. */
  status?: McpStatus
}

/**
 * How an app signs in to the service behind it, when that can be done from Bazilion: a page and a
 * code to enter there, a page for an email address, or a page alone.
 */
export type McpSignInWay = 'code' | 'email' | 'link'

export interface McpStatus {
  /** `signed-out`: it answers, or waits, and its service has no sign-in for it. */
  state: 'working' | 'signed-out' | 'failing'
  checkedAt: number
  /** Its own words, when something is wrong. */
  detail?: string
  /** The account it is signed in as, when it says. */
  account?: string
  signIn?: McpSignInWay
  /** How many of its tools Agents get. */
  tools?: number
  /** The tools Agents do not get. */
  skipped?: McpSkippedTool[]
}

export interface McpSkippedTool {
  name: string
  /**
   * `name-too-long`: with the app's name in front it is longer than models take, so a shorter name
   * keeps it. `unusable`: its name or its description is one no model takes.
   */
  reason: 'name-too-long' | 'unusable'
}

/** The longest name of a tool that the providers take. */
export const MCP_TOOL_NAME_MAX = 64

/** What a tool of an app is called by an Agent. */
export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`
}

/** `POST /api/mcp-servers/:id/check` and `/test`: how it is now, and its tools when it answered. */
export interface McpCheckResponse {
  server: McpServer & { status: McpStatus }
  tools: McpToolInfo[]
}

/** `POST /api/mcp-servers/:id/check`. */
export interface McpCheckRequest {
  /** The owner says they signed in, for an app that cannot say so itself. */
  signedIn?: boolean
}

/** `POST /api/mcp-servers/:id/sign-in`. */
export interface McpSignInRequest {
  /** The address to sign in with, for an app that asks for one. */
  email?: string
}

export type McpSignInResponse =
  | { state: 'signed-in' }
  | { state: 'needs-email'; way: McpSignInWay }
  /** Waiting for the owner to open `url`, and to enter `code` there when there is one. */
  | { state: 'waiting'; way: McpSignInWay; url: string; code?: string }

/** Create/update payload for an MCP server. `authToken` is write-only. */
export interface McpServerInput {
  name: string
  transport: McpTransport
  command?: string | null
  args?: string[]
  url?: string | null
  /** HTTP bearer token; stored encrypted. Pass null to clear. */
  authToken?: string | null
  /** stdio: set (a value) or remove (null) its own environment variables; stored encrypted. */
  env?: Record<string, string | null>
  /** Replaces the choices of which tools ask first; null or {} goes back to the default rule. */
  ask?: Record<string, boolean> | null
  enabled?: boolean
}

/** One tool discovered on an MCP server (returned by the test/connect endpoint). */
export interface McpToolInfo {
  name: string
  description: string
  /** It asks the operator before each call: the operator's choice, or else the default rule. */
  asks?: boolean
  /** What the default rule says for it, from its name. */
  asksByDefault?: boolean
}

export interface LoadedProfile {
  profile: Profile
  defaultSkills: string[]
  /** The schedules every Agent spawned from it starts with. */
  schedules: TemplateSchedule[]
  files: {
    soul: string
    role: string
    identity: string
    bootstrap: string | null
  }
  /** Structured fields parsed from IDENTITY.md — null when no values are set. */
  identity: AgentIdentityFile | null
}
