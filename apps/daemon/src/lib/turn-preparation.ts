// Turn admission: everything a turn needs before its worker starts, so the chat route can still
// answer 4xx before it streams. `prepareAgentTurn` refuses a busy Agent or an unready provider,
// registers the turn for cancellation, resolves its conversation and saves its uploads;
// `runAgentTurn` (agent-turn.ts) then runs it.

import type {
  Attachment,
  BashApprovalMode,
  ConversationTarget,
  ResolvedAgent,
} from '@bazilion/api-types'
import { agentAbility } from '../core/ability-models.ts'
import { DomainError } from '../core/errors.ts'
import { agentFallback } from '../core/fallback.ts'
import { mergeSecretsIntoEnv, resolveAgent } from '../core/index.ts'
import { modelWindowSetting } from '../core/model-windows.ts'
import { isProviderConfigured, parseModelString } from '../core/providers.ts'
import { resolveShellSecurityConfig } from '../runtime/shell/security.ts'
import { type DockerTurn, SANDBOX_INPUTS_DIR } from '../runtime/shell/tooling.ts'
import { MODEL_PICTURE_TYPES } from '../runtime/tools/pictures.ts'
import type { RepositoryInstructions, TurnFallback } from '../runtime/worker/runtime.ts'
import {
  AgentTurnActiveError,
  isActiveAgent,
  ownsActiveAgent,
  registerAgent,
  unregisterAgent,
} from './agent-cancel.ts'
import { assertProviderReady } from './api-key.ts'
import { saveInputFiles } from './attachments.ts'
import { dockerTurn } from './coding-environment.ts'
import { resolveConversationTarget, titleConversationFromMessage } from './conversation-target.ts'
import { getCtx } from './ctx.ts'
import { loadRepositoryInstructions } from './repository-instructions.ts'
import { transcriptNotes } from './transcription.ts'

/** The scheduler's registration of a trigger or inbox turn, which preparation takes over. */
interface TurnClaim {
  /** The controller the scheduler registered with `registerAgent`; aborting it cancels the turn. */
  controller: AbortController
}

/** One Agent turn as its origin asks for it. */
export type TurnRequest = {
  /** Correlates the turn in the worker and the logs: request id, queue item, occurrence, inbox batch. */
  attemptId: string
  agentId: string
  /** The conversation delayed work was queued for; otherwise the Agent's selected one. */
  conversationId?: string
  message: string
  attachments: readonly Attachment[]
  /** The peer message an inbox wake answers, carried onto the messages the turn sends. */
  causalParentMessageId?: string | null
} & (
  | {
      /** Web or CLI chat, or a follow-up queued from them. */
      origin: 'http'
      /**
       * 'interactive' for a foreground client that answers shell approvals, and for a queued
       * follow-up, whose approvals the owner answers on the chat's card, in Attention or Telegram.
       */
      bashApprovalMode: BashApprovalMode
      /** A foreground web or terminal chat that can answer ask_user. Queued follow-ups have none. */
      questionMode?: 'web' | 'tty'
    }
  /** A Telegram message: its topic can answer ask_user and approvals. */
  | { origin: 'telegram' }
  /**
   * A scheduled trigger, an inbox wake or a wake (something the Agent started has an update),
   * already registered by the scheduler.
   */
  | {
      origin: 'trigger' | 'inbox' | 'wake'
      claim: TurnClaim
      /**
       * The turn is the owner's work: a schedule that notifies them (`AgentTrigger.notify`), or a
       * wake or a teammate's reply about work started in a turn of a conversation with the owner
       * (`Wake.forOwner`, lib/owner-work.ts).
       */
      forOwner?: boolean
    }
  /**
   * A helper (`helper_start`): a run of the same Agent beside its own turn, in a conversation of
   * its own, which ends with its task. It is not registered as the Agent's turn.
   */
  | { origin: 'helper'; helper: HelperTurn }
)

/** What a helper's turn is bound to. */
export interface HelperTurn {
  /** Stops the helper: its own, not the Agent's. */
  controller: AbortController
  /** The conversation it was started from; what it delivers and schedules goes there. */
  parentConversationId: string
  /** `provider:model` instead of the Agent's own. */
  model?: string
  /** The turn that started it was one of a conversation with the owner (`Wake.forOwner`). */
  forOwner?: boolean
}

/** An admitted, registered turn, ready for `runAgentTurn`. */
export interface PreparedAgentTurn {
  request: TurnRequest
  agent: ResolvedAgent
  conversation: ConversationTarget
  /** The request's message plus a note for each saved upload. */
  message: string
  images: Attachment[]
  /** The turn's Docker settings when BAZILION_BASH_SANDBOX is docker. */
  docker?: DockerTurn
  /** The model that takes the turn over when its provider refuses a reply (BAZ-128). */
  fallback?: TurnFallback
  repositoryInstructions: RepositoryInstructions
  /** The owner is there to answer `ask_user`: a foreground web/CLI chat or a Telegram message. */
  questions: boolean
  /**
   * Whether a command or tool that asks first waits for the owner: in a foreground web or CLI chat,
   * a follow-up queued from one, and a Telegram message's topic, which gets the approval at once.
   * Other origins (a schedule, a teammate's message, a wake) are nobody's request, and refuse it.
   */
  bashApprovalMode: BashApprovalMode
  controller: AbortController
}

export async function prepareAgentTurn(request: TurnRequest): Promise<PreparedAgentTurn> {
  const { db, paths, authToken } = getCtx()
  const { agentId } = request
  const claim = 'claim' in request ? request.claim : undefined
  const helper = request.origin === 'helper' ? request.helper : undefined
  const controller = claim?.controller ?? helper?.controller ?? new AbortController()
  let registered = claim !== undefined
  try {
    // A scheduler turn arrives registered. Any other refuses a busy Agent before it registers,
    // so a waiting Telegram message or follow-up can run later.
    // A helper runs beside the Agent's own turn.
    if (!claim && !helper && isActiveAgent(agentId)) throw new AgentTurnActiveError(agentId)
    const resolved = resolveAgent(db, paths, agentId)
    // An archived Agent runs no turns, whoever asks: restored, it does again.
    if (resolved.agent.status === 'archived') {
      throw new DomainError(
        409,
        'The Agent is archived: restore it to talk to it.',
        'agent_archived',
      )
    }
    const agent = helper?.model
      ? {
          ...resolved,
          model: helper.model,
          contextWindowSetting: modelWindowSetting(db, helper.model),
        }
      : resolved
    assertProviderReady(db, authToken, agent.model)
    const conversation = resolveConversationTarget(db, paths, agentId, request.conversationId)
    if (!claim && !helper) {
      registerAgent(agentId, controller)
      registered = true
    }
    // The operator's first message names a conversation that still has its numbered title.
    if (request.origin === 'http' || request.origin === 'telegram') {
      titleConversationFromMessage(db, paths, agentId, conversation.id, request.message)
    }

    // One rule for every origin: BAZILION_BASH_SANDBOX picks host or Docker bash.
    const env = mergeSecretsIntoEnv(db, authToken)
    const fallback = turnFallback(agent, env, (model) => assertProviderReady(db, authToken, model))
    const docker =
      resolveShellSecurityConfig(env).sandboxMode === 'docker'
        ? dockerTurn(db, paths, agent, env)
        : undefined
    const repositoryInstructions = loadRepositoryInstructions(agent.team.path, docker?.cwd ?? '.')
    // Pictures a model reads go to it as pictures; any other file (an SVG, a HEIC photo, a PDF)
    // is saved among the Agent's uploads, where its tools open it and the chat shows it.
    const images = request.attachments.filter((file) => MODEL_PICTURE_TYPES.has(file.mimeType))
    const documents = request.attachments.filter((file) => !MODEL_PICTURE_TYPES.has(file.mimeType))
    const fileNote = saveInputFiles(
      agent.agent.dir,
      documents,
      docker ? { referenceDir: SANDBOX_INPUTS_DIR } : {},
    )
    // Audio you sent comes with its words when a Transcription model is chosen; the file is
    // saved above all the same.
    const transcripts = await transcriptNotes(
      agentAbility(db, agentId, 'transcription', env),
      env,
      documents,
      { signal: controller.signal },
    )
    return {
      request,
      agent,
      conversation,
      message: [request.message, transcripts, fileNote].filter(Boolean).join('\n\n'),
      images,
      ...(docker ? { docker } : {}),
      ...(fallback ? { fallback } : {}),
      repositoryInstructions,
      questions:
        request.origin === 'telegram' ||
        (request.origin === 'http' && request.questionMode !== undefined),
      bashApprovalMode:
        request.origin === 'http'
          ? request.bashApprovalMode
          : request.origin === 'telegram'
            ? 'interactive'
            : 'auto_deny',
      controller,
    }
  } catch (error) {
    if (registered) unregisterAgent(agentId)
    throw error
  }
}

/**
 * The turn's fallback (BAZ-128): the Agent's own or Setup's, unless it is the model the turn runs
 * on already, or its provider cannot answer now (switched off, signed out): a fallback that
 * cannot answer would only say so in place of the reason the turn's own model gave.
 */
export function turnFallback(
  agent: ResolvedAgent,
  env: Readonly<Record<string, string | undefined>>,
  assertReady: (model: string) => void,
): TurnFallback | undefined {
  const model = agentFallback(agent.agent, env)
  if (!model || model === agent.model) return undefined
  try {
    assertReady(model)
  } catch {
    return undefined
  }
  // Switched on with its key gone since (a setting cleared, the environment changed).
  if (!isProviderConfigured(parseModelString(model).providerName, env)) return undefined
  return { model, contextWindowSetting: modelWindowSetting(getCtx().db, model) }
}

/** End the turn's registration, unless a later turn of the Agent already holds it. */
export function releasePreparedAgentTurn(turn: PreparedAgentTurn): void {
  if (ownsActiveAgent(turn.agent.agent.id, turn.controller)) unregisterAgent(turn.agent.agent.id)
}
