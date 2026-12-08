// One persistent browser per agent, and beside it one set of tabs per agent in the owner's running
// Chrome (BAZILION_BROWSER=chrome, or a conversation switched to it), held in the daemon's resource
// registry so cookies, logins and open tabs survive across turns. A conversation works in one of
// the two; moving between conversations that use either closes neither. The worker's `browser_*`
// tools reach them over IPC (`host.ts`); every call runs here.
//
// Inside each, a helper works in tabs of its own (a lane): the tabs it opens and those their
// pages open, with its own active tab, snapshot, console, requests, errors and downloads. The
// Agent's own turns, one at a time, share the main lane, which also takes the tabs nobody opened
// for a lane (the first one of a new browser, one opened by hand in its window). A pop-up goes to
// the lane of the tab that opened it, also when that tab closed before the pop-up was reported
// (`placeOpened`). A turn never lists, reads or acts on another lane's tabs. Calls run one at a
// time per lane, so that one helper's long `browser_wait` holds up nobody else; starting the
// browser runs one at a time per agent. A helper's tabs close when its turn ends, and a call still
// queued in its lane is refused.
// While the daemon stops, tabs in the owner's Chrome are left open rather than closed.
//
// A browser quits when idle for BAZILION_BROWSER_IDLE_MS, when the pool needs room (least
// recently used idle browser first; only the Agents' own browsers count, since tabs in the owner's
// Chrome run no process of Bazilion's), when its settings change, on operator stop or reset, and
// at daemon shutdown. A call that hangs, or whose turn is stopped mid-call, closes its
// lane's tabs instead, which ends what hangs in them; a browser that cannot even close them hangs
// as a whole and quits. Its profile stays on disk until a reset or the agent's deletion.

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { BrowserStatus } from '@bazilion/api-types'
import {
  type Request as BrowserRequest,
  type Response as BrowserResponse,
  type CDPSession,
  type ConsoleMessage,
  type Download,
  devices,
  type JSHandle,
  type Page,
  type WebError,
} from 'playwright'
import type { Paths } from '../../core/index.ts'
import { isContained } from '../../runtime/safe-files.ts'
import { uploadFolderPrefix } from '../../runtime/tools/browser.ts'
import type { ToolResultPart } from '../../runtime/tools/types.ts'
import { extractReadable } from '../../runtime/tools/web-extract.ts'
import { isStopping } from '../agent-cancel.ts'
import { ensureResourceReaper, resources } from '../resources.ts'
import { attachBrowser } from './attach.ts'
import type { BrowserConfig } from './config.ts'
import { findBrowserExecutable } from './executable.ts'
import {
  ExtensionMissingError,
  extensionMissingForOwner,
  extensionState,
} from './extension-link.ts'
import { browserDownloadNote, ensureBrowserExecutable } from './install.ts'
import { ACTION_MS, type AgentBrowser, killOrphanBrowser, launchBrowser } from './launch.ts'
import { getSsrfProxy } from './proxy.ts'
import { capText, clip, formatSnapshot, type Snapshot, splitPages } from './snapshot.ts'
import { browserBlockReason } from './ssrf.ts'
import { tabGroupFor } from './tab-groups.ts'

const LOG_CAP = 100
/** The longest console message kept. */
const CONSOLE_CHARS = 2_000
const MAX_TABS = 8
/** A call taking longer means the page hangs; the browser is then stopped. */
const CALL_TIMEOUT_MS = 120_000
/** A larger PNG is refused instead of being sent to the model. */
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024
const NO_PAGE_HINT =
  'No page is loaded yet (the tab is about:blank). Call browser_navigate with a URL first.'

/** The lane of the Agent's own turns; a helper's lane is named by its conversation. */
export const MAIN_LANE = ''

/** What one lane's turns have seen of its tabs. */
interface Lane {
  activeTab: string | null
  /** The latest snapshot, kept so the model can read the rest of it page by page. */
  snapshot: Snapshot | null
  console: string[]
  network: Array<{ method: string; url: string; status?: number; failure?: string }>
  /** Console errors and warnings and uncaught page errors since `browser_errors` last read them. */
  errors: string[]
  /** Files pages downloaded (an Agent's own browser only), until a result has named them. */
  downloads: Array<{
    name: string
    path: string
    state: 'saving' | 'saved' | 'failed'
    error?: string
  }>
}

export interface BrowserSession {
  agentId: string
  /** The settings the browser was launched with; a change relaunches it. */
  key: string
  /** The Agent's tabs in the owner's Chrome, not a browser of its own. */
  attached: boolean
  browser: AgentBrowser
  lastUsedAt: number
  idleMs: number
  /** Actions in flight, in any lane: the idle reaper and pool eviction leave a busy browser alone. */
  busy: number
  tabIds: WeakMap<Page, string>
  tabCount: number
  /** The lane of each tab; a tab with none is the main lane's once it looks (`lanePages`). */
  laneOf: WeakMap<Page, string>
  lanes: Map<string, Lane>
  /** Tabs being opened for a lane: until each has its lane, the main lane takes no new tab. */
  opening: number
  /** Lanes whose tabs are being closed. */
  closingLanes: Set<string>
  /** Where downloads are saved; null in an attached browser, where they are refused. */
  downloadsDir: string | null
  /** Tabs whose downloads and pop-ups are heard. */
  watched: WeakSet<Page>
  /** Takes the session's listeners off: an attached browser outlives the session. */
  unlisten: Array<() => void>
  /** The DevTools sessions that hold a tab's emulation (`browser_emulate`). */
  emulation: WeakMap<Page, CDPSession>
  /**
   * The folders of files given to pages by their path (`browser_upload`, `giveFiles`), each
   * kept while its page is open: the browser reads a file when the page sends it.
   */
  uploadFolders: Set<string>
  /**
   * Remove the session from the pool and quit its browser. Never throws. With `leaveTabs`, an
   * attached browser's tabs are let go of instead of closed: the daemon is stopping.
   */
  close(options?: { leaveTabs?: boolean }): Promise<void>
}

// One browser call at a time per lane (`laneKey`), and one launch, stop or reset per agent.
const queues = new Map<string, Promise<unknown>>()
// Browsers still quitting (`slotKey`): a relaunch on the same profile, or in the same Chrome, waits
// for them.
const closing = new Map<string, Promise<void>>()
/** The last failed launch of an agent's browser, for the owner's browser status. */
interface LaunchError {
  /** What it said; for an extension that was not connected, the owner is told anew instead. */
  message: string
  /** It was the owner's Chrome, not the Agent's own browser. */
  attached: boolean
  /** No extension was connected: it holds no more once one is. */
  extension: boolean
}

// The last failed launch per agent, reported by the browser status.
const launchErrors = new Map<string, LaunchError>()
/** The Agents' own browsers being started, which count against the limit as running ones do. */
let launching = 0

/** An agent's sessions of one kind: its own browser, or its tabs in the owner's Chrome. */
function sessionsOf(attached: boolean): Map<string, BrowserSession> {
  return attached ? resources().attached : resources().browsers
}

/** Both of an agent's sessions that exist: its own browser and its tabs in the owner's Chrome. */
function sessionsOfAgent(agentId: string): BrowserSession[] {
  return [resources().browsers.get(agentId), resources().attached.get(agentId)].filter(
    (session): session is BrowserSession => session !== undefined,
  )
}

/** Where an agent's session of one kind is waited for while it quits (`closing`). */
const slotKey = (agentId: string, attached: boolean) => (attached ? `${agentId}\nyours` : agentId)

function serialize<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(work)
  const settled = run.then(
    () => {},
    () => {},
  )
  queues.set(key, settled)
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key)
  })
  return run
}

/** The queue of one lane's calls; never an agent id, which has no newline. */
const laneKey = (agentId: string, lane: string) => `${agentId}\n${lane}`

/**
 * Helpers' lanes that have ended (`laneKey`), until the calls queued in them have been refused:
 * such a call is not to open a lane again, in a browser where nobody would close its tabs.
 */
const endedLanes = new Set<string>()

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function configKey(config: BrowserConfig): string {
  return config.attach
    ? `attach|${config.attachUrl ?? ''}|${config.allowPrivate}|${config.tabGroups}`
    : `${config.headless}|${config.executablePath ?? ''}|${config.allowPrivate}`
}

/** The page a request came from; a service worker's request has none. */
function requestPage(request: BrowserRequest): Page | null {
  try {
    return request.frame().page()
  } catch {
    return null
  }
}

function tabId(session: BrowserSession, page: Page): string {
  let id = session.tabIds.get(page)
  if (!id) {
    id = `tab-${++session.tabCount}`
    session.tabIds.set(page, id)
  }
  return id
}

function remember<T>(log: T[], entry: T): void {
  log.push(entry)
  if (log.length > LOG_CAP) log.shift()
}

/** A lane's state, made when it is first used. */
function laneState(session: BrowserSession, lane: string): Lane {
  let state = session.lanes.get(lane)
  if (!state) {
    state = {
      activeTab: null,
      snapshot: null,
      console: [],
      network: [],
      errors: [],
      downloads: [],
    }
    session.lanes.set(lane, state)
  }
  return state
}

/**
 * Where what a page did is logged: its lane. A request with no page (a service worker's) goes to
 * the main lane; a tab not given its lane yet (one being opened), or of a helper that has ended,
 * to none.
 */
function laneOfPage(session: BrowserSession, page: Page | null): Lane | null {
  const lane = page ? session.laneOf.get(page) : MAIN_LANE
  if (lane === undefined) return null
  return lane === MAIN_LANE ? laneState(session, lane) : (session.lanes.get(lane) ?? null)
}

/** The tabs of one lane. The main lane takes those of no lane, unless one is being opened. */
function lanePages(session: BrowserSession, lane: string): Page[] {
  const pages = session.browser.pages()
  if (lane === MAIN_LANE && session.opening === 0) {
    for (const page of pages) if (!session.laneOf.has(page)) session.laneOf.set(page, MAIN_LANE)
  }
  return pages.filter((page) => session.laneOf.get(page) === lane)
}

/** Hear a tab's downloads, and give the tabs its pages open its lane. */
function watch(session: BrowserSession, page: Page): void {
  if (session.watched.has(page)) return
  session.watched.add(page)
  tabId(session, page)
  // A download is saved with the Agent's uploads, and the lane's next result names it.
  const onDownload = (download: Download) => {
    const dir = session.downloadsDir
    if (!dir) return
    const name = basename(download.suggestedFilename()) || 'download'
    const path = join(dir, `${Date.now()}-${name.replace(/[^\w.-]+/g, '_')}`)
    const entry: Lane['downloads'][number] = { name, path, state: 'saving' }
    // A tab of no lane yet is the main lane's; one of a helper that ended tells nobody.
    const lane =
      laneOfPage(session, page) ?? (session.laneOf.has(page) ? null : laneState(session, MAIN_LANE))
    if (lane) remember(lane.downloads, entry)
    mkdirSync(dir, { recursive: true })
    download.saveAs(path).then(
      () => {
        entry.state = 'saved'
      },
      (error: unknown) => {
        entry.state = 'failed'
        entry.error = clip(errorMessage(error))
      },
    )
  }
  // Playwright reports a pop-up only while its opener is open; one whose opener closed first (a
  // page that opens a window and closes itself) is placed by `placeOpened` instead.
  const onPopup = (popup: Page) => {
    const lane = session.laneOf.get(page)
    if (lane !== undefined && !session.laneOf.has(popup)) {
      session.laneOf.set(popup, lane)
      // Its lane is closing, or has ended: so does the pop-up, which nobody would list or close.
      if (laneGoing(session, lane)) void closeTabs(session, [popup])
    }
    watch(session, popup)
  }
  page.on('download', onDownload)
  page.on('popup', onPopup)
  session.unlisten.push(
    () => page.off('download', onDownload),
    () => page.off('popup', onPopup),
  )
}

/**
 * Give a new tab the lane of the tab that opened it, when Playwright did not report it as that
 * tab's pop-up because the opener had closed first. The browser says which tab opened it
 * (`AgentBrowser.openerOf`); until it has, the main lane takes no new tab. A tab nobody opened, or
 * one a browser cannot place, is the main lane's as before.
 */
async function placeOpened(session: BrowserSession, page: Page): Promise<void> {
  const { openerOf } = session.browser
  if (!openerOf) return
  session.opening++
  try {
    const opener = await openerOf(page).catch(() => null)
    // Reported as a pop-up meanwhile (its opener was open), or opened by no tab of the Agent's.
    if (!opener || session.laneOf.has(page)) return
    const lane = session.laneOf.get(opener)
    if (lane === undefined) return
    session.laneOf.set(page, lane)
    // Its lane is closing or has ended, or its tabs were closed: so does the pop-up, which nobody
    // would list or close.
    if (laneGoing(session, lane) || (lane !== MAIN_LANE && !session.lanes.has(lane)))
      void closeTabs(session, [page])
  } finally {
    session.opening--
  }
}

/** A new tab of the lane's. */
async function openTab(session: BrowserSession, lane: string): Promise<Page> {
  session.opening++
  try {
    const page = await session.browser.newPage()
    session.laneOf.set(page, lane)
    watch(session, page)
    // The lane was closed while its tab was being opened (its turn stopped or ended).
    if (!session.lanes.has(lane)) {
      await closeTabs(session, [page])
      throw new Error('the browser call was stopped')
    }
    return page
  } finally {
    session.opening--
  }
}

/**
 * Close tabs a lane no longer works in. While the daemon stops, the Agent's tabs in the owner's
 * Chrome are left open instead, as the owner's: the extension lets go of them once the daemon's
 * link to it ends. Those of the Agent's own browser close, as the browser quits anyway.
 */
async function closeTabs(session: BrowserSession, pages: Page[]): Promise<void> {
  if (isStopping() && session.attached) return
  await Promise.all(pages.map((page) => page.close().catch(() => {})))
}

/** The lane's tabs are being closed, or its helper has ended. */
function laneGoing(session: BrowserSession, lane: string): boolean {
  return session.closingLanes.has(lane) || endedLanes.has(laneKey(session.agentId, lane))
}

/** Close a lane's tabs, and forget what it saw; the browser and the other lanes go on. */
async function closeLane(session: BrowserSession, lane: string): Promise<void> {
  const pages = session.browser.pages().filter((page) => session.laneOf.get(page) === lane)
  session.lanes.delete(lane)
  // A pop-up one of them opens meanwhile goes with them (`watch`).
  session.closingLanes.add(lane)
  try {
    await closeTabs(session, pages)
  } finally {
    session.closingLanes.delete(lane)
  }
}

function startSession(
  agentId: string,
  key: string,
  attached: boolean,
  browser: AgentBrowser,
  idleMs: number,
  /** Where downloads are saved; null in an attached browser, where they are refused. */
  downloadsDir: string | null,
): BrowserSession {
  const sessions = sessionsOf(attached)
  const { context } = browser
  let closed: Promise<void> | undefined
  const session: BrowserSession = {
    agentId,
    key,
    attached,
    browser,
    lastUsedAt: Date.now(),
    idleMs,
    busy: 0,
    tabIds: new WeakMap(),
    tabCount: 0,
    laneOf: new WeakMap(),
    lanes: new Map(),
    opening: 0,
    closingLanes: new Set(),
    downloadsDir,
    watched: new WeakSet(),
    unlisten: [],
    emulation: new WeakMap(),
    uploadFolders: new Set(),
    close(options) {
      if (sessions.get(agentId) === session) sessions.delete(agentId)
      if (!closed) {
        for (const off of session.unlisten) off()
        // The files its pages were given go once nothing reads them any more.
        const done = browser.close(options).finally(() => {
          for (const folder of session.uploadFolders) removeUploadFolder(session, folder)
        })
        closed = done
        const slot = slotKey(agentId, attached)
        closing.set(slot, done)
        void done.then(() => {
          if (closing.get(slot) === done) closing.delete(slot)
        })
      }
      return closed
    },
  }
  // The tabs a new browser has are the main lane's.
  for (const page of browser.pages()) {
    session.laneOf.set(page, MAIN_LANE)
    watch(session, page)
  }
  // Tabs a page opens get tab ids too (in an attached browser, once owned: see `watch`), and the
  // lane of the tab that opened them.
  const onPage = (page: Page) => {
    if (!browser.owns(page)) return
    watch(session, page)
    void placeOpened(session, page)
  }
  // Page-controlled text is clipped as it is kept, so the logs stay small. In an attached
  // browser only the agent's own tabs are logged.
  const onConsole = (message: ConsoleMessage) => {
    if (!browser.owns(message.page())) return
    const lane = laneOfPage(session, message.page())
    if (!lane) return
    const line = clip(`[${message.type()}] ${message.text()}`, CONSOLE_CHARS)
    remember(lane.console, line)
    if (message.type() === 'error' || message.type() === 'warning') remember(lane.errors, line)
  }
  const onWebError = (error: WebError) => {
    if (!browser.owns(error.page())) return
    const lane = laneOfPage(session, error.page())
    if (lane) remember(lane.errors, clip(`[uncaught] ${error.error().message}`, CONSOLE_CHARS))
  }
  const entries = new WeakMap<BrowserRequest, Lane['network'][number]>()
  const onRequest = (request: BrowserRequest) => {
    const page = requestPage(request)
    if (!browser.owns(page)) return
    const lane = laneOfPage(session, page)
    if (!lane) return
    const entry = { method: request.method(), url: clip(request.url()) }
    entries.set(request, entry)
    remember(lane.network, entry)
  }
  const onResponse = (response: BrowserResponse) => {
    const entry = entries.get(response.request())
    if (entry) entry.status = response.status()
  }
  const onFailed = (request: BrowserRequest) => {
    const entry = entries.get(request)
    if (entry) entry.failure = clip(request.failure()?.errorText ?? 'failed')
  }
  context.on('page', onPage)
  context.on('console', onConsole)
  context.on('weberror', onWebError)
  context.on('request', onRequest)
  context.on('response', onResponse)
  context.on('requestfailed', onFailed)
  session.unlisten.push(
    () => context.off('page', onPage),
    () => context.off('console', onConsole),
    () => context.off('weberror', onWebError),
    () => context.off('request', onRequest),
    () => context.off('response', onResponse),
    () => context.off('requestfailed', onFailed),
  )
  sessions.set(agentId, session)
  ensureResourceReaper()
  return session
}

/**
 * The agent's running browser of the kind `config` asks for (its own, or its tabs in the owner's
 * Chrome), launched on first use, marked busy for the caller. The other kind is left alone.
 */
async function claimSession(
  agentId: string,
  config: BrowserConfig,
  paths: Paths,
): Promise<BrowserSession> {
  const attached = config.attach
  const sessions = sessionsOf(attached)
  const key = configKey(config)
  const existing = sessions.get(agentId)
  if (existing && existing.key === key && existing.browser.running) {
    existing.idleMs = config.idleMs // a new BAZILION_BROWSER_IDLE_MS needs no restart
    existing.busy++
    return existing
  }
  // Another lane is in the middle of a call in that browser: starting it again with the new
  // settings would close it under that call.
  if (existing?.browser.running && existing.busy > 0) {
    throw new Error(
      'Another run of you (a helper, or the turn that started it) is using your browser with other settings right now: try again once it is done.',
    )
  }
  // Changed settings or a browser that died: start again on the same profile.
  if (existing) await existing.close()
  await closing.get(slotKey(agentId, attached))
  // The limit is on browsers the daemon runs: tabs in the owner's Chrome are none.
  while (!attached && sessions.size + launching >= config.maxSessions) {
    const idle = [...sessions.values()]
      .filter((session) => session.busy === 0)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0]
    if (!idle) {
      throw new Error(
        `All ${config.maxSessions} browser sessions are in use (BAZILION_BROWSER_MAX_SESSIONS); try again shortly.`,
      )
    }
    await idle.close()
  }
  if (!attached) launching++
  try {
    const browser = config.attach
      ? await attachBrowser({
          allowPrivate: config.allowPrivate,
          ...(config.attachUrl ? { url: config.attachUrl } : {}),
          group: tabGroupFor(agentId, config.tabGroups),
        })
      : await launchBrowser({
          executablePath: (await ensureBrowserExecutable(config.executablePath)).path,
          dir: paths.browserDir(agentId),
          headless: config.headless,
          ...(config.allowPrivate ? {} : { proxyUrl: await getSsrfProxy() }),
        })
    launchErrors.delete(agentId)
    const session = startSession(
      agentId,
      key,
      attached,
      browser,
      config.idleMs,
      attached ? null : join(paths.agentDir(agentId), 'uploads', 'browser'),
    )
    session.busy++
    return session
  } catch (error) {
    launchErrors.set(agentId, {
      message: errorMessage(error),
      attached: config.attach,
      extension: error instanceof ExtensionMissingError,
    })
    throw error
  } finally {
    if (!attached) launching--
  }
}

/** The turn a `browser_*` call comes from. */
export interface BrowserTurn {
  /** The turn's cancellation. */
  signal?: AbortSignal
  /** How the turn's Agent sees its uploads folder (`/inputs` in Docker), for saved files. */
  uploadsShown?: string
  /** The lane it works in: `MAIN_LANE` for the Agent's own turns, a helper's own otherwise. */
  lane?: string
}

/** One lane's tabs and state in the Agent's browser: all that a call sees of it. */
interface View {
  session: BrowserSession
  lane: string
  state: Lane
}

/** The page hangs: its lane's tabs close, and a browser that cannot even close them quits. */
function stopHungLane(session: BrowserSession, lane: string): void {
  let timer: NodeJS.Timeout | undefined
  const hung = new Promise<'hung'>((resolve) => {
    timer = setTimeout(() => resolve('hung'), CALL_TIMEOUT_MS)
    timer.unref?.()
  })
  void Promise.race([closeLane(session, lane), hung]).then((outcome) => {
    clearTimeout(timer)
    if (outcome === 'hung') void session.close()
  })
}

/** Run one `browser_*` action for an agent, in the turn's lane. */
export async function invokeBrowserAction(
  agentId: string,
  action: string,
  args: Record<string, unknown>,
  config: BrowserConfig,
  paths: Paths,
  turn: BrowserTurn = {},
): Promise<ToolResultPart[]> {
  const { signal, uploadsShown } = turn
  const lane = turn.lane ?? MAIN_LANE
  const uploads = join(paths.agentDir(agentId), 'uploads')
  const shown = (path: string) =>
    uploadsShown && path.startsWith(uploads) ? `${uploadsShown}${path.slice(uploads.length)}` : path
  try {
    return await serialize(laneKey(agentId, lane), async () => {
      signal?.throwIfAborted()
      if (endedLanes.has(laneKey(agentId, lane))) {
        throw new Error('This helper has ended, and its browser tabs with it.')
      }
      const session = await serialize(agentId, () => claimSession(agentId, config, paths))
      let timer: NodeJS.Timeout | undefined
      let onAbort: (() => void) | undefined
      try {
        signal?.throwIfAborted()
        // A hung page, or a turn cancelled mid-call, closes the lane's tabs so that the lane's
        // next call does not wait behind this one; that call opens a tab again. Other lanes, and
        // the browser, go on.
        const stopped = new Promise<never>((_, reject) => {
          // browser_wait waits as long as it was asked to, on top of the usual allowance.
          const waiting = action === 'wait' ? waitSeconds(args) * 1000 : 0
          timer = setTimeout(() => {
            stopHungLane(session, lane)
            reject(new Error('the page did not answer in time and its tab was closed; try again'))
          }, CALL_TIMEOUT_MS + waiting)
          onAbort = () => {
            void closeLane(session, lane)
            reject(signal?.reason)
          }
          signal?.addEventListener('abort', onAbort, { once: true })
        })
        const view: View = { session, lane, state: laneState(session, lane) }
        const result = await Promise.race([
          runAction(view, action, args, config, {
            dir: uploads,
            shown,
            toPages: paths.browserUploadsDir,
          }),
          stopped,
        ])
        return withDownloads(view.state, result, shown)
      } finally {
        clearTimeout(timer)
        if (onAbort) signal?.removeEventListener('abort', onAbort)
        session.busy--
        session.lastUsedAt = Date.now()
      }
    })
  } catch (error) {
    // Error text can quote page-controlled URLs: it is capped like any result.
    throw new Error(capText(errorMessage(error)))
  }
}

/**
 * Quit an agent's browser right away, and close its tabs in the owner's Chrome (a call in flight
 * fails); the profile stays on disk.
 */
export async function closeBrowserSession(agentId: string): Promise<void> {
  await Promise.all(sessionsOfAgent(agentId).map((session) => session.close()))
}

/**
 * End one lane of an agent's browser, as a helper's turn ends: its tabs close (`closeTabs`), and
 * a call still queued in it is refused rather than opening the lane again. The browser and the
 * other lanes go on. Starts nothing.
 */
export async function closeBrowserLane(agentId: string, lane: string): Promise<void> {
  const key = laneKey(agentId, lane)
  endedLanes.add(key)
  // Once the calls queued in it have been refused, the lane is forgotten: its turn sends none.
  void serialize(key, async () => {}).then(() => endedLanes.delete(key))
  // It worked in the browser of the conversation that started it, whichever that was.
  await Promise.all(sessionsOfAgent(agentId).map((session) => closeLane(session, lane)))
}

/** Quit an agent's browser and delete its profile: cookies, logins, history. */
export async function removeBrowserProfile(agentId: string, paths: Paths): Promise<void> {
  await closeBrowserSession(agentId)
  // Calls already queued for the agent run first; the profile goes once they are done.
  await serialize(agentId, async () => {
    await closeBrowserSession(agentId)
    await closing.get(slotKey(agentId, false))
    const dir = paths.browserDir(agentId)
    // A browser a dead daemon left on the profile would outlive it: kill it first.
    await killOrphanBrowser(dir)
    rmSync(dir, { recursive: true, force: true })
    launchErrors.delete(agentId)
  })
}

/** Quit browsers idle past their timeout; called by the resource reaper. */
export function reapIdleBrowserSessions(now = Date.now()): void {
  for (const session of [...resources().browsers.values(), ...resources().attached.values()]) {
    if (session.busy === 0 && session.lastUsedAt + session.idleMs <= now) void session.close()
  }
}

/** What the operator sees under Browser in the web workspace and in `agent browser status`. Never launches. */
export function browserStatus(
  agentId: string,
  config: BrowserConfig,
  paths: Paths,
  enabled: boolean,
): BrowserStatus {
  // The one it used last of those running: its own browser, or its tabs in the owner's Chrome.
  // A browser that crashed or whose window was closed stays registered until its next call or the
  // reaper, but is not running.
  const session = sessionsOfAgent(agentId)
    .filter((candidate) => candidate.browser.running)
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)[0]
  const status: BrowserStatus = {
    agentId,
    enabled,
    running: session !== undefined,
    profilePresent: existsSync(paths.browserDir(agentId)),
  }
  const failed = launchErrors.get(agentId)
  // An extension that was not connected is now: that no longer holds.
  if (failed?.extension && extensionState().connected) launchErrors.delete(agentId)
  // The browser it is using now, which a conversation may have switched (BAZ-102); otherwise the
  // default.
  const attached = session ? session.attached : config.attach
  if (attached) {
    status.browser = {
      name: config.attachUrl ?? 'Your Chrome, through Bazilion’s extension',
      mode: 'attached',
    }
    // Only a failure to reach the owner's Chrome, said to the owner: what the Agent was told
    // asks it to pass the steps on.
    if (failed?.attached && launchErrors.has(agentId))
      status.error = failed.extension ? extensionMissingForOwner() : failed.message
    return status
  }
  // Only a failure of the Agent's own browser.
  const launchError = failed && !failed.attached ? failed.message : undefined
  try {
    const { name } = findBrowserExecutable(config.executablePath)
    status.browser = { name, mode: config.headless ? 'headless' : 'headed' }
    if (launchError) status.error = launchError
  } catch (error) {
    // No browser on this machine: say whether Chromium is on its way.
    status.error =
      (config.executablePath ? null : browserDownloadNote()) ?? launchError ?? errorMessage(error)
  }
  return status
}

// --- actions ---

/** A text result; every one is capped, whatever the page put into it. */
function text(value: string): ToolResultPart[] {
  return [{ type: 'text', text: capText(value) }]
}

/** The first line of an error, clipped: Playwright messages can quote page-controlled URLs. */
function firstLine(error: unknown): string {
  return clip(errorMessage(error).split('\n')[0] ?? '')
}

function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (typeof value !== 'string' || !value) throw new Error(`"${key}" must be a non-empty string`)
  return value
}

/** Refs go into an `aria-ref=` selector, so only the snapshot's own format is accepted. */
function elementRef(value: unknown): string {
  if (typeof value !== 'string' || !/^(f\d+)?e\d+$/.test(value)) {
    throw new Error('ref must be an element ref from the latest browser_snapshot, like "e5"')
  }
  return value
}

function isBlank(page: Page): boolean {
  return !page.url() || page.url() === 'about:blank'
}

async function checkUrl(url: string, config: BrowserConfig): Promise<void> {
  const reason = await browserBlockReason(url, config.allowPrivate)
  if (reason) throw new Error(`navigation blocked: ${reason}`)
}

/** The lane's active tab, else its first open one, else a new one. */
async function activePage(view: View): Promise<Page> {
  const { session, state } = view
  const pages = lanePages(session, view.lane)
  const page =
    pages.find((p) => tabId(session, p) === state.activeTab) ??
    pages[0] ??
    (await openTab(session, view.lane))
  state.activeTab = tabId(session, page)
  return page
}

async function snapshot(view: View, page: Page, ref?: string): Promise<string> {
  const target = page.locator(ref ? `aria-ref=${ref}` : 'body')
  // What is not on the page now would only be waited for: say so at once.
  if ((await target.count()) === 0) {
    throw new Error(
      ref
        ? `Ref "${ref}" is not on the page any more; take a fresh browser_snapshot.`
        : 'The page has no body to read (it may be an XML document or still loading).',
    )
  }
  // As long as the page takes, however loaded the machine is: one that does not answer at all is
  // a hung page, which the call's own allowance ends (CALL_TIMEOUT_MS).
  const tree = await target.ariaSnapshot({ mode: 'ai', timeout: 0 })
  const taken: Snapshot = {
    tabId: tabId(view.session, page),
    url: page.url(),
    title: await page.title(),
    pages: splitPages(tree),
  }
  view.state.snapshot = taken
  return formatSnapshot(taken)
}

/** A snapshot after an action; a failure becomes a hint instead of hiding the action's result. */
async function freshSnapshot(view: View, page: Page): Promise<string> {
  try {
    return await snapshot(view, page)
  } catch (error) {
    return `No fresh snapshot is available (${firstLine(error)}). Call browser_snapshot, or browser_tabs {"op":"list"} to see where you are.`
  }
}

function snapshotPage(view: View, value: unknown): string {
  const latest = view.state.snapshot
  if (!latest) throw new Error('There is no snapshot to page through; call browser_snapshot first.')
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > latest.pages.length) {
    throw new Error(`page must be between 1 and ${latest.pages.length}`)
  }
  return formatSnapshot(latest, n)
}

/**
 * What an Agent does to a page, with the file dialog it opens caught: the dialog does not show
 * (in the owner's Chrome it would open on their screen and wait for them), and the Agent is told
 * to give the files itself. Caught only while `run` lasts, the snapshot it ends with included:
 * a dialog the owner opens in that tab themselves at another time is theirs.
 *
 * Playwright's listener is what makes Chrome hold the dialog back, but Playwright tells of a
 * dialog only after it has asked the page about it, and the snapshot can be back before that. So
 * Chrome's own word is heard too, on a session of this call: Chrome says it before it answers
 * anything asked afterwards.
 */
async function catchingFileDialog(
  page: Page,
  opener: string,
  run: () => Promise<string>,
): Promise<string> {
  let opened = false
  const caught = () => {
    opened = true
  }
  page.on('filechooser', caught)
  let chrome: CDPSession | undefined
  try {
    chrome = await page.context().newCDPSession(page)
    chrome.on('Page.fileChooserOpened', caught)
    // Chrome tells a session of a file dialog only when the session hears the page's events.
    await chrome.send('Page.enable')
    await chrome.send('Page.setInterceptFileChooserDialog', { enabled: true })
  } catch {
    // A page that is going away: what Playwright tells is all there is.
  }
  try {
    const said = await run()
    if (!opened) return said
    return `A file dialog opened and was not shown. To give it files, call browser_upload with ${opener} and the files; do not ask the user to pick them.\n\n${said}`
  } finally {
    page.off('filechooser', caught)
    await chrome?.detach().catch(() => {})
  }
}

/**
 * Run a ref action and answer with a fresh snapshot, also when the action failed. A file dialog
 * it opens is caught (`catchingFileDialog`), unless the action answers dialogs itself.
 */
async function act(
  view: View,
  refs: string[],
  action: (page: Page) => Promise<unknown>,
  answersFileDialogs = false,
): Promise<ToolResultPart[]> {
  const page = await activePage(view)
  // A ref missing from the page would only time out: say so at once.
  for (const ref of refs) {
    if ((await page.locator(`aria-ref=${ref}`).count()) === 0) {
      return text(
        `Ref "${ref}" is not on the page any more, so nothing was done. Use a ref from this fresh snapshot:\n\n${await freshSnapshot(view, page)}`,
      )
    }
  }
  const run = async () => {
    try {
      await action(page)
    } catch (error) {
      return (
        `Could not act on ref "${refs.join(', ')}": ${firstLine(error)}\n` +
        'The action may still have taken effect: check the page below before trying again, and never repeat a submission blindly.\n\n' +
        (await freshSnapshot(view, page))
      )
    }
    return freshSnapshot(view, page)
  }
  if (answersFileDialogs) return text(await run())
  return text(await catchingFileDialog(page, `the ref you acted on (${refs.join(', ')})`, run))
}

/**
 * Remove what a turn's worker left among the uploads to pages (`uploadsDir`): the folders it
 * made, which start with its PID, except those a page was given by their path and still reads.
 * A worker that was ended while it copied, or before it handed its copies on, removed nothing
 * itself, and a video is large. Never throws.
 */
export function removeUploadsLeftBy(pid: number, uploadsDir: string): void {
  let names: string[]
  try {
    names = readdirSync(uploadsDir)
  } catch {
    // No upload was ever made here.
    return
  }
  const held = new Set<string>()
  for (const session of [...resources().browsers.values(), ...resources().attached.values()]) {
    for (const folder of session.uploadFolders) held.add(folder)
  }
  const prefix = uploadFolderPrefix(pid)
  for (const name of names) {
    if (!name.startsWith(prefix)) continue
    const left = join(uploadsDir, name)
    try {
      // Pages hold their folders by real path. What is removed is the entry itself: a link put
      // in a folder's place is removed, not what it leads to.
      if (!held.has(realpathSync(left))) rmSync(left, { recursive: true, force: true })
    } catch {
      // What could not be removed now goes when the daemon next starts.
    }
  }
}

/** Never throws: it runs as a page closes and as a browser quits, where nobody would hear it. */
function removeUploadFolder(session: BrowserSession, folder: string): void {
  session.uploadFolders.delete(folder)
  try {
    rmSync(folder, { recursive: true, force: true })
  } catch {
    // What could not be removed now goes when the daemon next starts.
  }
}

/**
 * The files of one `browser_upload`, as the worker's tool made them: copies, each under its own
 * name, in a folder of their own among the home's uploads to pages (`Paths.browserUploadsDir`).
 * Only such files are given to a browser by their path: one the Agent could still change, or
 * replace by a link, would be read as it is when the page sends it.
 */
function uploadCopies(
  args: Record<string, unknown>,
  uploadsDir: string,
): { folder: string; files: string[] } {
  const said = 'browser_upload takes the files its own tool copied'
  if (typeof args.folder !== 'string' || !Array.isArray(args.files) || args.files.length === 0) {
    throw new Error(said)
  }
  let folder: string
  let files: string[]
  try {
    folder = realpathSync(args.folder)
    files = args.files.map((file) => realpathSync(String(file)))
    if (dirname(folder) !== realpathSync(uploadsDir) || !lstatSync(folder).isDirectory()) {
      throw new Error(said)
    }
  } catch {
    throw new Error(said)
  }
  for (const file of files) {
    if (file === folder || !isContained(folder, file) || !lstatSync(file).isFile()) {
      throw new Error(said)
    }
  }
  return { folder, files }
}

/**
 * What Chrome answers an extension that it does not let read files, for a path it was given: on
 * the error's own line, not in what a page may have had written under it.
 */
const NO_FILE_ACCESS =
  /^[^\n]*Protocol error \((?:DOM\.setFileInputFiles|Input\.dispatchDragEvent)\): [^\n]*"Not allowed"/

/**
 * `DragOperationsMask` of the DevTools protocol: copy (1), link (2) and move (16), all that
 * files dragged out of a folder allow, so that a page may name any of them as what its drop
 * does. With fewer, a page that names another one is not given the drop.
 */
const DRAG_ANY = 1 | 2 | 16
/** Chrome's own pace of `dragover` for what is held still over a page. */
const DRAG_OVER_MS = 50
/** Where no page is: files held there have left it. */
const OUTSIDE_THE_VIEW = { x: -1, y: -1 }

/** What a page's script sees of an element and of an event, as much as is asked of them here. */
interface DropTarget {
  ownerDocument: {
    defaultView: {
      addEventListener(
        type: string,
        heard: (event: DropEvent) => void,
        how: { capture: boolean; signal: AbortSignal },
      ): void
    } | null
  }
}
interface DropEvent {
  defaultPrevented: boolean
}
interface DropHearing {
  last: DropEvent | null
  over: AbortController
}

/**
 * Drop the files on the element, as a hand does that drags them out of a folder: the browser
 * makes the events itself (they are no script's, and each file is there as a file of the
 * computer) and reads the files by their path. They are held over the middle of what shows of
 * the element, a `dragover` at a time, until the page takes them: one that shows where to drop
 * only once files are over it needs a moment, as it gets from a hand. Where nothing takes them
 * in the time an action has, the Agent is told so, and nothing is dropped.
 */
async function dropFiles(page: Page, ref: string, files: string[]): Promise<void> {
  const target = page.locator(`aria-ref=${ref}`)
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  if (!box) throw new Error(`${ref} is not shown on the page: nothing can be dropped on it`)
  // An area taller or wider than the view has its middle outside it: the part that shows counts.
  const view = await page.evaluate(() => {
    const { innerWidth, innerHeight } = globalThis as unknown as {
      innerWidth: number
      innerHeight: number
    }
    return { width: innerWidth, height: innerHeight }
  })
  const left = Math.max(box.x, 0)
  const right = Math.min(box.x + box.width, view.width)
  const top = Math.max(box.y, 0)
  const bottom = Math.min(box.y + box.height, view.height)
  if (left >= right || top >= bottom) {
    throw new Error(`${ref} is not in view: nothing can be dropped on it`)
  }
  const at = { x: (left + right) / 2, y: (top + bottom) / 2 }
  const data = { items: [], files, dragOperationsMask: DRAG_ANY }
  let hearing: JSHandle<DropHearing> | undefined
  let cdp: CDPSession | undefined
  const send = (type: 'dragEnter' | 'dragOver' | 'drop' | 'dragCancel', where = at) =>
    cdp?.send('Input.dispatchDragEvent', { type, ...where, data })
  let held = false
  try {
    // A page takes what is over it by its answer to `dragover`: heard where the element is, which
    // may be a frame of the page. No function is given a name in there: in a daemon run from
    // source a named one is wrapped in a helper of the loader's, which a page does not have.
    hearing = await target.evaluateHandle((element) => {
      const state: DropHearing = { last: null, over: new AbortController() }
      ;(element as unknown as DropTarget).ownerDocument.defaultView?.addEventListener(
        'dragover',
        (event) => {
          state.last = event
        },
        { capture: true, signal: state.over.signal },
      )
      return state
    })
    cdp = await page.context().newCDPSession(page)
    await send('dragEnter')
    held = true
    const until = Date.now() + ACTION_MS
    for (;;) {
      // Chrome answers once the page's own listeners have run.
      await send('dragOver')
      const taken = await hearing.evaluate((state) =>
        state.last ? state.last.defaultPrevented : null,
      )
      if (taken) break
      if (Date.now() >= until) {
        throw new Error(
          taken === null
            ? `${ref} did not hear of the files held over it: something else may lie over it, or it is a frame of the page, where the area inside it is the one to name`
            : `nothing took the files held over ${ref}: give the ref of the area that takes dropped files, or use the file field or the button that opens the file dialog, without "drop"`,
        )
      }
      await new Promise((resolve) => setTimeout(resolve, DRAG_OVER_MS))
    }
    await send('drop')
    held = false
  } finally {
    // Not dropped: taken out of the page again, which hears them leave (a page that showed
    // where to drop puts that away). Chrome tells it so for a place outside the view, and not
    // when the drag is only called off.
    if (held) {
      await send('dragOver', OUTSIDE_THE_VIEW)?.catch(() => {})
      await send('dragCancel', OUTSIDE_THE_VIEW)?.catch(() => {})
    }
    await hearing?.evaluate((state) => state.over.abort()).catch(() => {})
    await hearing?.dispose().catch(() => {})
    await cdp?.detach().catch(() => {})
  }
}

/**
 * Up to where the files of one call are read into memory to be sent to a page whole. It is
 * Playwright's own limit for that (50 MB, which it says only as it refuses), kept here so that
 * a larger file is not read just to be refused; Playwright's refusal still decides, so a limit
 * of its own that moves makes no upload fail.
 */
const READ_WHOLE_BELOW = 50 * 1024 * 1024
/** Playwright refusing files it was handed whole, as too large for one call. */
const TOO_LARGE_WHOLE = /^[^\n]*Cannot set buffer larger than/

/** A file as Playwright sends it to a page whole; without a type, it tells one from the name. */
interface WholeFile {
  name: string
  mimeType: string
  buffer: Buffer
}

/** The files read whole, or null when they come to more than is sent whole. */
async function readWhole(files: string[]): Promise<WholeFile[] | null> {
  const sizes = await Promise.all(files.map(async (file) => (await stat(file)).size))
  if (sizes.reduce((total, size) => total + size, 0) >= READ_WHOLE_BELOW) return null
  return Promise.all(
    files.map(async (file) => ({
      name: basename(file),
      mimeType: '',
      buffer: await readFile(file),
    })),
  )
}

/**
 * Hand the files to a file field or a file dialog with `set`, as the browser takes them
 * (`AgentBrowser.takesFiles`), and say whether it now holds their paths: the copies then stay
 * for as long as its page is open.
 */
async function handFiles(
  files: string[],
  takes: AgentBrowser['takesFiles'],
  set: (files: string[] | WholeFile[], options: { timeout?: number }) => Promise<void>,
): Promise<boolean> {
  // A file sent whole takes the time its size asks for, within the call's own allowance; a path
  // takes none.
  const whole = { timeout: 0 }
  if (takes === 'paths') {
    await set(files, {})
    return true
  }
  if (takes === 'whole') {
    // Playwright reads them itself, and refuses what is too large before it reads.
    await set(files, whole)
    return false
  }
  const read = await readWhole(files)
  if (read) {
    try {
      await set(read, whole)
      return false
    } catch (error) {
      if (!TOO_LARGE_WHOLE.test(errorMessage(error))) throw error
    }
  }
  await set(files, {})
  return true
}

/**
 * Give the page the files: set on a file field, handed to the file dialog that pressing the
 * element opens, which is answered here and never shows, or dropped on the element (`drop`).
 * How depends on the browser (`AgentBrowser.takesFiles`). The Agent's own reads them by their
 * path, whatever their size. The owner's Chrome is sent them whole where that can be, since a
 * tab there may outlive Bazilion's hold on it and must not be left with the path of a copy
 * that is gone; it reads by path what cannot be sent: files too large for that, and a drop.
 * One at a debugging address is sent them whole or not at all. Says whether the browser now
 * holds paths.
 */
async function giveFiles(
  page: Page,
  ref: string,
  files: string[],
  how: { takes: AgentBrowser['takesFiles']; drop: boolean },
): Promise<boolean> {
  const target = page.locator(`aria-ref=${ref}`)
  try {
    if (how.drop) {
      if (how.takes === 'whole') {
        throw new Error(
          'files are dropped only in a browser that reads them itself: your own, or the user\'s Chrome through Bazilion\'s extension. This one is reached at a debugging address: give the file field, or what opens the file dialog, without "drop"',
        )
      }
      await dropFiles(page, ref, files)
      return true
    }
    const field = await target.evaluate(
      (element) =>
        element.tagName === 'INPUT' && (element as unknown as { type?: string }).type === 'file',
    )
    if (field) {
      // By its handle: what the browser answers to the files is told as it is, at once.
      const handle = await target.elementHandle()
      if (!handle) throw new Error(`${ref} is not on the page any more`)
      try {
        return await handFiles(files, how.takes, (given, options) =>
          handle.setInputFiles(given, options),
        )
      } finally {
        await handle.dispose().catch(() => {})
      }
    }
    const opened = page.waitForEvent('filechooser')
    // A press that fails is what is told, not the dialog that then never opens.
    opened.catch(() => {})
    await target.click()
    const dialog = await opened.catch(() => {
      throw new Error(
        `pressing ${ref} opened no file dialog: give the ref of the file field, or of what opens the dialog. An area that takes only files dragged onto it is given them with "drop": true`,
      )
    })
    return await handFiles(files, how.takes, (given, options) => dialog.setFiles(given, options))
  } catch (error) {
    const said = errorMessage(error)
    if (NO_FILE_ACCESS.test(said)) {
      throw new Error(
        'Chrome does not let Bazilion\'s extension read files, which it must for a drop and for files too large to be sent to the page whole. The user switches that on once: chrome://extensions, Details of Bazilion\'s extension, "Allow access to file URLs". Tell them so',
      )
    }
    // Playwright's limit for a browser it cannot hand a path, in its own words for the size.
    const limit = /larger than (\S+) to a browser not co-located/.exec(said)?.[1]
    if (!limit) throw error
    throw new Error(
      `the files come to ${limit} or more together, which a browser reached at a debugging address does not take: it is sent the files whole. Your own browser, and the user's Chrome through Bazilion's extension, take files of any size`,
    )
  }
}

/** How long `browser_wait` may wait, as the Agent asked. */
function waitSeconds(args: Record<string, unknown>): number {
  const seconds = Number(args.seconds)
  if (!(seconds > 0))
    throw new Error('"seconds" must be a number above 0: how long to wait at most')
  return seconds
}

/** The result, with what the lane's pages downloaded since its last result. */
function withDownloads(
  lane: Lane,
  result: ToolResultPart[],
  shown: (path: string) => string,
): ToolResultPart[] {
  if (lane.downloads.length === 0) return result
  const saving = lane.downloads.filter((entry) => entry.state === 'saving')
  const lines = lane.downloads.map((entry) =>
    entry.state === 'saved'
      ? `Downloaded ${clip(entry.name)}: saved at ${shown(entry.path)}`
      : entry.state === 'failed'
        ? `The download of ${clip(entry.name)} failed: ${entry.error ?? 'unknown error'}`
        : `Still downloading ${clip(entry.name)}; browser_wait with download: true waits for it.`,
  )
  lane.downloads = saving
  return [...result, { type: 'text', text: lines.join('\n') }]
}

/** A file name from a page's address. */
function pageName(url: string): string {
  let name = 'page'
  try {
    const parsed = new URL(url)
    name = `${parsed.hostname}${parsed.pathname}`
  } catch {}
  return (
    name
      .replace(/[^\w.-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'page'
  )
}

const COLOR_SCHEMES = ['light', 'dark', 'no-preference'] as const

/** Device size and touch, colour scheme, locale and time zone of one tab, over DevTools. */
async function emulate(session: BrowserSession, page: Page, args: Record<string, unknown>) {
  let cdp = session.emulation.get(page)
  if (!cdp) {
    cdp = await page.context().newCDPSession(page)
    session.emulation.set(page, cdp)
  }
  if (args.reset === true) {
    await cdp.send('Emulation.clearDeviceMetricsOverride')
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false })
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: '' })
    await cdp.send('Emulation.setLocaleOverride', {})
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: '' })
    await page.emulateMedia({ colorScheme: null })
    return 'Back to the browser’s own size, scheme, locale and time zone.'
  }
  const said: string[] = []
  const name = typeof args.device === 'string' ? args.device : undefined
  const device = name ? devices[name] : undefined
  if (name && !device) {
    const known = Object.keys(devices).filter((key) => !key.endsWith('landscape'))
    throw new Error(
      `Unknown device "${clip(name)}". Some there are: ${known.slice(0, 12).join(', ')}.`,
    )
  }
  const width = typeof args.width === 'number' ? args.width : device?.viewport.width
  const height = typeof args.height === 'number' ? args.height : device?.viewport.height
  if (width && height) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: Math.round(width),
      height: Math.round(height),
      deviceScaleFactor: device?.deviceScaleFactor ?? 0,
      mobile: device?.isMobile ?? false,
    })
    said.push(`${name ? `${name}, ` : ''}${Math.round(width)}×${Math.round(height)}`)
  }
  const touch = typeof args.touch === 'boolean' ? args.touch : device?.hasTouch
  if (touch !== undefined) {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: touch })
    said.push(touch ? 'touch' : 'no touch')
  }
  const locale = typeof args.locale === 'string' && args.locale ? args.locale : undefined
  // The user agent carries the language pages read from navigator.language and Accept-Language.
  if (device?.userAgent || locale) {
    const userAgent = device?.userAgent ?? (await cdp.send('Browser.getVersion')).userAgent
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent,
      ...(locale ? { acceptLanguage: locale } : {}),
    })
  }
  if (args.color_scheme !== undefined) {
    const scheme = COLOR_SCHEMES.find((value) => value === args.color_scheme)
    if (!scheme) throw new Error('color_scheme must be light, dark or no-preference')
    await page.emulateMedia({ colorScheme: scheme })
    said.push(`${scheme} colour scheme`)
  }
  if (locale) {
    await cdp.send('Emulation.setLocaleOverride', { locale })
    said.push(`locale ${clip(locale)}`)
  }
  if (typeof args.timezone === 'string' && args.timezone) {
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: args.timezone })
    said.push(`time zone ${clip(args.timezone)}`)
  }
  if (said.length === 0)
    throw new Error(
      'Say what to emulate: device, width and height, touch, color_scheme, locale or timezone, or reset: true.',
    )
  return `This tab now has: ${said.join(', ')}. It lasts until you reset it or the tab closes; reload the page if it read these when it loaded.`
}

async function runAction(
  view: View,
  action: string,
  args: Record<string, unknown>,
  config: BrowserConfig,
  files: { dir: string; shown: (path: string) => string; toPages: string },
): Promise<ToolResultPart[]> {
  switch (action) {
    case 'errors': {
      const errors = view.state.errors.splice(0)
      return text(
        errors.length > 0
          ? errors.join('\n')
          : 'No console errors or warnings, and no uncaught page errors, since you last looked.',
      )
    }
    case 'text': {
      const page = await activePage(view)
      if (isBlank(page)) return text(NO_PAGE_HINT)
      if (args.ref !== undefined) {
        const ref = elementRef(args.ref)
        return text(await page.locator(`aria-ref=${ref}`).innerText({ timeout: 5_000 }))
      }
      const read = extractReadable(await page.content(), page.url(), 'markdown')
      return text(read.title ? `# ${read.title}\n\n${read.text}` : read.text)
    }
    case 'wait': {
      const page = await activePage(view)
      const timeout = waitSeconds(args) * 1000
      const goals: Array<[string, () => Promise<unknown>]> = []
      if (typeof args.text === 'string' && args.text) {
        const wanted = args.text
        goals.push([
          `"${clip(wanted)}" to show`,
          () => page.getByText(wanted).first().waitFor({ timeout }),
        ])
      }
      if (args.ref !== undefined) {
        const ref = elementRef(args.ref)
        goals.push([`${ref} to show`, () => page.locator(`aria-ref=${ref}`).waitFor({ timeout })])
      }
      if (typeof args.url === 'string' && args.url) {
        const wanted = args.url
        goals.push([
          `an address with "${clip(wanted)}"`,
          () => page.waitForURL((url) => url.href.includes(wanted), { timeout }),
        ])
      }
      if (args.settled === true) {
        goals.push(['the page to settle', () => page.waitForLoadState('networkidle', { timeout })])
      }
      if (args.download === true) {
        goals.push([
          'its downloads to finish',
          // One that has not started yet is waited for too.
          async () => {
            const end = Date.now() + timeout
            const busy = () =>
              view.state.downloads.length === 0 ||
              view.state.downloads.some((entry) => entry.state === 'saving')
            while (busy() && Date.now() < end) {
              await new Promise((resolve) => setTimeout(resolve, 200))
            }
            if (view.state.downloads.length === 0) throw new Error('no download started')
            if (busy()) throw new Error('still downloading')
          },
        ])
      }
      if (goals.length === 0)
        throw new Error('Say what to wait for: text, ref, url, settled or download.')
      for (const [goal, wait] of goals) {
        try {
          await wait()
        } catch (error) {
          return text(
            `Waited up to ${timeout / 1000} s for ${goal}, and it did not happen (${firstLine(error)}).\n\n${await freshSnapshot(view, page)}`,
          )
        }
      }
      return text(
        `Done waiting for ${goals.map(([goal]) => goal).join(' and ')}.\n\n${await freshSnapshot(view, page)}`,
      )
    }
    case 'pdf': {
      const page = await activePage(view)
      if (isBlank(page)) return text(NO_PAGE_HINT)
      let pdf: Buffer
      try {
        pdf = await page.pdf({ printBackground: true })
      } catch (error) {
        throw new Error(
          `The page could not be saved as a PDF (${firstLine(error)}): that takes the Agent's own browser running headless, not a visible window or your running Chrome.`,
        )
      }
      const dir = join(files.dir, 'browser')
      mkdirSync(dir, { recursive: true })
      const path = join(dir, `${pageName(page.url())}-${Date.now()}.pdf`)
      writeFileSync(path, pdf)
      return text(
        `Saved the page as a PDF (${Math.ceil(pdf.length / 1024)} KB) at ${files.shown(path)}.`,
      )
    }
    case 'emulate': {
      const page = await activePage(view)
      const said = await emulate(view.session, page, args)
      return text(isBlank(page) ? said : `${said}\n\n${await freshSnapshot(view, page)}`)
    }
    case 'navigate': {
      const url = stringArg(args, 'url')
      await checkUrl(url, config)
      const page = await activePage(view)
      await page.goto(url, { waitUntil: 'domcontentloaded' })
      return text(await freshSnapshot(view, page))
    }
    case 'snapshot': {
      if (args.page !== undefined) return text(snapshotPage(view, args.page))
      const page = await activePage(view)
      if (isBlank(page)) return text(NO_PAGE_HINT)
      const ref = args.ref === undefined ? undefined : elementRef(args.ref)
      return text(await snapshot(view, page, ref))
    }
    case 'click': {
      const ref = elementRef(args.ref)
      return act(view, [ref], (page) => page.locator(`aria-ref=${ref}`).click())
    }
    case 'upload': {
      const { session } = view
      const { folder, files: copies } = uploadCopies(args, files.toPages)
      session.uploadFolders.add(folder)
      let reader: Page | null = null
      try {
        const ref = elementRef(args.ref)
        return await act(
          view,
          [ref],
          async (page) => {
            const { takesFiles: takes } = session.browser
            // A browser given paths reads a file when the page sends it: the copies stay while
            // that page is open. One sent the files whole has no more use of them.
            if (await giveFiles(page, ref, copies, { takes, drop: args.drop === true })) {
              reader = page
            }
          },
          true,
        )
      } finally {
        const page = reader as Page | null
        if (page && !page.isClosed() && session.uploadFolders.has(folder)) {
          page.once('close', () => removeUploadFolder(session, folder))
        } else removeUploadFolder(session, folder)
      }
    }
    case 'type': {
      const ref = elementRef(args.ref)
      const value = args.text
      if (typeof value !== 'string') throw new Error('"text" must be a string')
      return act(view, [ref], async (page) => {
        const field = page.locator(`aria-ref=${ref}`)
        await field.fill(value)
        if (args.submit === true) await field.press('Enter')
      })
    }
    case 'hover': {
      const ref = elementRef(args.ref)
      return act(view, [ref], (page) => page.locator(`aria-ref=${ref}`).hover())
    }
    case 'select': {
      const ref = elementRef(args.ref)
      if (!Array.isArray(args.values)) throw new Error('"values" must be a list of option values')
      const values = args.values.map(String)
      return act(view, [ref], (page) => page.locator(`aria-ref=${ref}`).selectOption(values))
    }
    case 'fill_form': {
      // Every field is checked before any is filled.
      const fields = (Array.isArray(args.fields) ? args.fields : []).map((field) => {
        const entry = (field ?? {}) as Record<string, unknown>
        const ref = elementRef(entry.ref)
        if (typeof entry.value !== 'string')
          throw new Error(`the value for ${ref} must be a string`)
        return { ref, value: entry.value }
      })
      if (fields.length === 0) throw new Error('fields must list at least one { ref, value }')
      return act(
        view,
        fields.map((field) => field.ref),
        async (page) => {
          for (const field of fields) await page.locator(`aria-ref=${field.ref}`).fill(field.value)
        },
      )
    }
    case 'press_key': {
      const key = stringArg(args, 'key')
      const page = await activePage(view)
      return text(
        await catchingFileDialog(page, 'the ref of what opened it', async () => {
          await page.keyboard.press(key)
          return freshSnapshot(view, page)
        }),
      )
    }
    case 'go_back': {
      const page = await activePage(view)
      await page.goBack({ waitUntil: 'domcontentloaded' })
      return text(await freshSnapshot(view, page))
    }
    case 'tabs':
      return tabs(view, args, config)
    case 'take_screenshot': {
      const page = await activePage(view)
      if (isBlank(page)) return text(NO_PAGE_HINT)
      const png =
        args.ref !== undefined
          ? await page
              .locator(`aria-ref=${elementRef(args.ref)}`)
              .screenshot({ type: 'png', scale: 'css', timeout: 5_000 })
          : await page.screenshot({
              type: 'png',
              fullPage: args.full_page === true,
              scale: 'css',
            })
      if (png.length > MAX_SCREENSHOT_BYTES) {
        throw new Error(
          `The screenshot is ${(png.length / 1024 / 1024).toFixed(1)} MB, over the 4 MB limit; take one of the visible area (without full_page).`,
        )
      }
      return [
        { type: 'text', text: `Screenshot of ${clip(page.url())}` },
        { type: 'image', data: png.toString('base64'), mimeType: 'image/png' },
      ]
    }
    case 'console':
      return text(view.state.console.join('\n') || 'no console messages')
    case 'network': {
      const filter = typeof args.filter === 'string' ? args.filter.toLowerCase() : ''
      const rows = view.state.network.filter(
        (r) => !filter || r.url.toLowerCase().includes(filter) || r.method.toLowerCase() === filter,
      )
      return text(
        rows
          .map(
            (r) =>
              `${r.method} ${r.failure ? `failed: ${r.failure}` : (r.status ?? '...')} ${r.url}`,
          )
          .join('\n') || `No requests recorded${filter ? ' that match' : ''}.`,
      )
    }
    default:
      throw new Error(`unknown browser action: ${action}`)
  }
}

/** The lane's tabs only: another lane's are neither listed, selected nor closed. */
async function tabs(
  view: View,
  args: Record<string, unknown>,
  config: BrowserConfig,
): Promise<ToolResultPart[]> {
  const op = stringArg(args, 'op')
  const { session, state } = view
  const pages = lanePages(session, view.lane)
  if (op === 'list') {
    const lines = pages
      .map((page) => {
        const id = tabId(session, page)
        return `${id === state.activeTab ? '*' : ' '} ${id}  ${clip(page.url())}`
      })
      .join('\n')
    return text(lines || 'No tabs are open.')
  }
  if (op === 'new') {
    if (pages.length >= MAX_TABS) {
      throw new Error(`${MAX_TABS} tabs are already open; close one first`)
    }
    const url = typeof args.url === 'string' && args.url ? args.url : undefined
    if (url) await checkUrl(url, config)
    const page = await openTab(session, view.lane)
    state.activeTab = tabId(session, page)
    if (!url) return text(`Opened ${state.activeTab} (about:blank).`)
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    return text(await freshSnapshot(view, page))
  }
  const id = stringArg(args, 'tabId')
  const page = pages.find((p) => tabId(session, p) === id)
  if (op === 'select') {
    if (!page) throw new Error(`No open tab "${id}"; browser_tabs {"op":"list"} lists them.`)
    // Bring the tab to the front so the browser keeps rendering it.
    await page.bringToFront()
    state.activeTab = id
    return text(isBlank(page) ? `Selected ${id} (about:blank).` : await freshSnapshot(view, page))
  }
  if (op === 'close') {
    if (!page) return text(`Tab "${id}" is not open.`)
    await page.close()
    return text(`Closed ${id}.`)
  }
  throw new Error(`unknown tabs op "${op}" (expected list, new, select or close)`)
}
