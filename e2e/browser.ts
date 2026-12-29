// A signed-in browser page on an instance, in the operator's installed Chrome (or Chromium), and
// everything that went wrong on it: uncaught page errors, console errors (React's hydration
// warnings among them) and failed requests.

import { type Browser, type BrowserContext, chromium, type Page } from 'playwright'
import { findBrowserExecutable } from '../apps/daemon/src/lib/browser/executable.ts'
import { GATEWAY_HOST } from './gateway.ts'
import type { Instance } from './instance.ts'

/** The shortcut hints read "Ctrl K" in the pictures, whatever computer takes them. */
const LINUX_CHROME =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

export interface SessionOptions {
  width?: number
  height?: number
  dark?: boolean
  scale?: number
  locale?: string
  timezoneId?: string
  /** Cookies to set before signing in, such as which Teams the list shows unfolded. */
  cookies?: { name: string; value: string }[]
  /** A touch screen and no pointer, as a phone has: the page sizes what is pressed for a finger. */
  touch?: boolean
  /**
   * The address to open instead of the instance's own on this computer: the one a gateway serves
   * (gateway.ts), as another device would. Its certificate is taken as it is.
   */
  at?: string
}

export interface Session {
  context: BrowserContext
  page: Page
  /** What went wrong so far; tests expect it empty. */
  problems: string[]
  /** Go to a path of the web UI and wait for it to settle. */
  go(path: string, settleMs?: number): Promise<void>
  close(): Promise<void>
}

/**
 * Close the browser, giving up after a while: headless Chrome on macOS sometimes never answers,
 * and a test run must not wait on it (nor leave its servers running behind it).
 */
export async function closeBrowser(browser: Browser | undefined): Promise<void> {
  if (!browser) return
  await Promise.race([
    browser.close().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 10_000)),
  ])
}

export async function launchBrowser(): Promise<Browser> {
  return chromium.launch({
    executablePath: process.env.BAZILION_E2E_BROWSER ?? findBrowserExecutable().path,
    // The name of the stand-in gateway is this computer (gateway.ts).
    args: [`--host-resolver-rules=MAP ${GATEWAY_HOST} 127.0.0.1`],
  })
}

export async function signIn(
  browser: Browser,
  instance: Instance,
  options: SessionOptions = {},
): Promise<Session> {
  const context = await browser.newContext({
    viewport: { width: options.width ?? 1440, height: options.height ?? 900 },
    deviceScaleFactor: options.scale ?? 1,
    colorScheme: options.dark ? 'dark' : 'light',
    userAgent: LINUX_CHROME,
    ...(options.touch ? { hasTouch: true, isMobile: true } : {}),
    ...(options.locale ? { locale: options.locale } : {}),
    ...(options.timezoneId ? { timezoneId: options.timezoneId } : {}),
    ...(options.at ? { ignoreHTTPSErrors: true } : {}),
  })
  const web = options.at ?? instance.web
  if (options.cookies?.length) {
    await context.addCookies(
      options.cookies.map((cookie) => ({ ...cookie, domain: '127.0.0.1', path: '/' })),
    )
  }
  const page = await context.newPage()
  const problems: string[] = []
  // While `go` leaves a page, what it was still fetching is cut, and the page may say so.
  let leaving = false
  page.on('pageerror', (error) => problems.push(`page error: ${String(error).slice(0, 400)}`))
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    if (leaving && message.text().startsWith('TypeError: Failed to fetch')) return
    problems.push(`console: ${message.text().slice(0, 400)}`)
  })
  page.on('response', (response) => {
    if (response.status() >= 400)
      problems.push(
        `HTTP ${response.status()} ${response.request().method()} ${response.url().replace(web, '')}`,
      )
  })
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText ?? ''
    // A navigation cancels what the page was still loading, the live stream included.
    if (!failure.includes('ERR_ABORTED'))
      problems.push(`failed: ${request.url().replace(web, '')} ${failure}`)
  })
  await page.goto(`${web}/login`)
  await page.fill('#token', instance.token)
  await Promise.all([
    page.waitForURL((url) => !url.pathname.startsWith('/login')),
    page.click('button[type=submit]'),
  ])
  await page.waitForLoadState('load')
  return {
    context,
    page,
    problems,
    async go(path, settleMs = 800) {
      await page.mouse.move(2, 2)
      // The live stream stays open, so the network never goes idle: wait for the page instead.
      leaving = true
      try {
        await page.goto(`${web}${path}`, { waitUntil: 'load' })
      } finally {
        leaving = false
      }
      await page.waitForTimeout(settleMs)
    },
    close: () => context.close(),
  }
}
