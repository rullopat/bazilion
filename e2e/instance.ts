// A whole Bazilion on a scratch home, as the published package runs it: the built daemon and web
// server (`pnpm build` first), with LM Studio pointed at a stand-in model server. For the browser
// tests, the website's pictures and the check against the real services
// (scripts/real-check.ts); never the operator's own ~/.bazilion.

import { type ChildProcess, spawn } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const CLI = join(ROOT, 'apps', 'cli', 'dist', 'cli.js')
const DAEMON = join(ROOT, 'apps', 'cli', 'dist', 'daemon.js')
const WEB_SERVER = join(ROOT, 'apps', 'cli', 'dist', 'web-server.js')
const WEB_DIST = join(ROOT, 'apps', 'cli', 'dist', 'web')

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })
}

/**
 * The built web UI once more as another build would be: the same pages and server under another
 * build id (apps/web/vite.config.ts), in a folder of its own, which the caller removes. What a
 * release after this one is to a browser that has pages of this one open. Its scripts have other
 * names, as a real build's do when their content changes: under the same name a browser would
 * go on using the ones it kept, and the page would still be the build before.
 */
export function anotherWebBuild(): string {
  const BUILD_ID = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g
  // Beside the build it copies: its server finds its packages from there.
  const copy = mkdtempSync(join(ROOT, 'apps', 'cli', 'dist', 'web-another-'))
  cpSync(WEB_DIST, copy, { recursive: true })
  const scripts = filesUnder(copy).filter((path) => /\.m?js$/.test(path))
  const ids = new Set(scripts.flatMap((path) => readFileSync(path, 'utf8').match(BUILD_ID) ?? []))
  if (ids.size !== 1)
    throw new Error(`expected one build id in the built web UI, found ${ids.size}`)
  const [id] = [...ids] as [string]
  // The scripts a page loads, each by its name in the build and its name in this one.
  const pageScripts = scripts.filter((path) => path.startsWith(join(copy, 'client', 'assets')))
  const renamed = new Map(
    pageScripts.map((path) => [basename(path), basename(path).replace(/\.js$/, '.another.js')]),
  )
  const names = new RegExp(
    [...renamed.keys()]
      .sort((a, b) => b.length - a.length)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|'),
    'g',
  )
  for (const path of scripts) {
    const text = readFileSync(path, 'utf8')
    const rewritten = text
      .replaceAll(id, '2001-01-01T00:00:00.000Z')
      .replace(names, (name) => renamed.get(name) ?? name)
    if (rewritten !== text) writeFileSync(path, rewritten)
  }
  for (const path of pageScripts)
    renameSync(path, join(dirname(path), renamed.get(basename(path)) ?? basename(path)))
  return copy
}
/** The release the built package is. */
export const BUILT_VERSION = (
  JSON.parse(readFileSync(join(ROOT, 'apps', 'cli', 'package.json'), 'utf8')) as {
    version: string
  }
).version

export interface Instance {
  home: string
  /** The web UI, e.g. http://127.0.0.1:51234 */
  web: string
  /** The daemon's API. */
  daemon: string
  token: string
  /** Call the daemon's API as the operator; throws on an error status. */
  api<T = unknown>(path: string, init?: { method?: string; body?: unknown }): Promise<T>
  /**
   * One chat turn, read to the end of its stream (or left running when not awaited). `signal`
   * stops reading; the turn goes on in the daemon.
   */
  chat(
    agentId: string,
    message: string,
    options?: { questionMode?: 'web'; signal?: AbortSignal },
  ): Promise<string>
  /**
   * Stop the daemon and the web server and start them again on the same home and ports; with
   * `webDist`, the web server from that build of the web UI (`anotherWebBuild`), as after an
   * upgrade.
   */
  restart(options?: { webDist?: string }): Promise<void>
  /**
   * Have the registry the daemon asks say that `version` is the latest release, and the daemon
   * ask it. The daemon never asks the real registry: until this is called, the latest release is
   * the one it runs.
   */
  release(version: string): Promise<void>
  /** Resolves with the daemon's exit status when it ends by itself, as for an update. */
  daemonEnded(): Promise<number | null>
  /** Stop both; a scratch home is removed. */
  stop(): Promise<void>
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })
}

async function waitFor(
  url: string,
  ok: (status: number) => boolean,
  what: string,
  log: () => string,
) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (ok(response.status)) return
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`${what} did not start at ${url}:\n${log().slice(-3000)}`)
}

/** Each child leads its own process group: `bazilion serve` runs the daemon as its child. */
/** Every process group an instance started that may still run: what `killInstancesNow` ends. */
const groups = new Set<ChildProcess>()

/**
 * End every instance's processes at once, those still starting too, without waiting: for a
 * process that is about to exit and cannot wait for `stop` (a second Ctrl-C).
 */
export function killInstancesNow(): void {
  for (const child of groups) {
    try {
      if (child.pid && child.exitCode === null) process.kill(-child.pid, 'SIGKILL')
    } catch {}
  }
  groups.clear()
}

function stopGroup(child: ChildProcess | undefined): Promise<void> {
  if (!child?.pid || child.exitCode !== null) return Promise.resolve()
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    return Promise.resolve()
  }
  const timer = setTimeout(() => {
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL')
    } catch {}
  }, 5_000)
  return closed.finally(() => clearTimeout(timer))
}

export async function startInstance({
  modelUrl,
  home: given,
  env = {},
  inherit = process.env,
  web: withWeb = true,
  updater,
}: {
  /**
   * The stand-in model server's base URL (…/v1), served as LM Studio. Left out, LM Studio is
   * where the environment says.
   */
  modelUrl?: string
  /** A home to use (kept afterwards); a new scratch home otherwise (removed by stop). */
  home?: string
  env?: Record<string, string>
  /** The environment the daemon and the web server start from, before `env`. */
  inherit?: NodeJS.ProcessEnv
  /** Start the web server too (the default); without it, `web` is empty. */
  web?: boolean
  /**
   * What the daemon is told about how it is updated, as `bazilion dashboard` tells it. With it
   * the daemon is started by itself rather than by `bazilion serve` (which says it cannot
   * restart Bazilion), and the test plays the part of whoever started it.
   */
  updater?: { inPlace: boolean; why?: string; command?: string }
}): Promise<Instance> {
  if (!existsSync(CLI) || !existsSync(WEB_SERVER))
    throw new Error('the built CLI is missing: run `pnpm build` first')
  const home = given ?? realpathSync(mkdtempSync(join(tmpdir(), 'bazilion-e2e-')))
  const daemonPort = await freePort()
  const webPort = await freePort()
  const daemon = `http://127.0.0.1:${daemonPort}`
  const web = withWeb ? `http://127.0.0.1:${webPort}` : ''
  let output = ''
  const children: ChildProcess[] = []
  // The npm registry, as far as the daemon's look for a newer release goes.
  let latest = BUILT_VERSION
  const registryPort = await freePort()
  const registry = createHttpServer((request, response) => {
    if (request.url !== '/bazilion/latest') {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({ name: 'bazilion', version: latest, engines: { node: '^26.12.1' } }),
    )
  })
  await new Promise<void>((resolve) => registry.listen(registryPort, '127.0.0.1', resolve))
  let daemonChild: ChildProcess | undefined
  // The test run switches the look for releases off for the daemons it boots; this one asks the
  // stand-in registry instead.
  // Nor does it take over where commands run from the shell that runs the tests: first run
  // asks.
  const { BAZILION_UPDATE_CHECK: _off, BAZILION_BASH_SANDBOX: _place, ...inherited } = inherit
  const start = (args: string[], extra: Record<string, string>) => {
    const child = spawn(process.execPath, args, {
      cwd: home,
      env: {
        ...inherited,
        BAZILION_HOME: home,
        BAZILION_SCHEDULER: 'off',
        PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
        // Nor the models of memory search by meaning (BAZ-142): notes are found by keywords.
        BAZILION_MEMORY_SEARCH: 'keywords',
        ...(modelUrl ? { LMSTUDIO_URL: modelUrl } : {}),
        npm_config_registry: `http://127.0.0.1:${registryPort}`,
        ...env,
        ...extra,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    })
    child.stdout?.on('data', (chunk) => {
      output += chunk
    })
    child.stderr?.on('data', (chunk) => {
      output += chunk
    })
    children.push(child)
    groups.add(child)
    child.once('exit', () => groups.delete(child))
    return child
  }

  const boot = async (webDist?: string) => {
    daemonChild = updater
      ? start([DAEMON], {
          BAZILION_DAEMON_PORT: String(daemonPort),
          BAZILION_UPDATER: JSON.stringify(updater),
        })
      : start([CLI, 'serve', '--daemon-port', String(daemonPort)], {
          BAZILION_DAEMON_PORT: String(daemonPort),
        })
    await waitFor(
      `${daemon}/api/health`,
      (status) => status === 200 || status === 401,
      'the daemon',
      () => output,
    )
    if (!withWeb) return
    start([WEB_SERVER], {
      BAZILION_DAEMON: daemon,
      BAZILION_HOST: '127.0.0.1',
      BAZILION_PORT: String(webPort),
      ...(webDist ? { BAZILION_WEB_DIST: webDist } : {}),
    })
    await waitFor(
      `${web}/login`,
      (status) => status === 200,
      'the web server',
      () => output,
    )
  }
  try {
    await boot()
  } catch (error) {
    // Nothing that started is left running, nor a scratch home behind.
    await Promise.all(children.splice(0).map(stopGroup))
    await new Promise((resolve) => registry.close(resolve))
    if (!given) rmSync(home, { recursive: true, force: true })
    throw error
  }
  const token = (JSON.parse(readFileSync(join(home, 'auth.json'), 'utf8')) as { token: string })
    .token
  const headers = { authorization: `Bearer ${token}` }

  const instance: Instance = {
    home,
    web,
    daemon,
    token,
    async api<T>(path: string, init: { method?: string; body?: unknown } = {}) {
      const response = await fetch(`${daemon}${path}`, {
        method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
        headers: {
          ...headers,
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      })
      const text = await response.text()
      if (!response.ok)
        throw new Error(`${init.method ?? 'GET'} ${path}: ${response.status} ${text.slice(0, 300)}`)
      return (text ? JSON.parse(text) : undefined) as T
    },
    async chat(agentId, message, { signal, ...options } = {}) {
      const response = await fetch(`${daemon}/api/agents/${agentId}/chat`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ message, attachments: [], ...options }),
        ...(signal ? { signal } : {}),
      })
      const text = await response.text()
      if (!response.ok) throw new Error(`chat ${agentId}: ${response.status} ${text.slice(0, 300)}`)
      return text
    },
    async restart(options = {}) {
      await Promise.all(children.splice(0).map(stopGroup))
      await boot(options.webDist)
    },
    async release(version) {
      latest = version
      await instance.api('/api/update/check', { method: 'POST' })
    },
    daemonEnded() {
      const child = daemonChild
      if (!child) return Promise.resolve(null)
      if (child.exitCode !== null) return Promise.resolve(child.exitCode)
      return new Promise((resolve) => child.once('close', resolve))
    },
    async stop() {
      await Promise.all(children.splice(0).map(stopGroup))
      await new Promise((resolve) => registry.close(resolve))
      if (!given) rmSync(home, { recursive: true, force: true })
    },
  }
  return instance
}

/**
 * Connect LM Studio (the stand-in), choose its model and say where commands run, as first run
 * does. `commands: null` leaves that unsaid, as someone who has only connected a provider.
 */
export async function connectStandIn(
  instance: Instance,
  model: string,
  { commands = 'off' }: { commands?: 'off' | 'docker' | null } = {},
): Promise<void> {
  await instance.api('/api/config/providers/lmstudio/enabled', {
    method: 'PUT',
    body: { enabled: true },
  })
  await instance.api('/api/config/providers/lmstudio/models', {
    method: 'PUT',
    body: { models: [model] },
  })
  if (commands) {
    await instance.api('/api/config/fields/BAZILION_BASH_SANDBOX', {
      method: 'PUT',
      body: { value: commands },
    })
  }
}
