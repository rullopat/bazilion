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
 * terminal's, and on Windows also an IPC channel, over which they are asked to stop
 * (`askToStop`), and whose end says that their parent is gone.
 */
export const ASKABLE_STDIO: StdioOptions = WINDOWS
  ? ['inherit', 'inherit', 'inherit', 'ipc']
  : 'inherit'

const STOP_REQUEST = 'bazilion-stop'

/** Whether an IPC message is a parent's `askToStop`. */
export function isStopRequest(message: unknown): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === STOP_REQUEST
  )
}

/**
 * Asks a child with an IPC channel (`ASKABLE_STDIO`, a turn's worker) to stop as cleanly as
 * SIGTERM does. On Windows that is a message over the channel, never the channel's end: Node
 * says that a child whose channel its parent closed has exited, but never that it has closed
 * ('close'), which is what waits for the last of its output.
 */
export function askToStop(child: ChildProcess): void {
  if (!WINDOWS || !child.connected) {
    child.kill('SIGTERM')
    return
  }
  try {
    // A channel that closes meanwhile means the child is ending anyway.
    child.send({ type: STOP_REQUEST }, (error) => void error)
  } catch {}
}

/**
 * Runs `stop` when the process that started this one asks it to (`askToStop`), or is gone. Once
 * on Windows, where there is no signal to ask with: a `stop` that runs again must do nothing.
 */
export function onAskedToStop(stop: () => void): void {
  if (!WINDOWS || !process.send) return
  process.on('disconnect', stop)
  process.on('message', (message) => {
    if (isStopRequest(message)) stop()
  })
}
