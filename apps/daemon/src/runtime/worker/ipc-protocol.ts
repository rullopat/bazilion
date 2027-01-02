// Worker ↔ daemon IPC protocol.
//
// The daemon is the single owner of `~/.bazilion`. A worker runs one turn without a database
// handle: every tool that needs daemon state (messaging, USER.md, results, browser, MCP, search,
// images, questions, shell approval, OAuth refresh) calls the daemon over the Node IPC channel
// (`stdio: 'ipc'`). One call is `{type: 'rpc', id, method, args}`; the daemon answers
// `{type: 'rpc-reply', id, ok, result | error}`. `RpcMethods` is the whole protocol.

import type {
  AgentQuestion,
  AgentQuestionInput,
  AgentQuestionToolResult,
  AgentSecret,
  AgentTrigger,
  BashApprovalMode,
  CommandApproval,
  CommandRisk,
  Helper,
  Job,
  MemoryEarlierHit,
  MemoryEntry,
  MemoryFolder,
  MemoryHit,
  ResultReference,
  WorkspaceAction,
} from '@bazilion/api-types'
import type { MemoryBackend, MemorySearchOptions } from '../memory/types.ts'
import type { ToolResultPart } from '../tools/types.ts'

/** Every worker-to-daemon call: its arguments and the daemon's answer. */
export interface RpcMethods {
  askUser: { args: { question: AgentQuestionInput }; result: AgentQuestionToolResult }
  publishResult: { args: PublishResultArgs; result: ResultReference }
  showResult: { args: { resultId: string }; result: ShownResult }
  readResult: { args: { resultId: string }; result: ResultContent }
  generateImages: { args: ImageGenerationInput; result: ImageGenerationOutput }
  webSearch: { args: WebSearchArgs; result: WebSearchOutput }
  xSearch: { args: XSearchArgs; result: XSearchOutput }
  sendMessage: { args: SendMessageArgs; result: SentMessage }
  agentCard: { args: { agent: string }; result: string }
  readInbox: { args: { includeRead: boolean }; result: string }
  waitForReply: { args: { ids: string[]; timeoutMs?: number }; result: string }
  withdrawMessage: { args: { id: string }; result: string }
  userMdGet: { args: { teamId: string; part?: UserMdPart }; result: UserMdGetResult }
  userMdWrite: {
    args: { teamId: string; content: string; ifMatch: string; part?: UserMdPart }
    result: UserMdWriteResult
  }
  browserInvoke: {
    args: { agentId: string; action: string; args: Record<string, unknown> }
    result: ToolResultPart[]
  }
  browserUse: {
    args: { browser: BrowserChoice; toolCallId?: string }
    result: BrowserSwitch
  }
  mcpInvoke: {
    args: {
      serverId: string
      toolName: string
      args: Record<string, unknown>
      /** The model's call, so an approval it needs is tied to it. */
      toolCallId?: string
    }
    result: ToolResultPart[]
  }
  /** The daemon refreshes the turn's own OAuth credential; only the access token comes back. */
  refreshApiKey: { args: { providerName: string }; result: string }
  bashApproval: { args: BashApprovalArgs; result: CommandApproval }
  createAgent: { args: CreateAgentArgs; result: CreatedAgent }
  jobStart: { args: { command: string }; result: JobOutputResult }
  jobList: { args: Record<string, never>; result: Job[] }
  jobOutput: { args: { id: string; waitSeconds?: number }; result: JobOutputResult }
  jobInput: { args: { id: string; text?: string; interrupt?: boolean }; result: Job }
  jobStop: { args: { id: string }; result: Job }
  recallSearch: { args: { query: string }; result: string }
  memoryRead: { args: { key: string }; result: MemoryEntry }
  memoryWrite: { args: { key: string; content: string }; result: MemoryEntry }
  memorySearch: { args: { query: string; opts?: MemorySearchOptions }; result: MemoryHit[] }
  memoryEarlier: { args: { query: string; limit?: number }; result: MemoryEarlierHit[] }
  memoryList: { args: Record<string, never>; result: MemoryEntry[] }
  memoryRemove: { args: { key: string }; result: null }
  memoryFolders: { args: Record<string, never>; result: MemoryFolder[] }
  memoryDescribeFolder: {
    args: { folder: string; description: string | null }
    result: MemoryFolder[]
  }
  recallRead: { args: { conversationId: string; from: number; count?: number }; result: string }
  skillWrite: { args: SkillWriteArgs; result: SkillWriteResult }
  scheduleAdd: { args: ScheduleAddArgs; result: ScheduleEntry }
  scheduleList: { args: Record<string, never>; result: ScheduleEntry[] }
  scheduleRemove: { args: { id: string }; result: ScheduleEntry }
  secretList: { args: Record<string, never>; result: AgentSecret[] }
  helperStart: { args: { task: unknown; model?: unknown }; result: Helper }
  helperWait: { args: { ids: string[]; waitMs: number }; result: Helper[] }
  helperStop: { args: { id: string }; result: Helper }
  secretRequest: { args: { secret: unknown; replace: boolean }; result: SecretRequestResult }
  workspaceShow: { args: { action: WorkspaceAction }; result: WorkspaceShown }
  generateVideo: { args: VideoInput; result: MediaOutput }
  generateAudio: { args: AudioInput; result: MediaOutput }
  speak: { args: SpeakInput; result: MediaOutput }
  speakDescribed: { args: SpeakDescribedInput; result: MediaOutput }
  speakLike: { args: SpeakLikeInput; result: MediaOutput }
  transcribeFile: { args: TranscribeInput; result: TranscribeOutput }
  pictureToSvg: { args: SvgInput; result: MediaOutput }
  decide: { args: DecideInput; result: DecideOutput }
  moderate: { args: ModerateInput; result: ModerateOutput }
  /** What a media tool says before its call while the chosen model loads (BAZ-148). */
  mediaLoading: { args: { what: LoadingMedia }; result: string | null }
}

/** The media tools that wait for their model in the turn: each says when it loads first. */
export type LoadingMedia =
  | 'images'
  | 'audio'
  | 'speech'
  | 'voice-design'
  | 'voice-cloning'
  | 'transcription'
  | 'svg'
  | 'decisions'
  | 'moderation'

/** A host whose model may have to be loaded first; null when it need not be, or none can say. */
interface Loads {
  loading?(signal?: AbortSignal): Promise<string | null>
}

/** `video_generate` (BAZ-095): always in the background; the Agent is woken when it is saved. */
export interface VideoInput {
  toolCallId: string
  prompt: string
  /** Whole seconds, within what the chosen model takes. */
  seconds: number
  shape: 'landscape' | 'portrait' | 'square'
  /** A picture to start from, as a path the Agent sees (workspace or uploads). */
  image?: string
  /** Display filename stem. */
  name?: string
}

/** `audio_generate` (BAZ-095): music or a sound effect. */
export interface AudioInput {
  toolCallId: string
  kind: 'music' | 'sound'
  prompt: string
  lyrics?: string
  instrumental?: boolean
  seconds?: number
  loop?: boolean
  name?: string
  /** Answer at once; the sound is saved when it is ready and wakes the Agent. */
  background?: boolean
}

/** `speak` (BAZ-096): text read out in a voice of the chosen speech model. */
export interface SpeakInput {
  toolCallId: string
  text: string
  /** One of the model's voices; the voice chosen under Setup when absent. */
  voice?: string
  name?: string
}

/** `speak` with `describe` (BAZ-167): text said in a voice made from a description. */
export interface SpeakDescribedInput {
  toolCallId: string
  text: string
  /** Who speaks, and how, in words. */
  describe: string
  name?: string
}

/** `speak` with `like` (BAZ-167): text said in the voice of a recording. */
export interface SpeakLikeInput {
  toolCallId: string
  text: string
  /** The recording, as a path the Agent sees (workspace or uploads). */
  like: string
  /** What is said in it, when the Agent knows. */
  likeText?: string
  name?: string
}

/** `picture_to_svg` (BAZ-167): a picture of the Agent's, as a path it sees. */
export interface SvgInput {
  toolCallId: string
  /** The picture, as the Agent's file tools name it. */
  path: string
  name?: string
}

/** `decide` (BAZ-167): questions about a text, and about pictures when some are given. */
export interface DecideInput {
  toolCallId: string
  about: string
  questions: Array<{ id: string; type: string; question: string; options?: string[] }>
  /** Pictures the questions are about too, as paths the Agent sees. */
  images?: string[]
}

export interface DecideOutput {
  model: string
  /** The model's answers, by question id, as it gives them. */
  answers: Record<string, unknown>
  /** Why another model than the chosen one answered. */
  note?: string
}

/** `moderate` (BAZ-167): a text, and the message it answers when it is a reply. */
export interface ModerateInput {
  toolCallId: string
  text: string
  replyTo?: string
}

export interface ModerateOutput {
  model: string
  label: string
  flagged: boolean
  categories: string[]
  scores?: Record<string, number>
  refusal?: string
  /** Why another model than the chosen one rated it. */
  note?: string
}

/** What a media tool saved; the bytes stay in the daemon's result store. */
export interface MediaOutput {
  model: string
  files: Array<{ name: string; mimeType: string; result: ResultReference }>
  /** Being made in the background: nothing is saved yet. */
  pending?: boolean
  /** What the model wrote beside the sound (a song's lyrics). */
  words?: string
  /** Why another model than the chosen one made it. */
  note?: string
}

/** `transcribe` (BAZ-096): an audio or video file of the Agent's, as a path it sees. */
export interface TranscribeInput {
  path: string
  /** The call that asks, so that what it waits for can be said of it. */
  toolCallId?: string
}

export interface TranscribeOutput {
  model: string
  text: string
  /** The words line by line with their times, when the model gives them. */
  timed?: string
  /** Why another model than the chosen one heard it. */
  note?: string
}

export interface VideoHost {
  generate(input: VideoInput): Promise<MediaOutput>
}
export interface AudioHost extends Loads {
  generate(input: AudioInput, signal?: AbortSignal): Promise<MediaOutput>
}
export interface SpeechHost extends Loads {
  speak(input: SpeakInput, signal?: AbortSignal): Promise<MediaOutput>
}
export interface TranscriptionHost extends Loads {
  transcribe(input: TranscribeInput, signal?: AbortSignal): Promise<TranscribeOutput>
}
export interface VoiceDesignHost extends Loads {
  speak(input: SpeakDescribedInput, signal?: AbortSignal): Promise<MediaOutput>
}
export interface VoiceCloningHost extends Loads {
  speak(input: SpeakLikeInput, signal?: AbortSignal): Promise<MediaOutput>
}
export interface SvgHost extends Loads {
  trace(input: SvgInput, signal?: AbortSignal): Promise<MediaOutput>
}
export interface DecisionHost extends Loads {
  decide(input: DecideInput, signal?: AbortSignal): Promise<DecideOutput>
}
export interface ModerationHost extends Loads {
  moderate(input: ModerateInput, signal?: AbortSignal): Promise<ModerateOutput>
}

/**
 * The hosts of the tools a model of its own does, each present only while that model, or its
 * fallback, is chosen and ready (BAZ-095, BAZ-096, BAZ-167).
 */
export interface MediaHosts {
  videoHost?: VideoHost
  audioHost?: AudioHost
  speechHost?: SpeechHost
  voiceDesignHost?: VoiceDesignHost
  voiceCloningHost?: VoiceCloningHost
  transcriptionHost?: TranscriptionHost
  svgHost?: SvgHost
  decisionHost?: DecisionHost
  moderationHost?: ModerationHost
}

/** Their names, for what passes them on. */
export const MEDIA_HOSTS = [
  'videoHost',
  'audioHost',
  'speechHost',
  'voiceDesignHost',
  'voiceCloningHost',
  'transcriptionHost',
  'svgHost',
  'decisionHost',
  'moderationHost',
] as const satisfies readonly (keyof MediaHosts)[]

/** The media hosts among `hosts`, each only when it is there. */
export function mediaHostsOf(hosts: MediaHosts): MediaHosts {
  return Object.fromEntries(
    MEDIA_HOSTS.flatMap((name) => (hosts[name] ? [[name, hosts[name]]] : [])),
  )
}

/** How many browsers were connected when `screen` or `theme` was sent. */
export interface WorkspaceShown {
  browsers: number
}

/**
 * `screen` and `theme` (BAZ-097): sent to the browsers, where only the tabs showing the turn's
 * conversation act on it. Bound by the daemon to the Agent and the conversation.
 */
export interface WorkspaceHost {
  show(action: WorkspaceAction): Promise<WorkspaceShown>
}

/** What `secret_request` comes back with: the card it showed, or the secret already stored. */
export type SecretRequestResult =
  { kind: 'asked'; question: AgentQuestion } | { kind: 'stored'; secret: AgentSecret }

/** A schedule the Agent sets: the message and exactly one of the timings. */
export interface SkillWriteArgs {
  name: string
  description: string
  body: string
}

export interface SkillWriteResult {
  name: string
  /** False when the Agent rewrote a skill it had written before. */
  created: boolean
  /** Whether the Agent has it attached: one the owner detached stays detached. */
  attached: boolean
  bytes: number
}

/** The skills an Agent writes for itself (`skill_write`); the daemon knows which Agent asks. */
export interface SkillHost {
  write(args: SkillWriteArgs): SkillWriteResult | Promise<SkillWriteResult>
}

export interface ScheduleAddArgs {
  message: string
  /** Once, at a time on the daemon's clock ("2026-11-28 09:00") or with an offset. */
  at?: string
  /** Once, this many minutes from now. */
  inMinutes?: number
  everyMinutes?: number
  /** Five fields, on the daemon's clock. */
  cron?: string
  /** Tell the user's devices when each run ends; true when omitted. */
  notify?: boolean
}

/** One of the Agent's schedules, as its tools show it. */
export interface ScheduleEntry {
  trigger: AgentTrigger
  nextRunAt: number | null
  /** It runs in the turn's conversation. */
  here: boolean
}

/** A job with the output the Agent had not read yet. */
export interface JobOutputResult {
  job: Job
  output: string
  /** Earlier unread output was left out (it stays in the job's log). */
  cut: boolean
}

/** Another Agent the turn's Agent may know about: a teammate, or one Team Policy lets it reach. */
export interface AgentContact {
  id: string
  name: string
  /** The name it gave itself, when it is not `name` ("Trip Planner" calls itself Juniper). */
  calledName?: string
  teamId: string
  teamName: string
  /** The Agent template it was made from, by name. */
  template: string
  /** Team Policy lets the turn's Agent message it now. */
  canMessage: boolean
  /** It does, in answer only: one message for each message this one sent the turn's Agent. */
  answersOnly?: boolean
  /** The other way round: it can only answer the turn's Agent, which writes to it freely. */
  onlyAnswers?: boolean
}

/** A teammate an Agent adds with `agent_create`; the daemon binds it to the Agent's Team. */
export interface CreateAgentArgs {
  name: string
  /** What the new Agent is for: written at the top of its ROLE.md, so it starts knowing its job. */
  role: string
  /** Its IDENTITY.md, with its name: it has no first conversation to fill it in. */
  emoji: string
  creature: string
  vibe: string
  /** An Agent template id; the creator's own template when omitted. */
  template?: string
  /** `provider:model`; the creator's model when omitted. */
  model?: string
}

export interface CreatedAgent {
  id: string
  name: string
  teamId: string
  teamName: string
  template: string
  model: string
  /** In a restricted Team: connected with its creator both ways. */
  connected: boolean
}

export type RpcMethod = keyof RpcMethods

export type IpcRequest = {
  [M in RpcMethod]: { type: 'rpc'; id: string; method: M; args: RpcMethods[M]['args'] }
}[RpcMethod]

export type IpcReply =
  | { type: 'rpc-reply'; id: string; ok: true; result: unknown }
  | { type: 'rpc-reply'; id: string; ok: false; error: string }

/**
 * What the daemon asks of a running turn's worker, the other way round: `{type: 'ask', id,
 * method, args}`, answered `{type: 'answer', id, ok, result | error}`.
 */
export interface WorkerAsks {
  /**
   * A message of the owner's for the work in progress (BAZ-159). `taken` is false once the turn
   * takes no more: it is then a follow-up.
   */
  tell: {
    args: { id: string; text: string; images?: Array<{ data: string; mimeType: string }> }
    result: { taken: boolean }
  }
  /**
   * The turn so far, for a reader that joins it (BAZ-160). The answer says only that it was
   * heard: the turn itself comes as a `snapshot` frame among the worker's others, so that the
   * reader knows which frames it already holds.
   */
  snapshot: { args: { id: string; known: Shown | null | 'saved' }; result: null }
}

export type WorkerAskMethod = keyof WorkerAsks

export type WorkerAsk = {
  [M in WorkerAskMethod]: { type: 'ask'; id: string; method: M; args: WorkerAsks[M]['args'] }
}[WorkerAskMethod]

export type WorkerAnswer =
  | { type: 'answer'; id: string; ok: true; result: unknown }
  | { type: 'answer'; id: string; ok: false; error: string }

/** Asks a turn's worker; rejects when the worker is gone or refuses. */
export type AskWorker = <M extends WorkerAskMethod>(
  method: M,
  args: WorkerAsks[M]['args'],
) => Promise<WorkerAsks[M]['result']>

/** The messages a reader shows: how many the conversation holds up to its last, written `at`. */
export interface Shown {
  count: number
  at: number | null
}

export function isWorkerAsk(message: unknown): message is WorkerAsk {
  if (!message || typeof message !== 'object') return false
  const m = message as Record<string, unknown>
  return m.type === 'ask' && typeof m.id === 'string' && typeof m.method === 'string'
}

export function isWorkerAnswer(message: unknown): message is WorkerAnswer {
  if (!message || typeof message !== 'object') return false
  const m = message as Record<string, unknown>
  return m.type === 'answer' && typeof m.id === 'string' && typeof m.ok === 'boolean'
}

/**
 * A message the turn's Agent sends: the daemon knows which Agent that is, so nothing here says
 * who sends it. `files` are the copies the worker made of the files it names, as deliver_file
 * makes them.
 */
export interface SendMessageArgs {
  to: string
  payload: string
  replyTo: string | null
  files?: Array<{ name: string; file: string }>
}

/**
 * What Agents are told about the human is in two parts: `shared`, About you, which the Agents of
 * every Team read, and `team`, the Team's own notes.
 */
export type UserMdPart = 'shared' | 'team'

export interface UserMdGetResult {
  /** The part that was read: the one asked for, or the one a call without `part` means. */
  part: UserMdPart
  content: string
  /** Short content-derived hash. Pass back in `ifMatch` on the next write. */
  etag: string
}

export interface UserMdWriteResult {
  part: UserMdPart
  /** Etag of the newly-stored content — pass to the next write. */
  etag: string
  totalBytes: number
}

export interface BashApprovalArgs {
  id: string
  turnId: string
  toolCallId: string
  agentId: string
  teamId: string
  command: string
  risks: CommandRisk[]
  mode: BashApprovalMode
  /** An MCP tool that asks first, as `server · tool`. */
  tool?: string
  /** That tool's server and its name there. */
  mcpTool?: { serverId: string; name: string }
  /** A digest of that tool's whole call: `command` is cut where it is long. */
  call?: string
}

/**
 * An MCP tool discovered daemon-side and shipped to the worker on stdin so it
 * can build a proxy tool for it. The worker never connects to MCP servers — it
 * just exposes these as tools whose `execute` calls back via `mcpInvoke`.
 */
export interface InjectedMcpTool {
  /** Namespaced name the LLM sees: `mcp__<server>__<tool>`. */
  toolName: string
  serverId: string
  /** Original tool name on the server, used in `tools/call`. */
  rawName: string
  /** The server's name, as the operator gave it. */
  serverName?: string
  /** It sends or changes something outside: the operator approves each call. */
  ask?: boolean
  description: string
  inputSchema: object
}

/** A deliver_file file; the daemon binds the Agent, Team and conversation. */
export interface PublishResultArgs {
  toolCallId: string
  name: string
  mimeType: string
  /** The worker's copy, alone in a folder of its own in `Paths.resultsIncomingDir`. */
  file: string
}

export interface ImageGenerationInput {
  toolCallId: string
  prompt: string
  /** Display filename stem. */
  name?: string
  /** Pictures to start from, as paths the Agent sees (workspace or uploads). */
  references?: string[]
  /** Answer at once; the picture is saved when it is ready and wakes the Agent. */
  background?: boolean
}

/** The saved images; their bytes stay in the daemon's result store. */
export interface ImageGenerationOutput {
  model: string
  /** Why another model than the chosen one drew it. */
  note?: string
  files: Array<{ name: string; mimeType: string; result: ResultReference }>
  /** Being made in the background: nothing is saved yet. */
  pending?: boolean
}

export interface WebSearchArgs {
  query: string
  /** Number of results, 1–10 (default 5). */
  count?: number
  /** Only results from the last day, week, month or year. */
  freshness?: 'day' | 'week' | 'month' | 'year'
  /** Published on or after / on or before this date, YYYY-MM-DD. */
  after?: string
  before?: string
  /** Only these sites (domains), or none of those in `excludeSites`. */
  sites?: string[]
  excludeSites?: string[]
  /** ISO 3166 two-letter country code, e.g. "IT". */
  country?: string
  /** ISO 639-1 language code, e.g. "it". */
  language?: string
}

/** Results to read with web_fetch; provider-hosted search also returns its written answer. */
export interface WebSearchOutput {
  backend: 'brave' | 'searxng' | 'tavily' | 'exa' | 'openai' | 'openai-codex'
  answer?: string
  results: Array<{ title: string; url: string; snippet: string; published?: string }>
  /** Filters asked for that this backend could not apply. */
  unapplied?: string[]
}

export interface XSearchArgs {
  query: string
  /** Only posts from these X accounts, or none from those in `excludeHandles` (not both). */
  handles?: string[]
  excludeHandles?: string[]
  /** Posted on or after / before this date, YYYY-MM-DD. */
  from?: string
  to?: string
}

/** xAI's answer from the posts it read on X, and the posts it cites. */
export interface XSearchOutput {
  answer: string
  posts: Array<{ url: string; title?: string }>
  /** How many posts xAI read to answer: it bills by them. */
  postsRead?: number
}

// The daemon side of each tool. The daemon implements them against its repos and resources;
// the worker implements the same interfaces as IPC proxies.

/** A message sent: its id, and whether it waits for its recipient's next turn (`wake: false`). */
/** What the recipient of a message is doing as it is sent. */
export type RecipientNow = 'free' | 'busy' | 'archived' | 'gone'

export interface SentMessage {
  messageId: string
  quiet?: boolean
  recipient: RecipientNow
  recipientName: string
}

/** The messaging tools' daemon side, for the turn's own Agent (lib/messaging-host.ts). */
export interface MessagingHost {
  /** `to` is an id, or a name (the sender's teammates first); unknown recipients throw. */
  sendMessage(input: SendMessageArgs): SentMessage | Promise<SentMessage>
  /** The card of the Agent `agent` names, as this Agent may read it (`lib/agent-card.ts`). */
  agentCard(input: { agent: string }): string | Promise<string>
  /** The Agent's messages, as `read_inbox` shows them; the turn takes those it had not read. */
  readInbox(input: { includeRead: boolean }): string | Promise<string>
  /** Wait for the next change of what the Agent sent (lib/request-states.ts). */
  waitForReply(
    input: { ids: string[]; timeoutMs?: number },
    signal?: AbortSignal,
  ): string | Promise<string>
  withdrawMessage(input: { id: string }): string | Promise<string>
}

/**
 * What Agents are told about the human, with optimistic concurrency: `get` returns a content
 * hash, `write` must echo it back and fails with a conflict the model handles by re-reading.
 * Without `part` a call means the shared one, or the Team's notes in a Team that does not read
 * the shared one.
 */
export interface UserMdHost {
  get(teamId: string, part?: UserMdPart): UserMdGetResult | Promise<UserMdGetResult>
  write(
    teamId: string,
    content: string,
    ifMatch: string,
    part?: UserMdPart,
  ): UserMdWriteResult | Promise<UserMdWriteResult>
}

/** The Agent's managed browser, which lives in the daemon across turns. */
/** Which browser a conversation's `browser_*` tools drive (BAZ-102). */
export type BrowserChoice = 'own' | 'yours'

/** What `browser_use` did: what the Agent is told, whether it switched, and with whose word. */
export interface BrowserSwitch {
  text: string
  switched: boolean
  /** The operator allowed the move to their Chrome (not needed while it is the default). */
  approved: boolean
}

export interface BrowserHost {
  invoke(agentId: string, action: string, args: Record<string, unknown>): Promise<ToolResultPart[]>
  /**
   * Switch the conversation to the Agent's own browser or the operator's running Chrome; what
   * the Agent is told. Moving to the operator's Chrome may wait for their approval.
   */
  use?(
    browser: BrowserChoice,
    options?: {
      toolCallId?: string
      /** Ends the call, and any approval it waits for. */
      signal?: AbortSignal
      /** The approval it waits for, to show in the chat. */
      onApproval?: (approval: CommandApproval) => void
    },
  ): Promise<BrowserSwitch>
}

/** `tools/call` on the daemon's MCP connection pool. */
export interface McpHost {
  invoke(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    options?: {
      toolCallId?: string
      /** Ends the call, and any approval it waits for: the worker that made it is gone. */
      signal?: AbortSignal
      /** Hears of an approval the call waits for (a tool that asks first), and its outcome. */
      onApproval?: (approval: CommandApproval) => void
    },
  ): Promise<ToolResultPart[]>
}

/** Refreshes the turn's OAuth access token; the stored refresh credential never leaves the daemon. */
export interface ApiKeyRefreshHost {
  refresh(providerName: string, signal?: AbortSignal): Promise<string>
}

export interface BashApprovalHandle {
  /** Pending for interactive requests; auto_denied for non-interactive requests. */
  approval: CommandApproval
  /** The approval once allowed, denied, expired or cancelled. */
  settled: Promise<CommandApproval>
}

/**
 * Dangerous-command approvals, in daemon memory for the length of one turn. A rule or a review
 * model may decide before anyone is asked, so the handle can take a moment to come.
 */
export interface BashApprovalHost {
  begin(
    input: BashApprovalArgs,
    signal?: AbortSignal,
  ): BashApprovalHandle | Promise<BashApprovalHandle>
}

/** Bound by the daemon to one owner turn's Agent and conversation; the worker supplies content only. */
export interface QuestionHost {
  ask(
    question: unknown,
    signal?: AbortSignal,
  ): { question: AgentQuestion; result: Promise<AgentQuestionToolResult> }
  /** A secret request card, unless the secret is stored and not to be replaced. */
  askSecret(secret: unknown, replace: boolean): SecretRequestResult
}

/**
 * The turn's Agent's helpers (`helper_start`, `helper_wait`, `helper_stop`), bound by the daemon
 * to the Agent and the conversation. Never served to a helper's own turn.
 */
export interface HelperHost {
  start(input: { task: unknown; model?: unknown }): Promise<Helper>
  /** The helpers' states once one changes, all have ended, or `waitMs` passes. */
  wait(input: { ids: string[]; waitMs: number }, signal?: AbortSignal): Promise<Helper[]>
  stop(input: { id: string }): Promise<Helper>
}

/** The turn's Agent's secrets, without their values: secret_list. */
export interface SecretHost {
  list(): Promise<AgentSecret[]>
  /** Where the question host is served; it asks only where the owner can answer. */
  request?(secret: unknown, replace: boolean): Promise<SecretRequestResult>
}

/** A result already saved, to show again in the chat. */
export interface ShownResult {
  result: ResultReference
  name: string
  mimeType: string
}

/** A saved result's bytes, base64, for view_image. */
export interface ResultContent {
  name: string
  mimeType: string
  data: string
}

export interface ResultHost {
  publish(input: PublishResultArgs): Promise<ResultReference>
  /** One of the Agent's own saved results (a picture made in the background, say). */
  show(resultId: string): Promise<ShownResult>
  /** The bytes of one of the Agent's own saved results. */
  read(resultId: string): Promise<ResultContent>
}

export interface ImageGenerationHost extends Loads {
  generate(input: ImageGenerationInput): Promise<ImageGenerationOutput>
}

/** The turn's Agent adding a teammate; bound by the daemon to that Agent and its Team. */
export interface TeamHost {
  createAgent(input: CreateAgentArgs): CreatedAgent | Promise<CreatedAgent>
}

/**
 * The turn's Agent's background jobs, which the daemon runs and keeps past the turn. Bound by the
 * daemon to the Agent and the conversation; a job of another Agent is unknown here.
 */
export interface JobHost {
  start(input: { command: string }): Promise<JobOutputResult>
  list(): Promise<Job[]>
  output(
    input: { id: string; waitSeconds?: number },
    signal?: AbortSignal,
  ): Promise<JobOutputResult>
  input(input: { id: string; text?: string; interrupt?: boolean }): Promise<Job>
  stop(input: { id: string }): Promise<Job>
}

/** The turn's Agent's other conversations, for `recall` with `everywhere`. */
export interface RecallHost {
  search(query: string): Promise<string>
  read(conversationId: string, from: number, count?: number): Promise<string>
}

/**
 * The turn's Agent's schedules. Bound by the daemon to the Agent and the conversation: a schedule
 * it adds runs there, and it removes only the ones it set.
 */
export interface ScheduleHost {
  add(args: ScheduleAddArgs): Promise<ScheduleEntry>
  list(): Promise<ScheduleEntry[]>
  remove(id: string): Promise<ScheduleEntry>
}

/** Search runs in the daemon, which holds the backend URL and credentials. */
export interface WebSearchHost {
  search(args: WebSearchArgs): Promise<WebSearchOutput>
}

export interface XSearchHost {
  search(args: XSearchArgs): Promise<XSearchOutput>
}

/**
 * The daemon hosts that serve one worker. The worker offers a tool only when its host is
 * present: the spawner tells it which ones are (`WorkerInput.hosts`).
 */
export interface WorkerHosts extends MediaHosts {
  messagingHost?: MessagingHost
  userMdHost?: UserMdHost
  resultHost?: ResultHost
  bashApprovalHost?: BashApprovalHost
  /** Not in a helper's turn; it asks only in a turn the owner can answer. */
  questionHost?: QuestionHost
  imageGenerationHost?: ImageGenerationHost
  webSearchHost?: WebSearchHost
  xSearchHost?: XSearchHost
  browserHost?: BrowserHost
  mcpHost?: McpHost
  /**
   * Not in a helper's turn. It adds teammates only in a turn the operator started: Agents add them
   * when asked, not on their own.
   */
  teamHost?: TeamHost
  jobHost?: JobHost
  recallHost?: RecallHost
  /** The Team's memory, searched in the daemon's index (every turn has it). */
  memoryHost?: MemoryBackend
  scheduleHost?: ScheduleHost
  /** Not in a helper's turn: a skill is written in the Agent's own turns. */
  skillHost?: SkillHost
  secretHost?: Pick<SecretHost, 'list'>
  helperHost?: HelperHost
  workspaceHost?: WorkspaceHost
  /** Present only for `openai-codex`, whose access token expires during long turns. */
  apiKeyRefreshHost?: ApiKeyRefreshHost
}

export type WorkerHostName = keyof WorkerHosts
