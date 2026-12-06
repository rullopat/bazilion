// Opening the web UI signed in: the CLI holds the home's token, asks the daemon for a one-time
// sign-in link and opens that, so nobody pastes a token into the browser.
//
// The link signs in whoever opens it first, and every user of the computer can read the command
// line of every process. So the link of a web UI on this computer is not the argument of a
// command:
// - on a Mac, `osascript` is told on its standard input to open it;
// - elsewhere a browser is started with its address as an argument, so it is given the address
//   of a hand-off (hand-off.ts), which answers once with the link, and only a connection of
//   this user's.
// A web UI told to listen at another address than this computer's own is opened as before, with
// its link as the argument (see `openBrowser`).

import { spawn } from 'node:child_process'
import type { Socket } from 'node:net'
import type { SignInLinkResponse } from '@bazilion/api-types'
import { readAuthFile } from './auth-file.ts'
import { type ConnectionOwner, handOff } from './hand-off.ts'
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
      if (!held) child.unref()
      resolve({ exited })
    })
  })
}

export interface OpenOptions {
  /**
   * The caller goes on running whatever comes of this: nothing started here keeps its process
   * running, and it does not wait for `ended`.
   */
  background?: boolean
  platform?: NodeJS.Platform
  /** The commands that open an address, for a test to name its own. */
  osascript?: string
  opener?: string
  ownerOf?: (socket: Socket) => ConnectionOwner
}

/** A browser being opened. */
export interface Opening {
  /**
   * How it went, once that is known: `opened`, or `unopened` when the system could not open
   * the address, or no browser asked for the sign-in link while it worked. Never rejects.
   * Unless `background`, the process lives until then.
   */
  ended: Promise<'opened' | 'unopened'>
  /** Stop waiting for a browser: `ended` then says `unopened`. */
  close: () => void
}

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost'])

/** Open the web UI in the owner's browser. Throws when no command that opens one could be started. */
export async function openBrowser(target: SignIn, options: OpenOptions = {}): Promise<Opening> {
  const platform = options.platform ?? process.platform
  if (platform === 'darwin') {
    const script = `open location ${appleScriptString(target.url)}\n`
    const { exited } = await start(options.osascript ?? '/usr/bin/osascript', [], {
      input: script,
      held: !options.background,
    })
    return {
      ended: exited.then((code) => (code === 0 ? 'opened' : 'unopened')),
      close: () => {},
    }
  }
  const opener = options.opener ?? (process.env.BROWSER || 'xdg-open')
  // The plain address has nothing to keep from anyone. A web UI at another address than this
  // computer's own is opened as it is, with its link as the argument: sent there by a hand-off
  // at this computer's address, the browser would arrive from another site than the web UI's,
  // and may then hold the session's cookie back from the page that follows. Bazilion warns
  // against listening there in the first place.
  if (target.expiresAt === undefined || !LOOPBACK.has(new URL(target.url).hostname)) {
    await start(opener, [target.url])
    return { ended: Promise.resolve('opened'), close: () => {} }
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
  return {
    ended: serving.ended.then((how) => (how === 'given' ? 'opened' : 'unopened')),
    close: serving.close,
  }
}
