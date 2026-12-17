// How long a provider keeps the start of a conversation cached (BAZ-145). Every request sends the
// whole conversation, and what the provider still has of it is read at a fraction of the price.
// Most providers decide by themselves how long they keep it. Claude and Kimi K3 keep it for five
// minutes after each use, or for an hour when a request asks: that costs more to write, and the
// same to read.

import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { Api, Message, Model } from '@earendil-works/pi-ai'
import type { ExtensionFactory, ModelRuntime } from '@earendil-works/pi-coding-agent'
import { findPiProvider } from '../../core/providers.ts'

const FIVE_MINUTES = 5 * 60_000
const ONE_HOUR = 60 * 60_000

/** The mark of a reply whose request asked for an hour, kept on the message. */
const FOR_AN_HOUR = 'bazilionCachedForAnHour'

/** The latest request of a conversation to one model: when it was sent, and what it asked for. */
export interface CachedRequest {
  at: number
  hour: boolean
}

/**
 * Whether the next request asks for an hour. While what the last one left is still there it asks
 * for the same: an hour in place of five minutes writes the whole conversation again, and what
 * five minutes add to an hour is written again by the next hour. After that, an hour is for the
 * owner, who often takes more than five minutes to answer, and for whatever came back within the
 * hour (a schedule, a long command), which would have found it. A schedule that runs every few
 * hours finds nothing either way, and would only pay more.
 */
export function asksForAnHour(
  last: CachedRequest | undefined,
  now: number,
  forOwner: boolean,
): boolean {
  if (!last) return forOwner
  const age = now - last.at
  if (age < (last.hour ? ONE_HOUR : FIVE_MINUTES)) return last.hour
  return forOwner || age < ONE_HOUR
}

/** The latest request to this model among the messages it is sent: the latest one it answered. */
function lastRequest(model: Model<Api>, messages: readonly Message[]): CachedRequest | undefined {
  const reply = messages.findLast(
    (message) =>
      message.role === 'assistant' &&
      message.provider === model.provider &&
      message.model === model.id &&
      // A request the provider refused left nothing.
      message.usage.input + message.usage.cacheRead + message.usage.cacheWrite > 0,
  )
  // Pi dates a reply by the moment its request was sent, which the lifetime counts from too.
  return reply && { at: reply.timestamp, hour: FOR_AN_HOUR in reply }
}

/**
 * A message without what Bazilion keeps on it (`bazilion…`), which is its own: most of Pi's
 * clients send the fields they know, but Radius is sent each message whole.
 */
function unmarked(message: Message): Message {
  const fields = Object.entries(message)
  const sent = fields.filter(([name]) => !name.startsWith('bazilion'))
  return sent.length === fields.length ? message : (Object.fromEntries(sent) as unknown as Message)
}

/**
 * Has each request of a conversation ask for the lifetime its next one needs, where the provider
 * lets it, and marks the replies of those that asked for an hour. A summary says for itself that
 * it wants nothing cached, and is left alone.
 */
export function cacheForAnHour(runtime: ModelRuntime, forOwner: boolean): ExtensionFactory {
  let asked = false
  const send = runtime.streamSimple.bind(runtime)
  runtime.streamSimple = (model, context, options) => {
    if (options?.cacheRetention) return send(model, context, options)
    const hour = findPiProvider(model.provider)?.hourCache
    asked =
      hour?.models.test(model.id) === true &&
      asksForAnHour(lastRequest(model, context.messages), Date.now(), forOwner)
    const sent = { ...context, messages: context.messages.map(unmarked) }
    if (!hour || !asked) return send(model, sent, options)
    return send(model, sent, {
      ...options,
      ...(hour.request
        ? { samplingParams: { ...options?.samplingParams, ...hour.request } }
        : { cacheRetention: 'long' }),
    })
  }
  return (pi) => {
    pi.on('message_end', (event) => {
      if (!asked || event.message.role !== 'assistant') return undefined
      return { message: { ...event.message, [FOR_AN_HOUR]: true } as AgentMessage }
    })
  }
}
