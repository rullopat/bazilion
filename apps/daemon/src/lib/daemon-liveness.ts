import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeHome } from '../core/paths.ts'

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
    return pid
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM' ? pid : null
  }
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
