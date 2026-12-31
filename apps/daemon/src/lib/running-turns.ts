// The turns running now, for what reaches one while it runs: a message of the owner's that joins
// the work in progress (BAZ-159), and readers that follow it from another page or a terminal
// (BAZ-160). An Agent has one at a time; a helper's run beside it is not among them.

import { randomUUID } from 'node:crypto'
import type {
  Attachment,
  ChatFrame,
  RunningTurn,
  SessionEvent,
  TurnFrame,
} from '@bazilion/api-types'
import { afterKnown } from '../runtime/pi/shown.ts'
import type { AskWorker, Shown } from '../runtime/worker/ipc-protocol.ts'
import type { SnapshotFrame } from '../runtime/worker/runtime.ts'

/** A message as the owner sent it: what a follow-up is made of when the turn never had it. */
export interface ToldInput {
  message: string
  attachments: Attachment[]
}

/** What the turn's worker is handed: the words the Agent reads, and the pictures its model gets. */
export interface ToldForWorker {
  text: string
  images?: Array<{ data: string; mimeType: string }>
}

interface Reader {
  id: string
  /** What it shows: as it said when it came, then as the snapshot leaves it. */
  shown: Shown | null | 'saved'
  joined: boolean
  frames: FrameQueue<TurnFrame>
}

interface Running {
  turn: RunningTurn
  /** Makes of a message what the turn's worker is handed, as the turn's own message was made. */
  prepare: (input: ToldInput) => Promise<ToldForWorker>
  ask: AskWorker | null
  /** Those waiting for the worker, to ask it something. */
  whenWorker: Array<(ask: AskWorker | null) => void>
  readers: Map<string, Reader>
  /** Told to the turn, and not with the Agent yet. `asking`: the worker has not said it took it. */
  told: Map<string, { input: ToldInput; asking: boolean }>
  /** Told and with the Agent since: what an answer that comes late is told by. */
  given: Set<string>
  /** Its last frame has passed, or it ended without one. */
  over: boolean
}

// Pinned to globalThis like the turn registry (agent-cancel.ts), so a split bundle has one map.
const KEY = Symbol.for('bazilion.running-turns')

function turns(): Map<string, Running> {
  const holder = globalThis as unknown as Record<symbol, Map<string, Running> | undefined>
  holder[KEY] ??= new Map()
  return holder[KEY]
}

/** A turn of the Agent's own, from before its worker starts to after its last frame. */
export interface TurnHandle {
  /** Its worker runs, and can be asked. */
  worker(ask: AskWorker): void
  /** A frame of the turn, in the order it came. */
  see(frame: ChatFrame): void
  /** The turn so far, which a reader asked for: at its place among the turn's frames. */
  joined(frame: SnapshotFrame): void
  /**
   * The turn is over. Gives back what was told to it and never reached the Agent: its caller
   * makes follow-ups of it.
   */
  ends(): ToldInput[]
}

/**
 * `waits` gives what the turn has asked its owner and still waits for (a command or a tool to
 * allow, a card), as the events its own client was told it with: the turn's worker never saw
 * them, so a reader that joins is given them here.
 */
export function turnStarts(
  agentId: string,
  turn: { id: string; conversationId: string },
  prepare: (input: ToldInput) => Promise<ToldForWorker>,
  waits: () => SessionEvent[] = () => [],
): TurnHandle {
  const running: Running = {
    turn: { ...turn, startedAt: Date.now() },
    prepare,
    ask: null,
    whenWorker: [],
    readers: new Map(),
    told: new Map(),
    given: new Set(),
    over: false,
  }
  turns().set(agentId, running)
  const over = (): void => {
    running.over = true
    for (const waiting of running.whenWorker.splice(0)) waiting(null)
    for (const reader of running.readers.values()) reader.frames.end()
    running.readers.clear()
  }
  return {
    worker(ask) {
      if (running.over) return
      running.ask = ask
      for (const waiting of running.whenWorker.splice(0)) waiting(ask)
    },
    joined(frame) {
      const reader = running.readers.get(frame.id)
      if (!reader || reader.joined) return
      const { kind: _kind, id: _id, shown, ...conversation } = frame
      reader.joined = true
      reader.shown = shown
      reader.frames.push({
        kind: 'joined',
        turn: running.turn,
        ...conversation,
        live: [...conversation.live, ...waits()],
      })
    },
    see(frame) {
      if (frame.kind === 'event') {
        const event = frame.event
        if (event.type === 'user_message' && event.told && running.told.delete(event.told))
          running.given.add(event.told)
        // One still waiting for its snapshot gets what follows it, and that only.
        for (const reader of running.readers.values()) if (reader.joined) reader.frames.push(frame)
        return
      }
      // The turn's last frame, also for a reader that never got to join: cut to what it shows.
      for (const reader of running.readers.values())
        reader.frames.push(lastFrameFor(frame, reader.shown))
      over()
    },
    ends() {
      over()
      if (turns().get(agentId) === running) turns().delete(agentId)
      // One the worker never answered for is its asker's to give back.
      const left = [...running.told.values()].filter((entry) => !entry.asking)
      running.told.clear()
      return left.map((entry) => entry.input)
    },
  }
}

/** A turn's last frame for a reader: cut to what follows the messages it shows. */
function lastFrameFor(frame: ChatFrame, shown: Shown | null | 'saved'): ChatFrame {
  if (frame.kind !== 'done') return frame
  if (shown !== 'saved') return afterKnown(frame, shown)
  // It asked for what is on its way alone, and the turn ended before it was told what is saved:
  // none of the conversation is its to have.
  const { earlier: _parts, ...rest } = frame
  return { ...rest, messages: [], from: frame.messages.length }
}

/** The Agent's running turn; null when it has none, or only its last frame is still to come. */
export function runningTurn(agentId: string): RunningTurn | null {
  const running = turns().get(agentId)
  return running && !running.over ? running.turn : null
}

function runningIn(agentId: string, conversationId: string | undefined): Running | null {
  const running = turns().get(agentId)
  if (!running || running.over) return null
  // What is for one conversation has nothing to do with a turn of another.
  if (conversationId !== undefined && running.turn.conversationId !== conversationId) return null
  return running
}

/** The turn's worker, once it runs; null when the turn ends before it does. */
function workerOf(running: Running): Promise<AskWorker | null> {
  if (running.ask) return Promise.resolve(running.ask)
  if (running.over) return Promise.resolve(null)
  return new Promise((resolve) => running.whenWorker.push(resolve))
}

/**
 * Join the Agent's running turn: first the conversation as it is saved, after what the reader
 * says it shows (`shown`; `saved` for a reader that wants only what is on its way), with what is
 * on its way; then each frame of the turn, to its last. Null when no turn of that conversation
 * runs. The stream ends with the turn, or when `signal` says its reader has left.
 */
export function joinTurn(
  agentId: string,
  options: { conversationId?: string; shown: Shown | null | 'saved'; signal?: AbortSignal },
): AsyncGenerator<TurnFrame, void, void> | null {
  const running = runningIn(agentId, options.conversationId)
  if (!running) return null
  const reader: Reader = {
    id: randomUUID(),
    shown: options.shown,
    joined: false,
    frames: new FrameQueue(),
  }
  running.readers.set(reader.id, reader)
  const leave = (): void => {
    running.readers.delete(reader.id)
    reader.frames.end()
  }
  options.signal?.addEventListener('abort', leave, { once: true })
  // The worker answers among its frames (`see`); one that is gone ends the turn, and with it
  // the reader's stream.
  void workerOf(running).then((ask) => {
    if (ask && running.readers.has(reader.id))
      ask('snapshot', { id: reader.id, known: reader.shown }).catch(() => {})
  })
  return (async function* () {
    try {
      for await (const frame of reader.frames) yield frame
    } finally {
      options.signal?.removeEventListener('abort', leave)
      leave()
    }
  })()
}

/**
 * Tell the Agent's running turn something: it joins the work once the step in progress is done.
 * Gives the id its `user_message` event will carry, or null when no turn of that conversation
 * takes it (none runs, or it is ending): the message is then a follow-up, which its caller
 * queues.
 */
export async function tellTurn(
  agentId: string,
  conversationId: string | undefined,
  input: ToldInput,
): Promise<{ id: string } | null> {
  const running = runningIn(agentId, conversationId)
  if (!running) return null
  const ask = await workerOf(running)
  if (!ask || running.over) return null
  const prepared = await running.prepare(input)
  if (running.over) return null
  const id = randomUUID()
  running.told.set(id, { input, asking: true })
  const taken = await ask('tell', { id, ...prepared }).then(
    (answer) => answer.taken,
    () => false,
  )
  const entry = running.told.get(id)
  // The Agent has it already: its message came before the worker's answer.
  if (!entry) return running.given.has(id) ? { id } : null
  // Refused, or the turn ended over the asking: nothing was given back for it, so its caller does.
  if (!taken || running.over) {
    running.told.delete(id)
    return null
  }
  entry.asking = false
  return { id }
}

/** How many messages told to the Agent's running turn it does not have yet. */
export function toldWaiting(agentId: string): number {
  const running = turns().get(agentId)
  return running && !running.over ? running.told.size : 0
}

/** Tests: forget every turn. */
export function _resetRunningTurnsForTest(): void {
  turns().clear()
}

/** Frames for one reader, read as they come. */
class FrameQueue<T> implements AsyncIterable<T> {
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
        if (frame !== undefined) return Promise.resolve({ done: false, value: frame })
        if (this.#ended) return Promise.resolve({ done: true, value: undefined })
        return new Promise((resolve) => this.#waiters.push(resolve))
      },
    }
  }
}
