// Pool lifecycle with a fake launcher: one launch per agent, busy browsers are
// never reaped or evicted, capacity, relaunch on change, cancellation, stop,
// reset, status and bounded results, and helpers' lanes: tabs of their own in the
// one browser, whose calls neither wait for nor stop another lane's; the Agent's own
// browser beside its tabs in the owner's Chrome. Real-browser behaviour lives in
// browser-live.test.ts.

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, test, vi } from 'vitest'
import { resolvePaths } from '../../src/core/paths.ts'
import type { BrowserConfig } from '../../src/lib/browser/config.ts'
import type { AgentBrowser, LaunchOptions } from '../../src/lib/browser/launch.ts'
import { MAX_TEXT_CHARS } from '../../src/lib/browser/snapshot.ts'

interface FakePage {
  closed: boolean
  url(): string
  /** What a page's `window.open` does: a new tab, reported to the opener's listeners. */
  openPopup(): FakePage
  /**
   * A page that opens a window and closes itself: the opener is gone before the new tab is
   * reported, so it is reported to the browser's listeners only, as Playwright does.
   */
  openPopupAndClose(): FakePage
}

interface FakeBrowser extends AgentBrowser {
  closed: boolean
  alive: boolean
  tabs: FakePage[]
  /** The tab that opened each tab, as the browser noted it when the tab was made. */
  openers: Map<FakePage, FakePage>
  /** Tell the context's listeners of a new tab. */
  announce(page: FakePage): void
}

const launched: FakeBrowser[] = []
/** The Agents' tabs in the owner's Chrome, each set reached when an Agent first works there. */
const attached: FakeBrowser[] = []
/** Whether the owner's Chrome can be reached (an extension is connected). */
let chromeReachable = false
let releaseNavigation: (() => void) | null = null
let failLaunch: string | null = null
// What the fake page reports, and every selector the pool asked it for.
let pageTitle = 'Example'
let pageUrl = 'https://example.test/'
let navigationError: string | null = null
/** A browser so stuck that it does not even close a tab. */
let closeHangs = false
/** While set, closing a tab waits for it: a tab that takes a moment to close. */
let closing: Promise<void> | null = null
const touched: string[] = []

function fakePage(browser: FakeBrowser): FakePage {
  let address = 'about:blank'
  const popupListeners = new Set<(popup: FakePage) => void>()
  const page = {
    closed: false,
    on: (event: string, listener: (popup: FakePage) => void) => {
      if (event === 'popup') popupListeners.add(listener)
    },
    off: (event: string, listener: (popup: FakePage) => void) => {
      if (event === 'popup') popupListeners.delete(listener)
    },
    openPopup: () => {
      const popup = fakePage(browser)
      browser.tabs.push(popup)
      browser.openers.set(popup, page)
      browser.announce(popup)
      for (const listener of popupListeners) listener(popup)
      return popup
    },
    openPopupAndClose: () => {
      const popup = fakePage(browser)
      browser.tabs.push(popup)
      browser.openers.set(popup, page)
      page.closed = true
      browser.tabs = browser.tabs.filter((tab) => tab !== page)
      browser.announce(popup)
      return popup
    },
    url: () => (address === 'about:blank' ? address : pageUrl),
    title: async () => pageTitle,
    goto: (url: string) =>
      navigationError
        ? Promise.reject(new Error(navigationError))
        : new Promise<void>((resolve) => {
            address = url
            releaseNavigation = resolve
          }),
    locator: (selector: string) => {
      touched.push(selector)
      return { count: async () => 1, ariaSnapshot: async () => `- heading "${address}"` }
    },
    close: async () => {
      if (closeHangs) return new Promise<void>(() => {})
      await closing
      page.closed = true
      browser.tabs = browser.tabs.filter((tab) => tab !== page)
    },
  }
  return page
}

/** A new tab of `browser`'s, as a page's script would make it. */
function fakePageOf(browser: FakeBrowser): FakePage {
  const page = fakePage(browser)
  browser.tabs.push(page)
  return page
}

/** A browser with one tab: the Agent's own, or its tabs in the owner's Chrome. */
function fakeBrowser(): FakeBrowser {
  type Pages = ReturnType<AgentBrowser['pages']>
  const pageListeners = new Set<(page: FakePage) => void>()
  const browser: FakeBrowser = {
    closed: false,
    alive: true,
    takesFiles: 'paths',
    tabs: [],
    openers: new Map(),
    announce: (page) => {
      for (const listener of pageListeners) listener(page)
    },
    context: {
      on: (event: string, listener: (page: FakePage) => void) => {
        if (event === 'page') pageListeners.add(listener)
      },
      off: (event: string, listener: (page: FakePage) => void) => {
        if (event === 'page') pageListeners.delete(listener)
      },
    } as unknown as AgentBrowser['context'],
    pages: () => [...browser.tabs] as unknown as Pages,
    newPage: async () => {
      const page = fakePage(browser)
      browser.tabs.push(page)
      browser.announce(page)
      return page as unknown as Pages[number]
    },
    owns: () => true,
    openerOf: async (page) =>
      (browser.openers.get(page as unknown as FakePage) ?? null) as unknown as Pages[number],
    get running() {
      return browser.alive
    },
    async close() {
      browser.closed = true
    },
  }
  // A new browser has one tab.
  browser.tabs.push(fakePage(browser))
  return browser
}

// The owner's Chrome, with no extension connected; one connects when the test says so.
let extensionConnected = false
vi.mock('../../src/lib/browser/extension-link.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/browser/extension-link.ts')>()),
  extensionState: () => ({ connected: extensionConnected }),
}))
vi.mock('../../src/lib/browser/attach.ts', async (importOriginal) => {
  const { ExtensionMissingError } = await import('../../src/lib/browser/extension-link.ts')
  return {
    ...(await importOriginal<typeof import('../../src/lib/browser/attach.ts')>()),
    attachBrowser: async () => {
      if (!chromeReachable) throw new ExtensionMissingError('/the/home')
      const browser = fakeBrowser()
      attached.push(browser)
      return browser
    },
  }
})
vi.mock('../../src/lib/browser/executable.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/browser/executable.ts')>()),
  findBrowserExecutable: () => ({ path: '/fake/chromium', name: 'Fake Chromium' }),
}))
// The real orphan killer stays: reset must use it.
vi.mock('../../src/lib/browser/launch.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/browser/launch.ts')>()),
  launchBrowser: async (opts: LaunchOptions): Promise<AgentBrowser> => {
    if (failLaunch) throw new Error(failLaunch)
    mkdirSync(join(opts.dir, 'user-data'), { recursive: true })
    const browser = fakeBrowser()
    launched.push(browser)
    return browser
  },
}))

const {
  browserStatus,
  closeBrowserLane,
  closeBrowserSession,
  invokeBrowserAction,
  reapIdleBrowserSessions,
  removeBrowserProfile,
} = await import('../../src/lib/browser/pool.ts')
const { createBrowserHost } = await import('../../src/lib/browser/host.ts')
const { acceptChromeExtension } = await import('../../src/lib/browser/extension-link.ts')
const { _resetAgentTurnsForTest, stopAgentTurns } = await import('../../src/lib/agent-cancel.ts')
const { resources, shutdownResources } = await import('../../src/lib/resources.ts')

const home = mkdtempSync(join(tmpdir(), 'baz-browser-pool-'))
const paths = resolvePaths(home)
afterAll(() => rmSync(home, { recursive: true, force: true }))

afterEach(async () => {
  releaseNavigation?.()
  releaseNavigation = null
  await shutdownResources()
  launched.length = 0
  attached.length = 0
  chromeReachable = false
  failLaunch = null
  pageTitle = 'Example'
  pageUrl = 'https://example.test/'
  navigationError = null
  closeHangs = false
  closing = null
  touched.length = 0
  _resetAgentTurnsForTest()
})

function config(overrides: Partial<BrowserConfig> = {}): BrowserConfig {
  return {
    headless: true,
    allowPrivate: true,
    attach: false,
    tabGroups: 'bazilion',
    idleMs: 60_000,
    maxSessions: 4,
    ...overrides,
  }
}

const run = (agent: string, cfg = config(), signal?: AbortSignal) =>
  invokeBrowserAction(agent, 'console', {}, cfg, paths, signal ? { signal } : {})

/** Start a navigation that stays in flight until `releaseNavigation()`. */
async function holdBusy(agent: string, cfg = config(), lane?: string) {
  releaseNavigation = null
  const done = invokeBrowserAction(
    agent,
    'navigate',
    { url: 'https://example.test/' },
    cfg,
    paths,
    lane === undefined ? {} : { lane },
  )
  await vi.waitFor(() => expect(releaseNavigation).not.toBeNull())
  const release = releaseNavigation as unknown as () => void
  return { done, release }
}

test('concurrent first calls for one agent launch one browser', async () => {
  await Promise.all([run('a'), run('a'), run('a')])
  expect(launched).toHaveLength(1)
})

test('at capacity the least recently used idle browser makes room', async () => {
  const cfg = config({ maxSessions: 2 })
  await run('a', cfg)
  await run('b', cfg)
  const sessions = resources().browsers
  for (const [agent, lastUsedAt] of [
    ['a', 2],
    ['b', 1],
  ] as const) {
    const session = sessions.get(agent)
    if (session) session.lastUsedAt = lastUsedAt
  }
  await run('c', cfg)
  expect(launched[1]?.closed).toBe(true)
  expect([...resources().browsers.keys()].sort()).toEqual(['a', 'c'])
})

test('a busy browser survives the reaper and eviction; a full busy pool refuses', async () => {
  const cfg = config({ maxSessions: 1, idleMs: 1 })
  const navigation = await holdBusy('a', cfg)
  reapIdleBrowserSessions(Date.now() + 10_000)
  await expect(run('b', cfg)).rejects.toThrow(/All 1 browser sessions are in use/)
  expect(launched[0]?.closed).toBe(false)
  releaseNavigation?.()
  await navigation.done
  reapIdleBrowserSessions(Date.now() + 10_000)
  expect(launched[0]?.closed).toBe(true)
})

test('changed settings or a browser that died relaunch on the next call', async () => {
  await run('a')
  await run('a', config({ headless: false }))
  expect(launched).toHaveLength(2)
  expect(launched[0]?.closed).toBe(true)
  const second = launched[1] as FakeBrowser
  second.alive = false
  // Still registered, but a dead browser does not read as running.
  expect(browserStatus('a', config(), paths, true).running).toBe(false)
  await run('a', config({ headless: false }))
  expect(launched).toHaveLength(3)
  expect(second.closed).toBe(true)
})

test('a new idle timeout applies to a running browser without a restart', async () => {
  await run('a', config({ idleMs: 60_000 }))
  await run('a', config({ idleMs: 1 }))
  expect(launched).toHaveLength(1)
  reapIdleBrowserSessions(Date.now() + 1_000)
  expect(launched[0]?.closed).toBe(true)
})

test('a cancelled turn neither launches nor closes the browser', async () => {
  await run('a')
  const cancelled = AbortSignal.abort()
  await expect(run('a', config(), cancelled)).rejects.toThrow(/aborted/)
  await expect(run('b', config(), cancelled)).rejects.toThrow(/aborted/)
  expect(launched).toHaveLength(1)
  expect(launched[0]?.closed).toBe(false)
})

test('cancelling a turn mid-action closes its tabs, so the next call does not wait; the browser goes on', async () => {
  const turn = new AbortController()
  const navigation = invokeBrowserAction(
    'a',
    'navigate',
    { url: 'https://example.test/' },
    config(),
    paths,
    { signal: turn.signal },
  )
  await vi.waitFor(() => expect(releaseNavigation).not.toBeNull())
  const tab = launched[0]?.tabs[0]
  turn.abort()
  await expect(navigation).rejects.toThrow(/aborted/)
  expect(tab?.closed).toBe(true)
  expect(launched[0]?.closed).toBe(false)
  // The next call opens a tab again, in the same browser.
  await invokeBrowserAction('a', 'tabs', { op: 'new' }, config(), paths)
  expect(launched).toHaveLength(1)
  expect(launched[0]?.tabs).toHaveLength(1)
})

test('helpers work in tabs of their own, and never see or wait for each other’s', async () => {
  const act = (action: string, args: Record<string, unknown>, lane?: string) =>
    invokeBrowserAction('a', action, args, config(), paths, lane === undefined ? {} : { lane })
  const textOf = async (parts: ReturnType<typeof act>) =>
    (await parts).map((part) => (part.type === 'text' ? part.text : '')).join('')

  // The Agent's own turn has the browser's first tab.
  const own = await holdBusy('a')
  own.release()
  await own.done
  // A helper's navigation in flight holds up neither the Agent's calls nor another helper's.
  const helper = await holdBusy('a', config(), 'helper-1')
  expect(await textOf(act('tabs', { op: 'list' }))).toBe('* tab-1  https://example.test/')
  await expect(act('tabs', { op: 'new' }, 'helper-2')).resolves.toBeDefined()
  expect(launched).toHaveLength(1)
  expect(launched[0]?.tabs).toHaveLength(3)
  // A lane's own calls take turns.
  helper.release()
  await helper.done

  // Each lane lists its own tabs only, and cannot select or close another's.
  expect(await textOf(act('tabs', { op: 'list' }, 'helper-1'))).toBe(
    '* tab-2  https://example.test/',
  )
  expect(await textOf(act('tabs', { op: 'list' }, 'helper-2'))).toBe('* tab-3  about:blank')
  await expect(act('tabs', { op: 'select', tabId: 'tab-1' }, 'helper-2')).rejects.toThrow(
    /No open tab "tab-1"/,
  )
  expect(await textOf(act('tabs', { op: 'close', tabId: 'tab-2' }, 'helper-2'))).toBe(
    'Tab "tab-2" is not open.',
  )
  // Another lane's snapshot is not paged through.
  await act('snapshot', {})
  await expect(act('snapshot', { page: 1 }, 'helper-2')).rejects.toThrow(/no snapshot/)

  // A helper's turn ends: its tabs close, and nobody else's.
  await closeBrowserLane('a', 'helper-1')
  expect(launched[0]?.tabs.map((tab) => tab.url())).toEqual([
    'https://example.test/',
    'about:blank',
  ])
  expect(launched[0]?.closed).toBe(false)
})

test('stopping a helper mid-call closes its tabs only; the browser the others use goes on', async () => {
  const own = await holdBusy('a')
  const helper = new AbortController()
  releaseNavigation = null
  const helped = invokeBrowserAction(
    'a',
    'navigate',
    { url: 'https://example.test/' },
    config(),
    paths,
    { signal: helper.signal, lane: 'helper-1' },
  )
  await vi.waitFor(() => expect(launched[0]?.tabs).toHaveLength(2))
  const [ownTab, helperTab] = launched[0]?.tabs ?? []
  helper.abort()
  await expect(helped).rejects.toThrow(/aborted/)
  expect(helperTab?.closed).toBe(true)
  expect(ownTab?.closed).toBe(false)
  expect(launched[0]?.closed).toBe(false)
  own.release()
  await expect(own.done).resolves.toBeDefined()
})

test('a pop-up a helper’s page opens while its tabs are closing closes too', async () => {
  const helper = await holdBusy('a', config(), 'helper-1')
  helper.release()
  await helper.done
  const browser = launched[0] as FakeBrowser
  const helperTab = browser.tabs.find((tab) => tab.url() !== 'about:blank')
  if (!helperTab) throw new Error('the helper has no tab')
  // Its turn ends; its tab takes a moment to close, and opens a pop-up meanwhile.
  let closed = () => {}
  closing = new Promise<void>((resolve) => {
    closed = resolve
  })
  const ended = closeBrowserLane('a', 'helper-1')
  const popup = helperTab.openPopup()
  closed()
  closing = null
  await ended
  await vi.waitFor(() => expect(popup.closed).toBe(true))
  expect(helperTab.closed).toBe(true)
  // Nobody lists it: the Agent's own turn sees its first tab only.
  const listed = await invokeBrowserAction('a', 'tabs', { op: 'list' }, config(), paths)
  expect(listed.map((part) => (part.type === 'text' ? part.text : '')).join('')).toBe(
    '  tab-1  about:blank',
  )
})

test('a pop-up whose opener closed before it was reported goes to the lane that opened it', async () => {
  const listed = async (lane?: string) =>
    (
      await invokeBrowserAction(
        'a',
        'tabs',
        { op: 'list' },
        config(),
        paths,
        lane === undefined ? {} : { lane },
      )
    )
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('')
  const helper = await holdBusy('a', config(), 'helper-1')
  helper.release()
  await helper.done
  const browser = launched[0] as FakeBrowser
  const helperTab = browser.tabs.find((tab) => tab.url() !== 'about:blank')
  if (!helperTab) throw new Error('the helper has no tab')
  // Its page opens a window and closes itself.
  const popup = helperTab.openPopupAndClose()
  // The helper sees the pop-up, and the Agent's own turn does not.
  await vi.waitFor(async () => expect(await listed('helper-1')).toBe('  tab-3  about:blank'))
  expect(await listed()).toBe('  tab-1  about:blank')
  // It goes with the helper's tabs when the helper ends.
  await closeBrowserLane('a', 'helper-1')
  expect(popup.closed).toBe(true)
  expect(browser.tabs).toHaveLength(1)
})

test('a pop-up of a helper that has ended meanwhile is closed, not given to the Agent', async () => {
  const helper = await holdBusy('a', config(), 'helper-1')
  helper.release()
  await helper.done
  const browser = launched[0] as FakeBrowser
  const helperTab = browser.tabs.find((tab) => tab.url() !== 'about:blank')
  if (!helperTab) throw new Error('the helper has no tab')
  // The helper's turn ends; its closing page opens a window on its way out.
  await closeBrowserLane('a', 'helper-1')
  const popup = fakePageOf(browser)
  browser.openers.set(popup, helperTab)
  browser.announce(popup)
  await vi.waitFor(() => expect(popup.closed).toBe(true))
  const listed = await invokeBrowserAction('a', 'tabs', { op: 'list' }, config(), paths)
  expect(listed.map((part) => (part.type === 'text' ? part.text : '')).join('')).toBe(
    '  tab-1  about:blank',
  )
})

test('an Agent’s tabs in the owner’s Chrome and its own browser stay open side by side', async () => {
  chromeReachable = true
  const yours = config({ attach: true })
  // One conversation works in the owner's Chrome, another in the Agent's own browser.
  await run('a', yours)
  await run('a')
  await run('a', yours)
  await run('a')
  expect(attached).toHaveLength(1)
  expect(launched).toHaveLength(1)
  expect(attached[0]?.closed).toBe(false)
  expect(launched[0]?.closed).toBe(false)
  // The side panel names the one it used last.
  const lastUsed = (session: 'browsers' | 'attached', at: number) => {
    const found = resources()[session].get('a')
    if (found) found.lastUsedAt = at
  }
  lastUsed('attached', 1)
  lastUsed('browsers', 2)
  expect(browserStatus('a', config(), paths, true).browser?.mode).toBe('headless')
  lastUsed('attached', 3)
  expect(browserStatus('a', config(), paths, true).browser?.mode).toBe('attached')
  // A helper's call in one goes on while the Agent's own turn works in the other.
  const own = await holdBusy('a', config(), 'helper-own')
  await expect(run('a', yours)).resolves.toBeDefined()
  own.release()
  await own.done
  // A helper's lane ends in whichever it worked in; stop closes both.
  const helped = await holdBusy('a', yours, 'helper-1')
  helped.release()
  await helped.done
  expect(attached[0]?.tabs).toHaveLength(2)
  await closeBrowserLane('a', 'helper-1')
  expect(attached[0]?.tabs).toHaveLength(1)
  await closeBrowserSession('a')
  expect(attached[0]?.closed).toBe(true)
  expect(launched[0]?.closed).toBe(true)
})

test('tabs in the owner’s Chrome do not count against BAZILION_BROWSER_MAX_SESSIONS', async () => {
  chromeReachable = true
  const own = config({ maxSessions: 1 })
  const yours = config({ attach: true, maxSessions: 1 })
  await run('a', own)
  // Other Agents in the owner's Chrome close no browser, however many they are.
  await run('b', yours)
  await run('c', yours)
  expect(launched[0]?.closed).toBe(false)
  expect(attached.map((browser) => browser.closed)).toEqual([false, false])
  // Nor are they refused while the one browser allowed is busy.
  const busy = await holdBusy('a', own)
  await expect(run('d', yours)).resolves.toBeDefined()
  // An Agent's own browser still waits for room among the browsers that run.
  await expect(run('e', own)).rejects.toThrow(/All 1 browser sessions are in use/)
  busy.release()
  await busy.done
  await run('e', own)
  expect(launched[0]?.closed).toBe(true)
  expect(attached.every((browser) => !browser.closed)).toBe(true)
  // Daemon stop closes the tabs in the owner's Chrome too: left open, nobody would close them.
  await shutdownResources()
  expect(attached.map((browser) => browser.closed)).toEqual(attached.map(() => true))
})

test('a call still queued in a helper’s lane when its turn ends opens nothing', async () => {
  const helper = await holdBusy('a', config(), 'helper-1')
  // Its next call waits behind the one running.
  const queued = invokeBrowserAction('a', 'tabs', { op: 'new' }, config(), paths, {
    lane: 'helper-1',
  })
  // The turn ends without being stopped: no abort reaches the calls.
  await closeBrowserLane('a', 'helper-1')
  helper.release()
  await helper.done
  await expect(queued).rejects.toThrow(/This helper has ended/)
  expect(launched[0]?.tabs.map((tab) => tab.url())).toEqual(['about:blank'])
})

test('while the daemon stops, a helper’s tabs still close, in the owner’s Chrome too', async () => {
  chromeReachable = true
  for (const cfg of [config(), config({ attach: true })]) {
    const helper = await holdBusy('a', cfg, 'helper-1')
    helper.release()
    await helper.done
  }
  const helperTabs = [launched[0]?.tabs[1], attached[0]?.tabs[1]]
  expect(helperTabs.every(Boolean)).toBe(true)
  await stopAgentTurns()
  await closeBrowserLane('a', 'helper-1')
  expect(helperTabs.map((tab) => tab?.closed)).toEqual([true, true])
})

test('a lane cannot switch the browser under another lane’s call', async () => {
  const own = await holdBusy('a')
  await expect(
    invokeBrowserAction('a', 'tabs', { op: 'list' }, config({ headless: false }), paths, {
      lane: 'helper-1',
    }),
  ).rejects.toThrow(/using your browser with other settings right now/)
  expect(launched).toHaveLength(1)
  own.release()
  await own.done
  // Once nothing runs in it, the next call with other settings starts the browser again.
  await invokeBrowserAction('a', 'tabs', { op: 'list' }, config({ headless: false }), paths)
  expect(launched).toHaveLength(2)
})

test('type and fill_form refuse a non-string value before touching the page', async () => {
  const act = (action: string, args: Record<string, unknown>) =>
    invokeBrowserAction('a', action, args, config(), paths)
  await expect(act('type', { ref: 'e1', text: 5 })).rejects.toThrow(/"text" must be a string/)
  await expect(
    act('fill_form', {
      fields: [
        { ref: 'e1', value: 'ok' },
        { ref: 'e2', value: null },
      ],
    }),
  ).rejects.toThrow(/value for e2 must be a string/)
  expect(touched).toEqual([])
})

test('a hostile page cannot flood a result or an error', async () => {
  pageTitle = 't'.repeat(100_000)
  pageUrl = `https://example.test/${'u'.repeat(2_000_000)}`
  const [snapshot] = await invokeBrowserAction('a', 'snapshot', {}, config(), paths)
  expect(snapshot?.type === 'text' && snapshot.text.length).toBeLessThan(1_500)
  const [tabList] = await invokeBrowserAction('a', 'tabs', { op: 'list' }, config(), paths)
  expect(tabList?.type === 'text' && tabList.text.length).toBeLessThan(1_000)

  navigationError = `page.goto: interrupted by another navigation to "${pageUrl}"`
  const error = await invokeBrowserAction(
    'a',
    'navigate',
    { url: 'https://example.test/' },
    config(),
    paths,
  ).catch((caught: unknown) => caught as Error)
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toMatch(/^page\.goto: interrupted/)
  expect((error as Error).message.length).toBeLessThan(MAX_TEXT_CHARS + 50)
})

test('stop does not wait for a call in flight', async () => {
  const navigation = await holdBusy('a')
  await closeBrowserSession('a')
  expect(launched[0]?.closed).toBe(true)
  expect(resources().browsers.has('a')).toBe(false)
  releaseNavigation?.()
  await navigation.done
})

test('a call the page never answers is cut off and its tab closed; the browser goes on', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const navigation = await holdBusy('a')
    const tab = launched[0]?.tabs[0]
    const failed = expect(navigation.done).rejects.toThrow(/did not answer in time/)
    await vi.advanceTimersByTimeAsync(120_000)
    await failed
    expect(tab?.closed).toBe(true)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(launched[0]?.closed).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

test('a browser that does not even close the hung tab is stopped', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const navigation = await holdBusy('a')
    closeHangs = true
    const failed = expect(navigation.done).rejects.toThrow(/did not answer in time/)
    await vi.advanceTimersByTimeAsync(120_000)
    await failed
    expect(launched[0]?.closed).toBe(false)
    // As long again for closing its tab, the same allowance as for any call.
    await vi.advanceTimersByTimeAsync(120_000)
    expect(launched[0]?.closed).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})

test("a turn's browser host drives that turn's agent, whatever id the worker sends", async () => {
  const host = createBrowserHost(config(), { agentId: 'turn-agent', paths })
  await host.invoke('forged-agent', 'console', {})
  expect([...resources().browsers.keys()]).toEqual(['turn-agent'])
  const cancelled = createBrowserHost(config(), {
    agentId: 'turn-agent',
    paths,
    signal: AbortSignal.abort(),
  })
  await expect(cancelled.invoke('turn-agent', 'console', {})).rejects.toThrow(/aborted/)
})

test('stop keeps the profile; reset deletes it', async () => {
  await run('a')
  await closeBrowserSession('a')
  expect(launched[0]?.closed).toBe(true)
  expect(existsSync(paths.browserDir('a'))).toBe(true)
  await removeBrowserProfile('a', paths)
  expect(existsSync(paths.browserDir('a'))).toBe(false)
})

// Chrome marks its profile with a link that names its PID on Linux and macOS only; on Windows a
// browser ends with the daemon that started it (lib/process-tree.ts).
test.skipIf(process.platform === 'win32')(
  'reset kills a browser that a dead daemon left running on the profile',
  async () => {
    const userDataDir = join(paths.browserDir('o'), 'user-data')
    mkdirSync(userDataDir, { recursive: true })
    // Stands in for the orphaned browser: a long-lived process whose argv names the profile.
    const orphan = spawn(
      'sh',
      ['-c', 'echo up; sleep 60; :', 'sh', `--user-data-dir=${userDataDir}`],
      {
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    )
    const exited = new Promise((resolve) => orphan.once('exit', resolve))
    // It has been running for a while, as a browser a daemon left has: just after a process
    // starts, Linux still shows no command line for it (1 or 2 in 3,000 on a busy CI runner), and
    // the check that it runs on this profile would then leave it alone.
    await new Promise((resolve, reject) => {
      orphan.stdout?.once('data', resolve)
      orphan.once('error', reject)
    })
    symlinkSync(`${hostname()}-${orphan.pid}`, join(userDataDir, 'SingletonLock'))
    await removeBrowserProfile('o', paths)
    await expect(exited).resolves.toBeDefined()
    expect(existsSync(paths.browserDir('o'))).toBe(false)
  },
)

test('status reports the session, the profile, the browser and the last launch error', async () => {
  rmSync(paths.browserDir('s'), { recursive: true, force: true })
  expect(browserStatus('s', config(), paths, true)).toEqual({
    agentId: 's',
    enabled: true,
    running: false,
    profilePresent: false,
    browser: { name: 'Fake Chromium', mode: 'headless' },
  })
  failLaunch = 'the browser exited during startup (exit code 1)'
  await expect(run('s')).rejects.toThrow(/exited during startup/)
  expect(browserStatus('s', config(), paths, true).error).toBe(failLaunch)
  failLaunch = null
  await run('s')
  expect(browserStatus('s', config({ headless: false }), paths, false)).toEqual({
    agentId: 's',
    enabled: false,
    running: true,
    profilePresent: true,
    browser: { name: 'Fake Chromium', mode: 'headed' },
  })
})

test("the owner's status says what is wrong with their Chrome to them, and only for it", async () => {
  const yours = config({ attach: true })
  // What the Agent is told asks it to pass the steps on.
  await expect(run('s', yours)).rejects.toThrow(/Tell the user how to add it to Chrome/)
  // The owner is told in their own words, under their Chrome and not under the Agent's own.
  expect(browserStatus('s', yours, paths, true).error).toBe(
    "Bazilion's extension is not in Chrome yet: add it once, as Browser under Setup → What Agents can do shows (or `bazilion chrome-extension`).",
  )
  expect(browserStatus('s', config(), paths, true).error).toBeUndefined()

  // Once an extension has connected to this home, it is added: Chrome is closed, or it is on
  // its way back, for the Agent and for the owner.
  acceptChromeExtension(() => 'key', { seen: () => true, remember: () => {} })
  try {
    await expect(run('s', yours)).rejects.toThrow(
      /not connected right now: Chrome is not open, or the extension is reconnecting/,
    )
    expect(browserStatus('s', yours, paths, true).error).toBe(
      "Chrome is not open, or Bazilion's extension in it is reconnecting.",
    )
    // It connects: that no longer holds.
    extensionConnected = true
    expect(browserStatus('s', yours, paths, true).error).toBeUndefined()
    extensionConnected = false
    expect(browserStatus('s', yours, paths, true).error).toBeUndefined()
  } finally {
    acceptChromeExtension(() => 'key', { seen: () => false, remember: () => {} })
    extensionConnected = false
  }
})
