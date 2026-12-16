import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, fstatSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { DEFAULT_DAEMON_PORT, DEFAULT_WEB_PORT, UPDATE_EXIT_CODE } from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { runningDaemonPort } from '../../../daemon/src/lib/daemon-liveness.ts'
import {
  ASKABLE_STDIO,
  askToStop,
  OWN_TREE,
  signalTree,
} from '../../../daemon/src/lib/process-tree.ts'
import pkg from '../../package.json' with { type: 'json' }
import { resolveCliPaths } from '../paths.ts'
import { openBrowser, signIn } from '../sign-in.ts'
import {
  carryOutUpdate,
  describeInstall,
  follow,
  STOP_MS,
  type Started,
  tryRelease,
  type UpdateSteps,
  unfinishedUpdate,
  updaterFor,
} from '../update.ts'
import { daemonEntry, nodeArgs } from './serve.ts'

/**
 * How long the daemon and the web UI this command starts may take to answer. A first start
 * after an update copies and upgrades the database, which takes as long as the database is big.
 * Only a start that hangs gets this far: one that fails ends its process, which is noticed at
 * once.
 */
const START_MS = 300_000

const bundledWebServerEntry = join(import.meta.dirname, 'web-server.js')
const sourceWebServerEntry = join(import.meta.dirname, '..', 'web-server.ts')
const webServerEntry = existsSync(bundledWebServerEntry)
  ? bundledWebServerEntry
  : sourceWebServerEntry

const bundledWebDist = join(import.meta.dirname, 'web')
const sourceWebDist = join(import.meta.dirname, '..', '..', '..', 'web', 'dist')
const webDist = existsSync(bundledWebDist) ? bundledWebDist : sourceWebDist

export async function responds(url: string): Promise<boolean> {
  try {
    const res = await fetch(url)
    return res.status >= 200 && res.status < 500
  } catch {
    return false
  }
}

function probeHost(host: string): string {
  if (host === '0.0.0.0') return '127.0.0.1'
  if (host === '::') return '::1'
  return host
}

function isTcpPortOpen(host: string, port: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: probeHost(host), port: Number(port) })
    const done = (open: boolean): void => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(600)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

async function bazilionDaemonRunning(url: string, port: string, home: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/health`)
    if (res.ok) {
      const body = (await res.json().catch(() => null)) as { ok?: unknown } | null
      // Only the daemon of this home, on the port it says it listens on, is used and given the
      // token: anything else that answers on the port could be another program.
      if (body?.ok === true && runningDaemonPort(home) === Number(port)) return true
      if (body?.ok === true) {
        throw new Error(
          `port ${port} answers as a Bazilion, but not the one of ${home}. Re-run with --daemon-port <free-port>.`,
        )
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(`port ${port} answers`)) throw error
    return false
  }

  throw new Error(
    `port ${port} is already serving HTTP, but it is not a healthy bazilion daemon. Re-run with --daemon-port <free-port>.`,
  )
}

async function bazilionWebRunning(url: string, port: string): Promise<boolean> {
  try {
    const res = await fetch(url)
    if (res.status >= 200 && res.status < 500) {
      const html = await res.text()
      if (html.includes('<title>bazilion</title>') || html.includes('>bazilion<')) {
        return true
      }
    }
  } catch {
    return false
  }

  throw new Error(
    `port ${port} is already serving HTTP, but it is not the bazilion web UI. Re-run with --port <free-port>.`,
  )
}

/** Wait until `url` answers. With `child`, the process that should answer: its end ends the wait. */
export async function waitFor(
  url: string,
  label: string,
  timeoutMs = 20_000,
  child?: ChildProcess,
): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await responds(url)) return
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      throw new Error(`${label} ended before it answered at ${url}`)
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`timed out waiting for ${label} at ${url}`)
}

function spawnProcess(label: string, entry: string, env: NodeJS.ProcessEnv): ChildProcess {
  if (!existsSync(entry)) {
    throw new Error(`${label} entry not found at ${entry}`)
  }
  return spawn(process.execPath, nodeArgs(entry), {
    env,
    stdio: ASKABLE_STDIO,
  })
}

function hasEnded(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

/** Told to stop while Bazilion was still starting. */
class Stopped extends Error {}

export const dashboardCommand = defineCommand({
  meta: {
    name: 'dashboard',
    description: 'Start the bazilion daemon and bundled web UI',
  },
  args: {
    port: { type: 'string', description: `Web UI port (default ${DEFAULT_WEB_PORT})` },
    host: { type: 'string', description: 'Web UI host (default 127.0.0.1)' },
    'daemon-port': { type: 'string', description: `Daemon port (default ${DEFAULT_DAEMON_PORT})` },
    'daemon-host': { type: 'string', description: 'Daemon host (default 127.0.0.1)' },
    open: {
      type: 'boolean',
      description: 'Open the dashboard in your browser (default true)',
      default: true,
    },
  },
  async run({ args }) {
    const webHost = args.host ?? '127.0.0.1'
    const webPort = args.port ?? String(DEFAULT_WEB_PORT)
    const daemonHost = args['daemon-host'] ?? '127.0.0.1'
    const daemonPort = args['daemon-port'] ?? String(DEFAULT_DAEMON_PORT)
    const daemonUrl = `http://${daemonHost}:${daemonPort}`
    const webUrl = `http://${webHost}:${webPort}`

    if (webHost !== '127.0.0.1' && webHost !== 'localhost' && webHost !== '::1') {
      console.error('')
      console.error(
        `warning: binding web UI to ${webHost} - the dashboard may be reachable beyond loopback.`,
      )
      console.error('  keep it behind a trusted network or a TLS proxy.')
      console.error('')
    }

    // Updates (../update.ts). A dashboard started by another one, after an update, leaves them
    // to it: it passes on what it was told and hands an update request up.
    const supervised = process.env.BAZILION_SUPERVISED === '1'
    const install = describeInstall()
    const home = resolveCliPaths().home
    const updater =
      (supervised && process.env.BAZILION_UPDATER) || JSON.stringify(updaterFor(install, true))

    // From its first update on, this process only keeps a Bazilion running: the release that
    // was installed, or the previous one, each started as its own `bazilion dashboard`.
    const keepRunning = async (
      first: (steps: UpdateSteps<Running>) => Promise<Running | null>,
    ): Promise<void> => {
      const entry = join(install.packageDir ?? '', 'dist', 'cli.js')
      const stop = new AbortController()
      let running: Running | undefined
      // What runs is told to stop, and ended if it hangs.
      const onSignal = (): void => {
        stop.abort()
        void running?.stop()
      }
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, onSignal)

      const start = (): Running => {
        const child = spawn(
          process.execPath,
          [
            entry,
            'dashboard',
            '--no-open',
            '--port',
            webPort,
            '--host',
            webHost,
            '--daemon-port',
            daemonPort,
            '--daemon-host',
            daemonHost,
          ],
          {
            env: { ...process.env, BAZILION_SUPERVISED: '1', BAZILION_UPDATER: updater },
            // Its input is a pipe nothing is ever written to: it ends when this process does,
            // which is how the dashboard started here knows that nobody watches it any more.
            stdio: ['pipe', 'pipe', 'pipe'],
            // A process tree of its own: it, the daemon and the web UI it starts can then be
            // told to stop, or ended, together.
            ...OWN_TREE,
          },
        )
        const output = follow(child)
        const tell = (signal: NodeJS.Signals): void => {
          if (child.pid !== undefined) signalTree(child.pid, signal)
        }
        let notStarted = false
        /** Ends what does not stop by itself, with everything it started. */
        let late: NodeJS.Timeout | undefined
        const endIfLate = (): void => {
          late ??= setTimeout(() => tell('SIGKILL'), STOP_MS)
        }
        const ended = new Promise<number | null>((resolve) => {
          child.on('error', () => {
            notStarted = true
            resolve(null)
          })
          // It stops what it started before it ends. What is left when it has ended was left
          // behind (it was killed), and must not outlive it: the daemon would keep the home,
          // the web UI its port. That is told to stop, as it would have been.
          child.on('exit', () => {
            tell('SIGTERM')
            endIfLate()
          })
          child.on('close', (code) => {
            clearTimeout(late)
            resolve(code)
          })
        })
        const answers = Promise.all([
          // The dashboard started here waits that long for each of the two itself, then ends.
          waitFor(`${daemonUrl}/api/health`, 'bazilion daemon', 2 * START_MS, child),
          waitFor(webUrl, 'bazilion web UI', 2 * START_MS, child),
        ]).then(
          () => 'yes' as const,
          async () => {
            // It still runs and never answered, or it could not be started at all.
            if (notStarted || !hasEnded(child)) return 'no' as const
            await ended
            // One that fails to start ends with an error; one told to stop ends without.
            const stopped =
              child.exitCode === 0 ||
              child.signalCode === 'SIGTERM' ||
              child.signalCode === 'SIGINT' ||
              child.signalCode === 'SIGHUP'
            return stopped ? ('stopped' as const) : ('no' as const)
          },
        )
        running = {
          ended,
          answers,
          tell,
          tail: output.tail,
          stop: async () => {
            if (!notStarted && !hasEnded(child)) {
              tell('SIGTERM')
              endIfLate()
            }
            await ended
          },
        }
        return running
      }

      const steps: UpdateSteps<Running> = {
        home,
        install,
        start,
        say: console.log,
        stop: stop.signal,
      }
      let current = await first(steps)
      while (true) {
        if (current === null) {
          // Stopped before a Bazilion was running. Told to by a signal, that is no failure;
          // otherwise whoever keeps Bazilion running (the service) starts it again.
          process.exitCode = stop.signal.aborted ? 0 : 1
          return
        }
        // Told to stop while the release was being installed: the Bazilion just started stops.
        if (stop.signal.aborted) await current.stop()
        const code = await current.ended
        if (code === UPDATE_EXIT_CODE && !stop.signal.aborted) {
          current = await carryOutUpdate(steps)
          continue
        }
        process.exitCode = stop.signal.aborted ? 0 : (code ?? 1)
        return
      }
    }

    // An update that was cut short before the new release had answered is gone on with.
    const unfinished = supervised ? null : unfinishedUpdate(home, install, pkg.version)
    if (unfinished) {
      console.log(`update: going on with the update to Bazilion ${unfinished.to}`)
      await keepRunning((steps) => tryRelease(steps, unfinished))
      return
    }

    const children: ChildProcess[] = []
    const ends: Promise<void>[] = []
    let daemon: ChildProcess | undefined
    let signalled = false
    let updating = false
    /** The first of the two that ended by itself, and with what. */
    let lost: { label: string; code: number } | undefined
    // Started by a dashboard that carries updates out, which holds the other end of this
    // one's input and waits for this one to end before it does. When that end closes, that
    // dashboard is gone (killed, crashed), and nothing may run on unwatched: an update asked
    // for later would have nobody to carry it out, and the service that starts Bazilion again
    // would find this one in its way. All of it ends at once, as launchd ends what is left
    // of a service whose first process is gone: the daemon and the web UI first, so that this
    // process, which started them, sees them end (where nothing else collects what has ended,
    // as in a container without an init, a daemon that was only killed would still count as
    // running), then this process group, which is this dashboard's own.
    // (What Node gives a child for a pipe is a socket; a terminal or /dev/null is neither.)
    const input = supervised ? fstatSync(0) : null
    if (input?.isSocket() || input?.isFIFO()) {
      process.stdin.on('end', () => {
        for (const child of children) {
          try {
            child.kill('SIGKILL')
          } catch {}
        }
        void Promise.all(ends).then(() => process.kill(0, 'SIGKILL'))
      })
      process.stdin.resume()
      // Listening for that must not keep this process from ending when it is done.
      const listening: { unref?: () => void } = process.stdin
      listening.unref?.()
    }
    /** Bazilion could not start: what was started is being stopped. */
    let giving = false
    const terminateChildren = (): void => {
      for (const child of children) {
        try {
          askToStop(child)
        } catch {}
      }
    }
    /** Ends the wait for the browser this dashboard opened, when it waits for one. */
    const stopped = new AbortController()
    const onSignal = (): void => {
      signalled = true
      terminateChildren()
      stopped.abort()
    }
    // Before anything is started: a stop that comes while Bazilion starts stops what was
    // started so far.
    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)
    // The terminal closed: stop Bazilion cleanly rather than leave it to die with it.
    process.on('SIGHUP', onSignal)
    const stillWanted = (): void => {
      if (signalled) throw new Stopped()
    }
    const run = (label: string, entry: string, env: NodeJS.ProcessEnv): ChildProcess => {
      stillWanted()
      const child = spawnProcess(label, entry, env)
      children.push(child)
      ends.push(
        new Promise((resolve) => {
          child.on('error', () => resolve())
          child.on('close', (code) => {
            if (!signalled && !updating && !giving) {
              // The daemon asks for an update: the web UI stops too, and both start again
              // after it. Otherwise it ended by itself, and the web UI has nothing behind
              // its pages: that stops too, and whoever keeps Bazilion running starts both
              // again. A web UI that ends leaves the daemon, and the turns it runs, alone.
              if (child === daemon && code === UPDATE_EXIT_CODE) updating = true
              else lost ??= { label, code: code ?? 1 }
              if (child === daemon) terminateChildren()
            }
            resolve()
          })
        }),
      )
      return child
    }

    try {
      const daemonRunning = await bazilionDaemonRunning(daemonUrl, daemonPort, home)
      if (daemonRunning) {
        console.log(`using existing bazilion daemon at ${daemonUrl}`)
      } else {
        if (await isTcpPortOpen(daemonHost, daemonPort)) {
          throw new Error(
            `daemon port ${daemonPort} is already in use. Re-run with --daemon-port <free-port>.`,
          )
        }
        console.log(`starting bazilion daemon at ${daemonUrl}`)
        daemon = run('bazilion daemon', daemonEntry, {
          ...process.env,
          BAZILION_DAEMON_HOST: daemonHost,
          BAZILION_DAEMON_PORT: daemonPort,
          // Where the web UI is, so that no Agent's tab is let into it (browser/ssrf.ts).
          BAZILION_PORT: webPort,
          BAZILION_UPDATER: updater,
        })
        await waitFor(`${daemonUrl}/api/health`, 'bazilion daemon', START_MS, daemon)
      }

      const webRunning = await bazilionWebRunning(webUrl, webPort)
      if (webRunning) {
        console.log(`using existing bazilion web UI at ${webUrl}`)
      } else {
        if (await isTcpPortOpen(webHost, webPort)) {
          throw new Error(
            `web UI port ${webPort} is already in use. Re-run with --port <free-port>.`,
          )
        }
        if (!existsSync(join(webDist, 'server', 'server.js'))) {
          throw new Error(
            `bazilion web UI bundle not found at ${webDist}. Run "pnpm --filter @bazilion/web build" from the repository root of a source checkout, or reinstall the published package.`,
          )
        }
        console.log(`starting bazilion web UI at ${webUrl}`)
        const web = run('bazilion web UI', webServerEntry, {
          ...process.env,
          BAZILION_HOST: webHost,
          BAZILION_PORT: webPort,
          BAZILION_DAEMON: daemonUrl,
          BAZILION_WEB_DIST: webDist,
        })
        await waitFor(webUrl, 'bazilion web UI', START_MS, web)
      }
      stillWanted()

      console.log('')
      console.log(`dashboard: ${webUrl}`)
      // The browser opens signed in. Another one, or a later visit, signs in with a new link from
      // `bazilion open`, or with the token.
      if (args.open) {
        const say = (how: 'opened' | 'unopened'): void =>
          console.log(
            how === 'opened'
              ? 'sign in:   opened in your browser, signed in'
              : 'sign in:   bazilion open --print (or the token: bazilion token show-local)',
          )
        const staying = children.length > 0
        // A computer without a browser to start still runs Bazilion.
        const opening = await openBrowser(await signIn(webUrl, daemonUrl), {
          background: staying,
          signal: stopped.signal,
        }).catch((error: Error) => {
          if (!signalled) {
            console.error(`sign in:   no browser could be started (${error.message})`)
          }
          return null
        })
        if (!opening) {
          stillWanted()
          say('unopened')
        } else if (staying) {
          // A dashboard that goes on running waits for nothing: it says how opening went once
          // that is known.
          void opening.started.then((how) => {
            // Not into what a stop or an update says.
            if (!signalled && !updating) say(how)
          })
        } else {
          // One that started nothing (Bazilion was running) ends below: it waits until the
          // browser has what it was sent for.
          const how = await opening.ended
          stillWanted()
          say(how)
        }
      } else {
        console.log('sign in:   bazilion open (or the token: bazilion token show-local)')
      }
    } catch (err) {
      // An update asked for while the web UI was still starting is carried out below.
      if (!updating) {
        giving = true
        terminateChildren()
        // What was started ends before this does, so that nothing of it is left behind.
        await Promise.all(ends)
        if (signalled) {
          process.exitCode = 0
          return
        }
        // Which of the two ended says more than which one was being waited for.
        if (lost && !(err instanceof Stopped)) {
          throw new Error(`the ${lost.label} ended while Bazilion was starting`)
        }
        throw err
      }
    }

    if (children.length === 0) return
    await Promise.all(ends)

    if (signalled) {
      process.exitCode = 0
      return
    }
    if (!updating) {
      if (lost?.code) process.exitCode = lost.code
      return
    }
    if (supervised) {
      process.exitCode = UPDATE_EXIT_CODE
      return
    }
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
    process.removeListener('SIGHUP', onSignal)
    await keepRunning(carryOutUpdate)
  },
})

/** A Bazilion started as its own `bazilion dashboard`, for the process that carries updates out. */
type Running = Started & {
  /** Resolves with its exit status once it, and all it started, are gone. */
  ended: Promise<number | null>
  /** Signal it and everything it started. */
  tell: (signal: NodeJS.Signals) => void
}
