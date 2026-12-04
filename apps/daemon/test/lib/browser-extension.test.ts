// Bazilion's extension for Chrome: the files written into the home, the handshake that proves each
// side holds the home's key, and the pool working in the operator's Chrome through it. The live
// part loads the extension into a real Chrome started here on a scratch profile, standing in for
// the operator's own: over the browser's debugging pipe, the one way a test can load an extension
// into a branded Chrome. It is skipped when no browser is installed.

import { type ChildProcess, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import { type AddressInfo, connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { type WebSocket as Client, WebSocket, WebSocketServer } from 'ws'
import { resolvePaths } from '../../src/core/paths.ts'
import type { BrowserConfig } from '../../src/lib/browser/config.ts'
import { findBrowserExecutable } from '../../src/lib/browser/executable.ts'
import {
  CHROME_EXTENSION_SECRET_KEY,
  chromeExtensionDir,
  chromeExtensionKey,
  extensionHost,
  writeChromeExtension,
} from '../../src/lib/browser/extension-files.ts'
import {
  acceptChromeExtension,
  browserName,
  closeExtensionLink,
  connectedExtension,
  EXTENSION_PATH,
  EXTENSION_PROTOCOL,
  extensionProof,
  extensionState,
} from '../../src/lib/browser/extension-link.ts'
import {
  browserStatus,
  closeBrowserSession,
  invokeBrowserAction,
} from '../../src/lib/browser/pool.ts'
import { getCtx } from '../../src/lib/ctx.ts'
import { resources, shutdownResources } from '../../src/lib/resources.ts'
import { toolEnvironment } from '../../src/runtime/shell/security.ts'
import type { ToolResultPart } from '../../src/runtime/tools/types.ts'
import { createInstrumentedOrigin, type InstrumentedOrigin } from '../fixtures/browser-managed.ts'

const root = mkdtempSync(join(tmpdir(), 'baz-browser-extension-'))
// Retries, because a browser's helper processes can still write while it is removed.
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

const CHROME_158 =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'

/** A WebSocket server that hands its upgrades to the daemon's handler, as the daemon's server does. */
async function daemonServer(key: () => string, port = 0): Promise<Server> {
  const server = createServer((_req, res) => res.writeHead(404).end())
  server.on('upgrade', acceptChromeExtension(key))
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  return server
}
const portOf = (server: Server) => (server.address() as AddressInfo).port
const closeServer = (server: Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })

/** What a home's extension folder holds: the extension's files and the connection. */
const WRITTEN = [
  'background.js',
  'connection.json',
  'icon-128.png',
  'icon-16.png',
  'icon-32.png',
  'icon-48.png',
  'manifest.json',
]

test('the extension and its connection are written into the home, and again only when changed', () => {
  const home = join(root, 'files-home')
  const dir = writeChromeExtension(home, { host: '127.0.0.1', port: 4321, key: 'k1' })
  expect(dir).toBe(chromeExtensionDir(home))
  expect(readdirSync(dir).sort()).toEqual(WRITTEN)
  expect(JSON.parse(readFileSync(join(dir, 'connection.json'), 'utf8'))).toEqual({
    host: '127.0.0.1',
    port: 4321,
    key: 'k1',
  })
  // The key is the home's: neither the folder nor the file is open to other users.
  expect(statSync(dir).mode & 0o777).toBe(0o700)
  expect(statSync(join(dir, 'connection.json')).mode & 0o777).toBe(0o600)

  const code = statSync(join(dir, 'background.js')).ino
  writeChromeExtension(home, { host: '127.0.0.1', port: 4322, key: 'k1' })
  expect(statSync(join(dir, 'background.js')).ino).toBe(code)
  expect(JSON.parse(readFileSync(join(dir, 'connection.json'), 'utf8')).port).toBe(4322)
  expect(readdirSync(dir).sort()).toEqual(WRITTEN)

  // A daemon that listens on every address is reached on this computer's own.
  expect(extensionHost('0.0.0.0')).toBe('127.0.0.1')
  expect(extensionHost('::')).toBe('127.0.0.1')
  expect(extensionHost('127.0.0.1')).toBe('127.0.0.1')
  expect(extensionHost('::1')).toBe('::1')
})

test('the extension speaks what the daemon speaks, and asks Chrome for what it uses', () => {
  const source = new URL('../../src/lib/browser/chrome-extension/', import.meta.url)
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', source), 'utf8'))
  expect([...manifest.permissions].sort()).toEqual([
    'alarms',
    'debugger',
    'downloads',
    'tabGroups',
    'webNavigation',
  ])
  expect(manifest.host_permissions).toBeUndefined()
  // Baziu, at each size Chrome asks for: a PNG of that size (its header says, from byte 16).
  expect(Object.keys(manifest.icons).sort()).toEqual(['128', '16', '32', '48'])
  for (const [size, name] of Object.entries<string>(manifest.icons)) {
    const png = readFileSync(new URL(name, source))
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG')
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([Number(size), Number(size)])
  }
  const background = readFileSync(new URL('background.js', source), 'utf8')
  expect(background).toContain(`const PROTOCOL = ${EXTENSION_PROTOCOL}\n`)
  expect(background).toContain(`/chrome-extension\``)
  expect(EXTENSION_PATH).toBe('/chrome-extension')
})

test("the key of a home is made once, kept with the secrets, and kept from Agents' tools", () => {
  const { db, authToken } = getCtx()
  const key = chromeExtensionKey(db, authToken)
  expect(Buffer.from(key, 'base64url')).toHaveLength(32)
  expect(chromeExtensionKey(db, authToken)).toBe(key)
  expect(toolEnvironment({ [CHROME_EXTENSION_SECRET_KEY]: key, PATH: '/bin' }, authToken)).toEqual({
    PATH: '/bin',
  })
})

test('a browser is named by its Chrome version', () => {
  expect(browserName(CHROME_158)).toBe('Chrome 158')
  expect(browserName('')).toBe('Chrome')
})

describe('the handshake', () => {
  const key = randomBytes(32).toString('base64url')
  let server: Server

  beforeAll(async () => {
    server = await daemonServer(() => key)
  })
  afterAll(async () => {
    closeExtensionLink()
    await closeServer(server)
  })

  /**
   * A stand-in for the extension, in Node: it says hello, checks the daemon's proof, then sends
   * its own (also when the daemon's was wrong, to see the daemon refuse it).
   */
  function extension(
    options: { key?: string; origin?: string; protocol?: number; path?: string } = {},
  ) {
    const headers = options.origin === undefined ? {} : { origin: options.origin }
    const ws = new WebSocket(`ws://127.0.0.1:${portOf(server)}${options.path ?? EXTENSION_PATH}`, {
      headers,
    })
    const nonce = randomBytes(32).toString('base64url')
    const state = { daemonProved: false, ws }
    const outcome = new Promise<'ready' | { code: number } | { status: number }>((resolve) => {
      ws.on('unexpected-response', (_req, res) => resolve({ status: res.statusCode ?? 0 }))
      ws.on('error', () => {})
      ws.on('open', () =>
        ws.send(
          JSON.stringify({
            type: 'hello',
            protocol: options.protocol ?? EXTENSION_PROTOCOL,
            nonce,
            agent: CHROME_158,
          }),
        ),
      )
      ws.on('message', (data) => {
        const message = JSON.parse(String(data))
        if (message.type === 'challenge') {
          const own = options.key ?? key
          state.daemonProved = message.proof === extensionProof(own, 'daemon', nonce, message.nonce)
          ws.send(
            JSON.stringify({
              type: 'proof',
              proof: extensionProof(own, 'extension', nonce, message.nonce),
            }),
          )
        } else if (message.type === 'ready') resolve('ready')
        else if (typeof message.id === 'number') {
          ws.send(JSON.stringify({ id: message.id, result: { echo: message.method } }))
        }
      })
      ws.on('close', (code) => resolve({ code }))
    })
    return Object.assign(state, { outcome })
  }

  test('an extension with the key is connected, and the daemon proves it holds the key too', async () => {
    const chrome = extension({ origin: 'chrome-extension://abcdefghijklmnop' })
    expect(await chrome.outcome).toBe('ready')
    expect(chrome.daemonProved).toBe(true)
    expect(extensionState()).toEqual({ connected: true, browser: 'Chrome 158' })
    const link = await connectedExtension()
    await expect(link?.call('tab.open')).resolves.toEqual({ echo: 'tab.open' })

    // Another Chrome with the extension waits for its turn.
    const second = extension({ origin: 'chrome-extension://abcdefghijklmnop' })
    expect(await second.outcome).toEqual({ code: 4409 })
    expect(extensionState().connected).toBe(true)

    chrome.ws.close()
    await vi.waitFor(() => expect(extensionState().connected).toBe(false))
    await expect(link?.call('tab.open')).rejects.toThrow(/not connected/)
  })

  test('without the key, from a page, or elsewhere, nothing is connected', async () => {
    const wrong = extension({
      origin: 'chrome-extension://abcdefghijklmnop',
      key: randomBytes(32).toString('base64url'),
    })
    expect(await wrong.outcome).toEqual({ code: 4401 })
    // What the daemon proved holds for its own key, not for the one this side has.
    expect(wrong.daemonProved).toBe(false)
    expect(await extension({}).outcome).toEqual({ status: 403 })
    expect(await extension({ origin: 'https://example.com' }).outcome).toEqual({ status: 403 })
    expect(
      await extension({ origin: 'chrome-extension://abcdefghijklmnop', path: '/api/agents' })
        .outcome,
    ).toEqual({ status: 404 })
    expect(extensionState()).toEqual({ connected: false })
  })

  test('a malformed upgrade, or a hello too long, is refused, and the daemon goes on', async () => {
    for (const target of ['http://[', 'http://a:99999/', '*']) {
      const answer = await new Promise<string>((resolve) => {
        const socket = connect(portOf(server), '127.0.0.1', () =>
          socket.write(
            `GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
              'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
              'Origin: chrome-extension://abcdefghijklmnop\r\n\r\n',
          ),
        )
        let text = ''
        socket.on('data', (chunk) => {
          text += chunk
        })
        socket.on('close', () => resolve(text))
        socket.on('error', () => resolve(text))
      })
      expect(answer).not.toContain('101')
    }
    const long = new WebSocket(`ws://127.0.0.1:${portOf(server)}${EXTENSION_PATH}`, {
      headers: { origin: 'chrome-extension://abcdefghijklmnop' },
    })
    const code = await new Promise<number>((resolve) => {
      long.on('open', () => long.send(JSON.stringify({ type: 'hello', nonce: 'x'.repeat(10_000) })))
      long.on('close', (closed) => resolve(closed))
    })
    expect(code).toBe(4400)
    // Still there: an extension with the key is let in.
    const chrome = extension({ origin: 'chrome-extension://abcdefghijklmnop' })
    expect(await chrome.outcome).toBe('ready')
    chrome.ws.close()
    await vi.waitFor(() => expect(extensionState().connected).toBe(false))
  })

  test('an extension from another release is told so, and the next one in its place is let in', async () => {
    const old = extension({ origin: 'chrome-extension://abcdefghijklmnop', protocol: 0 })
    expect(await old.outcome).toEqual({ code: 4426 })
    expect(extensionState()).toEqual({ connected: false, otherRelease: true })
    const current = extension({ origin: 'chrome-extension://abcdefghijklmnop' })
    expect(await current.outcome).toBe('ready')
    expect(extensionState()).toEqual({ connected: true, browser: 'Chrome 158' })
    current.ws.close()
    await vi.waitFor(() => expect(extensionState().connected).toBe(false))
  })

  // Last: it closes this server to the extension. The extension tries again within a second, and
  // a connection taken while the daemon stops would hold it open.
  test('a daemon that stops ends every connection to Chrome and takes no other', async () => {
    const chrome = extension({ origin: 'chrome-extension://abcdefghijklmnop' })
    expect(await chrome.outcome).toBe('ready')
    // A second one that has not said hello yet.
    const quiet = new WebSocket(`ws://127.0.0.1:${portOf(server)}${EXTENSION_PATH}`, {
      headers: { origin: 'chrome-extension://abcdefghijklmnop' },
    })
    const quietClosed = new Promise<number>((resolve) => quiet.on('close', resolve))
    await new Promise((resolve) => quiet.on('open', resolve))
    const linkClosed = new Promise<number>((resolve) => chrome.ws.on('close', resolve))

    closeExtensionLink()
    expect(await linkClosed).toBe(1000)
    expect(await quietClosed).toBe(1000)
    expect(await extension({ origin: 'chrome-extension://abcdefghijklmnop' }).outcome).toEqual({
      status: 503,
    })

    // A daemon started again takes it.
    const next = await daemonServer(() => key)
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${portOf(next)}${EXTENSION_PATH}`, {
        headers: { origin: 'chrome-extension://abcdefghijklmnop' },
      })
      ws.on('error', () => {})
      await new Promise((resolve) => ws.on('open', resolve))
      ws.close()
    } finally {
      closeExtensionLink()
      await closeServer(next)
    }
  })
})

const available = (() => {
  try {
    findBrowserExecutable()
    return true
  } catch {
    return false
  }
})()

/** A browser driven over its debugging pipe: what the test does as the operator. */
interface Pipe {
  send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<T>
}

function pipeOf(process: ChildProcess): Pipe {
  const toBrowser = process.stdio[3] as Writable
  const fromBrowser = process.stdio[4] as Readable
  const pending = new Map<number, { resolve(value: unknown): void; reject(e: Error): void }>()
  let buffer = ''
  let next = 1
  fromBrowser.setEncoding('utf8')
  fromBrowser.on('data', (chunk: string) => {
    buffer += chunk
    for (let end = buffer.indexOf('\0'); end !== -1; end = buffer.indexOf('\0')) {
      const message = JSON.parse(buffer.slice(0, end))
      buffer = buffer.slice(end + 1)
      const call = pending.get(message.id)
      if (!call) continue
      pending.delete(message.id)
      if (message.error) call.reject(new Error(JSON.stringify(message.error)))
      else call.resolve(message.result)
    }
  })
  return {
    send<T>(method: string, params: Record<string, unknown> = {}, sessionId?: string) {
      const id = next++
      toBrowser.write(`${JSON.stringify({ id, method, params, sessionId })}\0`)
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      })
    },
  }
}

describe.skipIf(!available)("agents in the operator's Chrome, through the extension", () => {
  const home = join(root, 'home')
  const paths = resolvePaths(home)
  const profile = join(root, 'operator-profile')
  const downloads = join(root, 'operator-downloads')
  const key = randomBytes(32).toString('base64url')
  let server: Server
  let port: number
  let chrome: ChildProcess
  let operator: Pipe
  let origin: InstrumentedOrigin
  let operatorTab: string | undefined
  let extensionId = ''
  const config: BrowserConfig = {
    headless: true,
    allowPrivate: true,
    attach: true,
    tabGroups: 'bazilion',
    idleMs: 60_000,
    maxSessions: 4,
  }

  const run = (
    agent: string,
    action: string,
    args: Record<string, unknown> = {},
    overrides: Partial<BrowserConfig> = {},
  ) => invokeBrowserAction(agent, action, args, { ...config, ...overrides }, paths)
  const textOf = (parts: ToolResultPart[]) =>
    parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
  /** The tabs Playwright sees through the extension: only the agents'. */
  const seen = (agent: string) =>
    resources()
      .browsers.get(agent)
      ?.browser.context.pages()
      .map((page) => page.url())
  /** Every tab of the browser, as the operator has them. */
  const allTabs = async () =>
    (
      await operator.send<{ targetInfos: Array<{ type: string; url: string }> }>(
        'Target.getTargets',
      )
    ).targetInfos
      .filter((target) => target.type === 'page')
      .map((target) => target.url)
  /** Run `expression` in the operator's own tab, as they would. */
  async function inOperatorTab(expression: string): Promise<unknown> {
    const { targetInfos } = await operator.send<{
      targetInfos: Array<{ targetId: string; type: string; url: string }>
    }>('Target.getTargets')
    // The tab Chrome started with, wherever the operator has taken it since.
    const tab =
      targetInfos.find((target) => target.targetId === operatorTab) ??
      targetInfos.find((target) => target.url.endsWith('/operator-tab'))
    if (!tab) throw new Error("the operator's tab is not there")
    operatorTab = tab.targetId
    const { sessionId } = await operator.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId: tab.targetId,
      flatten: true,
    })
    try {
      const { result } = await operator.send<{ result: { value: unknown } }>(
        'Runtime.evaluate',
        { expression, returnByValue: true, awaitPromise: true },
        sessionId,
      )
      return result.value
    } finally {
      await operator.send('Target.detachFromTarget', { sessionId })
    }
  }

  /** Run `expression` in the extension's own worker: what Chrome's tab strip shows. */
  async function inExtension(expression: string): Promise<unknown> {
    const { targetInfos } = await operator.send<{
      targetInfos: Array<{ targetId: string; type: string; url: string }>
    }>('Target.getTargets')
    const worker = targetInfos.find(
      (target) =>
        target.type === 'service_worker' &&
        target.url.startsWith(`chrome-extension://${extensionId}/`),
    )
    if (!worker) throw new Error("the extension's worker is not running")
    const { sessionId } = await operator.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId: worker.targetId,
      flatten: true,
    })
    try {
      const { result } = await operator.send<{ result: { value: unknown } }>(
        'Runtime.evaluate',
        { expression, returnByValue: true, awaitPromise: true },
        sessionId,
      )
      return result.value
    } finally {
      await operator.send('Target.detachFromTarget', { sessionId })
    }
  }

  async function startChrome(): Promise<void> {
    chrome = spawn(
      findBrowserExecutable().path,
      [
        '--remote-debugging-pipe',
        '--enable-unsafe-extension-debugging',
        `--user-data-dir=${profile}`,
        '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        '--use-mock-keychain',
        '--password-store=basic',
        // The operator's own setting, which the agents' tabs must leave to theirs.
        '--force-dark-mode',
        `${origin.origin}/operator-tab`,
      ],
      {
        stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH ?? '', HOME: join(root, 'operator-home') },
      },
    )
    operator = pipeOf(chrome)
    // What the operator does once with Load unpacked.
    const loaded = await operator.send<{ id: string }>('Extensions.loadUnpacked', {
      path: chromeExtensionDir(home),
    })
    extensionId = loaded.id
  }

  async function stopChrome(): Promise<void> {
    if (!chrome || chrome.exitCode !== null || chrome.signalCode !== null) return
    const ended = new Promise((resolve) => chrome.once('exit', resolve))
    chrome.kill('SIGTERM')
    const timer = setTimeout(() => chrome.kill('SIGKILL'), 10_000)
    await ended
    clearTimeout(timer)
  }

  beforeAll(async () => {
    // The operator's browser saves downloads where its settings say: a folder of the test's.
    mkdirSync(downloads)
    mkdirSync(join(profile, 'Default'), { recursive: true })
    writeFileSync(
      join(profile, 'Default', 'Preferences'),
      JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } }),
    )
    origin = await createInstrumentedOrigin()
    server = await daemonServer(() => key)
    port = portOf(server)
    writeChromeExtension(home, { host: '127.0.0.1', port, key })
    await startChrome()
    // A first start from a cold disk can take a while (see STARTUP_MS in launch.ts).
    await vi.waitFor(() => expect(extensionState().connected).toBe(true), { timeout: 60_000 })
  }, 90_000)

  afterAll(async () => {
    await shutdownResources()
    closeExtensionLink()
    if (server) await closeServer(server)
    await origin?.close()
    // Chrome writes its last journals into the profile as it closes, so its profile is removed
    // only once it has ended.
    await stopChrome()
  })

  test("an agent works in tabs of its own, and never sees the operator's", {
    timeout: 60_000,
  }, async () => {
    expect(textOf(await run('ext-a', 'tabs', { op: 'list' }))).toBe('No tabs are open.')
    const nav = textOf(await run('ext-a', 'navigate', { url: `${origin.origin}/agent-a` }))
    expect(nav).toContain('instrumented origin')
    await run('ext-b', 'navigate', { url: `${origin.origin}/agent-b` })

    const tabsA = textOf(await run('ext-a', 'tabs', { op: 'list' }))
    expect(tabsA).toContain('/agent-a')
    expect(tabsA).not.toContain('/operator-tab')
    expect(tabsA).not.toContain('/agent-b')
    // Through the extension, Bazilion does not even see the operator's tab.
    expect(seen('ext-a')).toEqual(
      expect.arrayContaining([`${origin.origin}/agent-a`, `${origin.origin}/agent-b`]),
    )
    expect(seen('ext-a')).not.toContain(`${origin.origin}/operator-tab`)
    expect(await allTabs()).toEqual(
      expect.arrayContaining([
        `${origin.origin}/operator-tab`,
        `${origin.origin}/agent-a`,
        `${origin.origin}/agent-b`,
      ]),
    )

    const status = browserStatus('ext-a', config, paths, true)
    expect(status.running).toBe(true)
    expect(status.browser).toEqual({
      name: 'Your Chrome, through Bazilion’s extension',
      mode: 'attached',
    })
    // Both agents' tabs are in one tab group, "Bazilion"; the operator's tab is in none. (The
    // extension cannot read the tabs' addresses: it has no need to.)
    const grouped = (await inExtension(
      `Promise.all([chrome.tabGroups.query({}), chrome.tabs.query({})]).then(([groups, tabs]) =>
        tabs.map((tab) => groups.find((group) => group.id === tab.groupId)?.title ?? 'none').sort())`,
    )) as string[]
    expect(grouped).toEqual(['Bazilion', 'Bazilion', 'none'])
    // The agents' tabs act as focused, and leave the operator's colour scheme to the operator.
    expect(await inOperatorTab("matchMedia('(prefers-color-scheme: dark)').matches")).toBe(true)
    await closeBrowserSession('ext-a')
    await closeBrowserSession('ext-b')
  })

  test("a tab that an agent's page opens is the agent's too", { timeout: 60_000 }, async () => {
    await run('ext-popup', 'navigate', { url: `${origin.origin}/popup-page` })
    const page = resources().browsers.get('ext-popup')?.browser.pages()[0]
    if (!page) throw new Error('the agent has no tab')
    await page.click('#open')
    await vi.waitFor(async () =>
      expect(textOf(await run('ext-popup', 'tabs', { op: 'list' }))).toContain('/agent-popup'),
    )
    await closeBrowserSession('ext-popup')
    expect(await allTabs()).not.toContain(`${origin.origin}/agent-popup`)
  })

  test("stopping a session closes the agent's tabs and leaves the browser running", {
    timeout: 60_000,
  }, async () => {
    await run('ext-a', 'navigate', { url: `${origin.origin}/agent-a` })
    await run('ext-b', 'navigate', { url: `${origin.origin}/agent-b` })
    await closeBrowserSession('ext-a')

    const left = await allTabs()
    expect(left).toContain(`${origin.origin}/operator-tab`)
    expect(left).toContain(`${origin.origin}/agent-b`)
    expect(left).not.toContain(`${origin.origin}/agent-a`)
    await closeBrowserSession('ext-b')
    expect(chrome.exitCode).toBeNull()
    expect(await allTabs()).toEqual([`${origin.origin}/operator-tab`])
  })

  test("private addresses and downloads are refused in the agent's tabs", {
    timeout: 60_000,
  }, async () => {
    origin.hits.length = 0
    // A page that reaches for a loopback address. Chrome lets no extension open a data: address,
    // so the page is written into a blank tab.
    await run('ext-guard', 'navigate', { url: 'about:blank' }, { allowPrivate: false })
    const guarded = resources().browsers.get('ext-guard')?.browser.pages()[0]
    if (!guarded) throw new Error('the agent has no tab')
    await guarded.setContent(
      `<img src="${origin.origin}/private-img">` +
        `<script>fetch("${origin.origin}/private-fetch",{mode:"no-cors"}).catch(()=>{}).finally(()=>{document.title="done"})</script>`,
    )
    await guarded.waitForFunction('document.title === "done"')
    expect(origin.hits).toEqual([])
    await expect(
      run('ext-guard', 'navigate', { url: `${origin.origin}/direct` }, { allowPrivate: false }),
    ).rejects.toThrow(/navigation blocked/)
    await closeBrowserSession('ext-guard')

    await run('ext-dl', 'navigate', { url: `${origin.origin}/download-page` })
    const tab = resources().browsers.get('ext-dl')?.browser.pages()[0]
    if (!tab) throw new Error('the agent has no tab')
    // Two of the same address: both refused.
    await tab.click('#dl')
    await tab.click('#dl')
    await vi.waitFor(() => expect(origin.hits.filter((hit) => hit === '/file.bin')).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(readdirSync(downloads)).toEqual([])

    // The operator's own download goes where their browser saves, while an agent works there.
    await inOperatorTab(`location.href = ${JSON.stringify(`${origin.origin}/download-page`)}`)
    await vi.waitFor(async () =>
      expect(await inOperatorTab('document.title')).toBe('download-probe'),
    )
    await inOperatorTab("document.getElementById('dl').click()")
    await vi.waitFor(() => expect(readdirSync(downloads)).toEqual(['probe.bin']), {
      timeout: 10_000,
    })
    await inOperatorTab(`location.href = ${JSON.stringify(`${origin.origin}/operator-tab`)}`)

    // Some moments later an Agent's tab downloads the same address: the operator's file stays.
    await new Promise((resolve) => setTimeout(resolve, 6_000))
    const hits = origin.hits.filter((hit) => hit === '/file.bin').length
    await tab.click('#dl')
    await vi.waitFor(() =>
      expect(origin.hits.filter((hit) => hit === '/file.bin')).toHaveLength(hits + 1),
    )
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(readdirSync(downloads)).toEqual(['probe.bin'])
    await closeBrowserSession('ext-dl')
  })

  test('Bazilion restarted while Chrome stays open: the extension comes back by itself', {
    timeout: 60_000,
  }, async () => {
    await run('ext-restart', 'navigate', { url: `${origin.origin}/agent-before` })
    // The daemon stops: Chrome lets go of the agent's tab, which stays open as the operator's.
    closeExtensionLink()
    await closeServer(server)
    await vi.waitFor(() =>
      expect(resources().browsers.get('ext-restart')?.browser.running).toBe(false),
    )
    expect(await allTabs()).toContain(`${origin.origin}/agent-before`)

    // And starts again on the same port: nothing is asked of the operator.
    server = await daemonServer(() => key, port)
    await vi.waitFor(() => expect(extensionState().connected).toBe(true), { timeout: 30_000 })
    await run('ext-restart', 'navigate', { url: `${origin.origin}/agent-after` })
    const tabs = textOf(await run('ext-restart', 'tabs', { op: 'list' }))
    expect(tabs).toContain('/agent-after')
    expect(tabs).not.toContain('/agent-before')
    await closeBrowserSession('ext-restart')
  })

  test('Chrome restarted while Bazilion keeps running: the extension comes back by itself', {
    timeout: 90_000,
  }, async () => {
    await run('ext-chrome', 'navigate', { url: `${origin.origin}/agent-before` })
    await stopChrome()
    await vi.waitFor(() => expect(extensionState().connected).toBe(false))
    await startChrome()
    await vi.waitFor(() => expect(extensionState().connected).toBe(true), { timeout: 60_000 })
    await run('ext-chrome', 'navigate', { url: `${origin.origin}/agent-after` })
    expect(textOf(await run('ext-chrome', 'tabs', { op: 'list' }))).toContain('/agent-after')
    await closeBrowserSession('ext-chrome')
  })

  test('the extension says nothing to a daemon that does not prove it holds the key', {
    timeout: 60_000,
  }, async () => {
    // Something else answers where the extension looks for Bazilion.
    const impostor = createServer()
    const sockets = new WebSocketServer({ server: impostor })
    const heard: unknown[] = []
    const closed = new Promise<number>((resolve) => {
      sockets.on('connection', (ws: Client) => {
        ws.on('message', (data) => {
          const message = JSON.parse(String(data))
          heard.push(message.type ?? `answer to ${message.id}`)
          if (message.type === 'hello') {
            // All at once, before the extension can have checked the proof: its challenge, that
            // it is ready, and a command.
            ws.send(
              JSON.stringify({
                type: 'challenge',
                nonce: randomBytes(32).toString('base64url'),
                proof: randomBytes(32).toString('base64url'),
              }),
            )
            ws.send(JSON.stringify({ type: 'ready' }))
            ws.send(JSON.stringify({ id: 1, method: 'tab.open', params: {} }))
            // One it would answer at once, before any proof could be checked.
            ws.send(JSON.stringify({ id: 2, method: 'tab.focus', params: { tabId: -1 } }))
          }
        })
        ws.on('close', (code) => resolve(code))
      })
    })
    await new Promise<void>((resolve) => impostor.listen(0, '127.0.0.1', resolve))
    writeChromeExtension(home, { host: '127.0.0.1', port: portOf(impostor), key })
    const before = await allTabs()
    closeExtensionLink()
    try {
      expect(await closed).toBe(4401)
      // It answered nothing: no proof, no result, and no tab was opened.
      expect(heard).toEqual(['hello'])
      expect(await allTabs()).toEqual(before)
      expect(extensionState().connected).toBe(false)
    } finally {
      sockets.close()
      impostor.closeAllConnections()
      await new Promise((resolve) => impostor.close(resolve))
      writeChromeExtension(home, { host: '127.0.0.1', port, key })
    }
  })
})
