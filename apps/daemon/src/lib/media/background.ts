// Videos, and pictures, music or sound asked for in the background (BAZ-095): made past the end of
// the turn that asked, until the provider says it is done or failed, and then saved; the Agent is
// woken in the conversation it asked in. No clock of Bazilion's ends a video or a sound (a hosted
// picture has its own deadline): the daemon stopping does (`stopAllMedia`), and an update waits
// for them as it waits for turns (`runningMediaTotal`).
//
// Each has a record in its Agent's folder (`media/<id>.json`) from the moment it starts until its
// Agent has been told how it went, so that a daemon that stopped meanwhile tells it at the next
// start (`recoverMedia`): that it was not made, or what was saved before the stop.

import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { Paths } from '../../core/paths.ts'
import { signalLiveChange } from '../live-signal.ts'
import { queueWake } from '../wakes.ts'

/** What the Agent is told when it ended: the wake's title and text. */
export interface MediaNews {
  summary: string
  text: string
}

interface MediaRecord {
  /** The file's name in `media/`. */
  file: string
  /** The wake's id: `video:<tool call id>`. */
  wake: string
  agentId: string
  conversationId: string
  /** Asked for in a turn of a conversation with the owner (`Wake.forOwner`). */
  forOwner: boolean
  /** "video", "picture", "music" or "sound". */
  what: string
  model: string
  startedAt: number
  /** Once it ended: what its Agent is told, until it has been. */
  news?: MediaNews
}

const KEY = Symbol.for('bazilion.media.background')

/** What is being made now, by record file: each one's stop. */
function making(): Map<string, AbortController> {
  const holder = globalThis as unknown as Record<symbol, Map<string, AbortController> | undefined>
  holder[KEY] ??= new Map()
  return holder[KEY]
}

const mediaDir = (paths: Paths, agentId: string) => join(paths.agentDir(agentId), 'media')

function save(paths: Paths, record: MediaRecord): void {
  const dir = mediaDir(paths, record.agentId)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, record.file)
  writeFileSync(`${file}.tmp`, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}

function forget(paths: Paths, record: MediaRecord): void {
  rmSync(join(mediaDir(paths, record.agentId), record.file), { force: true })
}

/** Wake the Agent with what it is told; the record goes once its turn has started. */
function tell(paths: Paths, record: MediaRecord, news: MediaNews): void {
  queueWake({
    id: record.wake,
    agentId: record.agentId,
    conversationId: record.conversationId,
    forOwner: record.forOwner,
    summary: news.summary,
    text: news.text,
    at: Date.now(),
    onFired: () => forget(paths, record),
  })
}

export interface BackgroundMedia<T> {
  paths: Paths
  /** The wake's id, unique to the tool call: `video:<tool call id>`. */
  wake: string
  agentId: string
  conversationId: string
  forOwner: boolean
  what: string
  model: string
  /** Make it; `signal` aborts when the daemon stops. */
  make(signal: AbortSignal): Promise<T>
  /** What the Agent is told once it is saved, or once it failed. */
  done(made: T): MediaNews
  failed(error: unknown): MediaNews
}

/** Make something in the background, past the end of the turn; its Agent is told how it went. */
export function makeInBackground<T>(job: BackgroundMedia<T>): void {
  const record: MediaRecord = {
    file: `${randomUUID()}.json`,
    wake: job.wake,
    agentId: job.agentId,
    conversationId: job.conversationId,
    forOwner: job.forOwner,
    what: job.what,
    model: job.model,
    startedAt: Date.now(),
  }
  save(job.paths, record)
  const stop = new AbortController()
  making().set(record.file, stop)
  signalLiveChange()
  const end = (news: MediaNews | null) => {
    making().delete(record.file)
    signalLiveChange()
    // Stopped with the daemon: the record stays as it is, and the next start says so.
    if (!news) return
    const ended = { ...record, news }
    try {
      save(job.paths, ended)
    } catch {
      // The Agent is told all the same; only a stop before its turn would forget it.
    }
    tell(job.paths, ended, news)
  }
  void job
    .make(stop.signal)
    .then(job.done)
    .then(
      (news) => end(news),
      (error: unknown) => end(stop.signal.aborted ? null : job.failed(error)),
    )
}

/** How many pictures, videos and sounds are being made now: an update waits for them. */
export function runningMediaTotal(): number {
  return making().size
}

/** The daemon is stopping: what is being made is given up, and the next start tells its Agents. */
export function stopAllMedia(): void {
  for (const stop of making().values()) stop.abort(new Error('Bazilion stopped'))
}

/** What the Agent is told of something the daemon stopped before it was made. */
function stoppedNews(record: MediaRecord): MediaNews {
  return {
    summary: `The ${record.what} you asked for was not made`,
    text: `Bazilion stopped while ${record.model} was still making the ${record.what}, so it was not saved. Tell the user, and make it again only if it is still wanted.`,
  }
}

/**
 * At startup: every record a previous daemon left wakes its Agent, with what was saved or with
 * the news that it was not made.
 */
export function recoverMedia(paths: Paths): void {
  if (!existsSync(paths.agentsDir)) return
  for (const agentId of readdirSync(paths.agentsDir)) {
    const dir = mediaDir(paths, agentId)
    if (!existsSync(dir)) continue
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue
      let record: MediaRecord
      try {
        record = JSON.parse(readFileSync(join(dir, name), 'utf8')) as MediaRecord
      } catch {
        continue
      }
      if (record.file !== name || record.agentId !== agentId || making().has(name)) continue
      tell(paths, record, record.news ?? stoppedNews(record))
    }
  }
}
