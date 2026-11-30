import type {
  AuthenticatedOwnerResponse,
  CreateTokenRequest,
  CreateTokenResponse,
  ListTokensResponse,
  ReplaceBootstrapTokenResponse,
  WebToken,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { readAuthFile } from '../auth-file.ts'
import { createClient, loadClientConfig } from '../client.ts'
import { apiPath, confirm, positional, printRows } from '../command-helpers.ts'
import { UsageError } from '../errors.ts'
import { resolveCliPaths } from '../paths.ts'

function tokenRow(t: WebToken): string[] {
  const last = t.lastUsedAt ? new Date(t.lastUsedAt).toISOString() : '(never)'
  const expired = t.expiresAt !== null && t.expiresAt <= Date.now()
  const state = t.revokedAt ? 'revoked' : expired ? 'expired' : 'active'
  const expires = t.expiresAt ? new Date(t.expiresAt).toISOString() : '(never)'
  return [t.id, t.kind, state, t.label, `expires: ${expires}`, `last: ${last}`]
}

const createCmd = defineCommand({
  meta: { name: 'create', description: 'Mint a new device token with full access (shown once)' },
  args: {
    label: positional('Human-readable label'),
    'expires-days': {
      type: 'string',
      description: 'Expire the token after this many days (default: never)',
    },
  },
  async run({ args }) {
    const client = createClient()
    const expiresInDays =
      args['expires-days'] === undefined ? undefined : Number(args['expires-days'])
    if (expiresInDays !== undefined && !(Number.isInteger(expiresInDays) && expiresInDays > 0)) {
      throw new Error('--expires-days must be a positive integer')
    }
    const body: CreateTokenRequest = { label: args.label, expiresInDays }
    const res = await client.post<CreateTokenResponse>('/api/tokens', body)
    console.log(`id:     ${res.meta.id}`)
    console.log(`label:  ${res.meta.label}`)
    console.log(`kind:   ${res.meta.kind}`)
    console.log(
      `expires: ${res.meta.expiresAt ? new Date(res.meta.expiresAt).toISOString() : '(never)'}`,
    )
    console.log(`token: ${res.token}`)
    console.log('')
    console.log('store the token now — it is not recoverable later.')
  },
})

const listCmd = defineCommand({
  meta: { name: 'list', description: 'List web tokens' },
  args: {
    all: { type: 'boolean', description: 'Include revoked tokens' },
  },
  async run({ args }) {
    const { tokens } = await createClient().get<ListTokensResponse>(
      `/api/tokens${args.all ? '?includeRevoked=1' : ''}`,
    )
    printRows(tokens.map(tokenRow), '(no tokens)')
  },
})

const showLocalCmd = defineCommand({
  meta: {
    name: 'show-local',
    description: 'Print the bootstrap token stored in ~/.bazilion/auth.json',
  },
  run() {
    const paths = resolveCliPaths()
    console.log(readAuthFile(paths.authFile).token)
  },
})

const revokeCmd = defineCommand({
  meta: { name: 'revoke', description: 'Revoke a web token and its browser sessions' },
  args: { id: positional('Token id') },
  async run({ args }) {
    await createClient().del(apiPath('tokens', args.id))
    console.log(`revoked token ${args.id}`)
  },
})

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The daemon this CLI talks to, and whether it is the one of this computer's own home. */
function target(): { serverUrl: string; local: boolean } {
  const { serverUrl } = loadClientConfig()
  try {
    return {
      serverUrl,
      local: ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(serverUrl).hostname),
    }
  } catch {
    return { serverUrl, local: false }
  }
}

const replaceCmd = defineCommand({
  meta: {
    name: 'replace',
    description:
      'Replace the bootstrap token in auth.json: the old one stops working at once (for one that leaked)',
  },
  args: {
    yes: { type: 'boolean', description: 'Do not ask for confirmation' },
  },
  async run({ args }) {
    const client = createClient()
    const { serverUrl, local } = target()
    // Asked first, so that a daemon that is not there says so before the question.
    const { principal } = await client.get<AuthenticatedOwnerResponse>('/api/auth/whoami')
    if (!args.yes) {
      if (!process.stdin.isTTY) {
        throw new UsageError('pass --yes to replace the bootstrap token without being asked')
      }
      console.log(
        local
          ? 'The bootstrap token in auth.json is replaced by a new one:'
          : `The bootstrap token of the Bazilion at ${serverUrl} is replaced by a new one, in auth.json on that computer:`,
      )
      console.log('  - the old one stops signing in at once, here and on every other device;')
      console.log('  - browsers signed in with it are signed out;')
      console.log('  - the saved keys and passwords are encrypted again with the new one.')
      if (!(await confirm('Replace the bootstrap token?'))) {
        console.log('not replaced')
        return
      }
    }
    const res = await client.post<ReplaceBootstrapTokenResponse>('/api/tokens/bootstrap', {})
    const where = local
      ? `${resolveCliPaths().authFile} (bazilion token show-local prints it)`
      : `auth.json on the computer of ${serverUrl} (bazilion token show-local prints it there)`
    console.log(`replaced the bootstrap token; the new one is in ${where}`)
    console.log(`encrypted ${count(res.secrets, 'saved secret', 'saved secrets')} again with it`)
    if (res.unreadable > 0) {
      console.log(
        `${count(res.unreadable, 'saved secret was', 'saved secrets were')} unreadable before, and still ${res.unreadable === 1 ? 'is' : 'are'}: set ${res.unreadable === 1 ? 'it' : 'them'} again`,
      )
    }
    if (res.sessionsEnded > 0) {
      console.log(
        `ended ${count(res.sessionsEnded, 'browser session', 'browser sessions')} opened with the old one; \`bazilion open\` signs a browser in again`,
      )
    }
    console.log(`the auth.json from before is kept at ${res.kept}`)
    console.log('  (the database copies made before now, in upgrades/, open with it)')
    if (!local && principal.kind === 'bootstrap') {
      console.log('')
      console.log('This CLI was signed in with the old token and no longer is. Sign it in again:')
      console.log('  bazilion login --server <url> --token <the new token, or a device token>')
    }
  },
})

export const tokenCommand = defineCommand({
  meta: { name: 'token', description: 'Manage web tokens for API/CLI clients' },
  subCommands: {
    create: createCmd,
    list: listCmd,
    revoke: revokeCmd,
    replace: replaceCmd,
    'show-local': showLocalCmd,
  },
})
