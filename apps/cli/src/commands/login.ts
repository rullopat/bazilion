import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { isLoopbackHost } from '@bazilion/api-types'
import { defineCommand } from 'citty'
import type { AuthFile } from '../auth-file.ts'
import { resolveCliPaths } from '../paths.ts'

function normalizeServer(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`invalid --server URL: ${raw}`)
  }
  if (!/^https?:$/.test(url.protocol)) {
    throw new Error(`--server must be http(s), got ${url.protocol}`)
  }
  // Strip trailing slash so `${serverUrl}${path}` never produces `//`.
  return `${url.origin}${url.pathname.replace(/\/$/, '')}`
}

async function verifyToken(server: string, token: string): Promise<void> {
  const res = await fetch(`${server}/api/auth/whoami`, {
    headers: { authorization: `Bearer ${token}`, origin: server },
  })
  if (res.status === 401) throw new Error('server rejected token (401)')
  if (!res.ok) throw new Error(`server returned ${res.status} from /api/auth/whoami`)
  const owner = (await res.json()) as { publicOrigin?: string | null }
  // A server on another computer is reached at its address for other devices and no other. One
  // on this computer keeps its own address beside that one.
  const url = new URL(server)
  if (owner.publicOrigin && owner.publicOrigin !== url.origin && !isLoopbackHost(url.hostname)) {
    throw new Error(
      `--server is not the address this Bazilion has for other devices (${owner.publicOrigin})`,
    )
  }
}

/**
 * Change `auth.json` in one go: read at the moment of writing, never before a wait, because the
 * daemon may replace the bootstrap token meanwhile and what was read earlier would put the old
 * one back. Written beside its place and renamed, to where a link points when the file is one.
 * `change` returns false to leave the file alone.
 */
function changeAuthFile(authFile: string, change: (auth: AuthFile) => boolean): boolean {
  const file = realpathSync(authFile)
  const auth = JSON.parse(readFileSync(file, 'utf8')) as AuthFile
  if (!change(auth)) return false
  const partial = `${file}.${process.pid}.partial`
  try {
    const fd = openSync(partial, 'w', 0o600)
    try {
      writeSync(fd, `${JSON.stringify(auth, null, 2)}\n`)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(partial, file)
  } catch (error) {
    // It holds a token, and may sit beside a link's target, where nothing else looks.
    rmSync(partial, { force: true })
    throw error
  }
  return true
}

export const loginCommand = defineCommand({
  meta: {
    name: 'login',
    description: 'Save a remote bazilion server + token pair to auth.json',
  },
  args: {
    server: { type: 'string', description: 'Remote server URL (http[s]://...)' },
    token: { type: 'string', description: 'Token issued by `bazilion token create`' },
    'skip-verify': { type: 'boolean', description: "Don't verify /api/auth/whoami before saving" },
    clear: { type: 'boolean', description: 'Remove the stored remote instead of setting one' },
  },
  async run({ args }) {
    const paths = resolveCliPaths()
    if (!existsSync(paths.authFile)) {
      throw new Error(
        `${paths.authFile} not found. Start the daemon with "bazilion serve" first — login stores the remote there.`,
      )
    }
    if (args.clear) {
      const cleared = changeAuthFile(paths.authFile, (auth) => {
        if (!auth.remote) return false
        delete auth.remote
        return true
      })
      console.log(
        cleared
          ? 'cleared stored remote; CLI will fall back to the local daemon'
          : 'no remote stored — nothing to clear',
      )
      return
    }

    if (!args.server || !args.token) {
      throw new Error(
        '--server and --token are required (or pass --clear to remove the stored remote)',
      )
    }
    const server = normalizeServer(args.server)
    if (!args['skip-verify']) {
      await verifyToken(server, args.token)
    }
    const token = args.token
    changeAuthFile(paths.authFile, (auth) => {
      auth.remote = { server, token }
      return true
    })
    console.log(`saved remote: ${server}`)
    console.log('CLI will now target this server unless BAZILION_SERVER is set in the env.')
  },
})
