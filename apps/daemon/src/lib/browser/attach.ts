// BAZILION_BROWSER=chrome: agents work in a browser that is already running (the operator's own
// Chrome, with its logins) instead of one Bazilion starts. Unless BAZILION_BROWSER_ATTACH_URL names
// a browser started with a debugging port of its own, that is the Chrome where the operator added
// Bazilion's extension (extension-link.ts, extension-relay.ts), which Chrome never asks about
// again. Every agent shares one connection, held after the last agent's session closes: until the
// browser goes away, another browser is used, or the daemon stops. An agent sees and drives only
// the tabs it opened itself and the tabs those opened; the operator's own tabs are never listed,
// read or closed.

import { rm } from 'node:fs/promises'
import type { Browser, BrowserContext, Page } from 'playwright'
import { getCtx } from '../ctx.ts'
import { connectedExtension, ExtensionMissingError } from './extension-link.ts'
import { type ExtensionRelay, startExtensionRelay } from './extension-relay.ts'
import { ACTION_MS, type AgentBrowser } from './launch.ts'
import { browserBlockReason } from './ssrf.ts'
import type { TabGroup } from './tab-groups.ts'

/** Long enough for a browser to answer, and for one that asks to allow the connection. */
const CONNECT_MS = 60_000

interface Connection {
  browser: Browser
  context: BrowserContext
  /**
   * The frames of every agent's tab on a connection to a browser's own port: downloads they start
   * are cancelled. Null through the extension, which refuses them itself.
   */
  agentFrames: Map<Page, Set<string>> | null
  /** Through the extension: what puts a tab into a tab group. Null on a browser's own port. */
  relay: ExtensionRelay | null
}

interface Shared {
  opened: Promise<Connection>
  /** Agent sessions on this connection, counted from the moment they ask for it. */
  users: number
}

// One connection per BAZILION_BROWSER_ATTACH_URL value ('' is the Chrome with the extension).
const connections = new Map<string, Shared>()

/** The Chrome where the operator added Bazilion's extension, as a browser for Playwright. */
async function openThroughExtension(): Promise<Connection> {
  const link = await connectedExtension()
  if (!link) throw new ExtensionMissingError(getCtx().paths.home)
  const { chromium } = await import('playwright')
  const relay = await startExtensionRelay(link)
  let browser: Browser
  try {
    // noDefaults: Playwright's defaults would apply to every tab it sees, and it sees only the
    // agents' here, but they get what they need one by one (setUpAgentTab). `isLocal`: the
    // extension is loaded from Bazilion's home, so its Chrome is taken to be on this computer
    // and to see the same files, and Chrome reads a file an extension names by its path, as
    // long as the extension may read files, which one that was loaded unpacked may until the
    // owner switches that off (`giveFiles` in pool.ts).
    browser = await chromium.connectOverCDP(relay.endpoint, {
      timeout: CONNECT_MS,
      noDefaults: true,
      isLocal: true,
    })
  } catch (error) {
    await relay.close()
    const detail = (error instanceof Error ? error.message : String(error)).split('\n')[0]
    throw new Error(`Could not work in your Chrome through Bazilion's extension: ${detail}`)
  }
  browser.once('disconnected', () => void relay.close())
  const context = browser.contexts()[0]
  if (!context) {
    await browser.close().catch(() => {})
    throw new Error('Chrome has no browser window to work in')
  }
  return { browser, context, agentFrames: null, relay }
}

async function openConnection(url: string | undefined): Promise<Connection> {
  if (!url) return openThroughExtension()
  const { chromium } = await import('playwright')
  let browser: Browser
  try {
    // noDefaults: without it Playwright treats the default context as its own and applies its
    // test settings to the whole browser, the operator's tabs included: their downloads go to a
    // temporary folder of its own, deleted when the connection closes, and focus and colour
    // scheme are emulated. Agents' tabs get what they need one by one (setUpAgentTab).
    browser = await chromium.connectOverCDP(url, { timeout: CONNECT_MS, noDefaults: true })
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).split('\n')[0]
    throw new Error(
      `Could not attach to ${url}: ${detail}. If the browser asks whether to allow remote debugging, allow it and try again.`,
    )
  }
  const context = browser.contexts()[0]
  if (!context) {
    await browser.close().catch(() => {})
    throw new Error(`${url} has no browser window to work in`)
  }
  const agentFrames = new Map<Page, Set<string>>()
  try {
    await refuseAgentDownloads(browser, agentFrames)
  } catch (error) {
    await browser.close().catch(() => {})
    throw error
  }
  return { browser, context, agentFrames, relay: null }
}

/**
 * Cancel each download that starts in an agent's tab, and delete one that finished before the
 * cancel landed; every other download is left to the browser. The browser has no setting for
 * one tab: Page.setDownloadBehavior applies to all of them, the operator's included. The
 * session lives as long as the connection, and the browser forgets these events when it ends.
 */
async function refuseAgentDownloads(
  browser: Browser,
  agentFrames: Map<Page, Set<string>>,
): Promise<void> {
  const cdp = await browser.newBrowserCDPSession()
  const refused = new Set<string>()
  cdp.on('Browser.downloadWillBegin', ({ guid, frameId }) => {
    if (![...agentFrames.values()].some((frames) => frames.has(frameId))) return
    refused.add(guid)
    cdp.send('Browser.cancelDownload', { guid }).catch(() => {})
  })
  cdp.on('Browser.downloadProgress', ({ guid, state, filePath }) => {
    if (!refused.has(guid) || state === 'inProgress') return
    refused.delete(guid)
    if (state === 'completed' && filePath) rm(filePath, { force: true }).catch(() => {})
  })
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default', eventsEnabled: true })
}

function acquire(url: string | undefined): Shared {
  const key = url ?? ''
  // Another browser in use: one that nobody works in any more is let go.
  for (const [other, held] of connections) {
    if (other !== key && held.users === 0) void disconnect(other, held)
  }
  let shared = connections.get(key)
  if (!shared) {
    const created: Shared = { opened: openConnection(url), users: 0 }
    const drop = () => {
      if (connections.get(key) === created) connections.delete(key)
    }
    // A browser that quit, or never answered, is looked up again at the next call.
    created.opened.then(({ browser }) => browser.once('disconnected', drop), drop)
    connections.set(key, created)
    shared = created
  }
  shared.users++
  return shared
}

/**
 * Give the connection back. The last session to do so leaves it open: a new one would have to
 * be allowed again in the browser.
 */
function release(shared: Shared): void {
  shared.users--
}

/** Let go of a connection; the browser keeps running. */
async function disconnect(key: string, shared: Shared): Promise<void> {
  if (connections.get(key) === shared) connections.delete(key)
  // close() on a browser Playwright connected to only disconnects.
  await shared.opened.then(({ browser }) => browser.close()).catch(() => {})
}

/** Let go of every running browser this daemon is connected to; at shutdown. */
export async function disconnectRunningBrowsers(): Promise<void> {
  await Promise.all([...connections].map(([key, shared]) => disconnect(key, shared)))
}

/**
 * No proxy stands between an attached browser and the network, so each request of an agent's tab
 * is checked here instead. Weaker than the proxy: a service worker's requests, the first request
 * of a tab a page opened and a DNS answer that changes after the check are not covered.
 */
async function refusePrivateRequests(page: Page, allowPrivate: boolean): Promise<void> {
  await page.route('**/*', async (route) => {
    try {
      // With private addresses allowed, Bazilion's own are still refused (browserBlockReason).
      const reason = await browserBlockReason(route.request().url(), allowPrivate)
      await (reason ? route.abort('blockedbyclient') : route.continue())
    } catch {
      // The tab closed while the request was being checked.
    }
  })
}

/**
 * Settings for the agent's tab only; the operator's own tabs keep the browser's. The tab acts as
 * focused, as Playwright's default would make every tab: a tab in the background otherwise never
 * settles for a click. On a browser's own port its frames are listed too, so that downloads they
 * start are cancelled (refuseAgentDownloads).
 */
async function setUpAgentTab(
  context: BrowserContext,
  page: Page,
  agentFrames: Map<Page, Set<string>> | null,
): Promise<void> {
  const cdp = await context.newCDPSession(page)
  if (agentFrames) {
    const frames = new Set<string>()
    agentFrames.set(page, frames)
    page.once('close', () => agentFrames.delete(page))
    cdp.on('Page.frameAttached', ({ frameId }) => frames.add(frameId))
    await cdp.send('Page.enable')
    const add = (tree: { frame: { id: string }; childFrames?: (typeof tree)[] }) => {
      frames.add(tree.frame.id)
      for (const child of tree.childFrames ?? []) add(child)
    }
    add((await cdp.send('Page.getFrameTree')).frameTree)
  }
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
}

export interface AttachOptions {
  /** BAZILION_BROWSER_ATTACH_URL; unset means the Chrome where Bazilion's extension is. */
  url?: string
  /** BAZILION_BROWSER_ALLOW_PRIVATE_NETWORK: skip the per-request private-address check. */
  allowPrivate: boolean
  /** The tab group the agent's tabs go into, through the extension. */
  group?: TabGroup
}

/** One agent's session in the attached browser. */
export async function attachBrowser(opts: AttachOptions): Promise<AgentBrowser> {
  const shared = acquire(opts.url)
  let connection: Connection
  try {
    connection = await shared.opened
  } catch (error) {
    release(shared)
    throw error
  }
  const { browser, context, agentFrames, relay } = connection
  const owned = new Set<Page>()

  /** Take a tab as the agent's; `ready` resolves once its guards are in place. */
  const own = (page: Page): Promise<unknown> => {
    owned.add(page)
    page.once('close', () => owned.delete(page))
    page.on('popup', (popup) => void own(popup))
    page.setDefaultNavigationTimeout(30_000)
    page.setDefaultTimeout(ACTION_MS)
    return Promise.all([
      refusePrivateRequests(page, opts.allowPrivate),
      setUpAgentTab(context, page, agentFrames),
    ]).catch(() => {}) // the tab closed first
  }

  let closed: Promise<void> | undefined
  return {
    context,
    get running() {
      return browser.isConnected()
    },
    pages: () => context.pages().filter((page) => owned.has(page)),
    owns: (page) => page !== null && owned.has(page),
    // The Chrome with the extension is on this computer and can read paths
    // (`openThroughExtension`), but its tabs stay open when Bazilion lets go of them; one at a
    // debugging address may be anywhere.
    takesFiles: relay ? 'whole-or-paths' : 'whole',
    async newPage() {
      const page = await context.newPage()
      await own(page)
      // Into its group; the tabs its pages open join the same one by themselves.
      if (relay && opts.group) await relay.group(page, opts.group).catch(() => {})
      return page
    },
    close(options) {
      closed ??= (async () => {
        // At shutdown the tabs stay open: once the connection goes, the extension lets go of
        // them, and they are the owner's.
        if (!options?.leaveTabs) {
          await Promise.all([...owned].map((page) => page.close().catch(() => {})))
        }
        release(shared)
      })()
      return closed
    },
  }
}
