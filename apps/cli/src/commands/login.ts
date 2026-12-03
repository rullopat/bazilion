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
import { askSecret } from '../command-helpers.ts'
import { UsageError } from '../errors.ts'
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

function requireAuthFile(): string {
  const paths = resolveCliPaths()
  if (!existsSync(paths.authFile)) {
    throw new Error(
      `${paths.authFile} not found. Start Bazilion once first (\`bazilion dashboard\`): login stores the remote there.`,
    )
  }
  return paths.authFile
}

export const loginCommand = defineCommand({
  meta: {
    name: 'login',
    description: 'Point this CLI at another Bazilion: save its address and a token of it',
  },
  args: {
    server: {
      type: 'string',
      required: true,
      description: 'Its address (http[s]://...), as its private gateway serves it',
    },
    token: {
      type: 'string',
      description:
        'A token of it (`bazilion token create` there); asked for, without echo, when left out',
    },
    'skip-verify': {
      type: 'boolean',
      description: 'Save without asking it whether the token works',
    },
  },
  async run({ args }) {
    const authFile = requireAuthFile()
    const server = normalizeServer(args.server)
    // Left out, the token is asked for without echo: on the command line it would be in the
    // shell's history and in the list of processes.
    const token = args.token || (await askSecret('Token (not shown): '))
    if (!token) throw new UsageError('no token given; nothing was saved')
    if (!args['skip-verify']) await verifyToken(server, token)
    changeAuthFile(authFile, (auth) => {
      auth.remote = { server, token }
      return true
    })
    console.log(`saved remote: ${server}`)
    console.log(
      'This CLI now talks to it, unless BAZILION_SERVER says otherwise; `bazilion logout` goes back.',
    )
  },
})

export const logoutCommand = defineCommand({
  meta: {
    name: 'logout',
    description: 'Forget the Bazilion `bazilion login` saved: this CLI talks to its own again',
  },
  run() {
    const cleared = changeAuthFile(requireAuthFile(), (auth) => {
      if (!auth.remote) return false
      delete auth.remote
      return true
    })
    console.log(
      cleared
        ? 'forgot the remote; this CLI talks to the Bazilion of its home again'
        : 'no remote saved: nothing to forget',
    )
  },
})
