// Runs a prepared turn (see turn-preparation.ts): builds the daemon hosts behind the worker's
// tools, spawns the worker, relays its frames (mirroring them to Telegram) and ends the turn's
// registration whatever happens.

import { randomUUID } from 'node:crypto'
import { join, posix } from 'node:path'
import type { CallModel, ChatFrame } from '@bazilion/api-types'
import { agentAbility } from '../core/ability-models.ts'
import { agentSecretValues, listAgentSecrets, usableSecretName } from '../core/agent-secrets.ts'
import { stepDigest } from '../core/cut-turns.ts'
import {
  agentRepo,
  type BazilionDb,
  commandRuleRepo,
  mergeSecretsIntoEnv,
  messageRepo,
  runningTurnRepo,
  writeAgentSkill,
} from '../core/index.ts'
import type { KeptTurn } from '../core/repos/runningTurns.ts'
import * as followUps from '../core/repos/user-queue.ts'
import { hasCredentials, loadAccessToken } from '../runtime/auth/openai-codex.ts'
import { spawnWorkerTurn } from '../runtime/index.ts'
import type { QuietMail } from '../runtime/pi/message-notes.ts'
import { rememberLocalModelWindow } from '../runtime/providers/pi-runtime.ts'
import { readFromRoots, startFromRoots } from '../runtime/safe-files.ts'
import { loadPromptSkills } from '../runtime/session/prompt.ts'
import { ContainerPaths } from '../runtime/shell/container-paths.ts'
import {
  CONTAINER_WORKSPACE,
  containerWorkdir,
  jobContainerPrefix,
  removeDockerContainers,
} from '../runtime/shell/docker.ts'
import { resolveShellSecurityConfig, toolEnvironment } from '../runtime/shell/security.ts'
import { buildDockerSandbox, SANDBOX_INPUTS_DIR } from '../runtime/shell/tooling.ts'
import { MAX_PICTURE_BYTES } from '../runtime/tools/pictures.ts'
import type {
  BrowserChoice,
  QuestionHost,
  TeamHost,
  WorkerHosts,
} from '../runtime/worker/ipc-protocol.ts'
import { envSecretValues, secretForms } from '../runtime/worker/runtime.ts'
import { noteCallModel, noteTurnEnd, noteTurnFrame } from './activity.ts'
import { wasCutByStop } from './agent-cancel.ts'
import { requestAgentSecret } from './agent-secrets.ts'
import { resolveAgentApiKey } from './api-key.ts'
import { commandApprovalRegistry, createTurnApprovalHost } from './bash-approval.ts'
import { isBrowserEnabled, resolveBrowserConfig } from './browser/config.ts'
import { conversationBrowserChoice, createBrowserHost } from './browser/host.ts'
import { closeBrowserLane, removeUploadsLeftBy } from './browser/pool.ts'
import { reviewCommand } from './command-review.ts'
import { getCtx } from './ctx.ts'
import { createHelperHost, turnClosed, turnOpened } from './helpers.ts'
import { createImageGenerationHost } from './image-generation.ts'
import { createJobHost } from './jobs.ts'
import { resolveMcpForTurn } from './mcp/resolve.ts'
import { abilityReady } from './media/fallback.ts'
import { mediaHosts } from './media-host.ts'
import { conversationChanged, turnMemory } from './memory/conversations.ts'
import { memorySearchInUse } from './memory/service.ts'
import { messageFileLines } from './message-files.ts'
import { createDbMessagingHost } from './messaging-host.ts'
import { recordingRequests } from './model-requests/index.ts'
import { modelWorkStarts } from './model-work.ts'
import { notifyTurnEnd, turnReply } from './push/notifier.ts'
import { questionRegistry } from './questions.ts'
import { createRecallHost } from './recall-host.ts'
import { endTurnMessages } from './request-states.ts'
import { createResultHost, removeDeliveriesLeftBy } from './result-host.ts'
import { turnStarts } from './running-turns.ts'
import { createScheduleHost } from './schedule-host.ts'
import { turnEndedIn } from './summaries-ahead.ts'
import { agentContacts, createDbTeamHost } from './team-host.ts'
import { telegramLive } from './telegram/live.ts'
import { mirrorAgentTurnFrame, mirrorTypingStart, mirrorTypingStop } from './telegram/mirror.ts'
import { followTurn, turnFailureReason } from './turn-outcome.ts'
import {
  messageForTurn,
  type PreparedAgentTurn,
  prepareAgentTurn,
  releasePreparedAgentTurn,
  type TurnRequest,
} from './turn-preparation.ts'
import { createTeamUserMdHost } from './user-md-host.ts'
import { createWebSearchHost, searchBackends } from './web-search.ts'
import { createWorkspaceHost } from './workspace-host.ts'
import { createXSearchHost, xSearchReady } from './x-search.ts'

export { prepareAgentTurn }

/**
 * What is written down of a turn while it runs, for the turn that goes on with it if a stop of
 * the daemon cuts it short (BAZ-162). Null for a turn nothing goes on with: a helper's run, which
 * a stop of the daemon ends for good, and a turn on a teammate's message, which a start gives the
 * message again (lib/request-states.ts).
 */
function keptOf(request: TurnRequest): KeptTurn | null {
  const followUp = request.work && 'followUp' in request.work ? request.work.followUp : undefined
  switch (request.origin) {
    case 'http':
      return {
        origin: 'http',
        approvals: request.bashApprovalMode,
        ...(request.questionMode ? { questions: true } : {}),
        ...(followUp ? { followUp } : {}),
      }
    case 'telegram':
      return followUp ? { origin: 'telegram', followUp } : null
    case 'trigger':
      return request.work && 'dispatch' in request.work
        ? {
            origin: 'trigger',
            dispatch: request.work.dispatch,
            forOwner: request.forOwner === true,
          }
        : null
    case 'wake':
      return { origin: 'wake', forOwner: request.forOwner === true }
    default:
      return null
  }
}

export async function* runAgentTurn(turn: PreparedAgentTurn): AsyncGenerator<ChatFrame> {
  const agentId = turn.agent.agent.id
  // A helper runs beside the Agent's own turn: it is not the Agent's running turn, in the panel or
  // on Telegram, and its own frames go to the helper's record (lib/helpers.ts).
  const helper = turn.request.origin === 'helper'
  if (!helper) turnOpened(turn.request.attemptId)
  // Written down while it runs, from the moment its own message is in the conversation: a start
  // that finds it goes on with it. One cut before that left nothing to go on with, and what it
  // was for is interrupted work.
  const kept = keptOf(turn.request)
  // Whether the row is this turn's: an id another Agent's turn holds is that turn's.
  let written = false
  /** The record is beside the turn: what cannot be written fails no turn. */
  const record = (write: () => void): void => {
    try {
      write()
    } catch (error) {
      console.warn(`A turn of ${agentId} was not written down: ${(error as Error).message}`)
    }
  }
  const writeDown = (): void => {
    if (!kept) return
    record(() => {
      written = runningTurnRepo.start(getCtx().db, {
        id: turn.request.attemptId,
        agentId,
        conversationId: turn.conversation.id,
        kept,
        resumed: turn.request.resumes !== undefined,
      })
    })
  }
  // One that goes on with a cut turn has its row, and says at once that it goes on: cut again
  // before a step of its own ended, it is not taken up a second time.
  if (turn.request.resumes !== undefined) writeDown()
  let stepOwed = written
  // The tool calls that run, each by what it is: a start knows the one a turn was cut at.
  const steps = new Map<string, string>()
  /** What the record follows: the turn's message saved, its tool calls begun and ended. */
  const follow = (frame: ChatFrame): void => {
    if (!kept || frame.kind !== 'event') return
    const event = frame.event
    if (!written) {
      if (event.type === 'user_message' && !event.told) writeDown()
      return
    }
    const id = turn.request.attemptId
    if (event.type === 'tool_call') {
      const digest = stepDigest(event.name, event.arguments)
      steps.set(event.id, digest)
      record(() => runningTurnRepo.stepStarts(getCtx().db, id, digest))
    } else if (event.type === 'tool_result' || event.type === 'tool_error') {
      // A call that a stop ended did not end: it is the step the turn was cut at.
      if (turn.controller.signal.aborted) return
      const digest = steps.get(event.id)
      steps.delete(event.id)
      const owed = stepOwed
      stepOwed = false
      record(() => {
        if (digest) runningTurnRepo.stepEnds(getCtx().db, id, digest)
        if (owed) runningTurnRepo.progressed(getCtx().db, id)
      })
    }
  }
  // What reaches the turn while it runs: a message told to it, readers that join it.
  const running = helper
    ? null
    : turnStarts(
        agentId,
        { id: turn.request.attemptId, conversationId: turn.conversation.id },
        // A message told to the turn is made ready as its own was: files saved where its
        // commands find them, pictures apart.
        async (input) => {
          const { message, images } = await messageForTurn(turn.agent, input, {
            env: mergeSecretsIntoEnv(getCtx().db, getCtx().authToken),
            docker: turn.docker !== undefined,
            signal: turn.controller.signal,
          })
          return {
            text: message,
            ...(images.length > 0
              ? { images: images.map(({ data, mimeType }) => ({ data, mimeType })) }
              : {}),
          }
        },
        // What it has asked the owner and still waits for, as its own client was told.
        () => [
          ...commandApprovalRegistry
            .list(agentId)
            .filter((approval) => approval.turnId === turn.request.attemptId)
            .map((approval) => ({ type: 'command_approval' as const, approval })),
          ...questionRegistry
            .list(agentId)
            .filter((question) => question.turnId === turn.request.attemptId)
            .map((question) => ({ type: 'agent_question' as const, question })),
        ],
      )
  // How the turn ends, for the owner's devices (lib/push/notifier.ts).
  const outcome = followTurn()
  let failure: string | null = null
  let reply = ''
  let ended = false
  // The turn said its last word before anyone told it to stop.
  let finished = false
  // The providers whose models it sends requests: its own from here on, its fallback's from when
  // that takes over (lib/model-work.ts).
  const work = [modelWorkStarts([turn.agent.model])]
  try {
    const { db, paths, authToken } = getCtx()
    // The worker, and so every shell command of the turn, never sees Bazilion's own credentials.
    const env = toolEnvironment(mergeSecretsIntoEnv(db, authToken), authToken)
    // The browser this conversation works in (BAZ-102), once for the worker's prompt and the
    // daemon's host: a helper starts in the browser of the conversation that started it.
    const browser = isBrowserEnabled(env)
      ? conversationBrowserChoice(
          paths,
          agentId,
          turn.request.origin === 'helper'
            ? turn.request.helper.parentConversationId
            : turn.conversation.id,
          resolveBrowserConfig(env).attach ? 'yours' : 'own',
        )
      : undefined
    // The Agent's own secrets join the worker's environment, and so its commands', by name.
    const secrets = agentSecretValues(db, authToken, agentId).filter((secret) =>
      usableSecretName(secret.name),
    )
    const secretEnv = Object.fromEntries(secrets.map((secret) => [secret.name, secret.value]))
    const { apiKey, refreshApiKey, withoutFallback } = await resolveAgentApiKey(
      db,
      authToken,
      turn.agent,
      turn.controller.signal,
      turn.fallback?.model,
    )
    const fallback = withoutFallback ? undefined : turn.fallback
    // A tool that sends or changes something outside waits for the operator, as a risky command
    // does: in the chat, Telegram and Attention, and refused when nobody can answer this turn.
    const mcp = await resolveMcpForTurn(
      db,
      authToken,
      turn.controller.signal,
      (request) =>
        commandApprovalRegistry.begin(
          {
            id: randomUUID(),
            turnId: turn.request.attemptId,
            toolCallId: request.toolCallId,
            agentId,
            teamId: turn.agent.team.id,
            command: request.command,
            risks: [
              {
                code: 'outward-action',
                message: 'It sends or changes something outside Bazilion.',
                span: { start: 0, end: 0 },
              },
            ],
            mode: turn.bashApprovalMode,
            tool: request.tool,
            mcpTool: request.mcpTool,
            call: request.call,
          },
          request.signal ?? turn.controller.signal,
        ),
      // Files a tool returns go with the uploads, where the Agent reads them (/inputs in Docker).
      {
        dir: join(turn.agent.agent.dir, 'uploads'),
        shown: turn.docker ? SANDBOX_INPUTS_DIR : join(turn.agent.agent.dir, 'uploads'),
      },
    )
    // The mail sent not to wake the Agent is this turn's to work on (lib/request-states.ts).
    const quietMail = helper
      ? []
      : quietMailFor(db, agentId, turn.request.attemptId, turn.docker !== undefined)
    const frames = spawnWorkerTurn(
      {
        kind: 'agent_turn',
        agent: turn.agent,
        conversation: turn.conversation,
        message: turn.message,
        images: turn.images,
        apiKey,
        ...(fallback ? { fallback } : {}),
        ...(turn.docker ? { docker: turn.docker } : {}),
        repositoryInstructions: turn.repositoryInstructions,
        memorySearch: memorySearchInUse(db),
        mcpTools: mcp?.tools,
        turnId: turn.request.attemptId,
        bashApprovalMode: turn.bashApprovalMode,
        contacts: agentContacts(db, agentId),
        withOperator: withOperator(turn),
        // A helper's frames stay in its own record; other turns are mirrored to the topic.
        telegram: !helper && turn.agent.agent.telegramTopicId !== null && telegramLive() !== null,
        // Mail that wakes the Agent gets a turn of its own, in its conversation; mail sent not to
        // wake it comes in full with its next turn, whatever starts it (not a helper's).
        quietMail,
        secrets: secrets.map(({ name, hosts }) => ({ name, hosts })),
        ...(browser ? { browser } : {}),
        // Developer tools: the worker keeps each request it hands the provider (BAZ-120).
        ...(recordingRequests(env) ? { recordRequests: true } : {}),
      },
      {
        env: { ...env, ...secretEnv },
        signal: turn.controller.signal,
        diagnosticSink: (diagnostic) => console.warn(`[worker ${agentId}] ${diagnostic}`),
        // An upload or a delivery it was copying when it was ended: nothing of it stays.
        onGone: (pid) => {
          removeUploadsLeftBy(pid, paths.browserUploadsDir)
          removeDeliveriesLeftBy(pid, paths.resultsIncomingDir)
        },
        onWorker: (ask) => running?.worker(ask),
        onSnapshot: (frame) => running?.joined(frame),
        ...turnHosts(turn, env, secretEnv, browser),
        mcpHost: mcp?.host,
        apiKeyRefreshHost: refreshApiKey ? { refresh: refreshApiKey } : undefined,
      },
    )

    if (!helper) mirrorTypingStart(agentId)
    for await (const frame of frames) {
      // Its last word was said: a stop that ends the worker on its way out is no failure of it.
      if (finished && frame.kind === 'fatal' && turn.controller.signal.aborted) continue
      running?.see(frame)
      follow(frame)
      // Not waited for: the mirror queues all of a frame's sends before it returns, so the
      // frames reach the topic in this order, a long reply's parts together.
      if (!helper)
        void mirrorAgentTurnFrame(agentId, frame, {
          fromTopic: turn.request.origin === 'telegram',
        }).catch((error) => {
          console.warn(
            JSON.stringify({
              event: 'telegram_mirror_failed',
              agentId,
              origin: turn.request.origin,
              attemptId: turn.request.attemptId,
              errorName: error instanceof Error ? error.name : 'unknown',
            }),
          )
        })
      if (frame.kind === 'done') {
        finished = !frame.stopped
        // The worker reports the window Pi was given; seed the daemon's sync reads with it.
        const window = frame.context?.window
        if (typeof window === 'number' && window > 0)
          rememberLocalModelWindow(turn.agent.model, window)
        reply = turnReply(frame.messages)
      }
      outcome.see(frame)
      failure = outcome.failure === null ? null : turnFailureReason(outcome.failure)
      if (frame.kind === 'event' && frame.event.type === 'fallback' && turn.fallback)
        work.push(modelWorkStarts([turn.fallback.model]))
      if (!helper) noteTurnFrame(agentId, frame)
      yield frame
    }
    ended = true
  } catch (error) {
    failure ??= turnFailureReason(error)
    ended = true
    throw error
  } finally {
    // How it was ended from outside, said once and here: a stop of the daemon that comes while
    // the turn unwinds, after the owner's Stop or after its last word, changes nothing of it.
    const aborted = turn.controller.signal.aborted && !finished
    const cut = aborted && wasCutByStop(turn.controller.signal)
    turn.halted = cut ? 'cut' : aborted ? 'stopped' : null
    for (const ends of work) ends()
    // A turn the daemon's stop cuts short stays written down, for the next start to go on with.
    if (written && !cut) record(() => runningTurnRepo.end(getCtx().db, turn.request.attemptId))
    // What the owner allowed while it was away, and it did not run after all.
    commandApprovalRegistry.forgetPasses(agentId, turn.request.attemptId)
    // What the turn took (its wake's mail, quiet mail, what it read or was answered) is settled
    // as it ended: a turn the daemon's stop cut short, or that never ran, gives it back.
    endTurnMessages(
      getCtx().db,
      turn.request.attemptId,
      cut
        ? { kind: 'cut' }
        : aborted
          ? { kind: 'stopped' }
          : failure !== null
            ? { kind: 'failed', reason: failure }
            : ended
              ? { kind: 'done' }
              : { kind: 'cut' },
    )
    // What was told to the turn and never reached the Agent waits as a follow-up, in the
    // conversation it was told in.
    const unread = running?.ends() ?? []
    for (const input of unread) {
      try {
        followUps.add(getCtx().db, {
          agentId,
          conversationId: turn.conversation.id,
          ...input,
          taken: true,
        })
      } catch (error) {
        console.warn(`A message told to ${agentId} was not queued: ${(error as Error).message}`)
      }
    }
    // Stopped by the owner: what it never read does not start a turn the moment this one ends,
    // as with the follow-ups that waited already (stopAgentTurn). Resume starts it.
    if (unread.length > 0 && turn.halted === 'stopped')
      followUps.setPaused(getCtx().db, agentId, true)
    if (!helper) {
      noteTurnEnd(agentId)
      mirrorTypingStop(agentId)
      turnClosed(turn.request.attemptId)
    } else {
      // Nobody works in a helper's tabs once it has ended.
      void closeBrowserLane(agentId, turn.conversation.id)
    }
    // A turn of a conversation with the owner that ran to its end, not one they stopped.
    if (ended && tellsTheOwner(turn) && !aborted)
      notifyTurnEnd({
        agentId,
        agentName: turn.agent.agent.name,
        conversationId: turn.conversation.id,
        failure,
        reply,
      })
    // A summary the turn made stands for messages its Agent's memory search finds from now on.
    conversationChanged(getCtx().db, getCtx().paths, agentId, turn.conversation.id)
    // A killed worker cannot remove the container its last command was running in.
    if (turn.docker) await removeDockerContainers(turn.docker.containerPrefix)
    releasePreparedAgentTurn(turn)
    // The next turn may be the one that fills the window: its summary is made now, ahead of it.
    // Not after a turn that failed or was stopped: its owner has something to say first.
    if (!helper && ended && failure === null && !aborted) turnEndedIn(agentId, turn.conversation.id)
  }
}

/** The unread messages to the Agent sent not to wake it, taken by the turn that is given them. */
function quietMailFor(
  db: BazilionDb,
  agentId: string,
  turnId: string,
  docker: boolean,
): QuietMail[] {
  const names = new Map<string, string | null>()
  const dir = agentRepo.get(db, agentId)?.dir
  const waiting = messageRepo.unreadQuiet(db, agentId)
  const taken = new Set(
    messageRepo.take(
      db,
      waiting.map((m) => m.id),
      turnId,
    ),
  )
  return waiting
    .filter((m) => taken.has(m.id))
    .map((m) => {
      if (!names.has(m.fromAgentId))
        names.set(m.fromAgentId, agentRepo.get(db, m.fromAgentId)?.name ?? null)
      const delivery = messageRepo.deliveryOf(m.payload)
      return {
        id: m.id,
        from: m.fromAgentId,
        fromName: names.get(m.fromAgentId) ?? null,
        sentAt: m.createdAt,
        text: messageRepo.messageText(m.payload),
        replyTo: m.replyTo ?? null,
        reply: delivery.reply,
        files: dir ? messageFileLines(dir, m.id, m.files, docker) : [],
      }
    })
}

/** The review model's verdict on a dangerous command, when Commands asks for one and one is chosen. */
function reviewer(turn: PreparedAgentTurn, env: NodeJS.ProcessEnv) {
  const model = env.BAZILION_COMMAND_REVIEW_MODEL?.trim()
  if (resolveShellSecurityConfig(env).approvalMode !== 'review' || !model) return undefined
  const fallback = env.BAZILION_COMMAND_REVIEW_FALLBACK_MODEL?.trim()
  const { db, authToken } = getCtx()
  const { agent } = turn
  return (
    input: { command: string; risks: Array<{ code: string; message: string }> },
    signal?: AbortSignal,
  ) =>
    reviewCommand(
      {
        command: input.command,
        risks: input.risks,
        agentName: agent.agent.name,
        workspace: turn.docker ? containerWorkdir(turn.docker.cwd) : agent.team.path,
        sandbox: turn.docker ? 'docker' : 'host',
      },
      {
        model,
        ...(fallback ? { fallback } : {}),
        db,
        authToken,
        env,
        ...(signal ? { signal } : {}),
      },
    )
}

/**
 * The turn's end is news for the owner's devices: a web or terminal chat or a follow-up queued
 * from one, a schedule that says so, and what the Agent goes on with by itself afterwards when
 * that work was started in such a turn: a wake (a job, a helper, a picture that ended) and a
 * teammate's reply to what it asked. A Telegram turn is answered in Telegram; a quiet schedule, a
 * request from another Agent and a helper are not news for them, and neither is what they start
 * in the background.
 */
function tellsTheOwner(turn: PreparedAgentTurn): boolean {
  const { request } = turn
  if (request.origin === 'wake' || request.origin === 'inbox' || request.origin === 'trigger')
    return request.forOwner === true
  return request.origin === 'http'
}

/**
 * Whether what this turn starts in the background (a job, a helper, a picture, a video) is the
 * owner's work, so that the turn its end wakes tells their devices. A helper's is its
 * starter's.
 */
function worksForTheOwner(turn: PreparedAgentTurn): boolean {
  return turn.request.origin === 'helper'
    ? turn.request.helper.forOwner === true
    : tellsTheOwner(turn)
}

/** The operator started the turn: a web or terminal chat, a follow-up queued from one, Telegram. */
function withOperator(turn: PreparedAgentTurn): boolean {
  return turn.request.origin === 'http' || turn.request.origin === 'telegram'
}

const NOBODY_ANSWERS =
  'Nobody can answer in this turn: the user did not start it from a chat they are in (it is a schedule, a message from another Agent, a follow-up they queued or the end of something you started). Go on with what you know, and say in your reply what you need from them.'

/** ask_user and secret_request in a turn nobody is there to answer. */
const nobodyToAsk: QuestionHost = {
  ask: () => {
    throw new Error(NOBODY_ANSWERS)
  },
  askSecret: () => {
    throw new Error(NOBODY_ANSWERS)
  },
}

/** agent_create in a turn the operator did not start. */
const notAskedForTeammates: TeamHost = {
  createAgent: () => {
    throw new Error(
      'agent_create: Agents are added only in a turn the user started, in a chat or on Telegram, when they ask for them.',
    )
  },
}

/** The daemon side of the turn's tools, each bound to this turn's Agent, conversation and signal. */
function turnHosts(
  turn: PreparedAgentTurn,
  env: NodeJS.ProcessEnv,
  secretEnv: Readonly<Record<string, string>>,
  browser: BrowserChoice | undefined,
): WorkerHosts {
  const { db, paths, authToken } = getCtx()
  const { agent, conversation } = turn
  const { signal } = turn.controller
  // What a helper delivers or schedules belongs to the conversation it was started from.
  const helperOf = turn.request.origin === 'helper' ? turn.request.helper : undefined
  const homeConversation = helperOf?.parentConversationId ?? conversation.id
  const forOwner = worksForTheOwner(turn)
  const secretsEnv = () => mergeSecretsIntoEnv(db, authToken)
  // The model a call of the Agent's own turn asks is said on its line (BAZ-164); a helper's
  // run has no line.
  const callModel = helperOf
    ? {}
    : {
        asks: (callId: string, asks: CallModel | null) =>
          noteCallModel(agent.agent.id, callId, asks),
      }
  // The container the turn's commands run in, built from what the daemon knows of the turn.
  const sandbox = () => {
    const docker = turn.docker
    if (!docker) throw new Error('the turn has no Docker settings')
    return buildDockerSandbox(agent.team.path, docker, {
      inputsDir: join(agent.agent.dir, 'uploads'),
      memoryDir: agent.team.memoryPath,
      secretEnv,
      skillMounts: loadPromptSkills(paths.skillsDir, agent.skills).map((skill) => ({
        source: skill.hostDir,
        target: skill.sandboxDir,
      })),
    })
  }
  // Where a path the Agent names is read, as its file tools would: on the host its workspace and
  // its uploads only, links resolved, as deliver_file reads; in Docker the container's paths.
  const hostRoots = [agent.team.path, join(agent.agent.dir, 'uploads')]
  const containerFiles = () => {
    const current = sandbox()
    return new ContainerPaths([
      { target: CONTAINER_WORKSPACE, source: current.workspace, writable: true },
      ...current.readOnlyMounts.map((mount) => ({ ...mount, writable: false })),
    ])
  }
  // A picture up to what the image models take; a recording to transcribe up to what its model
  // takes, or whole when its model states no limit (`undefined`, which a default would have
  // turned into a picture's). A larger file is refused, on the host and in Docker alike.
  const readAgentFile = (path: string, maxBytes: number | undefined): Buffer => {
    if (!turn.docker) return readFromRoots(path, hostRoots, agent.team.path, maxBytes)
    return containerFiles().readFile(
      posix.resolve(containerWorkdir(turn.docker.cwd), path),
      maxBytes,
    )
  }
  // Its first bytes alone, which say what kind of file it is: a tool that takes one kind looks
  // at them before the rest of a file of any size is read.
  const readAgentFileStart = (path: string, bytes: number): Buffer => {
    if (!turn.docker) return startFromRoots(path, hostRoots, agent.team.path, bytes)
    return containerFiles().readStart(posix.resolve(containerWorkdir(turn.docker.cwd), path), bytes)
  }
  const codexConnected = hasCredentials(db, authToken)
  const search = searchBackends(env, agent.model, codexConnected)
  return {
    messagingHost: createDbMessagingHost(db, {
      agentId: agent.agent.id,
      turnId: turn.request.attemptId,
      causalParentMessageId: turn.request.causalParentMessageId,
      forOwner,
      conversationId: homeConversation,
      incomingDir: paths.resultsIncomingDir,
      docker: turn.docker !== undefined,
    }),
    userMdHost: createTeamUserMdHost(db, paths, agent.team.id),
    resultHost: createResultHost(db, agent, homeConversation, signal, paths.resultsIncomingDir),
    bashApprovalHost: createTurnApprovalHost({
      registry: commandApprovalRegistry,
      rule: (agentId, command) => commandRuleRepo.matching(db, agentId, command)?.prefix ?? null,
      review: reviewer(turn, secretsEnv()),
    }),
    // Every turn of the Agent's own has ask_user and secret_request, and only one the owner can
    // answer asks: what a turn is given does not change with who started it, so a provider's
    // cache of the request's start holds from one turn to the next (#178). A helper has neither.
    questionHost: helperOf
      ? undefined
      : turn.questions
        ? {
            ask: (question, askSignal) =>
              questionRegistry.ask(
                {
                  agentId: agent.agent.id,
                  conversationId: conversation.id,
                  turnId: turn.request.attemptId,
                },
                question,
                askSignal,
              ),
            askSecret: (secret, replace) =>
              requestAgentSecret(db, authToken, {
                agentId: agent.agent.id,
                conversationId: conversation.id,
                secret,
                replace,
              }),
          }
        : nobodyToAsk,
    secretHost: { list: async () => listAgentSecrets(db, authToken, agent.agent.id) },
    imageGenerationHost: abilityReady(
      'images',
      agentAbility(db, agent.agent.id, 'images', env),
      env,
      codexConnected,
    )
      ? createImageGenerationHost({
          db,
          paths,
          agentId: agent.agent.id,
          teamId: agent.team.id,
          conversationId: homeConversation,
          forOwner,
          signal,
          env: secretsEnv,
          readReference: (path) => readAgentFile(path, MAX_PICTURE_BYTES),
          ...callModel,
          codex: {
            connected: () => hasCredentials(db, authToken),
            accessToken: (wait) => loadAccessToken(db, authToken, wait),
          },
        })
      : undefined,
    webSearchHost: search.length
      ? createWebSearchHost({
          backends: search,
          env: secretsEnv,
          model: agent.model,
          codexToken: (wait) => loadAccessToken(db, authToken, wait),
          signal,
        })
      : undefined,
    xSearchHost: xSearchReady(env) ? createXSearchHost({ env: secretsEnv, signal }) : undefined,
    // Agents add teammates when the operator asks, never from a schedule or a teammate's message:
    // agent_create is in every turn of the Agent's own (#178) and refuses in those.
    teamHost: helperOf
      ? undefined
      : withOperator(turn)
        ? createDbTeamHost(db, paths, agent.agent.id)
        : notAskedForTeammates,
    // Bound to this turn's Agent: the worker cannot drive another Agent's browser. Its browser is
    // the one this conversation switched to, or the default; moving to the operator's Chrome waits
    // for them, as a risky command does, and is refused when nobody can answer. A helper works in
    // tabs of its own there, named by its conversation, and closed when its turn ends.
    browserHost: isBrowserEnabled(env)
      ? createBrowserHost(resolveBrowserConfig(env), {
          paths,
          agentId: agent.agent.id,
          signal,
          uploadsShown: turn.docker ? SANDBOX_INPUTS_DIR : join(agent.agent.dir, 'uploads'),
          ...(browser ? { chosen: browser } : {}),
          ...(helperOf ? { lane: conversation.id } : {}),
          askYours: (request) =>
            commandApprovalRegistry.begin(
              {
                id: randomUUID(),
                turnId: turn.request.attemptId,
                toolCallId: request.toolCallId,
                agentId: agent.agent.id,
                teamId: agent.team.id,
                command:
                  'Work in your running Chrome, signed in as you, for the rest of this conversation.',
                risks: [
                  {
                    code: 'your-browser',
                    message: 'On every site you are signed in to, it acts as you.',
                    span: { start: 0, end: 0 },
                  },
                ],
                mode: turn.bashApprovalMode,
                tool: 'your Chrome',
              },
              request.signal ?? signal,
            ),
        })
      : undefined,
    // The Team's notes, and what this Agent's own conversations said. The conversation is the
    // one this turn reads and `recall` numbers: a helper's own, not the one it was started from.
    memoryHost: turnMemory(db, paths, agent.team, {
      agentId: agent.agent.id,
      conversationId: conversation.id,
    }),
    // recall with everywhere: the Agent's other conversations, read here.
    recallHost: createRecallHost({
      db,
      paths,
      agentId: agent.agent.id,
      conversationId: conversation.id,
      secrets: envSecretValues(secretsEnv()),
    }),
    // screen and theme reach the tabs showing the conversation the user reads.
    workspaceHost: createWorkspaceHost(agent.agent.id, homeConversation),
    // Videos, music and sound, speech, transcripts: each while its model is chosen and ready.
    ...mediaHosts({
      db,
      paths,
      agentId: agent.agent.id,
      teamId: agent.team.id,
      conversationId: homeConversation,
      forOwner,
      signal,
      env: secretsEnv,
      readFile: readAgentFile,
      readStart: readAgentFileStart,
      ...callModel,
    }),
    // Its schedules: what it adds runs in this conversation, in any kind of turn.
    scheduleHost: createScheduleHost({
      db,
      agentId: agent.agent.id,
      conversationId: homeConversation,
    }),
    // The skills it writes for itself are written in its own turns, not by a helper.
    skillHost: helperOf
      ? undefined
      : {
          write: (args) =>
            writeAgentSkill(db, paths, { id: agent.agent.id, name: agent.agent.name }, args),
        },
    // Helpers start helpers of their own never: that is a rule, not a depth limit.
    helperHost: helperOf
      ? undefined
      : createHelperHost({
          db,
          paths,
          agentId: agent.agent.id,
          conversationId: conversation.id,
          forOwner,
          turnId: turn.request.attemptId,
          signal,
        }),
    // Its jobs run where its commands do: in the turn's container, or on the host.
    jobHost: createJobHost({
      paths,
      agentId: agent.agent.id,
      conversationId: homeConversation,
      forOwner,
      // What the turn takes out of a command's output: Bazilion's credentials, the Agent's secrets.
      redact: [
        ...new Set([
          ...envSecretValues({ ...env, ...secretEnv }),
          ...Object.values(secretEnv).flatMap((value) => secretForms(value)),
        ]),
      ],
      ...(turn.docker
        ? { docker: { sandbox, namePrefix: jobContainerPrefix(paths.home) } }
        : { host: { cwd: agent.team.path, env: { ...env, ...secretEnv } } }),
    }),
  }
}
