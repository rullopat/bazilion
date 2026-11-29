import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { UPDATE_EXIT_CODE } from '@bazilion/api-types'
import { defineCommand } from 'citty'
import pkg from '../../package.json' with { type: 'json' }
import { resolveCliPaths } from '../paths.ts'
import { openBrowser, signInUrl } from '../sign-in.ts'
import {
  carryOutUpdate,
  describeInstall,
  follow,
  type Started,
  settleInterruptedUpdate,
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

async function bazilionDaemonRunning(url: string, port: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/health`)
    if (res.ok) {
      const body = (await res.json().catch(() => null)) as { ok?: unknown } | null
      if (body?.ok === true) return true
    }
  } catch {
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
    stdio: 'inherit',
  })
}

export const dashboardCommand = defineCommand({
  meta: {
    name: 'dashboard',
    description: 'Start the bazilion daemon and bundled web UI',
  },
  args: {
    port: { type: 'string', description: 'Web UI port (default 4322)' },
    host: { type: 'string', description: 'Web UI host (default 127.0.0.1)' },
    'daemon-port': { type: 'string', description: 'Daemon port (default 4321)' },
    'daemon-host': { type: 'string', description: 'Daemon host (default 127.0.0.1)' },
    open: {
      type: 'boolean',
      description: 'Open the dashboard in your browser (default true)',
      default: true,
    },
  },
  async run({ args }) {
    const webHost = args.host ?? '127.0.0.1'
    const webPort = args.port ?? '4322'
    const daemonHost = args['daemon-host'] ?? '127.0.0.1'
    const daemonPort = args['daemon-port'] ?? '4321'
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
    if (!supervised) settleInterruptedUpdate(home, install, pkg.version)

    const children: ChildProcess[] = []
    let daemon: ChildProcess | undefined
    let signalled = false
    const terminateChildren = (): void => {
      for (const child of children) {
        try {
          child.kill('SIGTERM')
        } catch {}
      }
    }
    const onSignal = (): void => {
      signalled = true
      terminateChildren()
    }

    try {
      const daemonRunning = await bazilionDaemonRunning(daemonUrl, daemonPort)
      if (daemonRunning) {
        console.log(`using existing bazilion daemon at ${daemonUrl}`)
      } else {
        if (await isTcpPortOpen(daemonHost, daemonPort)) {
          throw new Error(
            `daemon port ${daemonPort} is already in use. Re-run with --daemon-port <free-port>.`,
          )
        }
        console.log(`starting bazilion daemon at ${daemonUrl}`)
        daemon = spawnProcess('daemon', daemonEntry, {
          ...process.env,
          HOST: daemonHost,
          PORT: daemonPort,
          BAZILION_UPDATER: updater,
        })
        children.push(daemon)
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
        const web = spawnProcess('web UI', webServerEntry, {
          ...process.env,
          WEB_HOST: webHost,
          WEB_PORT: webPort,
          BAZILION_DAEMON: daemonUrl,
          BAZILION_WEB_DIST: webDist,
        })
        children.push(web)
        await waitFor(webUrl, 'bazilion web UI', START_MS, web)
      }

      console.log('')
      console.log(`dashboard: ${webUrl}`)
      // The browser opens signed in. Another one, or a later visit, signs in with a new link from
      // `bazilion open`, or with the token.
      if (args.open) {
        openBrowser(await signInUrl(webUrl, daemonUrl))
        console.log('sign in:   opened in your browser, signed in')
      } else {
        console.log('sign in:   bazilion open (or the token: bazilion token show-local)')
      }
    } catch (err) {
      terminateChildren()
      throw err
    }

    if (children.length === 0) return

    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)

    let updating = false
    await new Promise<void>((resolve) => {
      let remaining = children.length
      for (const child of children) {
        child.on('close', (code) => {
          remaining--
          // The daemon asks for an update: the web UI stops too, and both start again after it.
          if (child === daemon && code === UPDATE_EXIT_CODE && !signalled) {
            updating = true
            terminateChildren()
          } else if (!signalled && !updating && code && code !== 0) process.exitCode = code
          if (remaining === 0) resolve()
        })
      }
    })

    if (signalled) {
      process.exitCode = 0
      return
    }
    if (!updating) return
    if (supervised) {
      process.exitCode = UPDATE_EXIT_CODE
      return
    }

    // From here on this process only keeps a Bazilion running: the release that was installed,
    // or the previous one, each started as its own `bazilion dashboard`.
    const entry = join(install.packageDir ?? '', 'dist', 'cli.js')
    type Running = Started & { child: ChildProcess; ended: Promise<number | null> }
    let running: Running | undefined
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
    const forward = (signal: NodeJS.Signals) => () => {
      signalled = true
      try {
        running?.child.kill(signal)
      } catch {}
    }
    process.on('SIGINT', forward('SIGINT'))
    process.on('SIGTERM', forward('SIGTERM'))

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
          stdio: ['inherit', 'pipe', 'pipe'],
        },
      )
      const output = follow(child)
      const ended = new Promise<number | null>((resolve) => {
        child.on('error', () => resolve(null))
        child.on('close', resolve)
      })
      const answers = Promise.race([
        ended.then(() => false),
        Promise.all([
          // The dashboard started here waits that long for each of the two itself, then ends.
          waitFor(`${daemonUrl}/api/health`, 'bazilion daemon', 2 * START_MS),
          waitFor(webUrl, 'bazilion web UI', 2 * START_MS),
        ]).then(
          () => true,
          () => false,
        ),
      ])
      running = {
        child,
        ended,
        answers,
        tail: output.tail,
        stop: async () => {
          try {
            child.kill('SIGTERM')
          } catch {}
          await ended
        },
      }
      return running
    }

    while (true) {
      const current = await carryOutUpdate({ home, install, start, say: console.log })
      // Asked to stop while the release was being installed: the Bazilion just started stops.
      if (signalled) await current.stop()
      const code = await current.ended
      if (code === UPDATE_EXIT_CODE && !signalled) continue
      process.exitCode = signalled ? 0 : (code ?? 1)
      return
    }
  },
})
