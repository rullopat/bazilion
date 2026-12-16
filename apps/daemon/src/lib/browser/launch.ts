// Start an agent's browser the OpenClaw way: spawn the installed binary on the
// agent's persistent profile and attach Playwright over CDP, so the browser runs
// without Playwright's automation launch flags. The browser is driven over a pipe
// and listens on no port; Playwright reaches the pipe through a bridge that only
// this process can use (cdp-bridge.ts).

import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { Browser, BrowserContext, CDPSession, Page } from 'playwright'
import { OWN_TREE, signalTree, WINDOWS } from '../process-tree.ts'
import { type CdpBridge, startCdpBridge } from './cdp-bridge.ts'
import { trackOpeners } from './openers.ts'

// A first start reads a few hundred megabytes of browser files. From a cold disk that takes a
// few seconds on most machines and has taken over 15 s on a small, busy one, where a second
// start then needs a quarter of a second. A start that works returns as soon as the browser
// answers over its pipe, so a generous limit only delays the report of one that hangs.
const STARTUP_MS = 60_000
/** Attaching to a browser that has answered. */
const CONNECT_MS = 15_000
/** How long an action on a page may take before it is given up, in every browser an Agent works in. */
export const ACTION_MS = 10_000
/** A browser that exits closes its pipe first: how long its exit may take to be reported. */
const EXIT_AFTER_PIPE_MS = 1_000

export interface LaunchOptions {
  executablePath: string
  /** The agent's browser directory: `user-data/` is the profile, `home/` its HOME. */
  dir: string
  headless: boolean
  /** The SSRF proxy; omitted only when private-network access is allowed. */
  proxyUrl?: string
}

/** An agent's browser as the pool uses it: started here, or attached to (`attach.ts`). */
export interface AgentBrowser {
  context: BrowserContext
  /** False once the browser is gone (a crash, a closed window, a lost connection). */
  readonly running: boolean
  /** The agent's tabs: every tab of its own browser, or its own tabs in an attached one. */
  pages(): Page[]
  newPage(): Promise<Page>
  /** Whether a console message or request from `page` (null: no page) belongs to the agent. */
  owns(page: Page | null): boolean
  /**
   * How a page is given a file (`browser_upload`, `giveFiles` in pool.ts). `paths`: the browser
   * reads the file by its path when the page sends it, so the file is kept while the page is
   * open (the Agent's own browser, which ends with the daemon). `whole`: the page is sent the
   * file itself when it is given, up to Playwright's limit for that (a browser at a debugging
   * address, which may be anywhere). `whole-or-paths`: the browser can read a path (it is on
   * this computer, connected as `isLocal`), but its tabs can outlive Bazilion's hold on them,
   * so a page is sent the file whole where that can be, and the path for the rest (the
   * owner's Chrome through the extension).
   */
  readonly takesFiles: 'paths' | 'whole' | 'whole-or-paths'
  /**
   * The tab that opened `page`, also one that has closed since; null when none of the browser's
   * tabs did. Absent where the browser cannot say (an attached one).
   */
  openerOf?(page: Page): Promise<Page | null>
  /**
   * Quit a browser started here and kill its process group if anything lingers; in an attached
   * browser, close the agent's tabs and leave the browser running. Never throws.
   */
  close(): Promise<void>
}

/** Removes WebRTC from every page: its UDP traffic could not go through the proxy. */
const NO_WEBRTC_SCRIPT = `for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection']) {
  Object.defineProperty(window, name, { configurable: false, get() { return undefined } })
}`

function launchArgs(opts: LaunchOptions): string[] {
  const wayland = !opts.headless && !process.env.DISPLAY && !!process.env.WAYLAND_DISPLAY
  return [
    // The DevTools protocol on file descriptors 3 and 4, and on no port: a port would answer
    // every user of this computer.
    '--remote-debugging-pipe',
    `--user-data-dir=${join(opts.dir, 'user-data')}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-updater-scheduler',
    '--disable-features=Translate,MediaRouter',
    '--disable-session-crashed-bubble',
    '--hide-crash-restore-bubble',
    // Saved passwords stay in the profile, out of the desktop keyring.
    '--password-store=basic',
    '--use-mock-keychain',
    '--disable-dev-shm-usage',
    // An Agent's turns and its helpers each work in tabs of their own, and one tab at most is in
    // front: Chrome would slow the timers of the others and give their pages what is left of the
    // processor.
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    // The proxy carries TCP only: keep QUIC and WebRTC UDP from going around it.
    '--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ...(opts.headless ? ['--headless=new', '--disable-gpu'] : []),
    ...(wayland ? ['--ozone-platform=wayland'] : []),
    ...(opts.proxyUrl
      ? [`--proxy-server=${opts.proxyUrl}`, '--proxy-bypass-list=<-loopback>']
      : ['--no-proxy-server']),
    'about:blank',
  ]
}

/**
 * What Windows itself needs in a process's environment: where it is installed, the temporary
 * folder, the user's folders. Chrome does not start without them.
 */
const WINDOWS_ENV = [
  'SystemRoot',
  'SystemDrive',
  'windir',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'LOCALAPPDATA',
  'APPDATA',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'CommonProgramFiles',
  'PATHEXT',
  'ComSpec',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
]

/**
 * PATH, locale, the profile's own HOME and, for a visible window, display access; on Windows,
 * what Windows needs.
 */
function browserEnv(opts: LaunchOptions): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: join(opts.dir, 'home'),
    LANG: 'C.UTF-8',
  }
  if (WINDOWS) {
    for (const key of WINDOWS_ENV) {
      const value = process.env[key]
      if (value) env[key] = value
    }
  }
  if (!opts.headless) {
    for (const key of ['DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR']) {
      const value = process.env[key]
      if (value) env[key] = value
    }
  }
  return env
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  signalTree(pid, signal)
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Whether `pid` is a browser on this profile, not an unrelated process that got the pid. */
function runsOnProfile(pid: number, userDataDir: string): boolean {
  const flag = `--user-data-dir=${userDataDir}`
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').includes(flag)
  } catch {
    // No /proc (macOS): ps prints the arguments joined by spaces.
    const command = execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], {
      encoding: 'utf8',
    }).trim()
    return command.includes(`${flag} `) || command.endsWith(flag)
  }
}

/**
 * Kill a browser that a daemon which died (SIGKILL, OOM) left running on the
 * profile in `dir` (the agent's browser directory, as in LaunchOptions).
 */
export async function killOrphanBrowser(dir: string): Promise<void> {
  const userDataDir = join(dir, 'user-data')
  let pid: number
  try {
    // Chromium's profile lock is a symlink to "<hostname>-<pid>".
    pid = Number(/-(\d+)$/.exec(readlinkSync(join(userDataDir, 'SingletonLock')))?.[1])
    if (!runsOnProfile(pid, userDataDir)) return
  } catch {
    return
  }
  signalGroup(pid, 'SIGKILL')
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    // Already gone with its group.
  }
  for (let i = 0; i < 40 && isAlive(pid); i++) await sleep(50)
}

/** Open with a blank tab instead of restoring the previous session's pages. */
function skipSessionRestore(userDataDir: string): void {
  const dir = join(userDataDir, 'Default')
  const file = join(dir, 'Preferences')
  let prefs: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      prefs = parsed as Record<string, unknown>
    }
  } catch {
    // A new profile has no preferences yet.
  }
  prefs.session = { ...(prefs.session as object), restore_on_startup: 5 }
  prefs.profile = { ...(prefs.profile as object), exit_type: 'Normal', exited_cleanly: true }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(file, JSON.stringify(prefs), { mode: 0o600 })
}

// Browsers still running when the daemon process exits are killed by one hook.
const liveGroups = new Set<number>()
let exitHookInstalled = false

function trackGroup(pid: number): void {
  liveGroups.add(pid)
  if (exitHookInstalled) return
  exitHookInstalled = true
  process.on('exit', () => {
    for (const group of liveGroups) signalGroup(group, 'SIGKILL')
  })
}

export async function launchBrowser(opts: LaunchOptions): Promise<AgentBrowser> {
  const userDataDir = join(opts.dir, 'user-data')
  mkdirSync(userDataDir, { recursive: true, mode: 0o700 })
  mkdirSync(join(opts.dir, 'home'), { recursive: true, mode: 0o700 })
  await killOrphanBrowser(opts.dir)
  skipSessionRestore(userDataDir)

  // Its own process tree (lib/process-tree.ts), helpers included. Besides stderr it gets the
  // debugging pipe: it reads commands on descriptor 3 and answers on 4.
  const child = spawn(opts.executablePath, launchArgs(opts), {
    env: browserEnv(opts),
    ...OWN_TREE,
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
  })
  child.on('error', () => {})
  let stderr = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-2_000)
  })
  const withStderr = (message: string) =>
    new Error(stderr.trim() ? `${message}:\n${stderr.trim()}` : message)
  // Listened for from the moment the process exists, so that an exit while the bridge is being
  // set up is not missed. After a start that worked nobody waits on it any more.
  const failedToStart = new Promise<never>((_resolve, reject) => {
    child.once('error', (error) =>
      reject(withStderr(`could not run ${opts.executablePath} (${error.message})`)),
    )
    child.once('exit', (code, signal) =>
      reject(withStderr(`the browser exited during startup (${signal ?? `exit code ${code}`})`)),
    )
  })
  failedToStart.catch(() => {})
  const pid = child.pid
  if (pid) {
    trackGroup(pid)
    // Whenever the main process exits (a crash, a closed window, a quit), its
    // helpers go at once, while the group id is still theirs. The group is
    // never signalled again after this, so a reused pid is never hit.
    child.once('exit', () => {
      signalGroup(pid, 'SIGKILL')
      liveGroups.delete(pid)
    })
  }
  const exited = new Promise<boolean>((resolve) => child.once('exit', () => resolve(true)))
  const waitForExit = (ms: number) => Promise.race([exited, sleep(ms).then(() => false)])
  const running = () => child.exitCode === null && child.signalCode === null

  let bridge: CdpBridge | undefined
  let browser: Browser | undefined
  let cdp: CDPSession | undefined
  let closing: Promise<void> | undefined
  const close = (): Promise<void> =>
    (closing ??= (async () => {
      if (pid && running()) {
        // Browser.close is Chromium's own clean quit, which saves cookies;
        // disconnecting Playwright alone would leave the process running.
        cdp?.send('Browser.close').catch(() => {})
        if (!(await waitForExit(cdp ? 5_000 : 0))) {
          signalGroup(pid, 'SIGTERM')
          if (!(await waitForExit(2_000))) {
            signalGroup(pid, 'SIGKILL')
            await waitForExit(1_000)
          }
        }
      }
      if (browser) await Promise.race([browser.close().catch(() => {}), sleep(1_000)])
      // Nothing of the bridge outlives the browser: no listening socket, no pipe.
      await bridge?.close()
    })())

  try {
    // The bridge's first message is its own: a browser that answers it is up.
    const up = (async () => {
      const toBrowser = child.stdio[3] as Writable | null | undefined
      const fromBrowser = child.stdio[4] as Readable | null | undefined
      // A process that could not be run has no pipe: the error it raises says why.
      if (!toBrowser || !fromBrowser) return await failedToStart
      const started = await startCdpBridge(toBrowser, fromBrowser)
      bridge = started
      try {
        await started.ready
      } catch {
        if (await waitForExit(EXIT_AFTER_PIPE_MS)) await failedToStart
        throw withStderr('the browser closed its debugging pipe during startup')
      }
      // Without its bridge the browser cannot be driven: one that does not quit by itself when
      // its pipe ends (it hangs) is closed like any other.
      void started.closed.then(() => close())
      return started
    })()
    up.catch(() => {})
    let timer: NodeJS.Timeout | undefined
    const tooLong = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(withStderr(`the browser did not start within ${STARTUP_MS / 1000}s`)),
        STARTUP_MS,
      )
    })
    const { endpoint } = await Promise.race([up, failedToStart, tooLong]).finally(() =>
      clearTimeout(timer),
    )
    const { chromium } = await import('playwright')
    try {
      browser = await chromium.connectOverCDP(endpoint, { timeout: CONNECT_MS, isLocal: true })
    } catch (error) {
      // Playwright names the address it could not reach, and the address is the secret.
      throw new Error(
        (error instanceof Error ? error.message : String(error)).replaceAll(endpoint, 'its pipe'),
      )
    }
    cdp = await browser.newBrowserCDPSession()
    // Downloads arrive as Playwright download events, which the pool saves with the Agent's
    // uploads (pool.ts); their traffic goes through the proxy like any other.
    const context = browser.contexts()[0]
    if (!context) throw new Error('the browser has no default context')
    context.setDefaultNavigationTimeout(30_000)
    context.setDefaultTimeout(ACTION_MS)
    await context.addInitScript(NO_WEBRTC_SCRIPT)
    // The first tab opened before the init script existed: give it a fresh document.
    await (context.pages()[0] ?? (await context.newPage())).goto('about:blank')
    // Which tab opened which, for pop-ups whose opener closes first; a browser that cannot say
    // runs without it, and such a pop-up is the main lane's.
    const openerOf = await trackOpeners(cdp, context).catch(() => undefined)
    return {
      context,
      close,
      pages: () => context.pages(),
      newPage: () => context.newPage(),
      owns: () => true,
      // As `isLocal` above says, and its pages end with it.
      takesFiles: 'paths',
      ...(openerOf ? { openerOf } : {}),
      get running() {
        return running()
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}
