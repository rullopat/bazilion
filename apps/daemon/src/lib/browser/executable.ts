// Which browser binary to launch: BAZILION_BROWSER_EXECUTABLE_PATH when set, otherwise
// the first installed Chrome, Brave, Edge or Chromium, otherwise a full
// Chromium in Playwright's browser cache, which `install.ts` fills when
// nothing else is found.

import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, posix, win32 } from 'node:path'

export interface BrowserExecutable {
  path: string
  name: string
}

export const NO_BROWSER_FOUND =
  'No browser found: install Chrome, Brave, Edge or Chromium, or set BAZILION_BROWSER_EXECUTABLE_PATH.'

const LINUX_INSTALLED: BrowserExecutable[] = [
  { path: '/usr/bin/google-chrome', name: 'Google Chrome' },
  { path: '/usr/bin/google-chrome-stable', name: 'Google Chrome' },
  { path: '/opt/google/chrome/chrome', name: 'Google Chrome' },
  { path: '/usr/bin/brave-browser', name: 'Brave' },
  { path: '/usr/bin/brave', name: 'Brave' },
  { path: '/opt/brave.com/brave/brave-browser', name: 'Brave' },
  { path: '/snap/bin/brave', name: 'Brave' },
  { path: '/usr/bin/microsoft-edge', name: 'Microsoft Edge' },
  { path: '/usr/bin/microsoft-edge-stable', name: 'Microsoft Edge' },
  { path: '/opt/microsoft/msedge/microsoft-edge', name: 'Microsoft Edge' },
  { path: '/usr/bin/chromium', name: 'Chromium' },
  { path: '/usr/bin/chromium-browser', name: 'Chromium' },
  { path: '/snap/bin/chromium', name: 'Chromium' },
]

// A macOS app bundle and the binary inside it share a name.
const MAC_APPS: Array<{ app: string; name: string }> = [
  { app: 'Google Chrome', name: 'Google Chrome' },
  { app: 'Brave Browser', name: 'Brave' },
  { app: 'Microsoft Edge', name: 'Microsoft Edge' },
  { app: 'Chromium', name: 'Chromium' },
]

// On Windows, under each of the folders a browser installs into (for every user, or for one).
const WINDOWS_APPS: Array<{ path: string[]; name: string }> = [
  { path: ['Google', 'Chrome', 'Application', 'chrome.exe'], name: 'Google Chrome' },
  { path: ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'], name: 'Brave' },
  { path: ['Microsoft', 'Edge', 'Application', 'msedge.exe'], name: 'Microsoft Edge' },
  { path: ['Chromium', 'Application', 'chrome.exe'], name: 'Chromium' },
]

/**
 * The usual install paths on `platform`; on macOS, in /Applications then ~/Applications; on
 * Windows, in Program Files, Program Files (x86), then the user's own programs.
 */
export function installedBrowserPaths(
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): BrowserExecutable[] {
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]
    return WINDOWS_APPS.flatMap(({ path, name }) =>
      roots.flatMap((root) => (root ? [{ path: win32.join(root, ...path), name }] : [])),
    )
  }
  if (platform !== 'darwin') return LINUX_INSTALLED
  return ['/Applications', posix.join(home, 'Applications')].flatMap((root) =>
    MAC_APPS.map(({ app, name }) => ({
      path: posix.join(root, `${app}.app`, 'Contents', 'MacOS', app),
      name,
    })),
  )
}

// Where Playwright has put the binary inside a `chromium-<revision>` directory.
const BUNDLED_LAYOUTS = [
  ['chrome-linux64', 'chrome'],
  ['chrome-linux', 'chrome'],
  ['chrome-win64', 'chrome.exe'],
  ['chrome-win', 'chrome.exe'],
  ...['chrome-mac-arm64', 'chrome-mac-x64', 'chrome-mac'].flatMap((dir) =>
    ['Google Chrome for Testing', 'Chromium'].map((app) => [
      dir,
      `${app}.app`,
      'Contents',
      'MacOS',
      app,
    ]),
  ),
]

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Playwright's browser cache: PLAYWRIGHT_BROWSERS_PATH, else its default for the platform. */
export function playwrightCacheDir(
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
): string {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH
  // Each platform's own separators, whichever this one is.
  if (platform === 'darwin') return posix.join(home, 'Library', 'Caches', 'ms-playwright')
  if (platform === 'win32') {
    return win32.join(
      process.env.LOCALAPPDATA ?? win32.join(home, 'AppData', 'Local'),
      'ms-playwright',
    )
  }
  return posix.join(home, '.cache', 'ms-playwright')
}

/** The newest full Chromium in Playwright's browser cache (never the headless shell). */
export function bundledChromium(root = playwrightCacheDir()): BrowserExecutable | null {
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return null
  }
  const revisions = entries
    .filter((entry) => /^chromium-\d+$/.test(entry))
    .sort((a, b) => Number(b.slice('chromium-'.length)) - Number(a.slice('chromium-'.length)))
  for (const revision of revisions) {
    for (const layout of BUNDLED_LAYOUTS) {
      const path = join(root, revision, ...layout)
      if (isExecutableFile(path)) return { path, name: 'Chromium (Playwright)' }
    }
  }
  return null
}

/** The browser to launch, or an error that says how to get one. */
export function findBrowserExecutable(configuredPath?: string): BrowserExecutable {
  if (configuredPath) {
    if (!isAbsolute(configuredPath) || !isExecutableFile(configuredPath)) {
      throw new Error(
        `BAZILION_BROWSER_EXECUTABLE_PATH is not an executable file: ${configuredPath}`,
      )
    }
    return { path: configuredPath, name: basename(configuredPath) }
  }
  const found =
    installedBrowserPaths().find((candidate) => isExecutableFile(candidate.path)) ??
    bundledChromium()
  if (!found) throw new Error(NO_BROWSER_FOUND)
  return found
}
