// What a turn's model is at, said each time that changes (BAZ-164). Most of a turn's time is its
// model's, and most of that can pass before the first word of a reply: the model is asked, its
// server may load it first, then reads what it was sent. Pi says when a request starts, when
// the reply thinks, writes and calls; a llama.cpp server says how far it has read when a request
// asks (`return_progress`: chunks with `prompt_progress` before the first token), and llama-swap
// which model it is loading (`swap-loading.ts`). Nothing here costs a token or a request to a
// model. Worker code: erasable TypeScript only.

import {
  type ModelStep,
  type ReplyModel,
  readingPercent,
  scriptTitle,
  targetOfArguments,
} from '@bazilion/api-types'
import type { Api, AssistantMessageEvent, Model } from '@earendil-works/pi-ai'
import type { AgentSession } from '@earendil-works/pi-coding-agent'
import { LLAMA_SWAP, type SwapServer } from '../../core/llama-swap.ts'
import { findPiProvider, providerNameFromPi } from '../../core/providers.ts'
import { listingOnce, watchLoading } from './swap-loading.ts'
import { CODEMODE } from './tool-reach.ts'

type Reading = Extract<ModelStep, { at: 'reading' }>

/**
 * How much of a script's start is looked at for the line that says what it is for, while the
 * script is being written: a first line that has not ended by then is no caption until the
 * script is whole.
 */
const TITLE_WITHIN = 512

export interface ModelSteps {
  /** Hear each step as the model gets to it; returns what stops hearing. */
  listen(listener: (step: ModelStep) => void): () => void
  stop(): void
}

export interface ModelStepOptions {
  /** The llama-swap server the turn's models are on, when one of them is. */
  swap?: SwapServer
  fetch?: typeof fetch
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

/** A server's word on how far it has read (`prompt_progress` of a stream's chunk); else null. */
export function promptProgress(data: unknown): Reading | null {
  const said = (data as { prompt_progress?: unknown } | null)?.prompt_progress
  if (!said || typeof said !== 'object') return null
  const { total, cache, processed, time_ms } = said as Record<string, unknown>
  if (!isCount(total) || !isCount(processed)) return null
  return {
    at: 'reading',
    total,
    cached: isCount(cache) ? cache : 0,
    read: processed,
    ms: isCount(time_ms) ? time_ms : 0,
  }
}

/** Whether a provider's servers say how far they have read when a request asks. */
function saysReading(model: Model<Api>): boolean {
  return findPiProvider(model.provider)?.local?.reading === true
}

/** The model as a step names it: its provider as Setup does, and its id. */
function named(model: Model<Api>): ReplyModel {
  return { provider: providerNameFromPi(model.provider), model: model.id }
}

/**
 * The call a reply is writing, with what it works on once the model has written that whole: a
 * script's first line once its second has begun, any other argument once the next has.
 */
function callBeingWritten(
  event: AssistantMessageEvent,
): Extract<ModelStep, { at: 'calling' }> | null {
  if (
    event.type !== 'toolcall_start' &&
    event.type !== 'toolcall_delta' &&
    event.type !== 'toolcall_end'
  )
    return null
  const whole = event.type === 'toolcall_end'
  const block = whole ? event.toolCall : event.partial.content[event.contentIndex]
  if (block?.type !== 'toolCall' || !block.name) return null
  const args = (block.arguments ?? {}) as Record<string, unknown>
  let target: string | null
  if (block.name === CODEMODE) {
    const code = typeof args.code === 'string' ? args.code : ''
    target = whole ? scriptTitle(code) : scriptTitle(code.slice(0, TITLE_WITHIN), { writing: true })
  } else {
    const keys = Object.keys(args)
    target = targetOfArguments(
      whole ? args : Object.fromEntries(keys.slice(0, -1).map((key) => [key, args[key]])),
    )
  }
  return { at: 'calling', tool: block.name, ...(target ? { target } : {}) }
}

/**
 * Follow the session's model: wraps the hooks Pi calls around a request (Pi's own run first),
 * before anything that records what is sent, and listens to the session's events.
 */
export function followModel(session: AgentSession, options: ModelStepOptions = {}): ModelSteps {
  const agent = session.agent
  const listeners = new Set<(step: ModelStep) => void>()
  // The step last said, so that the same one is said once.
  let last = ''
  // Asked, and nothing of the reply has come: the only time a load is looked for.
  let waiting: ReplyModel | null = null
  let stopWatch: (() => void) | null = null
  // The whole percent last said of a reading, and the call whose target is known.
  let percent: number | null = null
  let settled: number | null = null
  let stopped = false
  const listing = options.swap ? listingOnce(options.swap, options.fetch) : undefined

  const say = (step: ModelStep) => {
    const key = JSON.stringify(step)
    if (stopped || key === last) return
    last = key
    for (const listener of listeners) {
      try {
        listener(step)
      } catch {
        // A listener's failure is its own: the turn goes on.
      }
    }
  }
  /** Something of the reply came, or the request ended: nothing waits for a load any more. */
  const answered = () => {
    waiting = null
    stopWatch?.()
    stopWatch = null
  }
  const asked = () => {
    const model = session.model
    answered()
    percent = null
    settled = null
    if (!model) return
    const asking = named(model)
    waiting = asking
    // A request after one like it is another wait: said again.
    last = ''
    say({ at: 'asked', model: asking })
    // A load is looked for only on llama-swap, and only while someone hears of it.
    if (!options.swap || !listing || listeners.size === 0) return
    if (findPiProvider(model.provider)?.id !== LLAMA_SWAP) return
    stopWatch = watchLoading({
      server: options.swap,
      name: model.id,
      listing,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      say: (loading) => {
        // The answer may have started while the server's status was on its way.
        if (waiting !== asking) return
        say(loading ?? { at: 'asked', model: asking })
      },
    })
  }

  const piPayload = agent.onPayload
  agent.onPayload = async (payload, model) => {
    const sent = piPayload ? ((await piPayload(payload, model)) ?? payload) : payload
    return saysReading(model) && sent && typeof sent === 'object' && !Array.isArray(sent)
      ? { ...sent, return_progress: true }
      : sent
  }
  const piStream = agent.onProviderStreamEvent
  agent.onProviderStreamEvent = async (data, model) => {
    await piStream?.(data, model)
    if (waiting) answered()
    const reading = promptProgress(data)
    if (!reading) return
    const now = readingPercent(reading)
    // Nothing to read anew, or no further than was said: the line stays as it is.
    if (now === null || now === percent) return
    percent = now
    say(reading)
  }

  const unsubscribe = session.subscribe((event) => {
    switch (event.type) {
      case 'turn_start':
        asked()
        break
      case 'message_start':
        if (event.message.role === 'assistant') answered()
        break
      case 'message_update': {
        answered()
        const inner = event.assistantMessageEvent
        if (inner.type.startsWith('thinking_')) say({ at: 'thinking' })
        else if (inner.type.startsWith('text_')) say({ at: 'writing' })
        else if (inner.type.startsWith('toolcall_')) {
          const index = (inner as { contentIndex?: number }).contentIndex ?? -1
          // Its target is said: the rest of the call changes nothing.
          if (settled === index && inner.type !== 'toolcall_start') break
          const call = callBeingWritten(inner)
          if (!call) break
          if (call.target) settled = index
          say(call)
        }
        break
      }
      case 'message_end':
        if (event.message.role === 'assistant') {
          answered()
          last = ''
        }
        break
      case 'auto_retry_start':
        answered()
        say({ at: 'again', attempt: event.attempt, of: event.maxAttempts })
        break
      case 'compaction_start':
      case 'agent_end':
        answered()
        break
    }
  })

  return {
    listen(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop() {
      stopped = true
      answered()
      unsubscribe()
      agent.onPayload = piPayload
      agent.onProviderStreamEvent = piStream
    },
  }
}
