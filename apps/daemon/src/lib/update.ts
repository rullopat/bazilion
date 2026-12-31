// Updating Bazilion (BAZ-113): which release is out, and the update on its way.
//
// - The check. Once the daemon listens, and once a day after, it asks the npm registry for the
//   latest `bazilion` release; the BAZILION_UPDATE_CHECK setting stops that. The registry is
//   npm's own unless `npm_config_registry` names another, which npm then installs from too.
// - The update. `startUpdate` waits until no turn runs or is about to and no picture, video or
//   sound is being made, writes `update.json` in the home and has the daemon end with UPDATE_EXIT_CODE. The process that started the daemon (`bazilion
//   dashboard`) installs the release, starts Bazilion again and puts the previous release back
//   when the new one does not start; the daemon that then runs reads how it went from that file.
//
// The daemon installs nothing itself: only a process that outlives it can put a release back.

import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  compareReleases,
  isReleaseVersion,
  isUpdateFile,
  type LiveUpdateEvent,
  nodeSatisfies,
  parseUpdater,
  UPDATE_FILE,
  type UpdateFile,
  type UpdateOutcome,
  type UpdatePhase,
  type Updater,
  type UpdateStatus,
  WHATS_NEW_URL,
} from '@bazilion/api-types'
import { DomainError } from '../core/errors.ts'
import { findFieldByEnvVar, openConfig } from '../core/index.ts'
import { activeTurnCount, yieldingHoldCount } from './agent-cancel.ts'
import { getCtx } from './ctx.ts'
import { turnsWaitingForOwner } from './cut-turns.ts'
import { writeFileDurably } from './durable-file.ts'
import { runningHelpersTotal } from './helpers.ts'
import { runningJobsTotal } from './jobs.ts'
import { onLiveChange, signalLiveChange } from './live-signal.ts'
import { runningMediaTotal } from './media/background.ts'
import { wakesDue } from './scheduler.ts'
import { effectiveValue } from './setting-fields.ts'
import { BAZILION_VERSION } from './version.ts'

export const UPDATE_CHECK_SETTING = 'BAZILION_UPDATE_CHECK'
const DAY_MS = 24 * 60 * 60 * 1_000
/** A registry that has not answered by then is taken as unreachable; the next check asks again. */
const CHECK_TIMEOUT_MS = 30_000

interface State {
  /** UpdateStatus.revision: the time this daemon started, then one more for each change. */
  revision: number
  latest: string | null
  /** The `engines.node` of `latest`. */
  latestNode: string | null
  checkedAt: number | null
  checkError: string | null
  checking: Promise<void> | null
  phase: UpdatePhase
  target: string | null
  /** Ends the wait for running turns. */
  stopWaiting: (() => void) | null
  timer: NodeJS.Timeout | null
  /** Ends this daemon so that whoever started it installs the release in `update.json`. */
  restart: (() => void) | null
}

const KEY = Symbol.for('bazilion.update.state')

/** One state per process, pinned like the turn registry so a split bundle still shares it. */
function state(): State {
  const holder = globalThis as unknown as Record<symbol, State | undefined>
  holder[KEY] ??= {
    revision: Date.now(),
    latest: null,
    latestNode: null,
    checkedAt: null,
    checkError: null,
    checking: null,
    phase: 'idle',
    target: null,
    stopWaiting: null,
    timer: null,
    restart: null,
  }
  return holder[KEY]
}

/** Something the status says changed: later answers count as newer, and the live feed looks. */
function changed(): void {
  state().revision++
  signalLiveChange()
}

/** npm reads the name in either case; a registry named only in an `.npmrc` is not seen here. */
function registry(): string {
  return (
    process.env.npm_config_registry?.trim() ||
    process.env.NPM_CONFIG_REGISTRY?.trim() ||
    'https://registry.npmjs.org'
  ).replace(/\/+$/, '')
}

/**
 * The turns an update waits for: those that run, helpers, and the wakes that are about to
 * become a turn (what a helper or a job has to tell its Agent). Not a turn that only waits for
 * the owner: what it asked is kept, and its answer goes on with the turn after the update
 * (lib/cut-turns.ts), so the owner need not answer first, and an update never waits for them.
 * Nor work that holds an Agent and that nobody asked for (a summary made ahead of time): the
 * stop gives it up.
 */
function turnsToWaitFor(): number {
  return (
    Math.max(0, activeTurnCount() - turnsWaitingForOwner() - yieldingHoldCount()) +
    runningHelpersTotal() +
    wakesDue()
  )
}

/** Whether the update still waits: for turns, or for pictures, videos and sounds being made. */
function busy(): boolean {
  return turnsToWaitFor() + runningMediaTotal() > 0
}

/** How this install is updated: what the process that started the daemon said, if one did. */
export function updater(): Updater {
  return (
    parseUpdater(process.env.BAZILION_UPDATER) ?? {
      inPlace: false,
      why: 'This Bazilion was not started by `bazilion dashboard`, which is what installs a release and starts Bazilion again.',
    }
  )
}

/**
 * Whether Bazilion looks for new releases by itself, and whether the daemon's own environment
 * says so (it wins over the stored setting, as for every setting).
 */
function checkSetting(): { checks: boolean; fromEnvironment: boolean } {
  const field = findFieldByEnvVar(UPDATE_CHECK_SETTING)
  const fromEnvironment = process.env[UPDATE_CHECK_SETTING]?.trim()
  const raw = fromEnvironment || openConfig(getCtx().db).get(UPDATE_CHECK_SETTING) || ''
  return {
    checks: field?.input ? effectiveValue(field.input, raw) === 'true' : true,
    fromEnvironment: Boolean(fromEnvironment),
  }
}

/** Ask the registry which release is the latest. It never throws: a failure is in the status. */
export function checkForRelease(): Promise<void> {
  const current = state()
  current.checking ??= (async () => {
    try {
      const response = await fetch(`${registry()}/bazilion/latest`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      })
      if (!response.ok) throw new Error(`the registry answered ${response.status}`)
      const release = (await response.json()) as { version?: unknown; engines?: { node?: unknown } }
      if (!isReleaseVersion(release.version)) {
        throw new Error('the registry named no release')
      }
      current.latest = release.version
      current.latestNode = typeof release.engines?.node === 'string' ? release.engines.node : null
      current.checkError = null
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      current.checkError =
        error instanceof Error && error.name === 'TimeoutError'
          ? 'the registry did not answer'
          : reason
    } finally {
      current.checkedAt = Date.now()
      current.checking = null
      changed()
    }
  })()
  return current.checking
}

function updateFile(): string {
  return join(getCtx().paths.home, UPDATE_FILE)
}

function readUpdateFile(): UpdateFile | null {
  const file = updateFile()
  if (!existsSync(file)) return null
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return isUpdateFile(value) ? value : null
  } catch {
    return null
  }
}

/** Whole after a power cut too, as the dashboard writes it (`writeFileDurably`). */
function writeUpdateFile(value: UpdateFile): void {
  writeFileDurably(updateFile(), `${JSON.stringify(value, null, 2)}\n`)
}

function isOutcome(file: UpdateFile): boolean {
  return file.state === 'done' || file.state === 'failed'
}

/** How the last update ended, until it is dismissed. An update still on its way is none yet. */
function outcomeOf(file: UpdateFile | null): UpdateOutcome | null {
  if (!file || file.seen || !isOutcome(file)) return null
  return {
    from: file.from,
    to: file.to,
    at: file.finishedAt ?? file.requestedAt,
    ok: file.state === 'done',
    message:
      file.message ??
      (file.state === 'done'
        ? `Bazilion was updated from ${file.from} to ${file.to}.`
        : `The update to ${file.to} failed.`),
    ...(file.detail ? { detail: file.detail } : {}),
  }
}

/**
 * An update is on its way: asked for here, or left in the home by whoever carries it out, until
 * `update.json` says how it went. True also for a daemon that cannot update itself (one started
 * with `bazilion serve` on a home whose update was cut short).
 */
export function updateUnfinished(): boolean {
  if (state().phase !== 'idle') return true
  const file = readUpdateFile()
  return file !== null && !isOutcome(file)
}

/** The outcome has been read: it is not shown again. */
export function dismissOutcome(): void {
  const file = readUpdateFile()
  if (file && isOutcome(file)) {
    rmSync(updateFile(), { force: true })
    changed()
  }
}

export function updateStatus(): UpdateStatus {
  const current = state()
  const setting = checkSetting()
  // Switched on since the daemon started, or never asked yet: ask now, without waiting for it.
  if (setting.checks && current.checkedAt === null && current.timer) void checkForRelease()
  const available = current.latest !== null && compareReleases(current.latest, BAZILION_VERSION) > 0
  const how = updater()
  // A daemon started for an update is watched by whoever started it until the web UI answers
  // too: until `update.json` says how it went, the update is still on its way.
  const file = readUpdateFile()
  const onItsWay =
    current.phase === 'idle' && how.inPlace && file !== null && !isOutcome(file) ? file.to : null
  return {
    revision: current.revision,
    current: BAZILION_VERSION,
    latest: current.latest,
    available,
    checks: setting.checks,
    checksFromEnvironment: setting.fromEnvironment,
    checkedAt: current.checkedAt,
    checkError: current.checkError,
    needsNode:
      available && current.latestNode && !nodeSatisfies(process.versions.node, current.latestNode)
        ? current.latestNode
        : null,
    updater: how,
    phase: onItsWay ? 'restarting' : current.phase,
    target: onItsWay ?? current.target,
    running: { turns: turnsToWaitFor(), media: runningMediaTotal(), jobs: runningJobsTotal() },
    last: outcomeOf(file),
    whatsNew: WHATS_NEW_URL,
  }
}

export function readLiveUpdate(): LiveUpdateEvent {
  return { type: 'update', status: updateStatus() }
}

/**
 * Update to `version`, which must be the release the last check found. It waits for the running
 * turns and for the pictures, videos and sounds being made, which a provider bills whether or not
 * they are saved; background jobs stop with the daemon, as at any restart.
 */
export function startUpdate(version: string): UpdateStatus {
  const current = state()
  const status = updateStatus()
  if (status.phase !== 'idle') {
    if (status.target === version) return status
    throw new DomainError(409, `Bazilion is already updating to ${status.target}.`)
  }
  if (!status.updater.inPlace) {
    throw new DomainError(
      409,
      `This install cannot update itself. ${status.updater.why ?? ''}`.trim(),
      'update_by_hand',
    )
  }
  if (!status.available || status.latest === null) {
    throw new DomainError(409, 'No newer release is known: look for one first.')
  }
  if (version !== status.latest) {
    throw new DomainError(
      409,
      `Bazilion ${status.latest} is the newest release now, not ${version}. Look at it first.`,
      'update_changed',
    )
  }
  if (status.needsNode) {
    throw new DomainError(
      409,
      `Bazilion ${status.latest} needs Node.js ${status.needsNode}; this install runs ${process.versions.node}.`,
      'update_needs_node',
    )
  }
  if (!current.restart) throw new DomainError(409, 'The daemon is not ready to restart yet.')

  current.phase = 'waiting'
  current.target = version
  changed()
  return updateStatus()
}

/**
 * Go on with the update `startUpdate` accepted: as soon as no turn runs, write the request and
 * end the daemon. Called once the answer to the request has left, so that whoever asked hears
 * that the update began before the daemon is gone.
 */
export function proceedWhenIdle(): void {
  const current = state()
  if (current.phase !== 'waiting' || current.stopWaiting) return
  const whenIdle = () => {
    const version = current.target
    if (current.phase !== 'waiting' || version === null) return
    if (busy()) return
    current.stopWaiting?.()
    current.stopWaiting = null
    try {
      writeUpdateFile({
        from: BAZILION_VERSION,
        to: version,
        requestedAt: Date.now(),
        state: 'requested',
      })
    } catch (error) {
      // Nothing was asked of whoever started the daemon: Bazilion runs on as it is.
      current.phase = 'idle'
      current.target = null
      changed()
      console.error(
        `update: ${updateFile()} could not be written, so nothing is updated: ${error instanceof Error ? error.message : error}`,
      )
      return
    }
    current.phase = 'restarting'
    changed()
    console.log(`bazilion is updating from ${BAZILION_VERSION} to ${version}`)
    // In this same step, so that no turn starts between the look above and the stop.
    current.restart?.()
  }
  // A turn ending raises the live signal; so does one starting, which just leaves this waiting.
  current.stopWaiting = onLiveChange(whenIdle)
  whenIdle()
}

/** Give up an update that still waits for turns. One that is restarting cannot be stopped. */
export function cancelUpdate(): UpdateStatus {
  const current = state()
  if (current.phase === 'restarting') {
    throw new DomainError(409, 'Bazilion is restarting for the update already.')
  }
  current.stopWaiting?.()
  current.stopWaiting = null
  current.phase = 'idle'
  current.target = null
  changed()
  return updateStatus()
}

/** Start looking for releases; `restart` ends the daemon for an update. */
export function startUpdates(restart: () => void): void {
  const current = state()
  current.restart = restart
  const look = () => {
    try {
      if (checkSetting().checks) void checkForRelease()
    } catch (error) {
      console.warn(`updates: ${error instanceof Error ? error.message : error}`)
    }
  }
  current.timer = setInterval(look, DAY_MS)
  current.timer.unref()
  look()
}

export function stopUpdates(): void {
  const current = state()
  if (current.timer) clearInterval(current.timer)
  current.timer = null
  current.stopWaiting?.()
  current.stopWaiting = null
}

/** Test-only. */
export function _resetUpdatesForTest(): void {
  stopUpdates()
  const holder = globalThis as unknown as Record<symbol, State | undefined>
  holder[KEY] = undefined
}
