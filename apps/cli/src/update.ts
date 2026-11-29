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
// This file must not load code late (a dynamic import, a module read on first use): while it
// works, the package it was loaded from is not at its place.

import { type ChildProcess, spawn } from 'node:child_process'
import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, sep } from 'node:path'
import { isUpdateFile, UPDATE_FILE, type UpdateFile, type Updater } from '@bazilion/api-types'
import { runningDaemonPid } from '../../daemon/src/lib/daemon-liveness.ts'

const INSTALLER_COMMAND = 'curl -fsSL https://bazilion.com/install.sh | bash'
const NPM_COMMAND = 'npm install -g bazilion@latest'
// Both in `node_modules`, under names npm leaves alone (it skips what starts with a dot).
const KEPT = '.bazilion-previous'
const STAGING = '.bazilion-next'
/** How much of what npm or the new release said is kept for the person to read. */
const DETAIL_LINES = 30

/** Where this Bazilion is installed, and whether it can be replaced where it is. */
export interface Install {
  /**
   * `installer`: the one-line installer, with a Node.js of its own; `npm`: `npm install -g`;
   * `source`: a checkout of the repository; `other`: anything else (npx, another package manager).
   */
  kind: 'installer' | 'npm' | 'source' | 'other'
  /** The package's folder, `<prefix>/lib/node_modules/bazilion`, for the first two kinds. */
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
): Install {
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
  const lib = dirname(modules)
  if (
    basename(packageDir) !== 'bazilion' ||
    basename(modules) !== 'node_modules' ||
    basename(lib) !== 'lib'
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
  const prefix = dirname(lib)
  const npm = join(dirname(node), 'npm')
  const kind = real(node).startsWith(`${real(join(prefix, 'node'))}/`) ? 'installer' : 'npm'
  const blocked = !existsSync(npm)
    ? `There is no npm beside the Node.js that runs it (${node}).`
    : !canWrite(modules) || !canWrite(packageDir)
      ? `The folder it is installed in (${modules}) cannot be written by you, so the update needs the rights it was installed with.`
      : null
  return { kind, packageDir, prefix, npm, node, blocked }
}

/** The command that updates this install by hand. */
export function manualCommand(install: Install): string | undefined {
  if (install.kind === 'installer') return INSTALLER_COMMAND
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

/** Written beside its place and renamed, so the daemon never reads half a file. */
export function writeUpdateFile(home: string, value: UpdateFile): void {
  const file = join(home, UPDATE_FILE)
  const partial = `${file}.${process.pid}.partial`
  writeFileSync(partial, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  renameSync(partial, file)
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
    },
  )
  const output = follow(child)
  const code = await new Promise<number | null>((resolve) => {
    child.on('error', () => resolve(null))
    child.on('close', resolve)
  })
  const dir = join(prefix, 'lib', 'node_modules', 'bazilion')
  if (code !== 0 || !existsSync(join(dir, 'dist', 'cli.js'))) {
    rmSync(prefix, { recursive: true, force: true })
    return {
      ok: false,
      said:
        code === 0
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

/** Put the release that was kept back, in place of the new one. */
export function putBack(install: Install): void {
  if (!install.packageDir || !existsSync(keptDir(install))) return
  rmSync(install.packageDir, { recursive: true, force: true })
  renameSync(keptDir(install), install.packageDir)
}

/** The new release runs: the previous one is no longer needed. */
export function dropKept(install: Install): void {
  if (!install.packageDir) return
  rmSync(keptDir(install), { recursive: true, force: true })
  rmSync(stagingPrefix(install), { recursive: true, force: true })
}

// ─── The database ────────────────────────────────────────────────────────

const COPY = /^bazilion-schema-\d+-.*\.db$/

/** The copies of the database that upgrades have kept in the home (core/db/schema.ts). */
export function databaseCopies(home: string): string[] {
  const dir = join(home, 'upgrades')
  return existsSync(dir) ? readdirSync(dir).filter((name) => COPY.test(name)) : []
}

/**
 * The release that did not start had already upgraded the database, which the previous release
 * refuses: put back the copy that upgrade made first. The upgraded database is kept beside it.
 * Returns where, or null when the database had not been upgraded. No daemon may run meanwhile.
 */
export function putDatabaseBack(
  home: string,
  copiesBefore: string[],
  version: string,
): string | null {
  const made = databaseCopies(home).filter((name) => !copiesBefore.includes(name))
  const copy = made.sort().at(-1)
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
    } catch {
      // Gone between the look and the signal.
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

// ─── Carrying an update out ──────────────────────────────────────────────

/** Bazilion started from the installed package: `stop` ends it and waits until it is gone. */
export interface Started {
  /** Resolves with true once the daemon and the web UI answer, false when it ended first or never did. */
  answers: Promise<boolean>
  /** The last lines it printed. */
  tail: () => string
  stop: () => Promise<void>
}

export interface UpdateSteps<T extends Started> {
  home: string
  install: Install
  /** Start the Bazilion that is installed now. */
  start: () => T
  say: (line: string) => void
}

function shown(path: string): string {
  const home = homedir()
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

/**
 * Install the release `update.json` asks for and start it. Whatever happens, a Bazilion is
 * started at the end and returned: the new release, or the previous one. `update.json` says
 * which, for the daemon to tell.
 */
export async function carryOutUpdate<T extends Started>(steps: UpdateSteps<T>): Promise<T> {
  const { home, install, say } = steps
  const request = readUpdateFile(home)
  if (request?.state !== 'requested') {
    say('update: the daemon asked for an update but left no request; starting Bazilion as it is')
    return steps.start()
  }
  const fail = (message: string, detail: string): void => {
    say(`update: ${message}`)
    writeUpdateFile(home, {
      ...request,
      state: 'failed',
      finishedAt: Date.now(),
      message,
      ...(detail ? { detail } : {}),
    })
  }
  const notInstalled = `Bazilion ${request.to} could not be installed, so ${request.from} runs on.`

  say(`update: installing Bazilion ${request.to} (this is ${request.from})`)
  writeUpdateFile(home, { ...request, state: 'installing' })
  const staged = await stageRelease(install, request.to)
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

  say(`update: starting Bazilion ${request.to}`)
  writeUpdateFile(home, { ...request, state: 'starting' })
  const copiesBefore = databaseCopies(home)
  const started = steps.start()
  if (await started.answers) {
    dropKept(install)
    const message = `Bazilion was updated from ${request.from} to ${request.to}.`
    say(`update: ${message}`)
    writeUpdateFile(home, { ...request, state: 'done', finishedAt: Date.now(), message })
    return started
  }

  const said = started.tail()
  await started.stop()
  await endDaemon(home)
  putBack(install)
  const upgraded = putDatabaseBack(home, copiesBefore, request.to)
  fail(
    upgraded
      ? `Bazilion ${request.to} did not start, so ${request.from} is back, with the database as it was before the update. The database ${request.to} had upgraded is kept at ${shown(upgraded)}.`
      : `Bazilion ${request.to} did not start, so ${request.from} is back.`,
    said,
  )
  return steps.start()
}

/**
 * An update that was cut short (a power cut, a killed service) leaves `update.json` on its way.
 * Called when Bazilion starts: say how it ended, by which release is running now, and drop the
 * release kept aside when the new one is the one that runs.
 */
export function settleInterruptedUpdate(home: string, install: Install, running: string): void {
  const file = readUpdateFile(home)
  if (!file || file.state === 'done' || file.state === 'failed') return
  if (running === file.to) {
    dropKept(install)
    writeUpdateFile(home, {
      ...file,
      state: 'done',
      finishedAt: Date.now(),
      message: `Bazilion was updated from ${file.from} to ${file.to}.`,
    })
  } else {
    writeUpdateFile(home, {
      ...file,
      state: 'failed',
      finishedAt: Date.now(),
      message: `The update to Bazilion ${file.to} was interrupted, so ${running} runs on.`,
    })
  }
}
