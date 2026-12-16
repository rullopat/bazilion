// Ending a process together with what it started, on every platform Bazilion runs on.
//
// On Linux and macOS such a child leads a process group of its own (`detached`), and a signal to
// the group reaches everything it started: SIGTERM or SIGINT asks them to stop, SIGKILL ends them.
// Windows has neither process groups nor signals. There the child is started without `detached`,
// which keeps it in the job object Node puts its children in, so that it ends when its parent
// does, and without a console window of its own; it and its descendants are ended with
// `taskkill /T /F`, which finds them through it while it runs. Asking a Windows child to stop
// takes a channel of its own (the worker's IPC channel, a browser's own quit): there, every
// signal ends it.
import { type ChildProcess, type StdioOptions, spawn } from 'node:child_process'
import { join } from 'node:path'

export const WINDOWS = process.platform === 'win32'

/** How a child that is ended with what it starts (`signalTree`) is spawned. */
export const OWN_TREE = { detached: !WINDOWS, windowsHide: true } as const

/** Whether `pid` is a process that still runs. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // It runs, as someone else's.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Signals `pid` and everything it started (spawned with `OWN_TREE`). On Windows every signal ends
 * them. False when nothing of it was left to signal.
 */
export function signalTree(pid: number, signal: NodeJS.Signals): boolean {
  if (pid <= 0) return false
  if (!WINDOWS) {
    try {
      process.kill(-pid, signal)
      return true
    } catch {
      return false
    }
  }
  if (!isRunning(pid)) return false
  // Windows' own taskkill, not one a PATH could put first.
  const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
  const child = spawn(taskkill, ['/F', '/T', '/PID', String(pid)], {
    stdio: 'ignore',
    windowsHide: true,
  })
  child.once('error', () => {})
  return true
}

/**
 * How the dashboard and `bazilion serve` give the daemon and the web UI their output: the
 * terminal's, and on Windows also an IPC channel, whose closing asks them to stop (`askToStop`).
 */
export const ASKABLE_STDIO: StdioOptions = WINDOWS
  ? ['inherit', 'inherit', 'inherit', 'ipc']
  : 'inherit'

/** Asks a child spawned with `ASKABLE_STDIO` to stop as cleanly as SIGTERM does. */
export function askToStop(child: ChildProcess): void {
  if (WINDOWS && child.connected) {
    child.disconnect()
    return
  }
  child.kill('SIGTERM')
}

/** Runs `stop` when the process that started this one asks it to (`askToStop`). */
export function onAskedToStop(stop: () => void): void {
  if (WINDOWS && process.send) process.on('disconnect', stop)
}
