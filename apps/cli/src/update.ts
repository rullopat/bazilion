// Updating Bazilion (BAZ-113), the part that outlives the daemon.
//
// A daemon that was asked to update waits for its turns, writes `update.json` in the home and ends
// with UPDATE_EXIT_CODE. `bazilion dashboard`, which started it, then does what the installer does:
// it has npm install the release, starts Bazilion again and looks whether it answers.
//
// npm installs the release into a folder of its own beside the running one, so a download that
// fails changes nothing. Only then do the two change places. When the new release does not
// start, the previous one comes back: its folder is kept until the new one answers, and the
// database is put back as it was when the new release had already upgraded it.
//
// An update is over only when the new release has answered, or the previous one is back. One cut
// short before that (a power cut, Bazilion told to stop) leaves `update.json` saying how far it
// got, and the next `bazilion dashboard` goes on from there.
//
// This file must not load code late (a dynamic import, a module read on first use): while it
// works, the package it was loaded from is not at its place.

import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, sep } from 'node:path'
import { isUpdateFile, UPDATE_FILE, type UpdateFile, type Updater } from '@bazilion/api-types'
import { runningDaemonPid } from '../../daemon/src/lib/daemon-liveness.ts'
import { writeFileDurably } from '../../daemon/src/lib/durable-file.ts'

const INSTALLER_COMMAND = 'curl -fsSL https://bazilion.com/install.sh | bash'
const WINDOWS_INSTALLER_COMMAND = 'powershell -c "irm https://bazilion.com/install.ps1 | iex"'
const NPM_COMMAND = 'npm install -g bazilion@latest'
// Both in `node_modules`, under names npm leaves alone (it skips what starts with a dot).
const KEPT = '.bazilion-previous'
const STAGING = '.bazilion-next'
const ASIDE = '.bazilion-failed'
/**
 * How long a Bazilion that was told to stop may take before what is left of it is ended. The
 * daemon gives its own stop 30 seconds (apps/daemon/src/index.ts); the services have systemd
 * and launchd wait as long as this (linux-service.ts, mac-app.ts).
 */
export const STOP_MS = 60_000
/** How much of what npm or the new release said is kept for the person to read. */
const DETAIL_LINES = 30

/** Where this Bazilion is installed, and whether it can be replaced where it is. */
export interface Install {
  /**
   * `installer`: the one-line installer, with a Node.js of its own; `npm`: `npm install -g`;
   * `source`: a checkout of the repository; `other`: anything else (npx, another package manager).
   */
  kind: 'installer' | 'npm' | 'source' | 'other'
  /**
   * The package's folder, `<prefix>/lib/node_modules/bazilion` (on Windows
   * `<prefix>\\node_modules\\bazilion`), for the first two kinds.
   */
  packageDir: string | null
  /** npm's prefix: what `npm install --global --prefix` takes. */
  prefix: string | null
  /** The npm beside the Node.js that runs Bazilion. */
  npm: string | null
  node: string
  /** Why it cannot be replaced where it is; null when it can. */
  blocked: string | null
}

function canWrite(dir: string): boolean {
  try {
    accessSync(dir, constants.W_OK)
    return true
  } catch {
    return false
  }
}

function real(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** Read the install from where the CLI's entry file is and which Node.js runs it. */
export function describeInstall(
  entry: string = real(process.argv[1] ?? ''),
  node: string = process.execPath,
  platform: NodeJS.Platform = process.platform,
): Install {
  const windows = platform === 'win32'
  const none = { packageDir: null, prefix: null, npm: null, node }
  if (!entry.endsWith(join('dist', 'cli.js'))) {
    return {
      ...none,
      kind: 'source',
      blocked: 'It runs from a source checkout: update it with git.',
    }
  }
  const packageDir = dirname(dirname(entry))
  const modules = dirname(packageDir)
  // npm keeps a global package in `<prefix>/lib/node_modules`, on Windows in `<prefix>\node_modules`.
  const prefix = windows ? dirname(modules) : dirname(dirname(modules))
  if (
    basename(packageDir) !== 'bazilion' ||
    basename(modules) !== 'node_modules' ||
    (!windows && basename(dirname(modules)) !== 'lib')
  ) {
    const source = !entry.includes(`${sep}node_modules${sep}`)
    return {
      ...none,
      kind: source ? 'source' : 'other',
      blocked: source
        ? 'It runs from a source checkout: update it with git.'
        : `It was installed neither by the installer nor by npm install -g (it runs from ${packageDir}): update it the way you installed it.`,
    }
  }
  const npm = join(dirname(node), windows ? 'npm.cmd' : 'npm')
  const kind = real(node).startsWith(`${real(join(prefix, 'node'))}${sep}`) ? 'installer' : 'npm'
  const blocked = windows
    ? // Windows keeps a running program's files from being replaced, and the update swaps the
      // package's folder while the process that carries it out runs from it.
      'On Windows, in beta, Bazilion is not updated while it runs: stop it, then update it as you installed it.'
    : !existsSync(npm)
      ? `There is no npm beside the Node.js that runs it (${node}).`
      : !canWrite(modules) || !canWrite(packageDir)
        ? `The folder it is installed in (${modules}) cannot be written by you, so the update needs the rights it was installed with.`
        : null
  return { kind, packageDir, prefix, npm, node, blocked }
}

/** The command that updates this install by hand. */
export function manualCommand(
  install: Install,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (install.kind === 'installer') {
    return platform === 'win32' ? WINDOWS_INSTALLER_COMMAND : INSTALLER_COMMAND
  }
  if (install.kind === 'npm') return NPM_COMMAND
  return undefined
}

/**
 * What the daemon is told about how it is updated. `restarts` is whether the process that starts
 * it carries updates out, as `bazilion dashboard` does and `bazilion serve` does not.
 */
export function updaterFor(install: Install, restarts: boolean): Updater {
  const command = manualCommand(install)
  const why =
    install.blocked ??
    (restarts
      ? null
      : 'It was started with `bazilion serve`, which does not start Bazilion again: use `bazilion dashboard` to update from here.')
  return {
    inPlace: why === null,
    ...(why ? { why } : {}),
    ...(command ? { command } : {}),
    ...(install.kind === 'installer' ? { bringsNode: true } : {}),
  }
}

// ─── update.json ─────────────────────────────────────────────────────────

export function readUpdateFile(home: string): UpdateFile | null {
  const file = join(home, UPDATE_FILE)
  if (!existsSync(file)) return null
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return isUpdateFile(value) ? value : null
  } catch {
    return null
  }
}

/** Whole after a power cut too: what it says decides whether the previous release comes back. */
export function writeUpdateFile(home: string, value: UpdateFile): void {
  writeFileDurably(join(home, UPDATE_FILE), `${JSON.stringify(value, null, 2)}\n`)
}

// ─── The package ─────────────────────────────────────────────────────────

/** The previous release, kept in `node_modules` under a name npm leaves alone. */
function keptDir(install: Install): string {
  return join(dirname(install.packageDir ?? ''), KEPT)
}

/** A prefix of its own for npm to install the new release into, on the same disk. */
function stagingPrefix(install: Install): string {
  return join(dirname(install.packageDir ?? ''), STAGING)
}

/** Where a release that did not start goes while the previous one takes its place again. */
function asideDir(install: Install): string {
  return join(dirname(install.packageDir ?? ''), ASIDE)
}

/** A child's output, passed on to ours as it comes, with its last lines kept. */
export function follow(child: ChildProcess): { tail: () => string } {
  const lines: string[] = []
  let rest = ''
  const take = (chunk: Buffer, out: NodeJS.WriteStream) => {
    out.write(chunk)
    const parts = (rest + chunk.toString('utf8')).split('\n')
    rest = parts.pop() ?? ''
    lines.push(...parts.filter((line) => line.trim() !== ''))
    lines.splice(0, Math.max(0, lines.length - DETAIL_LINES))
  }
  child.stdout?.on('data', (chunk: Buffer) => take(chunk, process.stdout))
  child.stderr?.on('data', (chunk: Buffer) => take(chunk, process.stderr))
  return {
    tail: () => [...lines, ...(rest.trim() ? [rest] : [])].slice(-DETAIL_LINES).join('\n'),
  }
}

/**
 * Have npm install a release beside the running one, as the installer installs one. The running
 * release is not touched. Returns the folder of the installed package.
 */
export async function stageRelease(
  install: Install,
  version: string,
  stop?: AbortSignal,
): Promise<{ ok: true; dir: string } | { ok: false; said: string }> {
  if (!install.npm || !install.packageDir) {
    return { ok: false, said: 'this install cannot be replaced where it is' }
  }
  const prefix = stagingPrefix(install)
  rmSync(prefix, { recursive: true, force: true })
  const child = spawn(
    install.npm,
    [
      'install',
      '--global',
      '--prefix',
      prefix,
      '--no-fund',
      '--no-audit',
      '--loglevel=error',
      `bazilion@${version}`,
    ],
    {
      // npm is a script that asks for `node`: it gets the one that runs Bazilion.
      env: {
        ...process.env,
        PATH: `${dirname(install.node)}${delimiter}${process.env.PATH ?? ''}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      // A process group of its own, so that npm and what it runs (a package's install script)
      // can be stopped together.
      detached: true,
    },
  )
  const output = follow(child)
  // Bazilion told to stop meanwhile: npm stops too, and what it had installed is not used.
  const signal = (name: NodeJS.Signals): void => {
    if (child.pid === undefined) return
    try {
      process.kill(-child.pid, name)
    } catch {
      // Nothing of it is left.
    }
  }
  const end = (): void => signal('SIGTERM')
  if (stop?.aborted) end()
  stop?.addEventListener('abort', end, { once: true })
  // A process npm was starting as the stop came can miss it, and would hold npm's output open
  // for as long as it runs: once npm has ended, what is left of its group is ended too.
  child.on('exit', () => {
    if (stop?.aborted) signal('SIGKILL')
  })
  const code = await new Promise<number | null>((resolve) => {
    child.on('error', () => resolve(null))
    child.on('close', resolve)
  })
  stop?.removeEventListener('abort', end)
  const dir = join(prefix, 'lib', 'node_modules', 'bazilion')
  if (stop?.aborted || code !== 0 || !existsSync(join(dir, 'dist', 'cli.js'))) {
    rmSync(prefix, { recursive: true, force: true })
    return {
      ok: false,
      said: stop?.aborted
        ? 'Bazilion was told to stop'
        : code === 0
          ? 'the package npm installed has no dist/cli.js'
          : output.tail() || 'npm could not be run',
    }
  }
  return { ok: true, dir }
}

/**
 * The staged release takes the place of the running one, which is kept beside it. Two renames:
 * between them there is no Bazilion at its place, for as long as a rename takes.
 */
export function swapIn(install: Install, staged: string): void {
  if (!install.packageDir) throw new Error('this install has no package folder')
  rmSync(keptDir(install), { recursive: true, force: true })
  renameSync(install.packageDir, keptDir(install))
  try {
    renameSync(staged, install.packageDir)
  } catch (error) {
    renameSync(keptDir(install), install.packageDir)
    throw error
  } finally {
    rmSync(stagingPrefix(install), { recursive: true, force: true })
  }
}

/**
 * Put the release that was kept back, in place of the new one. Two renames, as in `swapIn`: the
 * new release is moved aside, not deleted where it is, so that a cut leaves a whole release at
 * its place. `dropLeftovers` deletes it afterwards.
 */
export function putBack(install: Install): void {
  if (!install.packageDir || !existsSync(keptDir(install))) return
  rmSync(asideDir(install), { recursive: true, force: true })
  if (existsSync(install.packageDir)) renameSync(install.packageDir, asideDir(install))
  renameSync(keptDir(install), install.packageDir)
}

/** Whether the previous release is still kept beside the one installed. */
export function hasKept(install: Install): boolean {
  return install.packageDir !== null && existsSync(keptDir(install))
}

/** What an update left beside the package: nothing of it is needed once the update is over. */
export function dropLeftovers(install: Install): void {
  if (!install.packageDir) return
  for (const dir of [keptDir(install), stagingPrefix(install), asideDir(install)]) {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ─── The database ────────────────────────────────────────────────────────

const COPY = /^bazilion-schema-(\d+)-.*\.db$/

/** The copies of the database that upgrades have kept in the home (core/db/schema.ts). */
export function databaseCopies(home: string): string[] {
  const dir = join(home, 'upgrades')
  return existsSync(dir) ? readdirSync(dir).filter((name) => COPY.test(name)) : []
}

/** The schema a copy was at, from its name. */
function schemaOf(copy: string): number {
  return Number(COPY.exec(copy)?.[1] ?? 0)
}

/**
 * The release that did not start had already upgraded the database, which the previous release
 * refuses: put back the copy that upgrade made first. The upgraded database is kept beside it.
 * Returns where, or null when the database had not been upgraded. No daemon may run meanwhile.
 *
 * `copiesBefore` is what `upgrades/` held before the release first started; without it (null)
 * the copy this update made cannot be told from earlier ones, and the database is left alone.
 */
export function putDatabaseBack(
  home: string,
  copiesBefore: readonly string[] | null,
  version: string,
): string | null {
  if (copiesBefore === null) return null
  const made = databaseCopies(home).filter((name) => !copiesBefore.includes(name))
  // The database from before the release's first upgrade: the copy at the lowest schema.
  const copy = made.sort((a, b) => schemaOf(a) - schemaOf(b) || a.localeCompare(b))[0]
  if (!copy) return null
  const database = join(home, 'bazilion.db')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const upgraded = join(home, 'upgrades', `bazilion-failed-update-${version}-${stamp}.db`)
  if (existsSync(database)) renameSync(database, upgraded)
  // What the new release wrote last may still be in these; they belong to its database.
  for (const suffix of ['-wal', '-shm']) {
    if (existsSync(`${database}${suffix}`))
      renameSync(`${database}${suffix}`, `${upgraded}${suffix}`)
  }
  renameSync(join(home, 'upgrades', copy), database)
  return upgraded
}

/**
 * A release that hangs may leave its daemon running after Bazilion was stopped. Nothing may hold
 * the home while the database is put back: end that daemon, and wait until it is gone.
 */
async function endDaemon(home: string): Promise<void> {
  for (let pid = runningDaemonPid(home); pid !== null; pid = runningDaemonPid(home)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch (error) {
      // Not ours to end: the pidfile names a process of someone else, so it is stale. Any
      // other error: gone between the look and the signal.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

// ─── Carrying an update out ──────────────────────────────────────────────

/** Bazilion started from the installed package. */
export interface Started {
  /**
   * How its start went. `yes`: the daemon and the web UI answer. `stopped`: it was told to stop
   * first, and ended without an error. `no`: it ended with one, or never answered.
   */
  answers: Promise<'yes' | 'no' | 'stopped'>
  /** The last lines it printed. */
  tail: () => string
  /** Ends it and what it started, and waits until all of it is gone. */
  stop: () => Promise<void>
}

export interface UpdateSteps<T extends Started> {
  home: string
  install: Install
  /** Start the Bazilion that is installed now. */
  start: () => T
  say: (line: string) => void
  /** Aborted when Bazilion is told to stop (a signal). */
  stop: AbortSignal
}

function shown(path: string): string {
  const home = homedir()
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

/** How an update ended, for the daemon to tell. */
function outcome(
  file: UpdateFile,
  state: 'done' | 'failed',
  message: string,
  detail?: string,
): UpdateFile {
  return {
    from: file.from,
    to: file.to,
    requestedAt: file.requestedAt,
    state,
    finishedAt: Date.now(),
    message,
    ...(detail ? { detail } : {}),
  }
}

/**
 * Install the release `update.json` asks for and start it. A Bazilion is started at the end and
 * returned: the new release, or the previous one; `update.json` says which, for the daemon to
 * tell. Null when Bazilion was told to stop meanwhile: nothing runs then.
 */
export async function carryOutUpdate<T extends Started>(steps: UpdateSteps<T>): Promise<T | null> {
  const { home, install, say, stop } = steps
  const request = readUpdateFile(home)
  if (request?.state !== 'requested') {
    say('update: the daemon asked for an update but left no request; starting Bazilion as it is')
    return steps.start()
  }
  const fail = (message: string, detail?: string): void => {
    say(`update: ${message}`)
    writeUpdateFile(home, outcome(request, 'failed', message, detail))
  }
  const notInstalled = `Bazilion ${request.to} could not be installed, so ${request.from} runs on.`

  say(`update: installing Bazilion ${request.to} (this is ${request.from})`)
  writeUpdateFile(home, { ...request, state: 'installing', by: process.pid })
  const staged = await stageRelease(install, request.to, stop)
  if (stop.aborted) {
    // Nothing was changed yet: the release that ran is still the one installed.
    fail(
      `The update to Bazilion ${request.to} was stopped before it was installed, so ${request.from} runs on.`,
    )
    return null
  }
  if (!staged.ok) {
    fail(notInstalled, staged.said)
    return steps.start()
  }
  try {
    swapIn(install, staged.dir)
  } catch (error) {
    fail(notInstalled, `the release could not be put in place: ${(error as Error).message}`)
    return steps.start()
  }
  return tryRelease(steps, {
    ...request,
    state: 'starting',
    by: process.pid,
    copies: databaseCopies(home),
  })
}

/**
 * Start the release that was just installed and look whether it answers; put the previous one
 * back when it does not. `file` is what `update.json` says meanwhile: an update cut short here
 * is gone on with from it (`unfinishedUpdate`).
 */
export async function tryRelease<T extends Started>(
  steps: UpdateSteps<T>,
  file: UpdateFile,
): Promise<T | null> {
  const { home, install, say, stop } = steps
  say(`update: starting Bazilion ${file.to}`)
  writeUpdateFile(home, file)
  const started = steps.start()
  const how = await started.answers
  // A signal that ended it reached this process as well: it is handled before this decides.
  await new Promise((resolve) => setImmediate(resolve))
  if (stop.aborted || how === 'stopped') {
    // Told to stop before it had answered, so whether it starts is not known. The previous
    // release stays kept, and the next start goes on from here.
    await started.stop()
    say(`update: stopped before Bazilion ${file.to} had answered; the next start goes on with it`)
    return null
  }
  if (how === 'yes') {
    const message = `Bazilion was updated from ${file.from} to ${file.to}.`
    say(`update: ${message}`)
    writeUpdateFile(home, outcome(file, 'done', message))
    dropLeftovers(install)
    return started
  }

  const said = started.tail()
  await started.stop()
  await endDaemon(home)
  // The database first. A cut after it leaves the new release with the database from before its
  // upgrade, and the next start goes on from there; the other order would leave the previous
  // release with a database it refuses.
  const upgraded = putDatabaseBack(home, file.copies ?? null, file.to)
  putBack(install)
  const message = upgraded
    ? `Bazilion ${file.to} did not start, so ${file.from} is back, with the database as it was before the update. The database ${file.to} had upgraded is kept at ${shown(upgraded)}.`
    : `Bazilion ${file.to} did not start, so ${file.from} is back.`
  say(`update: ${message}`)
  writeUpdateFile(home, outcome(file, 'failed', message, said))
  dropLeftovers(install)
  return stop.aborted ? null : steps.start()
}

/** What a process runs, as the system tells it; null when that cannot be read. */
function commandOf(pid: number): string | null {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ')
  } catch {
    // No /proc (macOS), or the process is gone.
  }
  const ps = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' })
  return ps.status === 0 && ps.stdout.trim() !== '' ? ps.stdout : null
}

/** Bazilion's CLI, however it was started (the package, its command, the sources), told to `dashboard`. */
const DASHBOARD = /(?:^|[\s/])(?:cli\.js|bazilion|index\.ts)\s+dashboard(?:\s|$)/

/**
 * Whether the `bazilion dashboard` an update names as carrying it out still runs. After a
 * restart of the computer its number may be another process's, so what that process runs is
 * looked at too. When it cannot be told, it counts as gone: a start is never refused wrongly.
 */
function stillCarriedOut(pid: number | undefined): boolean {
  if (pid === undefined || pid === process.pid) return false
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  return DASHBOARD.test(commandOf(pid) ?? '')
}

/**
 * Called when `bazilion dashboard` starts, with the release it is: an update that was cut short
 * (a power cut, Bazilion told to stop) left `update.json` on its way.
 *
 * - The release asked for is installed and the previous one is still kept: whether it starts
 *   was never seen. What is returned goes to `tryRelease`, which finds out.
 * - The release asked for is installed and nothing is kept: the update is done.
 * - Another release is installed: the update did not happen, and `update.json` says so.
 *
 * Null when there is nothing to go on with. Throws while another `bazilion dashboard` is still
 * carrying the update out.
 */
export function unfinishedUpdate(
  home: string,
  install: Install,
  running: string,
): UpdateFile | null {
  const file = readUpdateFile(home)
  // There, but not read: the previous release it kept stays, for what the file would have said.
  if (!file && existsSync(join(home, UPDATE_FILE))) {
    console.warn(
      `${join(home, UPDATE_FILE)} cannot be read: the release from before the last update is kept`,
    )
    return null
  }
  if (!file || file.state === 'done' || file.state === 'failed') {
    dropLeftovers(install)
    return null
  }
  if (stillCarriedOut(file.by)) {
    throw new Error(
      `Bazilion is being updated to ${file.to} by another \`bazilion dashboard\` (process ${file.by}). Start it again when that is over.`,
    )
  }
  if (running === file.to && hasKept(install)) {
    return {
      ...file,
      state: 'starting',
      by: process.pid,
      // Cut short before the release first started: what is there now was there before it.
      copies: file.state === 'starting' ? file.copies : databaseCopies(home),
    }
  }
  if (running === file.to) {
    const message = `Bazilion was updated from ${file.from} to ${file.to}.`
    writeUpdateFile(home, outcome(file, 'done', message))
  } else {
    const message = `The update to Bazilion ${file.to} was interrupted, so ${running} runs on.`
    writeUpdateFile(home, outcome(file, 'failed', message))
  }
  dropLeftovers(install)
  return null
}
