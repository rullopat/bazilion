// BAZILION_BROWSER_ATTACH_URL: the pool working in a browser started with a debugging port of its
// own. It runs against a real Chromium started here with remote debugging on a scratch profile,
// standing in for that browser; it is skipped when no browser is installed. The operator's Chrome
// through Bazilion's extension is browser-extension.test.ts.

import { type ChildProcess, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { resolvePaths } from '../../src/core/paths.ts'
import { disconnectRunningBrowsers } from '../../src/lib/browser/attach.ts'
import type { BrowserConfig } from '../../src/lib/browser/config.ts'
import { findBrowserExecutable } from '../../src/lib/browser/executable.ts'
import {
  browserStatus,
  closeBrowserSession,
  invokeBrowserAction,
} from '../../src/lib/browser/pool.ts'
import { resources, shutdownResources } from '../../src/lib/resources.ts'
import type { ToolResultPart } from '../../src/runtime/tools/types.ts'
import { createInstrumentedOrigin, type InstrumentedOrigin } from '../fixtures/browser-managed.ts'
import { createUploadOrigin, keptUploads, refIn, uploadTool } from '../fixtures/browser-upload.ts'

const root = mkdtempSync(join(tmpdir(), 'baz-browser-attach-'))
// Retries, because a browser's helper processes can still write while it is removed.
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

/** The endpoint in a browser's `DevToolsActivePort` file (port, then path), once it is written. */
function publishedEndpoint(content: string): string | null {
  const [port, path] = content
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  return port && /^\d+$/.test(port) && path?.startsWith('/')
    ? `ws://127.0.0.1:${port}${path}`
    : null
}

const available = (() => {
  try {
    findBrowserExecutable()
    return true
  } catch {
    return false
  }
})()

describe.skipIf(!available)('agents in a running browser', () => {
  const home = join(root, 'home')
  const paths = resolvePaths(home)
  const profile = join(root, 'operator-profile')
  const downloads = join(root, 'operator-downloads')
  let chrome: ChildProcess
  let origin: InstrumentedOrigin
  let config: BrowserConfig

  const run = (
    agent: string,
    action: string,
    args: Record<string, unknown> = {},
    overrides: Partial<BrowserConfig> = {},
  ) => invokeBrowserAction(agent, action, args, { ...config, ...overrides }, paths)
  const textOf = (parts: ToolResultPart[]) =>
    parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
  /** Every tab of the browser, the operator's included, as the pool's shared connection sees it. */
  const allTabs = (agent: string) =>
    resources()
      .attached.get(agent)
      ?.browser.context.pages()
      .map((page) => page.url())

  beforeAll(async () => {
    // The operator's browser saves downloads where its settings say: a folder of the test's.
    mkdirSync(downloads)
    mkdirSync(join(profile, 'Default'), { recursive: true })
    writeFileSync(
      join(profile, 'Default', 'Preferences'),
      JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } }),
    )
    origin = await createInstrumentedOrigin()
    // The operator's browser, with one tab of their own open.
    chrome = spawn(
      findBrowserExecutable().path,
      [
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        '--use-mock-keychain',
        '--password-store=basic',
        // The operator's own setting, which the connection must leave to their tabs.
        '--force-dark-mode',
        `${origin.origin}/operator-tab`,
      ],
      { stdio: 'ignore', env: { PATH: process.env.PATH ?? '', HOME: join(root, 'operator-home') } },
    )
    // The browser creates this file, then writes into it: wait for an endpoint, not for the file.
    // A first start from a cold disk can take a while (see STARTUP_MS in launch.ts).
    const portFile = join(profile, 'DevToolsActivePort')
    const endpoint = await vi.waitFor(
      () => {
        const published = existsSync(portFile)
          ? publishedEndpoint(readFileSync(portFile, 'utf8'))
          : null
        if (!published) throw new Error('the browser published no endpoint')
        return published
      },
      { timeout: 60_000 },
    )
    config = {
      headless: true,
      allowPrivate: true,
      attach: true,
      attachUrl: endpoint,
      tabGroups: 'bazilion',
      idleMs: 60_000,
      maxSessions: 4,
    }
  }, 90_000)

  afterAll(async () => {
    await shutdownResources()
    await origin?.close()
    // Chrome writes its last journals into the profile as it closes, so its profile is removed
    // only once it has ended. A SIGKILL without waiting left a file behind now and then, and
    // removing the scratch root then failed.
    if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
      const ended = new Promise((resolve) => chrome.once('exit', resolve))
      chrome.kill('SIGTERM')
      const timer = setTimeout(() => chrome.kill('SIGKILL'), 10_000)
      await ended
      clearTimeout(timer)
    }
  })

  test("an agent works in tabs of its own and never sees the operator's", {
    timeout: 60_000,
  }, async () => {
    expect(textOf(await run('attach-a', 'tabs', { op: 'list' }))).toBe('No tabs are open.')
    const nav = textOf(await run('attach-a', 'navigate', { url: `${origin.origin}/agent-a` }))
    expect(nav).toContain('instrumented origin')
    await run('attach-b', 'navigate', { url: `${origin.origin}/agent-b` })

    const tabsA = textOf(await run('attach-a', 'tabs', { op: 'list' }))
    expect(tabsA).toContain('/agent-a')
    expect(tabsA).not.toContain('/operator-tab')
    expect(tabsA).not.toContain('/agent-b')
    expect(textOf(await run('attach-a', 'network'))).not.toMatch(/operator-tab|agent-b/)
    // All three share the one browser.
    expect(allTabs('attach-a')).toEqual(
      expect.arrayContaining([
        `${origin.origin}/operator-tab`,
        `${origin.origin}/agent-a`,
        `${origin.origin}/agent-b`,
      ]),
    )

    const status = browserStatus('attach-a', config, paths, true)
    expect(status.running).toBe(true)
    expect(status.browser?.mode).toBe('attached')
  })

  test("the operator's tabs keep their colour scheme", { timeout: 60_000 }, async () => {
    try {
      await run('attach-scheme', 'navigate', { url: `${origin.origin}/agent-a` })
      const own = resources()
        .attached.get('attach-scheme')
        ?.browser.context.pages()
        .find((page) => page.url().endsWith('/operator-tab'))
      if (!own) throw new Error("the operator's tab is not there")
      expect(await own.evaluate("matchMedia('(prefers-color-scheme: dark)').matches")).toBe(true)
    } finally {
      await closeBrowserSession('attach-scheme')
    }
  })

  test('a page there is sent the files themselves, since the browser may be anywhere: no copy is kept, and none is dropped', {
    timeout: 60_000,
  }, async () => {
    const site = await createUploadOrigin()
    const workspace = join(root, 'upload-workspace')
    mkdirSync(workspace)
    try {
      writeFileSync(join(workspace, 'report.txt'), 'the report as it was given')
      writeFileSync(join(workspace, 'photo.png'), 'first picture')
      const upload = uploadTool(run, 'attach-upload', workspace, paths)
      const page = textOf(await run('attach-upload', 'navigate', { url: `${site.origin}/` }))
      const given = await upload(refIn(page, /button "Document" \[ref=(e\d+)\]/), ['report.txt'])
      expect(given).toContain('picked report.txt of 26 bytes')
      const pictures = await upload(refIn(given, /button "Choose pictures" \[ref=(e\d+)\]/), [
        'photo.png',
      ])
      expect(pictures).toContain('picked photo.png of 13 bytes')
      expect(keptUploads(paths)).toEqual([])
      // A drop takes a browser that reads the files itself.
      const area = refIn(page, /region "Drop files here" \[ref=(e\d+)\]/)
      const dropped = await upload(area, ['photo.png'], { drop: true })
      expect(dropped).toContain(
        "files are dropped only in a browser that reads them itself: your own, or the user's Chrome through Bazilion's extension",
      )
      expect(dropped).not.toMatch(/dropped photo\.png/)
      expect(keptUploads(paths)).toEqual([])
      // More than Playwright sends whole is refused before it is read, in words to act on.
      writeFileSync(join(workspace, 'film.mp4'), Buffer.alloc(51 * 1024 * 1024))
      const large = await upload(refIn(page, /button "Document" \[ref=(e\d+)\]/), ['film.mp4'])
      expect(large).toContain(
        'the files come to 50Mb or more together, which a browser reached at a debugging address does not take: it is sent the files whole',
      )
      expect(large).not.toMatch(/picked film\.mp4/)
      expect(keptUploads(paths)).toEqual([])
      // A file dialog a plain click opens is caught there too.
      const clicked = textOf(
        await run('attach-upload', 'click', {
          ref: refIn(page, /button "Choose pictures" \[ref=(e\d+)\]/),
        }),
      )
      expect(clicked).toMatch(/^A file dialog opened and was not shown\./)
      await run('attach-upload', 'click', { ref: refIn(pictures, /button "Send" \[ref=(e\d+)\]/) })
      const sent = textOf(await run('attach-upload', 'wait', { seconds: 30, text: 'received 1' }))
      expect(sent).toContain('Done waiting')
      const body = site.received[0] ?? Buffer.alloc(0)
      expect(body.includes('the report as it was given')).toBe(true)
      expect(body.includes('first picture')).toBe(true)
    } finally {
      await closeBrowserSession('attach-upload')
      await site.close()
    }
  })

  test("stopping a session closes the agent's tabs and leaves the browser running", {
    timeout: 60_000,
  }, async () => {
    await run('attach-a', 'navigate', { url: `${origin.origin}/agent-a` })
    await run('attach-b', 'navigate', { url: `${origin.origin}/agent-b` })
    await closeBrowserSession('attach-a')

    const left = allTabs('attach-b')
    expect(left).toContain(`${origin.origin}/operator-tab`)
    expect(left).toContain(`${origin.origin}/agent-b`)
    expect(left).not.toContain(`${origin.origin}/agent-a`)
    expect(chrome.exitCode).toBeNull()

    // The last session to close leaves the browser as it was before.
    await closeBrowserSession('attach-b')
    expect(chrome.exitCode).toBeNull()
    expect(textOf(await run('attach-a', 'tabs', { op: 'list' }))).toBe('No tabs are open.')
    expect(allTabs('attach-a')).toEqual([`${origin.origin}/operator-tab`])
  })

  test('Chrome is asked once: the connection it allowed outlives the sessions on it', {
    timeout: 60_000,
  }, async () => {
    // Chrome asks the operator to allow each new connection: count them on their way to it.
    const chromeAt = new URL(config.attachUrl ?? '')
    const open = new Set<Socket>()
    let made = 0
    const counter = createServer((socket) => {
      made++
      open.add(socket)
      const upstream = connect({ host: '127.0.0.1', port: Number(chromeAt.port) })
      socket.pipe(upstream).pipe(socket)
      const end = () => {
        open.delete(socket)
        socket.destroy()
        upstream.destroy()
      }
      socket.on('close', end).on('error', end)
      upstream.on('close', end).on('error', end)
    })
    await new Promise<void>((resolve) => counter.listen(0, '127.0.0.1', resolve))
    const through = {
      attachUrl: `ws://127.0.0.1:${(counter.address() as { port: number }).port}${chromeAt.pathname}`,
    }
    try {
      await run('attach-held-a', 'navigate', { url: `${origin.origin}/agent-a` }, through)
      await run('attach-held-b', 'navigate', { url: `${origin.origin}/agent-b` }, through)
      expect(made).toBe(1)
      // Nobody works in the browser any more (the idle reaper closes sessions the same way).
      await closeBrowserSession('attach-held-a')
      await closeBrowserSession('attach-held-b')
      expect(open.size).toBe(1)
      await run('attach-held-a', 'tabs', { op: 'list' }, through)
      expect(made).toBe(1)

      // A browser that quit is reached again at the next call.
      for (const socket of open) socket.destroy()
      await vi.waitFor(() =>
        expect(resources().attached.get('attach-held-a')?.browser.running).toBe(false),
      )
      expect(textOf(await run('attach-held-a', 'tabs', { op: 'list' }, through))).toBe(
        'No tabs are open.',
      )
      expect(made).toBe(2)

      // Another browser used: the one nobody works in any more is let go.
      await closeBrowserSession('attach-held-a')
      await run('attach-held-b', 'tabs', { op: 'list' })
      await vi.waitFor(() => expect(open.size).toBe(0))
      await closeBrowserSession('attach-held-b')

      // And Bazilion lets go of the browser it is connected to when it stops.
      await run('attach-held-a', 'tabs', { op: 'list' }, through)
      await closeBrowserSession('attach-held-a')
      expect(open.size).toBe(1)
      await shutdownResources()
      await vi.waitFor(() => expect(open.size).toBe(0))
      expect(chrome.exitCode).toBeNull()
    } finally {
      await closeBrowserSession('attach-held-a')
      await closeBrowserSession('attach-held-b')
      await disconnectRunningBrowsers()
      for (const socket of open) socket.destroy()
      await new Promise((resolve) => counter.close(resolve))
    }
  })

  test("private addresses and downloads are refused in the agent's tabs", {
    timeout: 60_000,
  }, async () => {
    // A public-looking page that reaches for a loopback address: nothing must arrive there.
    origin.hits.length = 0
    const page =
      `data:text/html,<img src="${origin.origin}/private-img">` +
      `<script>fetch("${origin.origin}/private-fetch",{mode:"no-cors"}).catch(()=>{}).finally(()=>{document.title="done"})</script>`
    await run('attach-guard', 'navigate', { url: page }, { allowPrivate: false })
    const guarded = resources().attached.get('attach-guard')?.browser.pages()[0]
    await guarded?.waitForFunction('document.title === "done"')
    expect(origin.hits).toEqual([])
    await expect(
      run('attach-guard', 'navigate', { url: `${origin.origin}/direct` }, { allowPrivate: false }),
    ).rejects.toThrow(/navigation blocked/)
    await closeBrowserSession('attach-guard')
  })

  test("downloads are refused in the agent's tabs and left to the browser in the operator's", {
    timeout: 60_000,
  }, async () => {
    origin.hits.length = 0
    await run('attach-dl', 'navigate', { url: `${origin.origin}/download-page` })
    const tab = resources().attached.get('attach-dl')?.browser.pages()[0]
    if (!tab) throw new Error('the agent has no tab')
    await tab.click('#dl')
    await vi.waitFor(() => expect(origin.hits).toContain('/file.bin'))
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(readdirSync(downloads)).toEqual([])

    // The operator's tab saves where their browser saves, while an agent works in it too: the
    // connection must take over neither the browser's downloads (Playwright's default sends them
    // to a temporary folder of its own) nor refuse them for every tab.
    const own = resources()
      .attached.get('attach-dl')
      ?.browser.context.pages()
      .find((page) => page.url().endsWith('/operator-tab'))
    if (!own) throw new Error("the operator's tab is not there")
    await own.goto(`${origin.origin}/download-page`)
    await own.bringToFront()
    await own.click('#dl')
    await vi.waitFor(() => expect(readdirSync(downloads)).toEqual(['probe.bin']), {
      timeout: 10_000,
    })
    await own.goto(`${origin.origin}/operator-tab`)
    await closeBrowserSession('attach-dl')
  })
})
