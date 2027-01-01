// The per-turn worker process. It reads one `WorkerInput` from stdin, runs one Pi session (an
// Agent turn, whatever its origin), writes NDJSON frames to stdout and reaches every daemon-owned
// tool over Node IPC (`ipc-protocol.ts`). It never opens the database.

import { randomUUID } from 'node:crypto'
import type { AgentFile, ChatFrame, SessionEvent } from '@bazilion/api-types'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import type { AgentSession } from '@earendil-works/pi-coding-agent'
import { resolvePaths } from '../../core/index.ts'
import { isStopRequest } from '../../lib/process-tree.ts'
import { agentFilePlaces, namedFileFinder } from '../agent-files.ts'
import type { MemoryBackend } from '../memory/types.ts'
import {
  conversationImageUrl,
  paceToolProgress,
  piMessagesToProviderView,
  translatePiEvent,
} from '../pi/events.ts'
import { TAKE_OVER_MESSAGE, takeOverNote, tooFull } from '../pi/fallback.ts'
import { conversationHistory, latestPart } from '../pi/history.ts'
import { liveTail } from '../pi/live-tail.ts'
import { type BazilionSessionHandle, createBazilionSession } from '../pi/session.ts'
import { afterKnown, userMessageShown } from '../pi/shown.ts'
import { readsNoPictures } from '../pi/unread-pictures.ts'
import type { BashApprovalHost } from '../shell/approval.ts'
import { workerFailureMessage } from './cancellation.ts'
import { createProcessIpcClient, type WorkerIpcCall } from './ipc-client.ts'
import {
  isWorkerAsk,
  type MediaOutput,
  mediaHostsOf,
  type Shown,
  type WorkerAnswer,
  type WorkerAsk,
  type WorkerAsks,
} from './ipc-protocol.ts'
import { WorkerOutput } from './output.ts'
import {
  parseWorkerInput,
  redactExactValues,
  type WorkerFrame,
  type WorkerInput,
} from './runtime.ts'

const output = new WorkerOutput(process.stdout)
let exiting: Promise<never> | undefined

/** The daemon redacts the turn's credentials from every frame it reads. */
function emit(frame: WorkerFrame): void {
  output.write(`${JSON.stringify(frame)}\n`)
}

function exitWorker(code: number): Promise<never> {
  exiting ??= output.finish().then((flushed) => process.exit(flushed ? code : 1))
  return exiting
}

async function readInput(): Promise<WorkerInput> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return parseWorkerInput(JSON.parse(Buffer.concat(chunks).toString('utf8')))
}

function ipcRefresher(input: WorkerInput, call: WorkerIpcCall) {
  if (!input.hosts.includes('apiKeyRefreshHost')) return undefined
  return (providerName: string) => call('refreshApiKey', { providerName })
}

function ipcBashApproval(call: WorkerIpcCall, input: WorkerInput): BashApprovalHost {
  return {
    async requestApproval(request) {
      const approval = await call('bashApproval', {
        id: randomUUID(),
        turnId: input.turnId,
        toolCallId: request.toolCallId,
        agentId: input.agent.agent.id,
        teamId: input.agent.team.id,
        command: request.command,
        risks: [...request.risks],
        mode: input.bashApprovalMode,
        ...(request.tool ? { tool: request.tool } : {}),
      })
      return approval.status === 'allowed' ? 'approved' : 'denied'
    },
  }
}

/** An Agent turn's session, with an IPC proxy for each tool host the daemon serves this turn. */
async function openAgentTurn(
  input: WorkerInput,
  call: WorkerIpcCall,
): Promise<BazilionSessionHandle> {
  const served = new Set(input.hosts)
  // What a media tool saved shows in the chat at once, as a picture's does.
  const shown = (output: MediaOutput): MediaOutput => {
    for (const file of output.files) emit({ kind: 'event', event: { type: 'file', ...file } })
    return output
  }
  // The Team's memory is the daemon's: its index is open there, with the models it runs on.
  const memory: MemoryBackend = {
    method: input.memorySearch,
    init: async () => {},
    read: (key) => call('memoryRead', { key }),
    write: (key, content) => call('memoryWrite', { key, content }),
    search: (query, opts) => call('memorySearch', { query, ...(opts ? { opts } : {}) }),
    earlier: (query, opts) =>
      call('memoryEarlier', { query, ...(opts?.limit === undefined ? {} : { limit: opts.limit }) }),
    list: () => call('memoryList', {}),
    remove: async (key) => {
      await call('memoryRemove', { key })
    },
    folders: () => call('memoryFolders', {}),
    describeFolder: (folder, description) => call('memoryDescribeFolder', { folder, description }),
  }
  return createBazilionSession({
    agent: input.agent,
    conversation: input.conversation,
    docker: input.docker,
    repositoryInstructions: input.repositoryInstructions,
    paths: resolvePaths(),
    env: process.env,
    memory,
    apiKey: input.apiKey,
    ...(input.fallback ? { fallback: input.fallback } : {}),
    refreshApiKey: ipcRefresher(input, call),
    mcpTools: input.mcpTools,
    messagingHost: served.has('messagingHost')
      ? {
          sendMessage: (args) => call('sendMessage', args),
          agentCard: (args) => call('agentCard', args),
          readInbox: (args) => call('readInbox', args),
          waitForReply: (args) => call('waitForReply', args),
          withdrawMessage: (args) => call('withdrawMessage', args),
        }
      : undefined,
    userMdHost: served.has('userMdHost')
      ? {
          get: (teamId, part) => call('userMdGet', { teamId, ...(part ? { part } : {}) }),
          write: (teamId, content, ifMatch, part) =>
            call('userMdWrite', { teamId, content, ifMatch, ...(part ? { part } : {}) }),
        }
      : undefined,
    browserHost: served.has('browserHost')
      ? {
          invoke: (agentId, action, args) => call('browserInvoke', { agentId, action, args }),
          use: (browser, options) =>
            call('browserUse', {
              browser,
              ...(options?.toolCallId ? { toolCallId: options.toolCallId } : {}),
            }),
        }
      : undefined,
    mcpHost: served.has('mcpHost')
      ? {
          invoke: (serverId, toolName, args, options) =>
            call('mcpInvoke', {
              serverId,
              toolName,
              args,
              ...(options?.toolCallId ? { toolCallId: options.toolCallId } : {}),
            }),
        }
      : undefined,
    webSearchHost: served.has('webSearchHost')
      ? { search: (args) => call('webSearch', args) }
      : undefined,
    xSearchHost: served.has('xSearchHost')
      ? { search: (args) => call('xSearch', args) }
      : undefined,
    imageGenerationHost: served.has('imageGenerationHost')
      ? {
          loading: () => call('mediaLoading', { what: 'images' }),
          generate: async (request) => {
            const generated = await call('generateImages', request)
            for (const file of generated.files) {
              emit({ kind: 'event', event: { type: 'file', ...file } })
            }
            return generated
          },
        }
      : undefined,
    askUser: served.has('questionHost') ? (question) => call('askUser', { question }) : undefined,
    fileSink: served.has('resultHost')
      ? async (file, toolCallId) => {
          const result = await call('publishResult', { ...file, toolCallId })
          emit({
            kind: 'event',
            event: { type: 'file', result, name: file.name, mimeType: file.mimeType },
          })
          return result
        }
      : undefined,
    readResult: served.has('resultHost')
      ? (resultId) => call('readResult', { resultId })
      : undefined,
    showResult: served.has('resultHost')
      ? async (resultId) => {
          const shown = await call('showResult', { resultId })
          emit({ kind: 'event', event: { type: 'file', ...shown } })
          return shown
        }
      : undefined,
    bashApprovalHost: served.has('bashApprovalHost') ? ipcBashApproval(call, input) : undefined,
    teamHost: served.has('teamHost')
      ? { createAgent: (args) => call('createAgent', args) }
      : undefined,
    recallHost: served.has('recallHost')
      ? {
          search: (query) => call('recallSearch', { query }),
          read: (conversationId, from, count) =>
            call('recallRead', { conversationId, from, ...(count !== undefined ? { count } : {}) }),
        }
      : undefined,
    secretHost: served.has('secretHost')
      ? {
          list: () => call('secretList', {}),
          ...(served.has('questionHost')
            ? { request: (secret, replace) => call('secretRequest', { secret, replace }) }
            : {}),
        }
      : undefined,
    ...(input.secrets ? { secrets: input.secrets } : {}),
    helperHost: served.has('helperHost')
      ? {
          start: (args) => call('helperStart', args),
          wait: (args) => call('helperWait', args),
          stop: (args) => call('helperStop', args),
        }
      : undefined,
    workspaceHost: served.has('workspaceHost')
      ? { show: (action) => call('workspaceShow', { action }) }
      : undefined,
    mediaHosts: mediaHostsOf({
      videoHost: served.has('videoHost')
        ? { generate: (args) => call('generateVideo', args) }
        : undefined,
      audioHost: served.has('audioHost')
        ? {
            loading: () => call('mediaLoading', { what: 'audio' }),
            generate: async (args) => shown(await call('generateAudio', args)),
          }
        : undefined,
      speechHost: served.has('speechHost')
        ? {
            loading: () => call('mediaLoading', { what: 'speech' }),
            speak: async (args) => shown(await call('speak', args)),
          }
        : undefined,
      voiceDesignHost: served.has('voiceDesignHost')
        ? {
            loading: () => call('mediaLoading', { what: 'voice-design' }),
            speak: async (args) => shown(await call('speakDescribed', args)),
          }
        : undefined,
      voiceCloningHost: served.has('voiceCloningHost')
        ? {
            loading: () => call('mediaLoading', { what: 'voice-cloning' }),
            speak: async (args) => shown(await call('speakLike', args)),
          }
        : undefined,
      transcriptionHost: served.has('transcriptionHost')
        ? {
            loading: () => call('mediaLoading', { what: 'transcription' }),
            transcribe: (args) => call('transcribeFile', args),
          }
        : undefined,
      svgHost: served.has('svgHost')
        ? {
            loading: () => call('mediaLoading', { what: 'svg' }),
            trace: async (args) => shown(await call('pictureToSvg', args)),
          }
        : undefined,
      decisionHost: served.has('decisionHost')
        ? {
            loading: () => call('mediaLoading', { what: 'decisions' }),
            decide: (args) => call('decide', args),
          }
        : undefined,
      moderationHost: served.has('moderationHost')
        ? {
            loading: () => call('mediaLoading', { what: 'moderation' }),
            moderate: (args) => call('moderate', args),
          }
        : undefined,
    }),
    skillHost: served.has('skillHost') ? { write: (args) => call('skillWrite', args) } : undefined,
    scheduleHost: served.has('scheduleHost')
      ? {
          add: (args) => call('scheduleAdd', args),
          list: () => call('scheduleList', {}),
          remove: (id) => call('scheduleRemove', { id }),
        }
      : undefined,
    jobHost: served.has('jobHost')
      ? {
          start: (args) => call('jobStart', args),
          list: () => call('jobList', {}),
          output: (args) => call('jobOutput', args),
          input: (args) => call('jobInput', args),
          stop: (args) => call('jobStop', args),
        }
      : undefined,
    contacts: input.contacts,
    withOperator: input.withOperator,
    ...(input.telegram ? { telegram: true } : {}),
    ...(input.browser ? { browser: input.browser } : {}),
    ...(input.quietMail?.length ? { quietMail: input.quietMail } : {}),
    ...(input.recordRequests ? { recordRequests: true } : {}),
  })
}

/**
 * The prompt text, without the turn's credentials and the Agent's secrets (a wake can carry a
 * job's output), and the turn's images.
 */
function promptOf(
  input: WorkerInput,
  secrets: readonly string[],
): {
  text: string
  images?: Array<{ type: 'image'; data: string; mimeType: string }>
} {
  const images = (input.images ?? []).map((image) => ({
    type: 'image' as const,
    data: image.data,
    mimeType: image.mimeType,
  }))
  return {
    text: redactExactValues(input.message, [...secrets, ...(input.apiKey ? [input.apiKey] : [])]),
    ...(images.length > 0 ? { images } : {}),
  }
}

/**
 * A turn's error as it is told: a stop is `cancelled`, whatever the provider or the transport
 * said when it was cut off; anything else as it came.
 */
function stoppedOrFailed(
  event: Extract<SessionEvent, { type: 'error' }>,
  aborted: boolean,
): SessionEvent {
  const said = event.failure ? event.failure.reason : event.error
  return workerFailureMessage(said, aborted) === 'cancelled'
    ? { type: 'error', error: 'cancelled' }
    : event
}

async function main(): Promise<void> {
  let aborted = false
  let session: AgentSession | null = null
  const onSignal = (): void => {
    // Asked more than one way (a signal, the channel's end, the daemon's request): once.
    if (aborted) return
    aborted = true
    if (session) {
      // What was told to the turn and it has not read stays unread. Pi would hand it over as
      // the run ends, and it would be in the conversation with nobody answering it: the daemon
      // makes a follow-up of it instead (lib/running-turns.ts).
      session.clearQueue()
      void session.abort()
    } else {
      emit({ kind: 'event', event: { type: 'error', error: 'cancelled' } })
      void exitWorker(0)
    }
  }
  process.on('SIGTERM', onSignal)
  process.on('SIGINT', onSignal)
  // The daemon closed the IPC channel (it exited, or ended this turn): stop working, also when
  // that happened while this module was still loading.
  process.on('disconnect', onSignal)
  // What the daemon asks of the turn (`WorkerAsks`) waits until the session is there to answer.
  const asked: WorkerAsk[] = []
  let answer: ((ask: WorkerAsk) => void) | null = null
  process.on('message', (message) => {
    // On Windows the daemon asks the worker to stop over the channel (lib/process-tree.ts).
    if (isStopRequest(message)) onSignal()
    else if (isWorkerAsk(message)) {
      if (answer) answer(message)
      else asked.push(message)
    }
  })
  if (process.connected === false) onSignal()

  const input = await readInput()
  if (aborted) return exitWorker(0)
  const call = createProcessIpcClient()
  const handle = await openAgentTurn(input, call)
  if (aborted) {
    handle.dispose()
    return exitWorker(0)
  }
  session = handle.session

  // What is on its way and in no saved message yet, for a reader that joins the turn (BAZ-160).
  const tail = liveTail()
  const events = paceToolProgress((sent) => {
    const event = sent.type === 'error' ? stoppedOrFailed(sent, aborted) : sent
    tail.see(event)
    emit({ kind: 'event', event })
  })
  // What the model is at (BAZ-164): asked, reading, thinking, writing, each time that changes.
  const stopSteps = handle.steps.listen((step) => events.send({ type: 'model', step }))
  // Messages told to the turn while it works (BAZ-159), until the Agent has each: Pi gives it
  // the oldest first.
  const told: Array<{ id: string; pictures: boolean }> = []
  let takesMore = true
  // The turn's own message comes first: every one of the user's after it was told to the turn.
  let prompted = false
  const shownAs = (message: AgentMessage, entryId?: string) =>
    userMessageShown(message, {
      ...(entryId ? { entryId } : {}),
      secrets: handle.redactionSecrets,
      imageUrl: conversationImageUrl(input.agent.agent.id, input.conversation.id),
      files: namedFileFinder(agentFilePlaces(input.agent, input.docker?.cwd)),
    })
  /** A user's message is saved: its readers are told of it, with where its pictures are. */
  const userMessageSaved = (
    message: AgentMessage,
    event: Extract<SessionEvent, { type: 'user_message' }>,
  ): void => {
    const given = prompted ? told.shift() : undefined
    prompted = true
    const leaf = handle.session.sessionManager.getLeafEntry()
    const entryId = leaf?.type === 'message' && leaf.message === message ? leaf.id : undefined
    events.send({
      ...event,
      ...(given ? { told: given.id } : {}),
      message: shownAs(message, entryId),
    })
    const textOnly = given?.pictures ? readsNoPictures(handle.session.model) : undefined
    if (textOnly) events.send({ type: 'pictures_unread', model: textOnly })
  }
  // The user's message that started, told at its end.
  let started: Extract<SessionEvent, { type: 'user_message' }> | null = null
  // A reply the provider refused is told once Pi will not make it again: it tries a passing
  // failure again, and redoes a reply the window cut short once it has summarized. A failure it
  // recovers from is none, and is not said anywhere. A summary that fails leaves the refusal the
  // turn's end: only the start of another reply, or of a wait to ask again, clears it.
  let refused: SessionEvent | null = null
  // The refused reply itself, for whether the window was too full for it.
  let refusedReply: AssistantMessage | null = null
  const tellRefused = () => {
    if (refused) events.send(refused)
    refused = null
  }
  // That the fallback took the turn over, told with its first reply: the reply the session marks
  // as the fallback's. A stop or a failure before it leaves the refusal as it was, live and in
  // the history alike.
  let tookOver: SessionEvent | null = null
  const unsubscribe = session.subscribe((piEvent) => {
    const reply =
      (piEvent.type === 'message_start' || piEvent.type === 'message_end') &&
      piEvent.message.role === 'assistant'
    if (reply && tookOver) {
      events.send(tookOver)
      tookOver = null
    }
    if (
      piEvent.type === 'auto_retry_start' ||
      (piEvent.type === 'message_start' && piEvent.message.role === 'assistant')
    ) {
      refused = null
    }
    // A reply that starts is written from its first word: what an attempt before it wrote, and
    // was not saved, is not on its way any more.
    if (piEvent.type === 'message_start' && piEvent.message.role === 'assistant') tail.replyStarts()
    // A step's result is saved with its message, which for calls made side by side comes when
    // the last of them has ended: until then it is on its way.
    if (piEvent.type === 'message_end' && piEvent.message.role === 'toolResult')
      tail.resultSaved(piEvent.message.toolCallId)
    for (const event of translatePiEvent(piEvent, handle.redactionSecrets)) {
      if (event.type === 'error' && event.failure) {
        refused = event
        refusedReply = piEvent.type === 'message_end' ? (piEvent.message as AssistantMessage) : null
      } else if (event.type === 'user_message') started = event
      else events.send(event)
    }
    if (piEvent.type === 'message_end' && piEvent.message.role === 'user' && started) {
      const event = started
      const message = piEvent.message
      started = null
      // Pi saves a message once its listeners have heard of its end, before anything else is
      // done: what is queued here finds it saved.
      queueMicrotask(() => userMessageSaved(message, event))
    }
  })

  const sayToDaemon = (ask: WorkerAsk, outcome: { result: unknown } | { error: string }): void => {
    const said: WorkerAnswer =
      'error' in outcome
        ? { type: 'answer', id: ask.id, ok: false, error: outcome.error }
        : { type: 'answer', id: ask.id, ok: true, result: outcome.result }
    try {
      process.send?.(said)
    } catch {}
  }
  /** A message of the owner's for the work in progress: the Agent has it after the step it is at. */
  const tell = async (args: WorkerAsks['tell']['args']): Promise<WorkerAsks['tell']['result']> => {
    if (!takesMore || aborted) return { taken: false }
    const text = redactExactValues(args.text, [
      ...handle.redactionSecrets,
      ...(input.apiKey ? [input.apiKey] : []),
    ])
    const images = (args.images ?? []).map((image) => ({
      type: 'image' as const,
      data: image.data,
      mimeType: image.mimeType,
    }))
    const entry = { id: args.id, pictures: images.length > 0 }
    told.push(entry)
    try {
      await handle.session.steer(text, images.length > 0 ? images : undefined)
    } catch (error) {
      const at = told.indexOf(entry)
      if (at >= 0) told.splice(at, 1)
      throw error
    }
    // Every reader of the turn sees it wait, the one that sent it too.
    events.send({
      type: 'told',
      id: args.id,
      message: shownAs({
        role: 'user',
        content: [{ type: 'text', text }, ...images],
        timestamp: Date.now(),
      }),
    })
    return { taken: true }
  }
  /** The turn so far, for a reader that joins it: among the turn's frames, at this point of them. */
  const snapshot = ({ id, known }: WorkerAsks['snapshot']['args']): void => {
    const whole = conversationFrame(
      handle.session,
      handle.redactionSecrets,
      conversationImageUrl(input.agent.agent.id, input.conversation.id),
      handle.session.getContextUsage()?.contextWindow,
      namedFileFinder(agentFilePlaces(input.agent, input.docker?.cwd)),
    )
    // A reply its provider refused is asked for again, or said at the turn's end: until then
    // the turn's own client is not told of it, and neither is one that joins.
    const last = whole.messages.at(-1)
    const waits = takesMore && last?.role === 'assistant' && last.stopped === 'failed'
    const saved = waits ? { ...whole, messages: whole.messages.slice(0, -1) } : whole
    const count = saved.messages.length
    // What the reader shows once it has taken this: every message saved so far.
    const shown: Shown | null =
      count > 0 ? { count, at: saved.messages[count - 1]?.at ?? null } : null
    const { earlier: _parts, ...unparted } = saved
    const cut =
      known === 'saved' ? { ...unparted, messages: [], from: count } : afterKnown(saved, known)
    if (cut.kind !== 'done') return
    const { kind: _done, ...conversation } = cut
    // One that holds no saved message has the calls of the steps that run from here alone.
    const live = tail.events({ calls: known === 'saved' })
    emit({ kind: 'snapshot', id, ...conversation, shown, live })
  }
  answer = (ask) => {
    void (async () => {
      try {
        if (ask.method === 'tell') sayToDaemon(ask, { result: await tell(ask.args) })
        else if (ask.method === 'snapshot') {
          snapshot(ask.args)
          sayToDaemon(ask, { result: null })
        } else throw new Error('the worker does not know what it was asked')
      } catch (error) {
        sayToDaemon(ask, { error: error instanceof Error ? error.message : String(error) })
      }
    })()
  }
  for (const ask of asked.splice(0)) answer(ask)

  try {
    const { text, images } = promptOf(input, handle.redactionSecrets)
    const textOnly = images && readsNoPictures(session.model)
    if (textOnly) events.send({ type: 'pictures_unread', model: textOnly })
    await session.prompt(text, images ? { images } : undefined)
    await session.agent.waitForIdle()
    // A reply refused for good is answered by the fallback model, once in a turn (BAZ-128).
    // Set by the subscription above: read as what it may be, not what it was declared.
    const held = refused as SessionEvent | null
    const failure = held?.type === 'error' ? held.failure : undefined
    // The window the meter shows is the Agent's own model's, which the next turn opens on.
    const ownWindow = session.getContextUsage()?.contextWindow
    const fallback = handle.fallback
    if (fallback && failure && !aborted && !tooFull(refusedReply, session)) {
      // A fallback Pi cannot switch to (its key gone) leaves the refusal as it was.
      const switched = await fallback.takeOver().then(
        () => true,
        () => false,
      )
      // A stop while it switched is heard here: the run below would forget it.
      if (switched && !aborted) {
        tookOver = { type: 'fallback', failure, to: fallback.to }
        await session.sendCustomMessage(
          {
            customType: TAKE_OVER_MESSAGE,
            content: takeOverNote(failure, fallback.to),
            display: false,
          },
          { triggerTurn: true },
        )
        await session.agent.waitForIdle()
      }
    }
    // What is told from here on is a follow-up: the run that would have taken it is over.
    takesMore = false
    tellRefused()
    emit({
      ...conversationFrame(
        session,
        handle.redactionSecrets,
        conversationImageUrl(input.agent.agent.id, input.conversation.id),
        ownWindow,
        namedFileFinder(agentFilePlaces(input.agent, input.docker?.cwd)),
      ),
      // Only this process knows whether the stop came before its last word or after it.
      ...(aborted ? { stopped: true as const } : {}),
    })
  } catch (error) {
    takesMore = false
    tellRefused()
    const message = workerFailureMessage(
      error instanceof Error ? error.message : String(error),
      aborted,
    )
    if (!aborted) emit({ kind: 'event', event: { type: 'error', error: message } })
    emit({ kind: 'fatal', error: message })
    process.exitCode = 1
  } finally {
    unsubscribe()
    stopSteps()
    events.stop()
    process.off('SIGTERM', onSignal)
    process.off('SIGINT', onSignal)
    process.off('disconnect', onSignal)
    handle.dispose()
    try {
      process.disconnect?.()
    } catch {}
  }
  // The turn is complete: session disposed, IPC disconnected. A native store or provider socket
  // could keep this process alive for seconds afterwards, so exit as soon as stdout (including a
  // large done frame) is flushed.
  await exitWorker(Number(process.exitCode ?? 0))
}

main().catch(async (error) => {
  emit({ kind: 'fatal', error: error instanceof Error ? error.message : String(error) })
  await exitWorker(1)
})

/**
 * The conversation as it is saved, in the form of a turn's last frame: whole, as people read it
 * (a compaction during the turn leaves its earlier messages there, with a mark), where its
 * earlier parts are, and how full the window now is. The daemon cuts a turn's last frame to what
 * the client asked for (`afterKnown`); the worker does it for a reader that joins the turn.
 */
function conversationFrame(
  session: AgentSession,
  secrets: readonly string[],
  imageUrl: (ref: string) => string,
  ownWindow: number | undefined,
  files: (named: string) => AgentFile | null,
): Extract<ChatFrame, { kind: 'done' }> {
  // Pictures by where they are: a conversation's would not fit one frame.
  const history = conversationHistory(session.sessionManager.getBranch())
  const { messages, compactions } = history
  // None when a message is one the history does not show: positions are not a reader's then.
  const { earlier } = latestPart(history)
  const usage = session.getContextUsage()
  return {
    kind: 'done',
    messages: piMessagesToProviderView(messages, secrets, imageUrl, files),
    ...(earlier.length > 0 ? { earlier } : {}),
    compactions,
    context: {
      tokens: usage?.tokens ?? null,
      window: ownWindow && ownWindow > 0 ? ownWindow : null,
    },
  }
}
