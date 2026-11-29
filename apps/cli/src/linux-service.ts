// Bazilion in the background on Linux, for people who do not keep a terminal open for it: a
// systemd user service that runs `bazilion dashboard --no-open` from login on, and again when it
// fails. It is to Linux what the service of `bazilion app install` is to macOS (mac-app.ts),
// without an app: `bazilion open` opens the web UI.
//
// It runs this very install (this Node and this CLI), so `bazilion service install` is run again
// after moving it. A home other than ~/.bazilion gets a service of its own. A HOME other than the
// user's own (a scratch HOME, in a test) gets its unit in the user manager's runtime folder,
// where systemd finds it and a restart of the computer forgets it.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { cliCommand, type Ports, serviceEnvironment } from './mac-app.ts'
import { canonicalPath } from './paths.ts'
import { STOP_MS } from './update.ts'

const DEFAULT_UNIT = 'bazilion'

export interface ServiceLayout {
  /** The Bazilion home the service runs. */
  home: string
  /** A home other than ~/.bazilion: the service carries it. */
  customHome: boolean
  /** HOME is not the user's own (a scratch HOME): the service carries it too. */
  customUserHome: boolean
  /** The unit's name, with `.service`. */
  unit: string
  /** The unit file. */
  file: string
  /** Whether it starts at login. A unit in the runtime folder does not: it is a test's. */
  atLogin: boolean
}

/** The user manager's runtime folder, which `systemctl --user` needs to find the manager. */
function runtimeDir(): string {
  return process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? userInfo().uid}`
}

export function serviceLayout(home: string): ServiceLayout {
  const customUserHome = canonicalPath(homedir()) !== canonicalPath(userInfo().homedir)
  const canonicalHome = canonicalPath(home)
  const customHome = canonicalHome !== canonicalPath(join(userInfo().homedir, '.bazilion'))
  const unit = `${
    customHome
      ? `${DEFAULT_UNIT}-${createHash('sha256').update(canonicalHome).digest('hex').slice(0, 10)}`
      : DEFAULT_UNIT
  }.service`
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return {
    home: canonicalHome,
    customHome,
    customUserHome,
    unit,
    file: customUserHome
      ? join(runtimeDir(), 'systemd', 'user', unit)
      : join(config, 'systemd', 'user', unit),
    atLogin: !customUserHome,
  }
}

/**
 * One word of a unit file, as systemd reads it back unchanged: quoted, with `%` doubled (it
 * starts a specifier) and, in a command, `$` doubled too (it starts a variable there).
 */
function quoted(text: string, inCommand: boolean): string {
  const escaped = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')
  return `"${inCommand ? escaped.replace(/\$/g, '$$$$') : escaped}"`
}

/** The unit: run the dashboard from login on, and again whenever it fails. */
export function serviceUnit(opts: {
  command: string[]
  env: Record<string, string>
  workingDirectory: string
}): string {
  const env = Object.entries(opts.env)
    .map(([key, value]) => `Environment=${quoted(`${key}=${value}`, false)}`)
    .join('\n')
  return `# Made by \`bazilion service install\`; \`bazilion service remove\` removes it.
[Unit]
Description=Bazilion

[Service]
ExecStart=${opts.command.map((word) => quoted(word, true)).join(' ')}
${env}
WorkingDirectory=${opts.workingDirectory.replace(/%/g, '%%')}
Restart=on-failure
RestartSec=10
# The daemon lets its running turns settle before it stops; an update that puts the
# previous release back ends a release that hangs after the same time.
TimeoutStopSec=${STOP_MS / 1000}

[Install]
WantedBy=default.target
`
}

function systemctl(args: string[]) {
  return spawnSync('systemctl', ['--user', ...args], {
    encoding: 'utf8',
    env: { ...process.env, XDG_RUNTIME_DIR: runtimeDir() },
  })
}

/**
 * Whether this user has a systemd that runs services for them. Not so in most containers, in
 * WSL without systemd, and on systems that start otherwise.
 */
export function userManagerRuns(): boolean {
  const answer = systemctl(['is-system-running'])
  if (answer.error) return false
  // It answers with a state and a failing status for anything but `running`; `degraded` (some
  // other unit failed) still runs services.
  return ['running', 'degraded', 'starting', 'initializing'].includes(answer.stdout.trim())
}

function must(args: string[]): void {
  const result = systemctl(args)
  if (result.error) throw new Error(`systemctl: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(
      `systemctl --user ${args.join(' ')} failed: ${(result.stderr || result.stdout).trim()}`,
    )
  }
}

export interface UnitState {
  installed: boolean
  active: boolean
  pid: number | null
}

export function unitState(layout: ServiceLayout): UnitState {
  const installed = existsSync(layout.file)
  const shown = systemctl(['show', layout.unit, '--property=ActiveState,MainPID'])
  const value = (key: string) => new RegExp(`^${key}=(.*)$`, 'm').exec(shown.stdout ?? '')?.[1]
  const pid = Number(value('MainPID') ?? 0)
  return { installed, active: value('ActiveState') === 'active', pid: pid > 0 ? pid : null }
}

/** The ports an installed service runs the dashboard on, read from its file. */
export function unitPorts(layout: ServiceLayout): Ports | null {
  if (!existsSync(layout.file)) return null
  const text = readFileSync(layout.file, 'utf8')
  const value = (flag: string) => new RegExp(`"${flag}" "(\\d+)"`).exec(text)?.[1]
  const web = value('--port')
  const daemon = value('--daemon-port')
  return web && daemon ? { web, daemon } : null
}

export function writeUnit(layout: ServiceLayout, ports: Ports): void {
  mkdirSync(dirname(layout.file), { recursive: true })
  writeFileSync(
    layout.file,
    serviceUnit({
      command: cliCommand(
        'dashboard',
        '--no-open',
        '--port',
        ports.web,
        '--daemon-port',
        ports.daemon,
      ),
      env: serviceEnvironment(layout),
      workingDirectory: homedir(),
    }),
  )
}

/** Have systemd read the unit, start it now (again, when it runs) and, if it should, at login. */
export function startUnit(layout: ServiceLayout): void {
  must(['daemon-reload'])
  if (layout.atLogin) must(['enable', layout.unit])
  must(['restart', layout.unit])
}

/** Start the installed service when it is not running. */
export function ensureUnitStarted(layout: ServiceLayout): void {
  must(['start', layout.unit])
}

/** Stop the service and remove its unit. Returns whether there was one. */
export function removeUnit(layout: ServiceLayout): boolean {
  if (!existsSync(layout.file)) return false
  systemctl(['disable', '--now', layout.unit])
  systemctl(['stop', layout.unit])
  rmSync(layout.file, { force: true })
  systemctl(['daemon-reload'])
  systemctl(['reset-failed', layout.unit])
  return true
}

/**
 * Whether the user's services keep running after they log out. Without it Bazilion stops with
 * the last session, as on a server reached over SSH.
 */
export function lingers(): boolean | null {
  const answer = spawnSync(
    'loginctl',
    ['show-user', userInfo().username, '--property=Linger', '--value'],
    { encoding: 'utf8' },
  )
  if (answer.error || answer.status !== 0) return null
  return answer.stdout.trim() === 'yes'
}
