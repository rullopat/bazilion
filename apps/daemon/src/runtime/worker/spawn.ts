// Parent side of the per-turn worker.
//
// `spawnWorkerTurn` starts `entry.ts` for an Agent turn in a fresh Node process, writes one JSON
// `WorkerInput` to its stdin and reads NDJSON frames from its stdout. Over the Node IPC channel the worker calls the daemon for everything the daemon
// owns; `RPC_HANDLERS` answers each call with the matching host from `WorkerHosts`. Frames,
// replies and stderr are redacted for the turn's access tokens, including refreshed ones.
//
// Cancellation: abort `signal`. The worker leads its own process group: SIGTERM makes it abort its
// Pi session and exit, SIGKILL follows after a 3 s grace. When the worker exits, whatever it left
// in its group is killed at once and its pipes are read for one more second at most. The worker
// also stops when its IPC channel disconnects.

import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ChatFrame, CommandApproval } from '@bazilion/api-types'
import { parseModelString } from '../../core/providers.ts'
import { askToStop, OWN_TREE, signalTree, WINDOWS } from '../../lib/process-tree.ts'
import { refreshApiKeyForTurn } from './api-key-refresh.ts'
import {
  type AskWorker,
  type IpcReply,
  type IpcRequest,
  isWorkerAnswer,
  type RpcMethod,
  type RpcMethods,
  type WorkerAsk,
  type WorkerHostName,
  type WorkerHosts,
} from './ipc-protocol.ts'
import {
  type AgentTurnWorkerSpec,
  ExactValueStreamRedactor,
  redactExactValues,
  redactJsonValue,
  type SnapshotFrame,
  type WorkerFrame,
  type WorkerInput,
} from './runtime.ts'

const KILL_GRACE_MS = 3_000
/** How long after the worker exits its pipes are still read; a leftover holder cannot stall the turn. */
const EXIT_DRAIN_MS = 1_000
const MAX_WORKER_STDERR_CHARS = 16 * 1024
/** The longest stdout line the daemon buffers; a longer one fails the turn. */
const MAX_WORKER_FRAME_CHARS = 40 * 1024 * 1024

// In dev the worker entry is this file's `entry.ts` sibling, run with Node's type stripping. The
// published bundle inlines this code into dist/daemon.js and ships the worker as dist/worker.js.
const sourceEntryPath = fileURLToPath(new URL('./entry.ts', import.meta.url))
const bundledEntryPath = fileURLToPath(new URL('./worker.js', import.meta.url))
const entryPath = existsSync(sourceEntryPath) ? sourceEntryPath : bundledEntryPath

interface SpawnOptions {
  /** Abort to stop the worker. */
  signal?: AbortSignal
  /** Receives the worker's bounded, redacted stderr once it has exited. */
  diagnosticSink?: (message: string) => void
  /** Told once the worker is gone, with the PID it had: for what it could not clear up itself. */
  onGone?: (pid: number) => void
  /**
   * Handed the way to ask the turn's worker (a message told to it, a reader that joins it) once
   * it runs. What is asked after it has gone is refused.
   */
  onWorker?: (ask: AskWorker) => void
  /**
   * The turn so far, which a reader asked the worker for (`snapshot`): handed over at its place
   * among the turn's frames, after the ones before it were taken and before the next is given.
   */
  onSnapshot?: (frame: SnapshotFrame) => void
  /** Tests: the absolute path of a fixture entry that replaces `entry.ts`. */
  workerEntryPath?: string
}

export interface AgentTurnSpawnOptions extends SpawnOptions, WorkerHosts {
  /** The worker's environment (the merged daemon env). There is intentionally no default. */
  env: NodeJS.ProcessEnv
}

/** Run one Agent turn in a worker and stream its frames. */
export function spawnWorkerTurn(
  spec: AgentTurnWorkerSpec,
  opts: AgentTurnSpawnOptions,
): AsyncGenerator<ChatFrame, void, void> {
  const { env, signal, diagnosticSink, onGone, onWorker, onSnapshot, workerEntryPath, ...hosts } =
    opts
  return runWorker({
    input: { ...spec, hosts: servedHosts(hosts) },
    env,
    hosts,
    providerName: parseModelString(spec.agent.model).providerName,
    secrets: spec.apiKey ? [spec.apiKey] : [],
    opts: { signal, diagnosticSink, onGone, onWorker, onSnapshot, workerEntryPath },
  })
}

function servedHosts(hosts: WorkerHosts): WorkerHostName[] {
  return (Object.keys(hosts) as WorkerHostName[]).filter((name) => hosts[name] !== undefined)
}

interface WorkerRun {
  input: WorkerInput
  env: NodeJS.ProcessEnv
  hosts: WorkerHosts
  /** The provider whose OAuth token the worker may ask to refresh. */
  providerName: string
  /** Redacted from everything the worker sends back; a refreshed token joins them. */
  secrets: string[]
  opts: SpawnOptions
}

async function* runWorker(run: WorkerRun): AsyncGenerator<ChatFrame, void, void> {
  const { opts, secrets } = run
  const workerEntry = opts.workerEntryPath ?? entryPath
  if (!isAbsolute(workerEntry)) throw new Error('worker entry path must be absolute')
  const serializedInput = JSON.stringify(run.input)
  opts.signal?.throwIfAborted()

  // Its own process tree (lib/process-tree.ts), so cancellation and the end of the turn reach the
  // worker together with anything it started.
  const child = spawn(process.execPath, workerSpawnArgs(workerEntry), {
    env: run.env,
    ...OWN_TREE,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  })
  const redact = (text: string): string => redactExactValues(text, secrets)
  const frames = new AsyncFrameQueue<WorkerFrame>()
  const stderr = boundedText(MAX_WORKER_STDERR_CHARS)
  const stderrRedactor = new ExactValueStreamRedactor(secrets)
  let pipesAbandoned = false
  // Ends with the turn or the IPC channel: a call still waiting (an approval, a question) gives up.
  const ipcLifetime = new AbortController()
  serveIpc(child, secrets, {
    hosts: run.hosts,
    providerName: run.providerName,
    signal: ipcLifetime.signal,
    pushFrame: (frame) => frames.push(redactJsonValue(frame, secrets)),
    onTokenRefreshed: (token) => {
      if (!secrets.includes(token)) secrets.push(token)
      stderrRedactor.add(token)
    },
  })
  child.once('disconnect', () => ipcLifetime.abort())
  opts.onWorker?.(askWorker(child, secrets, ipcLifetime.signal))
  child.once('error', (error) => {
    frames.push({ kind: 'fatal', error: `worker process failed: ${redact(error.message)}` })
  })
  child.stdin?.on('error', (error) => {
    frames.push({ kind: 'fatal', error: `worker stdin failed: ${redact(error.message)}` })
  })
  const stderrDone = child.stderr
    ? pumpWorkerStderr(child.stderr, stderr, stderrRedactor).catch((error) => {
        if (!pipesAbandoned) stderr.append(`worker stderr failed: ${redact(errorMessage(error))}`)
      })
    : Promise.resolve()

  let killTimer: NodeJS.Timeout | undefined
  let exited = false
  const signalGroup = (signal: NodeJS.Signals): boolean =>
    child.pid ? signalTree(child.pid, signal) : false
  // SIGTERM lets the worker abort its session and exit; SIGKILL ends the group if it does not.
  // A delayed signal is safe only until the worker is reaped: until then its PID pins the group id.
  // Windows has no SIGTERM to ask with: the worker stops as well when its IPC channel closes.
  const stopWorker = (): void => {
    ipcLifetime.abort()
    if (exited || killTimer) return
    if (WINDOWS) askToStop(child)
    else if (!signalGroup('SIGTERM')) return
    killTimer = setTimeout(() => signalGroup('SIGKILL'), KILL_GRACE_MS)
    killTimer.unref()
  }
  opts.signal?.addEventListener('abort', stopWorker)
  child.once('exit', () => {
    // Once the worker is reaped only its leftovers pin the group id, so end them now, never after
    // a delay in which the group could empty and its id be reused.
    exited = true
    clearTimeout(killTimer)
    signalGroup('SIGKILL')
    setTimeout(() => {
      pipesAbandoned = true
      frames.end()
      child.stdout?.destroy()
      child.stderr?.destroy()
    }, EXIT_DRAIN_MS).unref()
  })
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode })
    } else child.once('close', (code, signal) => resolve({ code, signal }))
  })

  try {
    if (!child.stdout) throw new Error('worker spawn: stdout pipe missing')
    child.stdin?.end(serializedInput)
    const stdoutDone = pumpWorkerFrames(child.stdout, frames, secrets, stopWorker)
    let fatal = false
    for await (const frame of frames) {
      // A reader's, not the turn's: whoever reads the turn has taken every frame before it.
      if (frame.kind === 'snapshot') {
        opts.onSnapshot?.(frame)
        continue
      }
      if (frame.kind === 'fatal') fatal = true
      yield frame
    }
    await stdoutDone
    const { code, signal } = await exit
    await stderrDone
    if (fatal) return
    const diagnostic = stderr.value().trim()
    if (code !== 0 && code !== null) {
      yield {
        kind: 'fatal',
        error: exitFailure(
          `worker exited with code ${code}${signal ? ` (${signal})` : ''}`,
          diagnostic,
        ),
      }
    } else if (signal && code === null) {
      yield { kind: 'fatal', error: exitFailure(`worker killed by ${signal}`, diagnostic) }
    }
  } finally {
    ipcLifetime.abort()
    opts.signal?.removeEventListener('abort', stopWorker)
    // The consumer may stop after any frame: stop a still-running worker and wait for it, so a
    // caller's cleanup never runs under a live process.
    if (child.exitCode === null && child.signalCode === null) stopWorker()
    await exit
    await stderrDone
    if (child.pid !== undefined) opts.onGone?.(child.pid)
    const diagnostic = stderr.value().trim()
    if (diagnostic) opts.diagnosticSink?.(diagnostic)
    try {
      child.disconnect()
    } catch {}
  }
}

/** Node's type stripping runs the `.ts` source entry; the bundled `.js` entry runs as is. */
function workerSpawnArgs(entry: string): string[] {
  return entry.endsWith('.ts') ? ['--experimental-strip-types', '--no-warnings', entry] : [entry]
}

/** What a worker call can use besides its arguments. */
interface RpcContext {
  hosts: WorkerHosts
  /** The turn's provider: the only one whose token may be refreshed. */
  providerName: string
  /** Aborts when the turn ends. */
  signal: AbortSignal
  /** Adds a frame to the turn's stream, for calls the client must see (questions, approvals). */
  pushFrame(frame: ChatFrame): void
  onTokenRefreshed(token: string): void
}

type RpcHandlers = {
  [M in RpcMethod]: (
    args: RpcMethods[M]['args'],
    ctx: RpcContext,
  ) => RpcMethods[M]['result'] | Promise<RpcMethods[M]['result']>
}

function host<T>(value: T | undefined, name: string): T {
  if (!value) throw new Error(`this worker turn has no ${name} host`)
  return value
}

const RPC_HANDLERS: RpcHandlers = {
  askUser: async ({ question }, ctx) => {
    const asked = host(ctx.hosts.questionHost, 'question').ask(question, ctx.signal)
    ctx.pushFrame({ kind: 'event', event: { type: 'agent_question', question: asked.question } })
    return asked.result
  },
  publishResult: (args, { hosts }) => host(hosts.resultHost, 'result').publish(args),
  showResult: ({ resultId }, { hosts }) => host(hosts.resultHost, 'result').show(resultId),
  readResult: ({ resultId }, { hosts }) => host(hosts.resultHost, 'result').read(resultId),
  generateImages: (args, { hosts }) =>
    host(hosts.imageGenerationHost, 'image generation').generate(args),
  webSearch: (args, { hosts }) => host(hosts.webSearchHost, 'web search').search(args),
  xSearch: (args, { hosts }) => host(hosts.xSearchHost, 'X search').search(args),
  sendMessage: (args, { hosts }) => host(hosts.messagingHost, 'messaging').sendMessage(args),
  agentCard: (args, { hosts }) => host(hosts.messagingHost, 'messaging').agentCard(args),
  readInbox: (args, { hosts }) => host(hosts.messagingHost, 'messaging').readInbox(args),
  // Ends with the turn: the worker it answers is gone then.
  waitForReply: (args, { hosts, signal }) =>
    host(hosts.messagingHost, 'messaging').waitForReply(args, signal),
  withdrawMessage: (args, { hosts }) =>
    host(hosts.messagingHost, 'messaging').withdrawMessage(args),
  userMdGet: ({ teamId, part }, { hosts }) => host(hosts.userMdHost, 'USER.md').get(teamId, part),
  userMdWrite: ({ teamId, content, ifMatch, part }, { hosts }) =>
    host(hosts.userMdHost, 'USER.md').write(teamId, content, ifMatch, part),
  browserInvoke: ({ agentId, action, args }, { hosts }) =>
    host(hosts.browserHost, 'browser').invoke(agentId, action, args),
  browserUse: ({ browser, toolCallId }, ctx) => {
    const use = host(ctx.hosts.browserHost, 'browser').use
    if (!use) throw new Error('This turn cannot switch browsers')
    return use(browser, {
      ...(toolCallId ? { toolCallId } : {}),
      // The call ends with the worker: an approval it waits for is cancelled with it.
      signal: ctx.signal,
      // Moving to the operator's Chrome shows its approval in the chat, as a risky command does.
      onApproval: (approval) => ctx.pushFrame(approvalFrame(approval)),
    })
  },
  mcpInvoke: ({ serverId, toolName, args, toolCallId }, ctx) =>
    host(ctx.hosts.mcpHost, 'MCP').invoke(serverId, toolName, args, {
      ...(toolCallId ? { toolCallId } : {}),
      // The call ends with the worker: an approval it waits for is cancelled with it.
      signal: ctx.signal,
      // A tool that asks first shows its approval in the chat, as a risky command does.
      onApproval: (approval) => ctx.pushFrame(approvalFrame(approval)),
    }),
  createAgent: (args, { hosts }) => host(hosts.teamHost, 'team').createAgent(args),
  jobStart: (args, { hosts }) => host(hosts.jobHost, 'job').start(args),
  jobList: (_args, { hosts }) => host(hosts.jobHost, 'job').list(),
  jobOutput: (args, ctx) => host(ctx.hosts.jobHost, 'job').output(args, ctx.signal),
  jobInput: (args, { hosts }) => host(hosts.jobHost, 'job').input(args),
  jobStop: (args, { hosts }) => host(hosts.jobHost, 'job').stop(args),
  recallSearch: ({ query }, { hosts }) => host(hosts.recallHost, 'recall').search(query),
  memoryRead: ({ key }, { hosts }) => host(hosts.memoryHost, 'memory').read(key),
  memoryWrite: ({ key, content }, { hosts }) =>
    host(hosts.memoryHost, 'memory').write(key, content),
  memorySearch: ({ query, opts }, { hosts }) =>
    host(hosts.memoryHost, 'memory').search(query, opts),
  memoryEarlier: async ({ query, limit }, { hosts }) =>
    (await host(hosts.memoryHost, 'memory').earlier?.(
      query,
      limit === undefined ? {} : { limit },
    )) ?? [],
  memoryList: (_args, { hosts }) => host(hosts.memoryHost, 'memory').list(),
  memoryRemove: async ({ key }, { hosts }) => {
    await host(hosts.memoryHost, 'memory').remove(key)
    return null
  },
  memoryFolders: (_args, { hosts }) => host(hosts.memoryHost, 'memory').folders(),
  memoryDescribeFolder: ({ folder, description }, { hosts }) =>
    host(hosts.memoryHost, 'memory').describeFolder(folder, description),
  recallRead: ({ conversationId, from, count }, { hosts }) =>
    host(hosts.recallHost, 'recall').read(conversationId, from, count),
  skillWrite: (args, { hosts }) => host(hosts.skillHost, 'skill').write(args),
  scheduleAdd: (args, { hosts }) => host(hosts.scheduleHost, 'schedule').add(args),
  scheduleList: (_args, { hosts }) => host(hosts.scheduleHost, 'schedule').list(),
  scheduleRemove: ({ id }, { hosts }) => host(hosts.scheduleHost, 'schedule').remove(id),
  secretList: (_args, { hosts }) => host(hosts.secretHost, 'secret').list(),
  helperStart: (args, { hosts }) => host(hosts.helperHost, 'helper').start(args),
  helperWait: (args, ctx) => host(ctx.hosts.helperHost, 'helper').wait(args, ctx.signal),
  helperStop: (args, { hosts }) => host(hosts.helperHost, 'helper').stop(args),
  workspaceShow: ({ action }, { hosts }) => host(hosts.workspaceHost, 'workspace').show(action),
  generateVideo: (args, { hosts }) => host(hosts.videoHost, 'video').generate(args),
  generateAudio: (args, ctx) => host(ctx.hosts.audioHost, 'audio').generate(args, ctx.signal),
  speak: (args, ctx) => host(ctx.hosts.speechHost, 'speech').speak(args, ctx.signal),
  speakDescribed: (args, ctx) =>
    host(ctx.hosts.voiceDesignHost, 'voice design').speak(args, ctx.signal),
  speakLike: (args, ctx) =>
    host(ctx.hosts.voiceCloningHost, 'voice cloning').speak(args, ctx.signal),
  transcribeFile: (args, ctx) =>
    host(ctx.hosts.transcriptionHost, 'transcription').transcribe(args, ctx.signal),
  pictureToSvg: (args, ctx) => host(ctx.hosts.svgHost, 'picture to SVG').trace(args, ctx.signal),
  decide: (args, ctx) => host(ctx.hosts.decisionHost, 'decision').decide(args, ctx.signal),
  moderate: (args, ctx) => host(ctx.hosts.moderationHost, 'moderation').moderate(args, ctx.signal),
  mediaLoading: async ({ what }, ctx) => {
    const loads = {
      images: ctx.hosts.imageGenerationHost,
      audio: ctx.hosts.audioHost,
      speech: ctx.hosts.speechHost,
      'voice-design': ctx.hosts.voiceDesignHost,
      'voice-cloning': ctx.hosts.voiceCloningHost,
      transcription: ctx.hosts.transcriptionHost,
      svg: ctx.hosts.svgHost,
      decisions: ctx.hosts.decisionHost,
      moderation: ctx.hosts.moderationHost,
    }[what]
    return (await loads?.loading?.(ctx.signal)) ?? null
  },
  secretRequest: async ({ secret, replace }, ctx) => {
    const asked = host(ctx.hosts.questionHost, 'question').askSecret(secret, replace)
    if (asked.kind === 'asked')
      ctx.pushFrame({ kind: 'event', event: { type: 'agent_question', question: asked.question } })
    return asked
  },
  refreshApiKey: async ({ providerName }, ctx) => {
    const token = await refreshApiKeyForTurn(
      providerName,
      ctx.providerName,
      ctx.hosts.apiKeyRefreshHost,
      ctx.signal,
    )
    ctx.onTokenRefreshed(token)
    return token
  },
  bashApproval: async (args, ctx) => {
    const handle = await host(ctx.hosts.bashApprovalHost, 'shell approval').begin(args, ctx.signal)
    // A command the Agent's own rule allows runs like any other: no card for it.
    if (handle.approval.rule) return handle.approval
    ctx.pushFrame(approvalFrame(handle.approval))
    const settled = await handle.settled
    // An auto-denied request is settled at once; only a pending one needs its outcome shown.
    if (handle.approval.status === 'pending') ctx.pushFrame(approvalFrame(settled))
    return settled
  },
}

function approvalFrame(approval: CommandApproval): ChatFrame {
  return { kind: 'event', event: { type: 'command_approval', approval } }
}

/**
 * The way to ask the turn's worker (`WorkerAsks`). An asking fails when the worker has gone, or
 * goes before it answers.
 */
function askWorker(child: ChildProcess, secrets: readonly string[], gone: AbortSignal): AskWorker {
  const asked = new Map<string, { resolve: (value: unknown) => void; reject: (e: Error) => void }>()
  child.on('message', (message: unknown) => {
    if (!isWorkerAnswer(message)) return
    const waiting = asked.get(message.id)
    if (!waiting) return
    asked.delete(message.id)
    if (message.ok) waiting.resolve(redactJsonValue(message.result, secrets))
    else waiting.reject(new Error(redactExactValues(message.error, secrets)))
  })
  gone.addEventListener(
    'abort',
    () => {
      for (const waiting of asked.values()) waiting.reject(new Error('the turn has ended'))
      asked.clear()
    },
    { once: true },
  )
  return ((method, args) =>
    new Promise<unknown>((resolve, reject) => {
      if (gone.aborted || !child.connected) return reject(new Error('the turn has ended'))
      const id = randomUUID()
      asked.set(id, { resolve, reject })
      const ask = { type: 'ask', id, method, args } as WorkerAsk
      try {
        child.send(ask, (error) => {
          if (!error) return
          asked.delete(id)
          reject(error)
        })
      } catch (error) {
        asked.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })) as AskWorker
}

function serveIpc(child: ChildProcess, secrets: readonly string[], ctx: RpcContext): void {
  child.on('message', (message: unknown) => {
    if (!isIpcRequest(message)) return
    void dispatchRpc(message, ctx).then((reply) => {
      // A refreshed token is the one value a reply may carry; every other reply is redacted.
      const safe =
        message.method === 'refreshApiKey' && reply.ok ? reply : redactJsonValue(reply, secrets)
      try {
        // A worker that exited meanwhile gets nothing; the callback keeps that from being an error.
        if (child.connected) child.send(safe, () => {})
      } catch {}
    })
  })
}

async function dispatchRpc(request: IpcRequest, ctx: RpcContext): Promise<IpcReply> {
  try {
    if (!Object.hasOwn(RPC_HANDLERS, request.method)) {
      throw new Error(`unknown worker call ${request.method}`)
    }
    ctx.signal.throwIfAborted()
    const handler = RPC_HANDLERS[request.method] as (args: unknown, ctx: RpcContext) => unknown
    return { type: 'rpc-reply', id: request.id, ok: true, result: await handler(request.args, ctx) }
  } catch (error) {
    return { type: 'rpc-reply', id: request.id, ok: false, error: errorMessage(error) }
  }
}

function isIpcRequest(message: unknown): message is IpcRequest {
  if (!message || typeof message !== 'object') return false
  const m = message as Record<string, unknown>
  return m.type === 'rpc' && typeof m.id === 'string' && typeof m.method === 'string'
}

class AsyncFrameQueue<T> implements AsyncIterable<T> {
  readonly #frames: T[] = []
  readonly #waiters: Array<(item: IteratorResult<T>) => void> = []
  #ended = false

  push(frame: T): void {
    if (this.#ended) return
    const waiter = this.#waiters.shift()
    if (waiter) waiter({ done: false, value: frame })
    else this.#frames.push(frame)
  }

  end(): void {
    if (this.#ended) return
    this.#ended = true
    for (const waiter of this.#waiters.splice(0)) waiter({ done: true, value: undefined })
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const frame = this.#frames.shift()
        if (frame) return Promise.resolve({ done: false, value: frame })
        if (this.#ended) return Promise.resolve({ done: true, value: undefined })
        return new Promise((resolve) => this.#waiters.push(resolve))
      },
    }
  }
}

async function pumpWorkerFrames(
  stdout: NonNullable<ChildProcess['stdout']>,
  frames: AsyncFrameQueue<WorkerFrame>,
  secrets: readonly string[],
  stopWorker: () => void,
): Promise<void> {
  const tooLong = (): void => {
    frames.push({ kind: 'fatal', error: 'worker frame exceeded the maximum size' })
    stopWorker()
  }
  let partial = ''
  // Decode across pipe chunks: a Buffer boundary can split a UTF-8 code point.
  stdout.setEncoding('utf8')
  try {
    for await (const chunk of stdout) {
      let rest = chunk as string
      let newline = rest.indexOf('\n')
      while (newline !== -1) {
        const line = partial + rest.slice(0, newline)
        partial = ''
        rest = rest.slice(newline + 1)
        if (line.length > MAX_WORKER_FRAME_CHARS) return tooLong()
        if (line.trim()) frames.push(parseFrame(line, secrets))
        newline = rest.indexOf('\n')
      }
      partial += rest
      if (partial.length > MAX_WORKER_FRAME_CHARS) return tooLong()
    }
    if (partial.trim()) frames.push(parseFrame(partial, secrets))
  } catch (error) {
    frames.push({
      kind: 'fatal',
      error: `worker stdout failed: ${redactExactValues(errorMessage(error), secrets)}`,
    })
  } finally {
    frames.end()
  }
}

function parseFrame(line: string, secrets: readonly string[]): WorkerFrame {
  try {
    return redactJsonValue(JSON.parse(line) as WorkerFrame, secrets)
  } catch {
    return { kind: 'fatal', error: 'worker emitted malformed frame' }
  }
}

async function pumpWorkerStderr(
  stderr: NonNullable<ChildProcess['stderr']>,
  capture: ReturnType<typeof boundedText>,
  redactor: ExactValueStreamRedactor,
): Promise<void> {
  stderr.setEncoding('utf8')
  for await (const chunk of stderr) capture.append(redactor.push(chunk as string))
  capture.append(redactor.flush())
}

/** The last `maxChars` characters appended. */
function boundedText(maxChars: number) {
  let text = ''
  return {
    append(value: string): void {
      text = `${text}${value}`.slice(-maxChars)
    },
    value: (): string => text,
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** How a worker ended, with what it wrote to stderr before it did. */
function exitFailure(message: string, diagnostic: string): string {
  return diagnostic ? `${message}: ${diagnostic}` : message
}
