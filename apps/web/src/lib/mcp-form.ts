// The forms of an app (an MCP server): what adding one and changing one send, and what the daemon
// would refuse, said before it is sent.

import type { McpServer, McpServerInput, McpTransport } from '@bazilion/api-types'

export interface McpDraft {
  name: string
  transport: McpTransport
  /** stdio: the executable. */
  command: string
  /** stdio: its arguments, separated by spaces. */
  args: string
  /** http: the endpoint. */
  url: string
  /** http: a bearer token, if the server wants one. */
  token: string
}

export const EMPTY_MCP_DRAFT: McpDraft = {
  name: '',
  transport: 'stdio',
  command: '',
  args: '',
  url: '',
  token: '',
}

export interface McpForm {
  /** What to say under a field that cannot be saved as typed. */
  problems: { name?: string; url?: string }
  /** What is still needed, once something was typed; null when nothing is missing. */
  missing: string | null
  /** What Add sends; null while something is missing or wrong. */
  body: McpServerInput | null
}

/** The daemon's own rule for an endpoint: http(s), no credentials in it, no fragment. */
function endpointProblem(value: string): string | undefined {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol)) return 'An http:// or https:// address.'
    if (url.username || url.password) {
      return 'No user name or password in the address: a token goes in the field beside it.'
    }
    if (url.hash) return 'An address without a # part.'
    return undefined
  } catch {
    return 'An http:// or https:// address.'
  }
}

export function mcpServerForm(draft: McpDraft): McpForm {
  const name = draft.name.trim()
  const command = draft.command.trim()
  const url = draft.url.trim()
  const problems: McpForm['problems'] = {}
  // The name is the middle of every tool's name, mcp__<name>__<tool>.
  if (name && !NAME.test(name)) {
    problems.name = 'Letters, digits and underscores only: its tools are named after it.'
  }
  const stdio = draft.transport === 'stdio'
  if (!stdio && url) {
    const problem = endpointProblem(url)
    if (problem) problems.url = problem
  }
  const complete = name !== '' && (stdio ? command !== '' : url !== '')
  const started = [name, command, draft.args.trim(), url, draft.token].some((value) => value !== '')
  const missing =
    started && !complete
      ? stdio
        ? 'It needs a name and a command.'
        : 'It needs a name and an address.'
      : null
  if (!complete || problems.name || problems.url) return { problems, missing, body: null }
  return {
    problems,
    missing,
    body: {
      name,
      transport: draft.transport,
      command: stdio ? command : null,
      args: stdio ? argsOf(draft.args) : [],
      url: stdio ? null : url,
      authToken: !stdio && draft.token ? draft.token : undefined,
    },
  }
}

/**
 * A line of arguments as the list a command gets: what is in quotes keeps its spaces, wherever in
 * an argument it is (`--dir="/srv/my data"`). A backslash is one, as in a Windows path, but before
 * a quote or a backslash inside quotes.
 */
export function argsOf(line: string): string[] {
  return [...line.matchAll(/(?:"(?:\\["\\]|[^"])*"|[^\s"]|")+/g)].map(([arg]) =>
    arg.replace(/"((?:\\["\\]|[^"])*)"/g, (_, quoted: string) =>
      quoted.replace(/\\(["\\])/g, '$1'),
    ),
  )
}

/** The list as a line that `argsOf` reads back. */
export function argsText(args: readonly string[]): string {
  return args
    .map((arg) => (/^[^\s"]+$/.test(arg) ? arg : `"${arg.replace(/["\\]/g, '\\$&')}"`))
    .join(' ')
}

const NAME = /^[a-zA-Z0-9_]+$/

/** Why an app cannot have this name; undefined when it can. */
export function nameProblem(name: string, taken: readonly string[]): string | undefined {
  if (!NAME.test(name)) {
    return 'Letters, digits and underscores only: its tools are named after it.'
  }
  return taken.includes(name) ? 'Another app has this name.' : undefined
}

export interface AppDraft {
  name: string
  command: string
  args: string
  url: string
  /** A new token; empty keeps the stored one. */
  token: string
  removeToken: boolean
}

export function appDraft(server: McpServer): AppDraft {
  return {
    name: server.name,
    command: server.command ?? '',
    args: argsText(server.args),
    url: server.url ?? '',
    token: '',
    removeToken: false,
  }
}

/** What saving an app's settings sends: only what was changed; null while something is wrong. */
export function appChanges(
  server: McpServer,
  draft: AppDraft,
  taken: readonly string[],
): {
  problems: { name?: string; command?: string; url?: string }
  body: Partial<McpServerInput> | null
} {
  const was = appDraft(server)
  const name = draft.name.trim()
  const command = draft.command.trim()
  const url = draft.url.trim()
  const stdio = server.transport === 'stdio'
  const problem = {
    name: nameProblem(name, taken),
    command: stdio && !command ? 'It needs a command.' : undefined,
    url: stdio ? undefined : endpointProblem(url),
  }
  const problems = Object.fromEntries(Object.entries(problem).filter(([, text]) => text))
  if (Object.keys(problems).length > 0) return { problems, body: null }
  return {
    problems,
    body: {
      ...(name !== was.name ? { name } : {}),
      ...(stdio && command !== was.command ? { command } : {}),
      ...(stdio && draft.args.trim() !== was.args ? { args: argsOf(draft.args) } : {}),
      ...(!stdio && url !== was.url ? { url } : {}),
      ...(draft.token ? { authToken: draft.token } : draft.removeToken ? { authToken: null } : {}),
    },
  }
}
