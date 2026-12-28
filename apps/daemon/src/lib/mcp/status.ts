// How each connected app (MCP server) is: working, signed out or failing. A server that answers can
// still be signed out of the service behind it, and every call then fails; so an app that says how
// its sign-in is is asked, when it is used and when its page is opened, never on a timer. Signing in
// again goes through the server's own way:
//
// - `code`: it has tools `login` and `verify-login` (Microsoft 365). `login` gives a link and a code
//   and waits inside the server, so the connection stays open meanwhile.
// - `email`: it has `start_google_auth` (Google Workspace), which gives a link for an address. It has
//   no tool that says whether it is signed in: a call that fails with its request to sign in does.
// - `link`: it prints a link while it connects, and connects once that is followed (`mcp-remote`).
//
// Kept in memory: after a start, the first use of an app says how it is.

import type {
  McpServer,
  McpSignInResponse,
  McpSignInWay,
  McpSkippedTool,
  McpStatus,
} from '@bazilion/api-types'
import { DomainError } from '../../core/errors.ts'
import { classifyProviderFailure } from '../../core/provider-failure-kind.ts'
import type { InjectedMcpTool } from '../../runtime/worker/ipc-protocol.ts'
import { signalLiveChange } from '../live-signal.ts'
import {
  callMcpTool,
  closeMcpConnection,
  listMcpTools,
  type McpConnectOptions,
  mcpConnectionOutput,
  skippedMcpTools,
} from './pool.ts'

const KEY = Symbol.for('bazilion.mcp.status')
interface Known {
  statuses: Map<string, McpStatus>
  /** Checks under way: a second one waits for the first. */
  checking: Map<string, Promise<McpCheck>>
  /** Goes up when a server is closed, changed or deleted: a check begun before says nothing. */
  rounds: Map<string, number>
}
function known(): Known {
  const holder = globalThis as unknown as Record<symbol, Known | undefined>
  holder[KEY] ??= { statuses: new Map(), checking: new Map(), rounds: new Map() }
  return holder[KEY]
}

export interface McpCheck {
  status: McpStatus
  /** Its tools, when it answered. */
  tools?: InjectedMcpTool[]
}

type Connect = () => McpConnectOptions

export function mcpStatus(serverId: string): McpStatus | undefined {
  return known().statuses.get(serverId)
}

const roundOf = (serverId: string) => known().rounds.get(serverId) ?? 0

/**
 * Close a server's connection, and with it whatever check was under way on it: the next one
 * starts afresh instead of waiting for it, and its outcome is not kept.
 */
export async function restartMcp(serverId: string): Promise<void> {
  const { rounds, checking } = known()
  rounds.set(serverId, roundOf(serverId) + 1)
  checking.delete(serverId)
  await closeMcpConnection(serverId)
}

/** Forget how a server was, and close it: it was deleted, or its command or address changed. */
export async function forgetMcp(serverId: string): Promise<void> {
  if (known().statuses.delete(serverId)) signalLiveChange()
  await restartMcp(serverId)
}

function remember(serverId: string, status: McpStatus): McpStatus {
  const before = known().statuses.get(serverId)
  known().statuses.set(serverId, status)
  if (before?.state !== status.state) signalLiveChange()
  return status
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

function wayOf(tools: readonly InjectedMcpTool[]): McpSignInWay | undefined {
  const has = (name: string) => tools.some((tool) => tool.rawName === name)
  if (has('login') && has('verify-login')) return 'code'
  if (has('start_google_auth')) return 'email'
  return undefined
}

/** The words of a call's answer. */
async function said(
  server: McpServer,
  connect: Connect,
  tool: string,
  args: Record<string, unknown> = {},
): Promise<string> {
  const parts = await callMcpTool(server, tool, args, { connect })
  return parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
}

function asObject(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** The page to sign in on that a text names; only one a browser opens as a page. */
export function signInLink(text: string): string | undefined {
  const link = /https?:\/\/[^\s"'<>)\]]+/.exec(text)?.[0].replace(/[.,;:]+$/, '')
  try {
    return link ? new URL(link).toString() : undefined
  } catch {
    return undefined
  }
}

/** The code a text says to enter there ("enter the code ABCD1234 to authenticate"). */
export function signInCode(text: string): string | undefined {
  return /\bcode:?\s+([A-Z0-9][A-Z0-9-]{4,})\b/.exec(text)?.[1]
}

/** What a server that waits for a sign-in printed while it connects, from its last request on. */
function printedLink(serverId: string): string | undefined {
  const output = mcpConnectionOutput(serverId)
  const at = output?.search(/authorize this client|to authorize|sign in/i) ?? -1
  return output && at >= 0 ? signInLink(output.slice(at)) : undefined
}

const LOOK_MS = 200
/** How long a check waits for a server to answer; it goes on connecting after that. */
const ANSWER_MS = 60_000

/** The server's tools, or the link it waits to be followed before it gives any. */
async function toolsOrLink(
  server: McpServer,
  connect: Connect,
): Promise<{ tools: InjectedMcpTool[] } | { link: string }> {
  const stop = new AbortController()
  const deadline = Date.now() + ANSWER_MS
  let answered = false
  const listing = listMcpTools(server, connect, stop.signal).finally(() => {
    answered = true
  })
  const link = (async () => {
    while (!answered) {
      const printed = printedLink(server.id)
      if (printed) return { link: printed }
      if (Date.now() > deadline)
        throw new Error(`${server.name} did not answer within ${ANSWER_MS / 1000} seconds`)
      await new Promise((resolve) => setTimeout(resolve, LOOK_MS))
    }
    return { tools: await listing }
  })()
  try {
    return await Promise.race([listing.then((tools) => ({ tools })), link])
  } finally {
    // Whichever came second is waited for by nobody; the connection itself goes on.
    stop.abort()
    listing.catch(() => {})
    link.catch(() => {})
  }
}

async function look(server: McpServer, connect: Connect, signedIn: boolean): Promise<McpCheck> {
  const checkedAt = Date.now()
  const round = roundOf(server.id)
  const current = () => roundOf(server.id) === round
  const keep = (status: McpStatus) => (current() ? remember(server.id, status) : status)
  let answer: Awaited<ReturnType<typeof toolsOrLink>>
  try {
    answer = await toolsOrLink(server, connect)
  } catch (error) {
    const detail = messageOf(error)
    // An address that refuses the token kept for it: another token is its sign-in.
    const refused = server.transport === 'http' && /\b401\b|unauthorized/i.test(detail)
    return {
      status: keep({
        state: refused ? 'signed-out' : 'failing',
        checkedAt,
        detail,
      }),
    }
  }
  if ('link' in answer) {
    return {
      status: keep({ state: 'signed-out', checkedAt, signIn: 'link' }),
    }
  }
  const { tools } = answer
  // Closed meanwhile: asking it more would start it again as it was.
  if (!current())
    return { status: { state: 'failing', checkedAt, detail: 'It was closed meanwhile.' } }
  const signIn = wayOf(tools)
  const skipped: McpSkippedTool[] = skippedMcpTools(server.id)
  const about = {
    checkedAt,
    tools: tools.length,
    ...(skipped.length > 0 ? { skipped } : {}),
    ...(signIn ? { signIn } : {}),
  }
  if (signIn === 'code') {
    try {
      const verdict = asObject(await said(server, connect, 'verify-login'))
      const detail = typeof verdict.message === 'string' ? verdict.message : undefined
      if (verdict.success === false) {
        // The service could not be reached to say: that is not a sign-in that ran out.
        const away = classifyProviderFailure(detail ?? '') === 'unreachable'
        return {
          tools,
          status: keep({
            ...about,
            state: away ? 'failing' : 'signed-out',
            ...(detail ? { detail } : {}),
          }),
        }
      }
      const user = verdict.userData as { userPrincipalName?: unknown } | undefined
      const account = user?.userPrincipalName
      return {
        tools,
        status: keep({
          ...about,
          state: 'working',
          ...(typeof account === 'string' ? { account } : {}),
        }),
      }
    } catch (error) {
      return {
        tools,
        status: keep({ ...about, state: 'failing', detail: messageOf(error) }),
      }
    }
  }
  // Nothing says how this one's sign-in is but its own calls (`noteMcpCall`), or the owner.
  const before = mcpStatus(server.id)
  const out = signIn === 'email' && before?.state === 'signed-out' && !signedIn
  return {
    tools,
    status: keep({
      ...about,
      state: out ? 'signed-out' : 'working',
      ...(out && before.detail ? { detail: before.detail } : {}),
    }),
  }
}

/**
 * Ask a server how it is, on the connection it has. `signedIn` is the owner's word that they signed
 * in, for a server that cannot say.
 */
export function checkMcp(server: McpServer, connect: Connect, signedIn = false): Promise<McpCheck> {
  const { checking } = known()
  const running = checking.get(server.id)
  if (running && !signedIn) return running
  const check = look(server, connect, signedIn).finally(() => {
    if (checking.get(server.id) === check) checking.delete(server.id)
  })
  checking.set(server.id, check)
  return check
}

/** A call's failure in which a server asks for a sign-in (Google Workspace's words). */
const ASKS_TO_SIGN_IN = /action required:[^\n]*(sign-?in|authenti)/i

/**
 * What a turn's use of a server says about it: one that failed, or was not known to work, is asked
 * how it is, after the call and without holding it up.
 */
export function noteMcpUse(
  server: McpServer,
  connect: Connect,
  { tool, error }: { tool?: string; error?: unknown },
): void {
  const before = mcpStatus(server.id)
  if (error === undefined) {
    // Asking for the page to sign in on works without a sign-in.
    if (before?.state === 'working' || tool === 'start_google_auth') return
    // Its own calls are what says that this one is signed in.
    void checkMcp(server, connect, before?.signIn === 'email').catch(() => {})
    return
  }
  const detail = messageOf(error)
  if (ASKS_TO_SIGN_IN.test(detail)) {
    remember(server.id, {
      ...before,
      state: 'signed-out',
      checkedAt: Date.now(),
      signIn: 'email',
    })
    return
  }
  void checkMcp(server, connect).catch(() => {})
}

/** Begin signing in: what the owner opens, and the code to enter there when there is one. */
export async function signInMcp(
  server: McpServer,
  connect: Connect,
  input: { email?: string } = {},
): Promise<McpSignInResponse> {
  let answer = await toolsOrLink(server, connect)
  if ('tools' in answer && !wayOf(answer.tools) && mcpStatus(server.id)?.signIn === 'link') {
    // It connected meanwhile.
    return { state: 'signed-in' }
  }
  if ('link' in answer) return { state: 'waiting', way: 'link', url: answer.link }
  const way = wayOf(answer.tools)
  if (!way) {
    // One that signs in while it connects does so again on a new connection, when it has to.
    await closeMcpConnection(server.id)
    answer = await toolsOrLink(server, connect)
    if ('link' in answer) return { state: 'waiting', way: 'link', url: answer.link }
    throw new DomainError(
      409,
      `${server.name} does not say how it signs in. Its keys are in its settings, or see its own guide.`,
    )
  }
  if (way === 'email') {
    const email = input.email?.trim()
    if (!email) return { state: 'needs-email', way }
    const text = await said(server, connect, 'start_google_auth', {
      service_name: 'Google Workspace',
      user_google_email: email,
    })
    const url = signInLink(text)
    if (!url) throw new DomainError(502, `${server.name} gave no page to sign in on: ${text}`)
    return { state: 'waiting', way, url }
  }
  const status = await checkMcp(server, connect)
  // Signed in already: another account is signed in to on purpose, over this one.
  const text = await said(server, connect, 'login', {
    force: status.status.state === 'working',
  })
  const reply = asObject(text)
  const message = typeof reply.message === 'string' ? reply.message : text
  const url = signInLink(message)
  if (url) {
    const code = signInCode(message)
    return { state: 'waiting', way, url, ...(code ? { code } : {}) }
  }
  if (typeof reply.error === 'string') throw new DomainError(502, reply.error)
  await checkMcp(server, connect)
  return { state: 'signed-in' }
}
