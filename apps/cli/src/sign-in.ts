// Opening the web UI signed in: the CLI holds the home's token, asks the daemon for a one-time
// sign-in link and opens that, so nobody pastes a token into the browser.
//
// The link signs in whoever opens it first, and every user of the computer can read the command
// line of every process. So the link is never the argument of a command:
// - on a Mac, `osascript` is told on its standard input to open it;
// - elsewhere a browser is started with its address as an argument, so it is given the address
//   of a hand-off (hand-off.ts), which answers once with the link, and only a connection of
//   this user's.

import { spawn } from 'node:child_process'
import type { Socket } from 'node:net'
import type { SignInLinkResponse } from '@bazilion/api-types'
import { readAuthFile } from './auth-file.ts'
import { handOff } from './hand-off.ts'
import { resolveCliPaths } from './paths.ts'

/** What a browser is to open. */
export interface SignIn {
  /** The web UI's address, with a one-time sign-in link's path when the daemon gave one. */
  url: string
  /** Until when the link signs in; absent when `url` is the plain address. */
  expiresAt?: number
}

/**
 * The web UI's address with a one-time sign-in link for this home, or the plain address when
 * the daemon gives none (an older daemon already running, or a home without its auth.json).
 */
export async function signIn(webUrl: string, daemonUrl: string): Promise<SignIn> {
  try {
    const { token } = readAuthFile(resolveCliPaths().authFile)
    const response = await fetch(`${daemonUrl}/api/auth/sign-in-link`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    })
    if (!response.ok) return { url: webUrl }
    const { path, expiresAt } = (await response.json()) as SignInLinkResponse
    return path.startsWith('/') ? { url: `${webUrl}${path}`, expiresAt } : { url: webUrl }
  } catch {
    return { url: webUrl }
  }
}

function appleScriptString(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** Run `command`, with `input` on its standard input when given; rejects when it cannot start. */
function start(
  command: string,
  args: string[],
  input?: string,
): Promise<{ exited: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore'],
    })
    const exited = new Promise<number>((done) => child.once('exit', (code) => done(code ?? 1)))
    child.once('error', (error) => reject(new Error(`${command}: ${error.message}`)))
    child.once('spawn', () => {
      if (input !== undefined) child.stdin?.end(input)
      child.unref()
      resolve({ exited })
    })
  })
}

export interface OpenOptions {
  /** The caller goes on running: it does not wait for the browser, and is not kept running for it. */
  background?: boolean
  platform?: NodeJS.Platform
  /** The commands that open an address, for a test to name its own. */
  osascript?: string
  opener?: string
  ownerOf?: (socket: Socket) => number | undefined
}

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost'])

/**
 * Open the web UI in the owner's browser. Says how it went: `opened`, or `unclaimed` when the
 * browser never asked for the sign-in link (it has expired by then). Throws when no browser
 * could be started.
 */
export async function openBrowser(
  target: SignIn,
  options: OpenOptions = {},
): Promise<'opened' | 'unclaimed'> {
  const platform = options.platform ?? process.platform
  if (platform === 'darwin') {
    const script = `open location ${appleScriptString(target.url)}\n`
    const { exited } = await start(options.osascript ?? '/usr/bin/osascript', [], script)
    if ((await exited) !== 0) throw new Error('osascript could not open the browser')
    return 'opened'
  }
  const opener = options.opener ?? (process.env.BROWSER || 'xdg-open')
  // The plain address has nothing to keep from anyone. A web UI at another address than this
  // computer's own is opened as it is: the hand-off has to be at the web UI's host for the
  // browser to keep the session it is given there, and it knows whose a connection is only when
  // it comes from this computer.
  if (target.expiresAt === undefined || !LOOPBACK.has(new URL(target.url).hostname)) {
    await start(opener, [target.url])
    return 'opened'
  }
  const serving = await handOff(target.url, target.expiresAt, options)
  let started: { exited: Promise<number> }
  try {
    started = await start(opener, [serving.address])
  } catch (error) {
    serving.close()
    throw error
  }
  // An opener that fails has started no browser: nobody will ask.
  void started.exited.then((code) => code !== 0 && serving.close())
  if (options.background) return 'opened'
  return (await serving.ended) === 'given' ? 'opened' : 'unclaimed'
}
