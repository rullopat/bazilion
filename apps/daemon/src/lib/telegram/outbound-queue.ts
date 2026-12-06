// Per-supergroup outbound queue.
//
// What the bot posts or changes in the group (replies, files, prompts, edits, the answers to
// commands, new topics and topic renames, reactions) goes through here, one call at a time per
// chat, at the pace Telegram gives bots in its FAQ
// (https://core.telegram.org/bots/faq#my-bot-is-hitting-limits-how-do-i-avoid-this): no more
// than one message a second in a chat, and no more than 20 messages a minute in a group.
//
// A 429 (Too Many Requests) means Telegram's flood control holds the chat: nothing more goes out
// until the `retry_after` it gives has passed, and the call that got it goes again first. It is
// never dropped. A call that fails any other way rejects to its caller.
//
// Verbose lines and reactions (`background`) give way: a waiting reply, prompt, file, edit or
// answer goes first, and they take at most an even share of the group's minute (one every
// 60 s / 20 = 3 s), so they alone never keep a reply waiting longer than that for a place in the
// group's budget.

/** How fast the bot may post: Telegram's limits, given in the FAQ above. */
interface OutboundPace {
  /** One message a second in a single chat. */
  chatIntervalMs: number
  /** No more than `groupLimit` messages in any `windowMs` in the same group. */
  windowMs: number
  groupLimit: number
}

const TELEGRAM_PACE: OutboundPace = { chatIntervalMs: 1_000, windowMs: 60_000, groupLimit: 20 }

let pace: OutboundPace = TELEGRAM_PACE

interface Job {
  run: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  background: boolean
}

interface ChatQueue {
  foreground: Job[]
  background: Job[]
  /** When each call of the last window ended. */
  sent: number[]
  /** Until when a 429 holds the chat. */
  heldUntil: number
  pumping: boolean
  /** Ends the pump's wait early, so a call that just came is weighed at once. */
  wake: (() => void) | null
}

/** A call still waiting when the bot stopped: it was never made. */
export class OutboundDropped extends Error {
  constructor() {
    super('The Telegram bot stopped before this was sent')
    this.name = 'OutboundDropped'
  }
}

const _queues = new Map<number, ChatQueue>()

function getQueue(chatId: number): ChatQueue {
  let q = _queues.get(chatId)
  if (!q) {
    q = { foreground: [], background: [], sent: [], heldUntil: 0, pumping: false, wake: null }
    _queues.set(chatId, q)
  }
  return q
}

/**
 * Queue an outbound Telegram API call against a chat. Resolves with what `fn` returned; rejects
 * with its error, except a 429, after which it is made again once Telegram allows.
 *
 *   await enqueueOutbound(chatId, () => bot.api.sendMessage(chatId, body, opts))
 *
 * Calls for the same chat run one at a time, in the order they were queued, verbose lines and
 * reactions (`background: true`) after every other call that waits.
 */
export function enqueueOutbound<T>(
  chatId: number,
  fn: () => Promise<T>,
  opts: { background?: boolean } = {},
): Promise<T> {
  const q = getQueue(chatId)
  return new Promise<T>((resolve, reject) => {
    const job: Job = {
      run: fn,
      resolve: resolve as (value: unknown) => void,
      reject,
      background: opts.background === true,
    }
    ;(job.background ? q.background : q.foreground).push(job)
    if (q.pumping) q.wake?.()
    else void pump(q)
  })
}

/** Forget every call still waiting, because the bot stopped: each rejects with OutboundDropped. */
export function dropWaitingOutbound(): void {
  for (const q of _queues.values()) {
    const waiting = [...q.foreground, ...q.background]
    q.foreground.length = 0
    q.background.length = 0
    q.wake?.()
    for (const job of waiting) job.reject(new OutboundDropped())
  }
}

const _idleWaiters: Array<() => void> = []

/** Resolves once nothing is waiting to be sent, or being sent, in any chat. */
export function outboundSent(): Promise<void> {
  if (![..._queues.values()].some((q) => q.pumping)) return Promise.resolve()
  return new Promise((resolve) => _idleWaiters.push(resolve))
}

async function pump(q: ChatQueue): Promise<void> {
  q.pumping = true
  try {
    for (;;) {
      const background = q.foreground.length === 0
      const list = background ? q.background : q.foreground
      if (list.length === 0) return
      const wait = waitBeforeNext(q, background, Date.now())
      if (wait > 0) {
        await rest(q, wait)
        continue // a reply may have come meanwhile; weigh again
      }
      const job = list.shift()
      if (!job) continue
      try {
        const value = await job.run()
        q.sent.push(Date.now())
        job.resolve(value)
      } catch (error) {
        const retryAfterMs = floodWaitMs(error)
        if (retryAfterMs === null) {
          q.sent.push(Date.now())
          job.reject(error)
        } else {
          console.warn(
            `telegram outbound: 429, sending again in ${Math.ceil(retryAfterMs / 1000)}s`,
          )
          q.heldUntil = Date.now() + retryAfterMs
          list.unshift(job)
        }
      }
    }
  } finally {
    q.pumping = false
    q.wake = null
    if (![..._queues.values()].some((other) => other.pumping))
      for (const resolve of _idleWaiters.splice(0)) resolve()
  }
}

/** How long the next call must wait for Telegram's limits; 0 when it may go now. */
function waitBeforeNext(q: ChatQueue, background: boolean, now: number): number {
  while (q.sent.length > 0 && (q.sent[0] ?? 0) <= now - pace.windowMs) q.sent.shift()
  let at = q.heldUntil
  const last = q.sent.at(-1)
  if (last !== undefined) {
    at = Math.max(at, last + pace.chatIntervalMs)
    if (background) at = Math.max(at, last + pace.windowMs / pace.groupLimit)
  }
  if (q.sent.length >= pace.groupLimit) {
    const oldest = q.sent[q.sent.length - pace.groupLimit] ?? now
    at = Math.max(at, oldest + pace.windowMs)
  }
  return at - now
}

function rest(q: ChatQueue, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      q.wake = null
      resolve()
    }
    const timer = setTimeout(done, ms)
    q.wake = done
  })
}

/**
 * The wait a 429 asks for, or null for any other error. The Bot API gives it in seconds as
 * `parameters.retry_after`, which grammY keeps on its GrammyError. Without one, the chat waits
 * out the group's minute.
 */
function floodWaitMs(e: unknown): number | null {
  if (!e || typeof e !== 'object') return null
  const shaped = e as {
    error_code?: number
    parameters?: { retry_after?: number }
    message?: string
  }
  const tooMany =
    shaped.error_code === 429 ||
    (typeof shaped.message === 'string' && /too many requests/i.test(shaped.message))
  if (!tooMany) return null
  const retryAfter = shaped.parameters?.retry_after
  return typeof retryAfter === 'number' ? retryAfter * 1000 : pace.windowMs
}

/** True for a 429: a call that fails with it inside a queued call is made again by the queue. */
export function isFloodWait(e: unknown): boolean {
  return floodWaitMs(e) !== null
}

/**
 * Test helper: forget every queue so tests start clean. What still waits is left unsettled rather
 * than rejected, as a test may not be listening any more. `paced: false` keeps the order of the
 * calls without Telegram's pace, for tests about something else than the pace.
 */
export function _resetOutboundQueueForTest(opts: { paced?: boolean } = {}): void {
  for (const q of _queues.values()) {
    q.foreground.length = 0
    q.background.length = 0
    q.wake?.()
  }
  _queues.clear()
  pace =
    opts.paced === false
      ? { chatIntervalMs: 0, windowMs: TELEGRAM_PACE.windowMs, groupLimit: Infinity }
      : TELEGRAM_PACE
}
