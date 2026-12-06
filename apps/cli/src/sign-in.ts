// Opening the web UI signed in: the CLI holds the home's token, asks the daemon for a one-time
// sign-in link and opens that, so nobody pastes a token into the browser.
//
// The link signs in whoever opens it first, and every user of the computer can read the command
// line of every process. So the link is not the argument of a command:
// - on a Mac, `osascript` is told on its standard input to open it;
// - on Linux a browser is started with its address as an argument, so it is given the address
//   of a hand-off (hand-off.ts), which answers once with the link, and only a connection the
//   kernel says is this user's.
// On any other system, none of which Bazilion supports, the link is the argument.

import { spawn } from 'node:child_process'
import type { SignInLinkResponse } from '@bazilion/api-types'
import { readAuthFile } from './auth-file.ts'
import { type HandOffOptions, handOff } from './hand-off.ts'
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

/**
 * Run `command`; rejects when it cannot start. `input` is written to its standard input. Unless
 * `held`, this process may end before it does: a command that opens a browser may be the
 * browser itself, which runs for as long as its windows are open.
 */
function start(
  command: string,
  args: string[],
  { input, held = false }: { input?: string; held?: boolean } = {},
): Promise<{ exited: Promise<number>; stop: () => void }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore'],
    })
    const exited = new Promise<number>((done) => child.once('exit', (code) => done(code ?? 1)))
    child.once('error', (error) => reject(new Error(`${command}: ${error.message}`)))
    child.once('spawn', () => {
      if (input !== undefined) child.stdin?.end(input)
      if (!held) child.unref()
      resolve({ exited, stop: () => void child.kill() })
    })
  })
}

export interface OpenOptions extends HandOffOptions {
  platform?: NodeJS.Platform
  /** The commands that open an address, for a test to name its own. */
  osascript?: string
  opener?: string
}

/** A browser being opened. */
export interface Opening {
  /**
   * How it went, once that is known: `opened`, or `unopened` when no browser asked for the
   * sign-in link while it worked, or the wait was ended (`signal`). Never rejects. Unless
   * `background`, the process lives until then.
   */
  ended: Promise<'opened' | 'unopened'>
}

const OPENED: Opening = { ended: Promise.resolve('opened') }

/**
 * Open the web UI in the owner's browser. Throws when no command that opens one could be
 * started, or when the system says it could not open it.
 */
export async function openBrowser(target: SignIn, options: OpenOptions = {}): Promise<Opening> {
  const platform = options.platform ?? process.platform
  if (platform === 'darwin') {
    // It ends once the system has taken the address, or says why it did not: that is waited
    // for, whoever asks.
    const script = `open location ${appleScriptString(target.url)}\n`
    const telling = await start(options.osascript ?? '/usr/bin/osascript', [], {
      input: script,
      held: true,
    })
    options.signal?.addEventListener('abort', telling.stop, { once: true })
    if (options.signal?.aborted) telling.stop()
    const code = await telling.exited
    options.signal?.removeEventListener('abort', telling.stop)
    if (code !== 0) throw new Error('osascript could not open the browser')
    return OPENED
  }
  const opener = options.opener ?? (process.env.BROWSER || 'xdg-open')
  // The plain address has nothing to keep from anyone.
  if (platform !== 'linux' || target.expiresAt === undefined) {
    await start(opener, [target.url])
    return OPENED
  }
  const serving = await handOff(target.url, target.expiresAt, options)
  try {
    const { exited } = await start(opener, [serving.address])
    // An opener that fails has started no browser: nobody will ask.
    void exited.then((code) => code !== 0 && serving.close())
  } catch (error) {
    serving.close()
    throw error
  }
  return { ended: serving.ended.then((how) => (how === 'given' ? 'opened' : 'unopened')) }
}
