// Builds Pi `AgentSession`s. Pi owns the agent loop, the JSONL transcript, compaction and provider
// retries; Bazilion supplies the model (credentials in memory only), the system prompt, the tool
// list and the explicit conversation file. Nothing is discovered from disk: no Pi extensions,
// skills, prompt templates, themes, context files or prompt, so a repository's `.pi/` cannot run
// code or speak in the Agent's instructions. The only extensions are Pi's own `codemode` and
// `tool_search`, given in code (`tool-reach.ts`). Pi's scratch state lives in `<home>/pi`, apart
// from any `~/.pi` of the operator.

import { existsSync, mkdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import type {
  ContextUse,
  ConversationTarget,
  EarlierPart,
  ReplyModel,
  ResolvedAgent,
} from '@bazilion/api-types'
import type { AgentMessage, ThinkingLevel } from '@earendil-works/pi-agent-core'
import {
  type AgentSession,
  buildSessionContext,
  createAgentSession,
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  DefaultResourceLoader,
  type ExtensionFactory,
  estimateTokens,
  type FileEntry,
  type SessionEntry,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import { tildePath } from '../../core/home-path.ts'
import type { Paths } from '../../core/index.ts'
import { LLAMA_SWAP, swapServer } from '../../core/llama-swap.ts'
import { parseModelString, piProviderName, providerNameFromPi } from '../../core/providers.ts'
import { resolveBrowserConfig } from '../../lib/browser/config.ts'
import type { MemoryBackend } from '../memory/types.ts'
import { createPiModels, type PiModelSpec, turnContextWindow } from '../providers/pi-runtime.ts'
import {
  type BuildSystemPromptOptions,
  buildSystemPrompt,
  buildSystemPromptSections,
  loadPromptSkills,
  type PromptSection,
  skillBlock,
} from '../session/prompt.ts'
import type { BashApprovalHost } from '../shell/approval.ts'
import { CONTAINER_WORKSPACE, containerWorkdir, homeContainerPrefix } from '../shell/docker.ts'
import { createSessionShellTools, type DockerTurn } from '../shell/tooling.ts'
import type { AskUser } from '../tools/ask-user.ts'
import type { FileSink, ShowResult } from '../tools/deliver-file.ts'
import { mcpGroupName } from '../tools/mcp.ts'
import type { RecallSource } from '../tools/recall.ts'
import type {
  AgentContact,
  AudioHost,
  BrowserHost,
  HelperHost,
  ImageGenerationHost,
  InjectedMcpTool,
  JobHost,
  McpHost,
  MessagingHost,
  RecallHost,
  ResultContent,
  ScheduleHost,
  SecretHost,
  SkillHost,
  SpeechHost,
  TeamHost,
  TranscriptionHost,
  UserMdHost,
  VideoHost,
  WebSearchHost,
  WorkspaceHost,
  XSearchHost,
} from '../worker/ipc-protocol.ts'
import type { RepositoryInstructions, TurnFallback } from '../worker/runtime.ts'
import {
  type AgentSecretUse,
  envSecretValues,
  redactDeep,
  redactExactValues,
  secretForms,
} from '../worker/runtime.ts'
import { compactionFor } from './compaction.ts'
import { markFallbackReplies } from './fallback.ts'
import { branchOf, type ConversationHistory, contextUse, conversationHistory } from './history.ts'
import { noteMessages, noteTurnMessage, type QuietMail, quietMailNote } from './message-notes.ts'
import { followModel, type ModelSteps } from './model-steps.ts'
import { cacheForAnHour } from './prompt-cache.ts'
import { recordModelRequests } from './request-recorder.ts'
import { requestsDir } from './request-store.ts'
import { readSessionFile, readSessionHeader } from './session-file.ts'
import {
  browserToolsOnUse,
  CODEMODE,
  hasToolsToFind,
  loadedOnBranch,
  reachToolDescriptions,
  reachToolNames,
  redactNestedCalls,
  redactScriptOutputFile,
  restoreLoadedTools,
  surfaceNestedResults,
  toolReachExtensions,
} from './tool-reach.ts'
import { createBazilionCustomTools } from './tools.ts'
import {
  readIndexedTranscript,
  readLatestPart,
  readShownAfter,
  readShownRange,
} from './transcript-index.ts'
import { markUnreadPictures, readsNoPictures } from './unread-pictures.ts'

export interface CreateBazilionSessionOptions {
  agent: ResolvedAgent
  paths: Paths
  /** The explicit conversation file; there is no "latest session" fallback. */
  conversation: ConversationTarget
  /**
   * The conversation as these entries, held in memory: what the session adds is written nowhere,
   * no folder is made for it, and a model its server has not loaded is not loaded for it. For a
   * summary made ahead of time (BAZ-163), which joins the file only once it is whole.
   */
  copy?: FileEntry[]
  /** Merged env (process.env + secrets), from `mergeSecretsIntoEnv`. */
  env: NodeJS.ProcessEnv
  memory: MemoryBackend
  /** The turn's Docker settings when BAZILION_BASH_SANDBOX is docker. */
  docker?: DockerTurn
  /** Workspace AGENTS.md files (Team-relative paths), given to Pi as project instructions. */
  repositoryInstructions?: RepositoryInstructions
  // Optional hosts: each enables its tools; a worker turn reaches them over IPC.
  messagingHost?: MessagingHost
  userMdHost?: UserMdHost
  browserHost?: BrowserHost
  /** MCP tools discovered daemon-side, proxied through `mcpHost`. */
  mcpHost?: McpHost
  mcpTools?: InjectedMcpTool[]
  askUser?: AskUser
  imageGenerationHost?: ImageGenerationHost
  /** Enables `deliver_file`, the agent's outbound file channel. */
  fileSink?: FileSink
  /** `deliver_file` with `result`: one of the Agent's saved results, shown again. */
  showResult?: ShowResult
  webSearchHost?: WebSearchHost
  xSearchHost?: XSearchHost
  /** Turn-scoped bridge for dangerous bash commands. Omit to deny them. */
  bashApprovalHost?: BashApprovalHost
  /** Wins over the key in `env`: the ChatGPT access token (OAuth keys are not env values). */
  apiKey?: string
  /** Refreshes an OAuth access token that expires during a long turn. */
  refreshApiKey?: (providerName: string) => Promise<string>
  /** The model that takes the turn over when its provider refuses a reply (BAZ-128). */
  fallback?: TurnFallback
  /** Enables `agent_create`; given only in a turn the operator started. */
  teamHost?: TeamHost
  /** Enables background jobs: bash's `background: true` and the job_* tools. */
  jobHost?: JobHost
  /** The Agent's other conversations, for `recall` with `everywhere`. */
  recallHost?: RecallHost
  /** The Agent's schedules: schedule_add, schedule_list, schedule_remove. */
  scheduleHost?: ScheduleHost
  /** skill_write: the skills the Agent writes for itself. */
  skillHost?: SkillHost
  /** secret_list, and secret_request where the owner can answer (`askSecret`). */
  secretHost?: SecretHost
  /** One of the Agent's saved results, for view_image. */
  readResult?: (resultId: string) => Promise<ResultContent>
  /** helper_start, helper_wait, helper_stop; never in a helper's own turn. */
  helperHost?: HelperHost
  /** screen and theme, sent to the tabs showing the conversation. */
  workspaceHost?: WorkspaceHost
  /** The media tools, each while its model is chosen and ready. */
  videoHost?: VideoHost
  audioHost?: AudioHost
  speechHost?: SpeechHost
  transcriptionHost?: TranscriptionHost
  /** Whom the Agent can message, listed in its system prompt. */
  contacts?: readonly AgentContact[]
  /** The operator started the turn: only then does a first-run ritual apply. */
  withOperator?: boolean
  /** The turn's replies go to the Agent's Telegram topic too. */
  telegram?: boolean
  /** Messages from other Agents sent without waking it, given with the turn's message (message-notes.ts). */
  quietMail?: QuietMail[]
  /** The browser this conversation works in; absent, the default (BAZ-102). */
  browser?: 'own' | 'yours'
  /** The Agent's own secrets, by name; their values are in `env`. */
  secrets?: readonly AgentSecretUse[]
  /** Developer tools: keep each request to the model beside the conversation (BAZ-120). */
  recordRequests?: boolean
}

/** One of the Agent's secrets in this turn: its value, from the environment, and its hosts. */
interface TurnSecret extends AgentSecretUse {
  value: string
}

function turnSecrets(opts: TurnOptions): TurnSecret[] {
  return (opts.secrets ?? []).flatMap((secret) => {
    const value = opts.env[secret.name]
    return value ? [{ ...secret, value }] : []
  })
}

export interface BazilionSessionHandle {
  session: AgentSession
  /**
   * Credential values redacted from tool output before it reaches a client. Mutable: a token
   * refreshed mid-turn joins it before the next output is translated.
   */
  redactionSecrets: readonly string[]
  /** The turn's fallback model, ready to take over (BAZ-128); absent when it has none. */
  fallback?: SessionFallback
  /** Why the turn's fallback could not be made ready, when it has one; it runs without it. */
  fallbackProblem?: string
  /** What the session's model is at, said as it changes (BAZ-164). */
  steps: ModelSteps
  /** Call when done — disposes listeners + closes the pi session. */
  dispose(): void
}

/** A fallback model in the turn's runtime, and the move to it. */
export interface SessionFallback {
  /** `provider:model`, as Bazilion names it. */
  model: string
  /** The fallback as the conversation names it. */
  to: ReplyModel
  /**
   * Moves the session to the fallback: every request after it, for the rest of the turn, is the
   * fallback's, at the Agent's reasoning level and compacting for its window.
   */
  takeOver(): Promise<void>
}

interface PiSessionSpec {
  model: PiModelSpec
  /** The model that takes the turn over when its provider refuses a reply. */
  fallback?: PiModelSpec
  reasoningLevel: string
  /** Where Pi's tools work. */
  cwd: string
  /** The same folder as the model is told it: `~/…` on this computer, the container's in Docker. */
  toldCwd: string
  piAgentDir: string
  sessionManager: SessionManager
  /** The whole of Bazilion's prompt; Pi adds the project instructions, the model and the folder. */
  systemPrompt: string
  agentsFiles?: Array<{ path: string; content: string }>
  tools: ToolDefinition[]
  /** Pi's own (host-backed) coding tools to enable alongside `tools`. */
  hostToolNames?: readonly string[]
  /** An Agent's turn: Pi's `codemode` and `tool_search` too (BAZ-100). */
  toolReach?: boolean
  /** The owner started the turn, and may well write again. */
  forOwner: boolean
  /** Its commands and file tools work in Docker. */
  docker: boolean
  redactionSecrets: string[]
  refreshApiKey?: (providerName: string) => Promise<string>
  /** The folder each request to the model is kept in, while Developer tools record them. */
  recordRequests?: string
  /** Kept with the turn's message and told the model with it (message-notes.ts). */
  turnNote?: string
  /** The model as its server has it now: a local one is not loaded for this session. */
  asLoaded?: boolean
}

/**
 * Credentials taken out of every tool result before the model, and so the transcript, gets it:
 * a command that prints a secret shows the model `[REDACTED]`; a script's long output also out
 * of the file Pi wrote its whole text to. Wraps the hook Pi installs for its own result handling;
 * `values` is read at each call, so a token refreshed mid-turn counts.
 */
export function redactToolResults(session: AgentSession, values: readonly string[]): void {
  const piAfter = session.agent.afterToolCall
  session.agent.afterToolCall = async (context, signal) => {
    const after = piAfter ? await piAfter(context, signal) : undefined
    if (values.length === 0) return after
    const content = after?.content ?? context.result.content
    let changed = false
    const redacted = content.map((part) => {
      if (part.type !== 'text') return part
      const text = redactExactValues(part.text, values)
      if (text === part.text) return part
      changed = true
      return { ...part, text }
    })
    // Details are stored with the result too: a truncated output's text, an edit's diff.
    const details = after && 'details' in after ? after.details : context.result.details
    if (context.toolCall.name === CODEMODE) redactScriptOutputFile(details, values)
    const cleaned = redactDeep(details, values)
    const detailsChanged = JSON.stringify(cleaned) !== JSON.stringify(details)
    if (!changed && !detailsChanged) return after
    return {
      ...(after ?? {}),
      ...(changed ? { content: redacted } : {}),
      ...(detailsChanged ? { details: cleaned } : {}),
    }
  }
}

/** The folder Pi's `<cwd>` names: as the model is told it, where Pi would write it whole. */
function tellFolder(folder: string): ExtensionFactory {
  return (pi) => {
    pi.on('before_agent_start', (event) => {
      event.systemPromptOptions.cwd = folder
    })
  }
}

async function openPiSession(spec: PiSessionSpec): Promise<BazilionSessionHandle> {
  const defaultReasoning = spec.reasoningLevel === 'default'
  const built = await createPiModels(
    { ...spec.model, defaultReasoning },
    spec.fallback && { ...spec.fallback, defaultReasoning },
    spec.asLoaded ? { load: false } : {},
  )
  const { runtime: modelRuntime, model } = built
  const textOnly = readsNoPictures(model)
  // Set once the fallback takes the turn over: each reply after it is marked as its.
  let tookOver = false
  const settingsManager = SettingsManager.inMemory({
    // Provider requests happen only for turns: no cache warming. A turn compacts the
    // conversation when it nears the model's window (compactionFor), and redoes a reply the full
    // window cut short.
    cacheWarming: 'off',
    compaction: compactionFor(model.contextWindow),
    retry: {
      enabled: true,
      maxRetries: 2,
      baseDelayMs: 500,
      provider: { maxRetryDelayMs: 8_000 },
    },
  })
  const resourceLoader = new DefaultResourceLoader({
    cwd: spec.cwd,
    agentDir: spec.piAgentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    // In place of the coding assistant Pi opens with, its rules and the paths of its docs. Both are
    // given, the second empty: without one, Pi takes SYSTEM.md or APPEND_SYSTEM.md from the
    // project's `.pi/` or its own folder.
    systemPrompt: spec.systemPrompt,
    appendSystemPrompt: [],
    agentsFilesOverride: () => ({ agentsFiles: spec.agentsFiles ?? [] }),
    extensionFactories: [
      tellFolder(spec.toldCwd),
      ...(spec.toolReach
        ? [
            ...toolReachExtensions(spec.docker),
            redactNestedCalls(spec.redactionSecrets),
            browserToolsOnUse(),
          ]
        : []),
      ...(spec.turnNote ? [noteTurnMessage(spec.turnNote)] : []),
      ...(textOnly ? [markUnreadPictures(textOnly)] : []),
      cacheForAnHour(modelRuntime, spec.forOwner),
      ...(built.fallback ? [markFallbackReplies(() => tookOver)] : []),
    ],
  })
  await resourceLoader.reload()

  // Pi's `tools` list is exclusive: a tool missing from it is disabled even when defined. MCP
  // tools are the exception: registered, but out of the list (`tool-reach.ts`).
  const { session } = await createAgentSession({
    cwd: spec.cwd,
    agentDir: spec.piAgentDir,
    model,
    thinkingLevel: toPiThinkingLevel(spec.reasoningLevel),
    tools: spec.toolReach
      ? reachToolNames(spec.hostToolNames ?? [], spec.tools)
      : [...(spec.hostToolNames ?? []), ...spec.tools.map((tool) => tool.name)],
    customTools: spec.tools,
    sessionManager: spec.sessionManager,
    settingsManager,
    modelRuntime,
    resourceLoader,
  })

  const { refreshApiKey, redactionSecrets } = spec
  redactToolResults(session, redactionSecrets)
  // Each message is given with when it was sent: the time is in no tool or prompt (#178).
  noteMessages(session)
  // What the model is at, said as it changes (BAZ-164). It adds the field that asks a local
  // server how far it has read, so it wraps the request before what records it as sent.
  const onSwap = [spec.model, spec.fallback].find((model) => model?.providerName === LLAMA_SWAP)
  const steps = followModel(session, onSwap ? { swap: swapServer(onSwap.env) } : {})
  const stopRecording = spec.recordRequests
    ? recordModelRequests(session, {
        dir: spec.recordRequests,
        secrets: () => [
          ...redactionSecrets,
          ...[spec.model.apiKey, spec.fallback?.apiKey].filter((key) => key !== undefined),
        ],
      })
    : () => {}
  let stopSurfacing = () => {}
  if (spec.toolReach) {
    restoreLoadedTools(session)
    stopSurfacing = surfaceNestedResults(session)
  }
  // ChatGPT's token is the turn model's or its fallback's: Pi asks for it by that provider.
  const providerName = [spec.model, spec.fallback].find(
    (model) => model?.providerName === 'openai-codex',
  )?.providerName
  if (refreshApiKey && providerName) {
    // Pi asks before every provider request, so a token that expires mid-turn is replaced.
    session.agent.getApiKey = async (requestedProvider) => {
      if (requestedProvider !== piProviderName(providerName)) return undefined
      try {
        const token = await refreshApiKey(providerName)
        if (token && !redactionSecrets.includes(token)) redactionSecrets.push(token)
        return token || undefined
      } catch {
        // Let Pi report a clean "no auth" error instead of throwing out of its callback.
        return undefined
      }
    }
  }
  const fallbackModel = built.fallback
  const fallbackSpec = spec.fallback
  return {
    session,
    redactionSecrets,
    ...(fallbackModel && fallbackSpec
      ? {
          fallback: {
            model: `${fallbackSpec.providerName}:${fallbackSpec.modelId}`,
            to: {
              provider: providerNameFromPi(fallbackModel.provider),
              model: fallbackModel.id,
            },
            takeOver: async () => {
              await session.setModel(fallbackModel)
              tookOver = true
              // Pi keeps the level the turn's model allowed: the Agent's own is asked again.
              session.setThinkingLevel(toPiThinkingLevel(spec.reasoningLevel))
              settingsManager.applyOverrides({
                compaction: compactionFor(fallbackModel.contextWindow),
              })
            },
          },
        }
      : {}),
    ...(built.fallbackProblem ? { fallbackProblem: built.fallbackProblem } : {}),
    steps,
    dispose: () => {
      // The other way round from how they wrapped the request.
      stopRecording()
      steps.stop()
      stopSurfacing()
      session.dispose()
    },
  }
}

type TurnOptions = Omit<CreateBazilionSessionOptions, 'conversation'>

/**
 * The tools and prompt a turn of this Agent gets, given the hosts in `opts`; `recall` reads the
 * conversation the turn continues.
 */
function turnSurface(opts: TurnOptions, recall: RecallSource) {
  const { agent, paths, env } = opts
  const secrets = turnSecrets(opts)
  const cwd = agent.team.path
  const promptSkills = loadPromptSkills(paths.skillsDir, agent.skills)
  const shellTools = createSessionShellTools(cwd, env, {
    docker: opts.docker,
    containerPrefix: homeContainerPrefix(paths.home),
    inputsDir: join(agent.agent.dir, 'uploads'),
    memoryDir: agent.team.memoryPath,
    skillMounts: promptSkills.map((skill) => ({ source: skill.hostDir, target: skill.sandboxDir })),
    approvalHost: opts.bashApprovalHost,
    ...(opts.jobHost ? { jobHost: opts.jobHost } : {}),
    // Host commands inherit them from the worker's environment; a container is given them.
    secretEnv: Object.fromEntries(secrets.map((secret) => [secret.name, secret.value])),
    // The turn's one list of credentials, which recall leaves out too.
    redact: recall.secrets,
  })
  const docker = shellTools.config.sandboxMode === 'docker'
  const customTools = createBazilionCustomTools({
    agent,
    memory: opts.memory,
    recall,
    messagingHost: opts.messagingHost,
    userMdHost: opts.userMdHost,
    browserHost: opts.browserHost,
    mcpHost: opts.mcpHost,
    mcpTools: opts.mcpTools,
    fileSink: opts.fileSink,
    ...(opts.showResult ? { showResult: opts.showResult } : {}),
    imageGenerationHost: opts.imageGenerationHost,
    webSearchHost: opts.webSearchHost,
    xSearchHost: opts.xSearchHost,
    askUser: opts.askUser,
    teamHost: opts.teamHost,
    jobHost: opts.jobHost,
    scheduleHost: opts.scheduleHost,
    skillHost: opts.skillHost,
    secretHost: opts.secretHost,
    secrets,
    readFile: shellTools.readFile,
    browserFiles: { copy: shellTools.copyFile, dir: paths.browserUploadsDir },
    deliveryFiles: { copy: shellTools.copyFile, dir: paths.resultsIncomingDir },
    helperHost: opts.helperHost,
    workspaceHost: opts.workspaceHost,
    videoHost: opts.videoHost,
    audioHost: opts.audioHost,
    speechHost: opts.speechHost,
    transcriptionHost: opts.transcriptionHost,
    ...(opts.readResult ? { readResult: opts.readResult } : {}),
    env,
    docker,
  })
  const promptOptions: BuildSystemPromptOptions = {
    skills: promptSkills,
    ...(opts.skillHost ? { canWriteSkills: true } : {}),
    sandboxMode: shellTools.config.sandboxMode,
    // The guides ride along exactly when their tools are admitted. The browser is the one this
    // conversation switched to, or the default (BAZ-102).
    ...(opts.browserHost ? browserGuideOf(env, opts.browser, opts.browserHost) : {}),
    ...(opts.webSearchHost ? { searchGuide: true } : {}),
    ...(opts.mcpHost && opts.mcpTools?.length
      ? { connections: mcpConnections(opts.mcpTools) }
      : {}),
    contacts: opts.contacts ?? [],
    canCreateAgents: opts.teamHost !== undefined,
    withOperator: opts.withOperator ?? true,
    ...(opts.telegram ? { telegram: true } : {}),
    secrets: secrets.map(({ name, hosts }) => ({ name, hosts })),
  }
  return {
    cwd,
    // In Docker mode the host Team path does not exist where bash runs, so the model is given
    // the container's working directory instead.
    modelCwd: docker ? containerWorkdir(opts.docker?.cwd ?? '.') : cwd,
    docker,
    tools: [...customTools, ...shellTools.fileTools, shellTools.bash],
    hostToolNames: shellTools.hostToolNames,
    promptOptions,
  }
}

/** The browser guide's options: which browser the conversation is in, and its default. */
function browserGuideOf(
  env: NodeJS.ProcessEnv,
  browser: 'own' | 'yours' | undefined,
  host: BrowserHost,
) {
  const byDefault = resolveBrowserConfig(env).attach ? ('yours' as const) : ('own' as const)
  const current = browser ?? byDefault
  return {
    browserGuide: current === 'yours' ? ('attached' as const) : true,
    ...(host.use ? { browserDefault: byDefault } : {}),
  }
}

/** The MCP connections a turn's tools come from, for the prompt: group, name, tool count. */
function mcpConnections(tools: readonly InjectedMcpTool[]) {
  const byGroup = new Map<string, { group: string; name: string; tools: number }>()
  for (const tool of tools) {
    const group = mcpGroupName(tool)
    const known = byGroup.get(group)
    if (known) known.tools++
    else byGroup.set(group, { group, name: tool.serverName ?? group, tools: 1 })
  }
  return [...byGroup.values()]
}

/** A Pi session for one Agent turn (worker) or for `/compact` (daemon). */
export async function createBazilionSession(
  opts: CreateBazilionSessionOptions,
): Promise<BazilionSessionHandle> {
  const { agent, paths } = opts
  const { providerName, modelId } = parseModelString(agent.model)
  const fallback = opts.fallback ? parseModelString(opts.fallback.model) : undefined
  // The key given is the ChatGPT token when either model is ChatGPT's, and belongs to that one;
  // otherwise it is the turn model's.
  const owner = [providerName, fallback?.providerName].includes('openai-codex')
    ? 'openai-codex'
    : providerName
  const keyFor = (name: string) => (opts.apiKey && name === owner ? { apiKey: opts.apiKey } : {})
  // The Team directory is the workspace: Pi's host coding tools work there; in Docker mode it is
  // bash's only read/write mount. Private identity files are reached through `home_*` tools.
  if (!existsSync(agent.team.path)) mkdirSync(agent.team.path, { recursive: true })
  if (!opts.copy) mkdirSync(join(paths.agentDir(agent.agent.id), 'sessions'), { recursive: true })
  const sessionManager = opts.copy
    ? SessionManager.inMemory(agent.team.path, undefined, opts.copy)
    : openConversation(agent, paths, opts.conversation)
  // One list: a ChatGPT token refreshed during the turn joins it, and recall leaves it out too.
  // The Agent's own secrets are taken out whatever their names.
  const redactionSecrets = [
    ...new Set(
      [
        ...envSecretValues(opts.env),
        ...turnSecrets(opts).flatMap((secret) => secretForms(secret.value)),
      ].filter(Boolean),
    ),
  ]
  const turn = turnSurface(opts, {
    branch: () => sessionManager.getBranch(),
    secrets: redactionSecrets,
    ...(opts.recallHost ? { elsewhere: opts.recallHost } : {}),
  })
  // The Team's folder as the model is told it.
  const workspace = turn.docker ? CONTAINER_WORKSPACE : tildePath(turn.cwd)
  return openPiSession({
    model: {
      providerName,
      modelId,
      env: opts.env,
      ...keyFor(providerName),
      ...(agent.contextWindowSetting ? { contextWindow: agent.contextWindowSetting } : {}),
    },
    ...(fallback && opts.fallback
      ? {
          fallback: {
            ...fallback,
            env: opts.env,
            ...keyFor(fallback.providerName),
            ...(opts.fallback.contextWindowSetting
              ? { contextWindow: opts.fallback.contextWindowSetting }
              : {}),
          },
        }
      : {}),
    reasoningLevel: agent.reasoningLevel,
    cwd: turn.modelCwd,
    toldCwd: turn.docker ? turn.modelCwd : workspace,
    docker: turn.docker,
    forOwner: opts.withOperator ?? true,
    piAgentDir: join(paths.home, 'pi'),
    ...(opts.copy ? { asLoaded: true } : {}),
    sessionManager,
    systemPrompt: buildSystemPrompt(agent, turn.promptOptions),
    agentsFiles: (opts.repositoryInstructions ?? []).map((file) => ({
      path: `${workspace}/${file.path}`,
      content: file.content,
    })),
    tools: turn.tools,
    hostToolNames: turn.hostToolNames,
    toolReach: true,
    redactionSecrets,
    refreshApiKey: opts.refreshApiKey,
    ...(opts.recordRequests
      ? { recordRequests: requestsDir(paths.agentDir(agent.agent.id), opts.conversation.id) }
      : {}),
    turnNote: quietMailNote(opts.quietMail ?? []),
  })
}

/** What the model is told about a tool. */
type ToolDescription = Pick<ToolDefinition, 'name' | 'description' | 'parameters'>

const HOST_TOOL_DEFINITIONS: Record<string, (cwd: string) => ToolDescription> = {
  read: createReadToolDefinition,
  bash: createBashToolDefinition,
  edit: createEditToolDefinition,
  write: createWriteToolDefinition,
  grep: createGrepToolDefinition,
  find: createFindToolDefinition,
  ls: createLsToolDefinition,
}

/**
 * The prompt sections and tools a turn would get, for the context report, in a conversation with
 * this branch. Builds no model runtime and no session.
 */
export function describeTurn(
  opts: TurnOptions,
  branch: readonly SessionEntry[] = [],
): {
  systemPrompt: string
  promptSections: PromptSection[]
  tools: ToolDescription[]
  /** Each attached skill the prompt carries, with the size of what it carries of it. */
  skills: { name: string; chars: number }[]
} {
  const turn = turnSurface(opts, { branch: () => [], secrets: [] })
  const hostTools = turn.hostToolNames.flatMap((name) => {
    const define = HOST_TOOL_DEFINITIONS[name]
    return define ? [define(turn.modelCwd)] : []
  })
  // Tools that wait are not declared until loaded: they cost nothing up front.
  const loaded = new Set(loadedOnBranch(branch, turn.tools))
  const declared = turn.tools.filter(
    (tool) => tool.exposure !== 'deferred' || loaded.has(tool.name),
  )
  return {
    systemPrompt: buildSystemPrompt(opts.agent, turn.promptOptions),
    promptSections: buildSystemPromptSections(opts.agent, turn.promptOptions),
    tools: [
      ...hostTools,
      ...declared,
      ...reachToolDescriptions(hasToolsToFind(turn.tools), turn.docker),
    ],
    skills: (turn.promptOptions.skills ?? []).map((skill) => ({
      name: skill.name,
      chars: skillBlock(skill, turn.promptOptions.sandboxMode).length,
    })),
  }
}

/** How full the model's window is with this conversation (see contextUse). */
export function conversationWindow(
  conversation: SessionManager,
  agent: Pick<ResolvedAgent, 'model' | 'contextWindowSetting'>,
): ContextUse {
  return contextUse(
    conversation.getBranch(),
    turnContextWindow(agent.model, agent.contextWindowSetting),
  )
}

/**
 * Counts and Pi's token estimate (chars / 4) for the messages a conversation's branch sends the
 * model. The prompt and the tools, which Pi keeps in it too, are no messages.
 */
export function conversationUsage(conversation: SessionManager): {
  messageEntries: number
  compactionEntries: number
  tokens: number
} {
  const branch = conversation.getBranch()
  return {
    messageEntries: branch.filter(
      (entry) => entry.type === 'message' && entry.message.role !== 'system',
    ).length,
    compactionEntries: branch.filter((entry) => entry.type === 'compaction').length,
    tokens: conversation
      .buildSessionContext()
      .messages.filter((message) => message.role !== 'system')
      .reduce((total, message) => total + estimateTokens(message), 0),
  }
}

/** `default` is `medium` where a level is sent: a local server is sent none (`defaultReasoning`). */
function toPiThinkingLevel(level: string): ThinkingLevel {
  switch (level) {
    case 'off':
    case 'minimal':
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
    case 'max':
      return level
    default:
      return 'medium'
  }
}

/**
 * Open an Agent's conversation file for reading or moving its leaf, without a model or session.
 * Throws when the target is not a valid canonical session file of this Agent.
 */
export function openConversation(
  agent: ResolvedAgent,
  paths: Paths,
  target: ConversationTarget,
): SessionManager {
  const sessionDir = join(paths.agentDir(agent.agent.id), 'sessions')
  return SessionManager.open(
    explicitConversationFile(sessionDir, target),
    sessionDir,
    agent.team.path,
  )
}

/** A conversation as people read it, with how full the model's window is. */
export interface LoadedConversation extends ConversationHistory {
  context: ContextUse
}

/**
 * An Agent's conversation as people read it, straight from its file: every message, those a
 * compaction summarized included. Empty when there is no conversation yet.
 */
export function loadConversation(
  agent: ResolvedAgent,
  paths: Paths,
  target?: ConversationTarget | null,
): LoadedConversation {
  const window = turnContextWindow(agent.model, agent.contextWindowSetting)
  if (!target) return { messages: [], compactions: [], context: { tokens: null, window } }
  const branch = branchOf(
    readSessionFile(join(paths.agentDir(agent.agent.id), 'sessions'), target.id),
  )
  return { ...conversationHistory(branch), context: contextUse(branch, window) }
}

/**
 * The conversation a page shows, as `loadConversation` reads it. When the page says it has the
 * conversation's messages up to the `known.count`-th, written at `known.at`, and that still is
 * the conversation's, only what follows them is read and given (`from`). Otherwise, when the page
 * asks for the `latest` part, a compacted conversation is given from its latest compaction on,
 * with where its earlier parts are (`earlier`).
 */
export function loadShownConversation(
  agent: ResolvedAgent,
  paths: Paths,
  target: ConversationTarget | null,
  known: { count: number; at: number } | null,
  latest = false,
): LoadedConversation & { from?: number; earlier?: EarlierPart[] } {
  const window = turnContextWindow(agent.model, agent.contextWindowSetting)
  if (!target) return { messages: [], compactions: [], context: { tokens: null, window } }
  const directory = join(paths.agentDir(agent.agent.id), 'sessions')
  const after = known && readShownAfter(directory, target.id, known.count, known.at)
  if (known && after) {
    const { messages, compactions, tokens } = after
    return { messages, compactions, context: { tokens, window }, from: known.count }
  }
  if (latest) {
    const { messages, earlier, compactions, tokens } = readLatestPart(directory, target.id)
    return {
      messages,
      compactions,
      context: { tokens, window },
      ...(earlier.length > 0 ? { earlier } : {}),
    }
  }
  const branch = branchOf(readIndexedTranscript(directory, target.id))
  return { ...conversationHistory(branch), context: contextUse(branch, window) }
}

/**
 * The messages of an Agent's conversation from position `from` up to `to`: an earlier part of it
 * (`EarlierPart`). Read alone from the conversation a page shows; any other is read whole for it.
 * Null when the conversation holds no such positions.
 */
export function loadConversationRange(
  agent: ResolvedAgent,
  paths: Paths,
  target: ConversationTarget,
  from: number,
  to: number,
): AgentMessage[] | null {
  const directory = join(paths.agentDir(agent.agent.id), 'sessions')
  const read = readShownRange(directory, target.id, from, to)
  if (read) return read
  const { messages } = conversationHistory(branchOf(readSessionFile(directory, target.id)))
  return to <= messages.length ? messages.slice(from, to) : null
}

/**
 * The model's view of an Agent's conversation, read straight from its file: after a compaction,
 * its summary and what follows. Empty when there is no conversation yet.
 */
export function loadInitialMessages(
  agent: ResolvedAgent,
  paths: Paths,
  target?: ConversationTarget | null,
): AgentMessage[] {
  if (!target) return []
  const entries = readSessionFile(join(paths.agentDir(agent.agent.id), 'sessions'), target.id)
  return buildSessionContext(entries.filter((entry) => entry.type !== 'session')).messages
}

/** Read one named canonical session for evidence display without creating a live session. */
export function loadSessionMessages(
  agent: ResolvedAgent,
  paths: Paths,
  sessionId: string,
): AgentMessage[] {
  if (!/^[A-Za-z0-9._-]+$/.test(sessionId)) return []
  const sessionDir = join(paths.agentDir(agent.agent.id), 'sessions')
  const file = join(sessionDir, `${sessionId}.jsonl`)
  if (!existsSync(file) || !existsSync(agent.team.path)) return []
  try {
    return SessionManager.open(file, sessionDir).buildSessionContext().messages
  } catch {
    return []
  }
}

/**
 * Cheap "has the session changed?" probe for polling clients (the web chat
 * stale-tab banner). Returns the most recent session file's basename plus
 * byte size — append-only JSONL, so either value moving means new activity.
 * Returns `{ file: null, size: 0 }` for agents that have never had a turn.
 */
export function loadSessionHead(
  agent: ResolvedAgent,
  paths: Paths,
  target?: ConversationTarget | null,
): { file: string | null; size: number } {
  const sessionDir = join(paths.agentDir(agent.agent.id), 'sessions')
  if (!existsSync(sessionDir)) return { file: null, size: 0 }
  const recent = target ? explicitConversationFile(sessionDir, target) : null
  if (!recent) return { file: null, size: 0 }
  try {
    const s = statSync(recent)
    return { file: basename(recent), size: s.size }
  } catch {
    return { file: null, size: 0 }
  }
}

/** Never fall back to directory activity when an admitted session is unavailable. */
function explicitConversationFile(
  directory: string,
  target: ConversationTarget | undefined,
): string {
  if (!target) throw new Error('Explicit conversation target is required')
  // Check the id and the header before Pi can repair or recreate a session.
  readSessionHeader(directory, target.id)
  return join(directory, `${target.id}.jsonl`)
}
