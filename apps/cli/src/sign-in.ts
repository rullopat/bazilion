// Opening the web UI signed in: the CLI holds the home's token, asks the daemon for a one-time
// sign-in link and opens that, so nobody pastes a token into the browser.
//
// The link signs in whoever opens it first, and every user of the computer can read the command
// line of every process. So the link is not the argument of a command:
// - on a Mac, `osascript` is told on its standard input to open it;
// - on Linux a browser is started with its address as an argument, so it is given the address
//   of a hand-off (hand-off.ts), which answers once with the link, and only a connection the
//   kernel says is this user's.
// On Windows (in beta) the link is the argument of Windows' own opener: there another user reads
// a process's command line only as an administrator. Nothing then says how opening it went.
//
// The hand-off also tells whether a browser was opened at all: the command that opens one may be
// the browser itself, which runs on, so its end cannot be waited for, but a browser that asks
// has opened. The plain address, where the daemon gave no link, goes that way too on Linux, and
// a browser has as long to ask for it as it has for a link.

import { spawn } from 'node:child_process'
import { SIGN_IN_LINK_MS, type SignInLinkResponse } from '@bazilion/api-types'
import { windowsOpener } from '../../daemon/src/lib/windows-opener.ts'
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
      windowsHide: true,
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
   * How it went in the end: `opened` once the browser has asked for the address (on a Mac, once
   * the system has taken it), or `unopened`: nobody asked while the link worked (for the plain
   * address, for as long as a link works), the system could not open it, or the wait was ended
   * (`signal`). Never rejects. Unless `background`, the process lives until then.
   */
  ended: Promise<'opened' | 'unopened'>
  /**
   * What can be said sooner, for a caller that goes on with other work: `unopened` once the
   * command that opens the browser has failed, `opened` once it has ended well or the browser
   * has asked.
   */
  started: Promise<'opened' | 'unopened'>
}

function known(how: 'opened' | 'unopened'): Opening {
  return { ended: Promise.resolve(how), started: Promise.resolve(how) }
}

/** Open the web UI in the owner's browser. Throws when no command that opens one could be started. */
export async function openBrowser(target: SignIn, options: OpenOptions = {}): Promise<Opening> {
  const platform = options.platform ?? process.platform
  const { signal } = options
  // Stopped already: nothing is started, and the link is told to nobody.
  if (signal?.aborted) return known('unopened')
  if (platform === 'darwin') {
    // osascript ends once the system has taken the address, or could not.
    const script = `open location ${appleScriptString(target.url)}\n`
    const telling = await start(options.osascript ?? '/usr/bin/osascript', [], {
      input: script,
      held: !options.background,
    })
    if (signal?.aborted) telling.stop()
    else signal?.addEventListener('abort', telling.stop, { once: true })
    const ended = telling.exited.then((code) => {
      signal?.removeEventListener('abort', telling.stop)
      return code === 0 ? 'opened' : 'unopened'
    })
    return { ended, started: ended }
  }
  if (platform === 'win32' && !options.opener) {
    const { command, args } = windowsOpener(target.url)
    await start(command, args)
    return known('opened')
  }
  const opener = options.opener ?? (process.env.BROWSER || 'xdg-open')
  // Where nothing says whose a connection is, the address is the argument, and nothing says how
  // opening it went.
  if (platform !== 'linux') {
    await start(opener, [target.url])
    return known('opened')
  }
  // The plain address has nothing to keep from anyone, and still goes by the hand-off: a command
  // that could open no browser (`xdg-open` where there is none) is then known to have failed.
  // It is waited for as long as a link would be: no browser that came by then is coming.
  const until = target.expiresAt ?? Date.now() + SIGN_IN_LINK_MS
  const serving = await handOff(target.url, until, options)
  // Stopped meanwhile: no browser is started for an address that answers nobody.
  if (signal?.aborted) return known('unopened')
  const { exited } = await start(opener, [serving.address]).catch((error) => {
    serving.close()
    throw error
  })
  // An opener that fails has started no browser: nobody will ask.
  void exited.then((code) => code !== 0 && serving.close())
  const ended = serving.ended.then((how) => (how === 'given' ? 'opened' : 'unopened'))
  return {
    ended,
    started: Promise.race([ended, exited.then((code) => (code === 0 ? 'opened' : ended))]),
  }
}
