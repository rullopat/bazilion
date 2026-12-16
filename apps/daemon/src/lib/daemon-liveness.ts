import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { makeHome } from '../core/paths.ts'
import { WINDOWS } from './process-tree.ts'

/** `<home>/daemon.pid` holds the PID of the daemon that owns the home, and nothing else. */
export const DAEMON_PID_FILE = 'daemon.pid'

/**
 * `<home>/daemon.port`, beside it: that daemon's PID and the port it listens on, so that the CLI
 * finds it on whatever port it was started. It counts only while the pidfile names that PID, alive:
 * one a daemon that died left behind, read by a release that writes none, says nothing.
 */
export const DAEMON_PORT_FILE = 'daemon.port'

/**
 * PID of the daemon running on `home`, or null. A pidfile naming a dead process, or this process
 * (its PID reused, e.g. after a reboot), is stale.
 */
export function runningDaemonPid(home: string): number | null {
  let pid: number
  try {
    pid = Number.parseInt(readFileSync(join(home, DAEMON_PID_FILE), 'utf8'), 10)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return null
  try {
    process.kill(pid, 0)
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') return null
  }
  return reusedPid(pid, join(home, DAEMON_PID_FILE)) ? null : pid
}

/** `ps` says how long a process has run in whole seconds, so its start is known to within one. */
const ELAPSED_RESOLUTION_MS = 1_000

/**
 * Whether the live process `pid` is not the daemon that wrote the pidfile but one that took its
 * number since: a daemon cut off by a power cut or a kill leaves its pidfile, and after a restart
 * of the computer its number belongs to anything. When it cannot be told, it is the daemon.
 */
function reusedPid(pid: number, pidFile: string): boolean {
  try {
    return WINDOWS ? !runsNode(pid) : startedAfter(pid, statSync(pidFile).mtimeMs)
  } catch {
    return false
  }
}

/**
 * Linux and macOS, from `ps`: only when both say so. The process started after the pidfile was
 * written, and it is no Bazilion. A clock moved forward could pass the first test for a daemon
 * that runs, never the second.
 */
function startedAfter(pid: number, written: number): boolean {
  // Before `ps` answers: the process's start is counted back from when it was asked.
  const now = Date.now()
  // `-ww`: the whole command, never cut to a terminal's width.
  const shown = execFileSync('ps', ['-ww', '-o', 'etime=', '-o', 'command=', '-p', String(pid)], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
  const parts = /^(\S+)\s+(.*)$/s.exec(shown)
  // `[[dd-]hh:]mm:ss`
  const time = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(parts?.[1] ?? '')
  if (!parts || !time || /bazilion/i.test(parts[2] ?? '')) return false
  const [, days = '0', hours = '0', minutes = '0', seconds = '0'] = time
  const ranMs =
    (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000
  return now - ranMs > written + ELAPSED_RESOLUTION_MS
}

/**
 * Windows, from `tasklist`: whether the process is a Node.js, as the daemon always is. Asking
 * Windows for its command line and start takes PowerShell, too slow for every CLI command; a
 * number taken by another program, which is what a restart of the computer leaves, is told apart
 * by its program alone.
 */
function runsNode(pid: number): boolean {
  const tasklist = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tasklist.exe')
  // `"node.exe","1234","Console","1","45,000 K"`
  const shown = execFileSync(tasklist, ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  })
  const image = /^"([^"]+)","(\d+)"/m.exec(shown)
  if (!image || Number(image[2]) !== pid) return true
  const name = image[1]?.toLowerCase()
  return name === 'node.exe' || name === basename(process.execPath).toLowerCase()
}

/** Offline commands (backup restore, uninstall) and a second daemon refuse a home in use. */
export function assertDaemonStopped(home: string): void {
  const pid = runningDaemonPid(home)
  if (pid !== null) {
    throw new Error(
      `a bazilion daemon (pid ${pid}) is running on ${home}; stop it first ` +
        `(if none is running, delete ${join(home, DAEMON_PID_FILE)})`,
    )
  }
}

/** The port of the daemon running on `home`; null when none runs or it did not say. */
export function runningDaemonPort(home: string): number | null {
  const pid = runningDaemonPid(home)
  if (pid === null) return null
  let text: string
  try {
    text = readFileSync(join(home, DAEMON_PORT_FILE), 'utf8').trim()
  } catch {
    return null
  }
  const said = /^(\d+) (\d+)$/.exec(text)
  const port = said && Number(said[1]) === pid ? Number(said[2]) : 0
  return port > 0 && port < 65536 ? port : null
}

/**
 * Claim `home` before bootstrap opens SQLite, and say which port the daemon listens on (none for
 * a port the system picks). Returns the function that releases both.
 */
export function claimDaemonPidFile(home: string, port?: number): () => void {
  const path = join(home, DAEMON_PID_FILE)
  const portPath = join(home, DAEMON_PORT_FILE)
  const content = `${process.pid}\n`
  // The first thing that makes a new home: for its owner alone, as bootstrap means it to be.
  makeHome(home)
  try {
    writeFileSync(path, content, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    assertDaemonStopped(home)
    rmSync(path, { force: true })
    writeFileSync(path, content, { flag: 'wx', mode: 0o600 })
  }
  // A port file a daemon that died left behind is replaced, or removed.
  if (port === undefined) rmSync(portPath, { force: true })
  else writeFileSync(portPath, `${process.pid} ${port}\n`, { mode: 0o600 })
  return () => {
    // Only this daemon's own files: another daemon may have written its own since. The port
    // file goes first, while the pidfile still keeps any other daemon from starting.
    try {
      if (readFileSync(path, 'utf8') === content) {
        rmSync(portPath, { force: true })
        rmSync(path)
      }
    } catch {
      // Already gone.
    }
  }
}
