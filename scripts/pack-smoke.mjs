#!/usr/bin/env node
// Smoke test of the packed CLI: install the tarball into a scratch npm prefix from a stand-in
// registry, check that npm installed the tree its shrinkwrap names and that every
// package the bundle imports is installed, serve a scratch home against a stub OpenAI-compatible
// provider, run one chat turn through the bundled worker, render the bundled web login page, then
// stop everything.
//
//   node scripts/pack-smoke.mjs <path/to/bazilion-x.y.z.tgz>

import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { notAsShrinkwrapped } from './installed-tree.mjs'

const execFileAsync = promisify(execFile)

const tarball = resolve(process.argv[2] ?? '')
if (!process.argv[2] || !existsSync(tarball)) {
  console.error('usage: node scripts/pack-smoke.mjs <bazilion-x.y.z.tgz>')
  process.exit(2)
}
const expectedVersion = JSON.parse(
  readFileSync(join(import.meta.dirname, '../apps/cli/package.json'), 'utf8'),
).version
const REPLY = 'pack smoke reply'

const scratch = mkdtempSync(join(tmpdir(), 'bazilion-pack-smoke-'))
const prefix = join(scratch, 'prefix')
const home = join(scratch, 'home')
const WINDOWS = process.platform === 'win32'
// npm's global layout: `<prefix>/lib/node_modules` and `<prefix>/bin`, on Windows
// `<prefix>\node_modules` and the commands in the prefix itself.
const packageDir = WINDOWS
  ? join(prefix, 'node_modules', 'bazilion')
  : join(prefix, 'lib', 'node_modules', 'bazilion')
const bin = WINDOWS ? join(prefix, 'bazilion.cmd') : join(prefix, 'bin', 'bazilion')
/**
 * What runs `bazilion`: its command, but on Windows the package's entry under this Node, since
 * Node starts a `.cmd` only through a shell. The command itself is tried there once, below.
 */
const bazilion = WINDOWS ? [process.execPath, join(packageDir, 'dist', 'cli.js')] : [bin]
/** Static and dynamic imports of a bare package name (group 1), ignoring any subpath. */
const BARE_IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(?\s*)["']((?:@[\w.-]+\/)?\w[\w.-]*)(?:\/[^"']*)?["']/g
/** Long-running children, each the leader of its own process group (on Windows, of its tree). */
const children = []

function step(name) {
  console.log(`==> ${name}`)
}

/**
 * Signal a child's whole process group: `bazilion serve` runs the daemon as its own child. On
 * Windows, which has no signals to send, the tree is ended.
 */
function signalGroup(child, signal) {
  if (WINDOWS) {
    try {
      execFileSync(
        join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
        ['/F', '/T', '/PID', String(child.pid)],
        { stdio: 'ignore', windowsHide: true },
      )
    } catch {
      // Ended already.
    }
    return
  }
  try {
    process.kill(-child.pid, signal)
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
  }
}

// The children are outside this process group, so an interrupted run stops them itself.
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    for (const { child } of children) if (child.pid !== undefined) signalGroup(child, 'SIGKILL')
    rmSync(scratch, { recursive: true, force: true })
    process.exit(1)
  })

/** Run a command to completion and return its stdout; a failure reports the command's stderr. */
async function run(command, args, env = {}) {
  // Asynchronous on purpose: the stub provider below is served from this process.
  const { stdout } = await execFileAsync(command, args, {
    env: { ...process.env, ...env },
    // npm and the bazilion command are `.cmd` files on Windows, which only a shell runs.
    shell: WINDOWS && /\.cmd$|^npm$/.test(command),
    windowsHide: true,
  })
  return stdout
}

/** Start a long-running child and resolve with the URL it prints once it is listening. */
function startListening(command, args, env, pattern) {
  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: !WINDOWS,
    windowsHide: true,
  })
  // 'close' waits for every process holding the output pipes, the daemon included.
  const closed = new Promise((done) => child.once('close', done))
  children.push({ child, closed })
  let output = ''
  return new Promise((resolveUrl, reject) => {
    const fail = (error) => {
      clearTimeout(timer)
      reject(error)
    }
    const timer = setTimeout(() => fail(new Error(`no listening line:\n${output}`)), 60_000)
    const onData = (chunk) => {
      output += chunk
      const url = pattern.exec(output)?.[1]
      if (url) {
        clearTimeout(timer)
        resolveUrl(url)
      }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.once('error', fail)
    child.once('exit', (code) =>
      fail(new Error(`exited with ${code} before listening:\n${output}`)),
    )
  })
}

async function stop({ child, closed }) {
  if (child.pid === undefined) return
  signalGroup(child, 'SIGTERM')
  const timer = setTimeout(() => signalGroup(child, 'SIGKILL'), 10_000)
  await closed
  clearTimeout(timer)
}

// A stub OpenAI-compatible endpoint that streams one fixed assistant reply.
const provider = createServer((request, response) => {
  request.resume()
  if (request.method === 'GET' && request.url === '/api/v1/models') {
    // LM Studio's own listing: the smoke model is loaded, with the window it says.
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({
        models: [
          {
            key: 'smoke-model',
            loaded_instances: [{ id: 'smoke-model', config: { context_length: 32768 } }],
          },
        ],
      }),
    )
    return
  }
  if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) {
    response.writeHead(404).end()
    return
  }
  const chunk = (delta, finishReason = null) =>
    `data: ${JSON.stringify({ id: 'smoke', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  response.end(
    `${chunk({ role: 'assistant', content: REPLY })}${chunk({}, 'stop')}data: [DONE]\n\n`,
  )
})

try {
  // From a registry, as Bazilion is installed and updated: npm installs from a package's
  // shrinkwrap only when the registry says it has one, never from a file named on its own.
  step(`npm install -g bazilion@${expectedVersion}, from a registry serving ${tarball}`)
  const registry = await startListening(
    process.execPath,
    [join(import.meta.dirname, 'release-registry.mjs'), '0', tarball],
    {},
    /release registry for \S+ \(latest \S+\) at (http:\/\/\S+)\n/,
  )
  await run(
    'npm',
    [
      'install',
      '-g',
      '--no-audit',
      '--no-fund',
      '--prefer-online',
      '--prefix',
      prefix,
      `bazilion@${expectedVersion}`,
    ],
    { PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1', npm_config_registry: registry },
  )

  step('bazilion --version')
  const version = (await run(bin, ['--version'])).trim()
  if (version !== expectedVersion)
    throw new Error(`version ${version}, expected ${expectedVersion}`)

  step('npm installed the tree that npm-shrinkwrap.json names')
  const differing = notAsShrinkwrapped(packageDir)
  if (differing.length > 0) {
    throw new Error(`npm did not install what the shrinkwrap names:\n${differing.join('\n')}`)
  }

  // The web server build is split per route, so a page render alone does not load every import.
  step('every package the bundle imports is a declared, installed dependency')
  const { dependencies } = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
  const imported = new Set()
  for (const file of readdirSync(join(packageDir, 'dist'), { recursive: true })) {
    if (!/\.m?js$/.test(file)) continue
    const source = readFileSync(join(packageDir, 'dist', file), 'utf8')
    for (const [, name] of source.matchAll(BARE_IMPORT)) if (!isBuiltin(name)) imported.add(name)
  }
  const missing = [...imported].filter(
    (name) => !dependencies[name] || !existsSync(join(packageDir, 'node_modules', name)),
  )
  if (missing.length > 0) throw new Error(`not installed as dependencies: ${missing.join(', ')}`)

  step('bazilion serve on a fresh home')
  await new Promise((done) => provider.listen(0, '127.0.0.1', done))
  const daemonUrl = await startListening(
    bazilion[0],
    [...bazilion.slice(1), 'serve', '--daemon-port', '0'],
    {
      BAZILION_HOME: home,
      LMSTUDIO_URL: `http://127.0.0.1:${provider.address().port}/v1`,
      BAZILION_SCHEDULER: 'off',
      // A machine without a browser must not start downloading Chromium during the smoke.
      PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
    },
    /bazilion daemon listening at (http:\/\/\S+)\n/,
  )
  const health = await (await fetch(`${daemonUrl}/api/health`)).json()
  if (health.ok !== true) throw new Error(`unhealthy daemon: ${JSON.stringify(health)}`)

  step("the daemon writes Bazilion's extension for Chrome into the home")
  const manifest = JSON.parse(readFileSync(join(home, 'chrome-extension', 'manifest.json'), 'utf8'))
  const named = [manifest.background.service_worker, ...Object.values(manifest.icons)]
  for (const name of ['manifest.json', 'connection.json', ...named]) {
    if (!existsSync(join(home, 'chrome-extension', name))) {
      throw new Error(`chrome-extension/${name} is not in the home: is it in the package?`)
    }
  }

  step('configure a provider, spawn an Agent and chat through the bundled worker')
  const cli = (...args) =>
    run(bazilion[0], [...bazilion.slice(1), ...args], {
      BAZILION_HOME: home,
      BAZILION_SERVER: daemonUrl,
    })
  await cli('provider', 'enable', 'lmstudio')
  await cli('provider', 'models', 'lmstudio', 'smoke-model')
  // A new home is asked where commands run, and no Agent is made before the answer.
  const early = await cli('agent', 'spawn', '--template', 'default').then(
    () => 'made',
    (error) => String(error.stderr ?? error.message),
  )
  if (!early.includes('say where Agents run commands first')) {
    throw new Error(`an Agent before it was said where commands run: ${early}`)
  }
  await cli('config', 'set', 'BAZILION_BASH_SANDBOX', 'off')
  const spawned = await cli('agent', 'spawn', '--template', 'default')
  const agentId = /spawned agent (\S+)/.exec(spawned)?.[1]
  if (!agentId) throw new Error('agent spawn printed no id')
  const chat = await cli('agent', 'chat', agentId, '--message', 'hi')
  if (!chat.includes(REPLY)) throw new Error(`chat reply missing:\n${chat}`)

  step('the bundled web UI renders the login page')
  const webUrl = await startListening(
    process.execPath,
    [join(packageDir, 'dist', 'web-server.js')],
    {
      BAZILION_HOME: home,
      BAZILION_DAEMON: daemonUrl,
      BAZILION_HOST: '127.0.0.1',
      BAZILION_PORT: '0',
    },
    /bazilion web UI listening at (http:\/\/\S+)\n/,
  )
  const login = await fetch(`${webUrl}/login`)
  const html = await login.text()
  if (login.status !== 200 || !html.includes('Open Bazilion'))
    throw new Error(`login page: HTTP ${login.status}`)

  console.log('pack smoke test passed')
} finally {
  await Promise.all(children.map(stop))
  provider.closeAllConnections()
  provider.close()
  rmSync(scratch, { recursive: true, force: true })
}
