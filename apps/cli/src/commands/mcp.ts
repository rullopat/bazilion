import {
  MCP_PRESETS,
  type McpCheckResponse,
  type McpServer,
  type McpServerInput,
  type McpSignInRequest,
  type McpSignInResponse,
  type McpStatus,
  type McpTransport,
  presetServer,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import {
  apiPath,
  askFirst,
  ask as askLine,
  askSecret,
  jsonFlag,
  positional,
  printJson,
  printRows,
  yesFlag,
} from '../command-helpers.ts'
import { UsageError } from '../errors.ts'
import { collectFlagValues } from '../repeatable-args.ts'

const serverArg = positional('MCP server name or id')

/** How it is, in a word; a server nothing has used or asked yet says so. */
function stateWord(server: McpServer): string {
  if (!server.enabled) return 'disabled'
  return server.status ? server.status.state.replace('-', ' ') : 'not used yet'
}

/** What to know of a server beside its state, a line each. */
function statusNotes(server: McpServer, status: McpStatus): string[] {
  const tooLong = (status.skipped ?? []).filter((tool) => tool.reason === 'name-too-long')
  const unusable = (status.skipped ?? []).filter((tool) => tool.reason === 'unusable')
  const names = (tools: typeof tooLong) => tools.map((tool) => tool.name).join(', ')
  return [
    ...(status.account ? [`signed in as ${status.account}`] : []),
    ...(status.state === 'signed-out'
      ? [
          status.signIn
            ? `signed out: sign in with \`bazilion mcp sign-in ${server.name}\``
            : 'signed out: its key or token is refused; set another with `bazilion mcp set`',
        ]
      : []),
    ...(tooLong.length > 0
      ? [
          `${tooLong.length} tool(s) Agents do not get, because "${server.name}" makes their names longer than models take; a shorter name keeps them (\`bazilion mcp set ${server.name} --name …\`): ${names(tooLong)}`,
        ]
      : []),
    ...(unusable.length > 0
      ? [
          `${unusable.length} tool(s) Agents do not get, as no model takes how they are named or described: ${names(unusable)}`,
        ]
      : []),
  ]
}

function serverRow(s: McpServer): string[] {
  const where = s.transport === 'stdio' ? `${s.command} ${s.args.join(' ')}`.trim() : (s.url ?? '')
  return [s.id, stateWord(s), s.transport, s.hasAuthToken ? 'auth' : '-', s.name, where]
}

/**
 * `NAME=value` flags as an object; a bare `NAME` (for --unset-env) maps to null. A bare `NAME` for
 * --env is asked for without echo: a key on the command line would be in the shell's history.
 */
async function envFlags(
  raw: readonly string[],
  name: string,
  unset = false,
): Promise<Record<string, string | null>> {
  const env: Record<string, string | null> = {}
  for (const value of collectFlagValues(raw, name)) {
    if (unset) {
      env[value] = null
      continue
    }
    const at = value.indexOf('=')
    if (at === 0) throw new UsageError(`--${name} takes NAME=value or NAME, not ${value}`)
    if (at < 0) env[value] = await askSecret(`Value of ${value} (not shown): `)
    else env[value.slice(0, at)] = value.slice(at + 1)
  }
  return env
}

const toolList = (value: string) =>
  value
    .split(',')
    .map((tool) => tool.trim())
    .filter(Boolean)

/**
 * `--ask send-mail --skip get-thing` → those choices, replacing the earlier ones; `--ask default`
 * → none, so every tool follows the default rule. undefined when neither flag is given.
 */
function askFlags(args: {
  ask?: string
  skip?: string
}): Record<string, boolean> | null | undefined {
  if (args.ask === undefined && args.skip === undefined) return undefined
  if (args.ask === 'default') {
    if (args.skip !== undefined) throw new Error('--ask default cannot go with --skip')
    return null
  }
  const choices: Record<string, boolean> = {}
  for (const tool of toolList(args.ask ?? '')) choices[tool] = true
  for (const tool of toolList(args.skip ?? '')) {
    if (choices[tool]) throw new Error(`${tool} is in both --ask and --skip`)
    choices[tool] = false
  }
  return choices
}

const ASK_ARGS = {
  ask: {
    type: 'string',
    description:
      'Tools that ask you before each call, comma-separated (by default: those whose names send, post, change or delete); "default" clears your choices',
  },
  skip: {
    type: 'string',
    description: 'Tools that never ask, comma-separated',
  },
} as const

/** Which tools ask first, as a line: the default rule and the operator's choices. */
function asksLine(server: McpServer): string {
  const choices = Object.entries(server.ask ?? {})
  if (choices.length === 0) return 'by default'
  return `by default, except ${choices
    .map(([tool, asks]) => `${tool} (${asks ? 'asks' : 'never asks'})`)
    .join(', ')}`
}

const addCmd = defineCommand({
  meta: { name: 'add', description: 'Register an MCP server, or one of the common connections' },
  args: {
    name: { type: 'positional', required: true, description: 'Unique name ([a-zA-Z0-9_])' },
    preset: {
      type: 'string',
      description: `A common connection: ${MCP_PRESETS.map((preset) => preset.id).join(', ')} (see mcp presets)`,
    },
    option: { type: 'string', description: "A preset's option, e.g. org or post (repeatable)" },
    transport: { type: 'string', description: 'stdio | http (default stdio)' },
    command: { type: 'string', description: 'stdio: executable to run (e.g. npx)' },
    arg: {
      type: 'string',
      description:
        'stdio: one argument of the command, as it is, spaces included (repeatable, in order)',
    },
    url: { type: 'string', description: 'http: Streamable HTTP endpoint URL' },
    token: { type: 'string', description: 'http: bearer token, stored encrypted' },
    'ask-token': {
      type: 'boolean',
      description: 'http: ask for the bearer token without showing it, instead of --token',
    },
    env: {
      type: 'string',
      description:
        'stdio: a variable of its own as NAME=value, or NAME to be asked for its value without echo; stored encrypted (repeatable)',
    },
    ...ASK_ARGS,
    disabled: { type: 'boolean', description: 'Create disabled' },
  },
  async run({ args, rawArgs }) {
    if (args.token !== undefined && args['ask-token']) {
      throw new UsageError('give --token or --ask-token, not both')
    }
    let body: McpServerInput
    if (args.preset) {
      const preset = MCP_PRESETS.find((entry) => entry.id === args.preset)
      if (!preset)
        throw new UsageError(`no common connection "${args.preset}"; see bazilion mcp presets`)
      // A preset says how the server runs: these would be ignored.
      const given = (['transport', 'command', 'arg', 'url', 'token', 'ask-token'] as const).filter(
        (flag) => args[flag] !== undefined && args[flag] !== false,
      )
      if (given.length > 0)
        throw new UsageError(
          `--preset sets how it runs: leave out ${given.map((f) => `--${f}`).join(', ')}`,
        )
      const chosen = collectFlagValues(rawArgs, 'option')
      const unknown = chosen.filter((id) => !preset.options.some((option) => option.id === id))
      if (unknown.length > 0) {
        const known = preset.options.map((option) => option.id).join(', ')
        throw new Error(
          `${preset.title} has no option ${unknown.join(', ')}${known ? `; its options: ${known}` : ''}`,
        )
      }
      // Asked for only once the command is known to be right.
      const env = await envFlags(rawArgs, 'env')
      const values = Object.fromEntries(
        Object.entries(env).filter((pair): pair is [string, string] => pair[1] !== null),
      )
      const missing = preset.fields.filter((field) => !values[field.name])
      if (missing.length > 0) {
        throw new Error(
          `${preset.title} needs ${missing.map((field) => `--env ${field.name}=…`).join(' ')}`,
        )
      }
      const made = presetServer(preset, {
        name: args.name,
        chosen,
        values,
      })
      body = {
        name: made.name,
        transport: 'stdio',
        command: made.command,
        args: made.args,
        env: { ...made.env, ...env },
        enabled: !args.disabled,
      }
    } else {
      const env = await envFlags(rawArgs, 'env')
      // Asked for, so that it is not on the command line.
      const token = args['ask-token']
        ? await askSecret('Bearer token (not shown): ')
        : (args.token ?? undefined)
      body = {
        name: args.name,
        transport: (args.transport ?? 'stdio') as McpTransport,
        command: args.command ?? null,
        args: collectFlagValues(rawArgs, 'arg'),
        url: args.url ?? null,
        authToken: token,
        ...(Object.keys(env).length > 0 ? { env } : {}),
        enabled: !args.disabled,
      }
    }
    const ask = askFlags(args)
    if (ask !== undefined) body.ask = ask
    const { server } = await createClient().post<{ server: McpServer }>('/api/mcp-servers', body)
    console.log(`${server.id}\t${server.name}\t${server.transport}`)
  },
})

const presetsCmd = defineCommand({
  meta: { name: 'presets', description: 'List the common connections mcp add --preset knows' },
  run() {
    for (const preset of MCP_PRESETS) {
      console.log(`${preset.id}\t${preset.title}: ${preset.does}`)
      console.log(`  runs: ${[preset.command, ...preset.args].join(' ')}`)
      for (const field of preset.fields) console.log(`  --env ${field.name}=…  ${field.hint}`)
      for (const option of preset.options) console.log(`  --option ${option.id}  ${option.hint}`)
      if (preset.needs) console.log(`  needs: ${preset.needs}`)
      console.log(`  sign-in: ${preset.signIn}`)
      if (preset.caveat) console.log(`  note: ${preset.caveat}`)
      console.log(`  guide: ${preset.guide}`)
    }
  },
})

const setCmd = defineCommand({
  meta: {
    name: 'set',
    description:
      'Change a server: its name, how it runs, its own variables or which tools ask first',
  },
  args: {
    id: serverArg,
    name: { type: 'string', description: 'Rename it; its tools take the new name' },
    command: { type: 'string', description: 'stdio: another executable to run' },
    arg: {
      type: 'string',
      description: "stdio: the command's arguments, all of them again (repeatable, in order)",
    },
    url: { type: 'string', description: 'http: another endpoint URL' },
    'ask-token': {
      type: 'boolean',
      description: 'http: ask for another bearer token, without showing it',
    },
    env: {
      type: 'string',
      description:
        'Set a variable as NAME=value, or NAME to be asked for its value without echo (repeatable)',
    },
    'unset-env': { type: 'string', description: 'Remove a variable by name (repeatable)' },
    ...ASK_ARGS,
  },
  async run({ args, rawArgs }) {
    const env = {
      ...(await envFlags(rawArgs, 'env')),
      ...(await envFlags(rawArgs, 'unset-env', true)),
    }
    const commandArgs = collectFlagValues(rawArgs, 'arg')
    const body: Partial<McpServerInput> = {
      ...(args.name !== undefined ? { name: args.name } : {}),
      ...(args.command !== undefined ? { command: args.command } : {}),
      ...(commandArgs.length > 0 ? { args: commandArgs } : {}),
      ...(args.url !== undefined ? { url: args.url } : {}),
      ...(args['ask-token'] ? { authToken: await askSecret('Bearer token (not shown): ') } : {}),
    }
    if (Object.keys(env).length > 0) body.env = env
    const ask = askFlags(args)
    if (ask !== undefined) body.ask = ask
    if (Object.keys(body).length === 0)
      throw new Error(
        'nothing to change: give --name, --command, --arg, --url, --ask-token, --env, --unset-env, --ask or --skip',
      )
    const { server } = await createClient().patch<{ server: McpServer }>(
      apiPath('mcp-servers', args.id),
      body,
    )
    console.log(
      `${server.name}: variables ${server.envNames?.join(', ') || '(none)'}; asks first: ${asksLine(server)}`,
    )
  },
})

const listCmd = defineCommand({
  meta: { name: 'list', description: 'List MCP servers' },
  async run() {
    const { servers } = await createClient().get<{ servers: McpServer[] }>('/api/mcp-servers')
    printRows(servers.map(serverRow), '(no MCP servers)')
  },
})

const showCmd = defineCommand({
  meta: { name: 'show', description: 'Show one MCP server' },
  args: { id: serverArg, json: jsonFlag },
  async run({ args }) {
    const { server } = await createClient().get<{ server: McpServer }>(
      apiPath('mcp-servers', args.id),
    )
    if (args.json) return printJson(server)
    console.log(`# ${server.name} (${server.id})`)
    console.log(`state:      ${stateWord(server)}`)
    if (server.status?.state === 'failing' && server.status.detail)
      console.log(`problem:    ${server.status.detail}`)
    if (server.status) for (const note of statusNotes(server, server.status)) console.log(note)
    console.log(`transport:  ${server.transport}`)
    if (server.transport === 'stdio') {
      console.log(`command:    ${[server.command, ...server.args].filter(Boolean).join(' ')}`)
    } else {
      console.log(`url:        ${server.url ?? ''}`)
      console.log(`token:      ${server.hasAuthToken ? 'stored' : 'none'}`)
    }
    console.log(`variables:  ${server.envNames?.join(', ') || '(none)'}`)
    console.log(`asks first: ${asksLine(server)}`)
  },
})

const rmCmd = defineCommand({
  meta: { name: 'rm', description: 'Delete an MCP server' },
  args: { id: serverArg, yes: yesFlag },
  async run({ args }) {
    const question = `Delete MCP server ${args.id}, with the keys stored for it?`
    if (!(await askFirst(args.yes, question))) return console.log('nothing was changed')
    await createClient().del(apiPath('mcp-servers', args.id))
    console.log(`removed MCP server ${args.id}`)
  },
})

const enableCmd = defineCommand({
  meta: { name: 'enable', description: 'Enable an MCP server' },
  args: { id: serverArg },
  async run({ args }) {
    await createClient().patch(apiPath('mcp-servers', args.id), { enabled: true })
    console.log(`enabled MCP server ${args.id}`)
  },
})

const disableCmd = defineCommand({
  meta: { name: 'disable', description: 'Disable an MCP server' },
  args: { id: serverArg },
  async run({ args }) {
    await createClient().patch(apiPath('mcp-servers', args.id), { enabled: false })
    console.log(`disabled MCP server ${args.id}`)
  },
})

const testCmd = defineCommand({
  meta: { name: 'test', description: 'Connect to a server and list its tools' },
  args: { id: serverArg },
  async run({ args }) {
    const { server, tools } = await createClient().post<McpCheckResponse>(
      apiPath('mcp-servers', args.id, 'test'),
    )
    const { status } = server
    if (status.state === 'failing') throw new Error(`connection failed: ${status.detail}`)
    // One that answers and is signed out gives Agents nothing: that is no success.
    if (status.state === 'signed-out') process.exitCode = 1
    for (const note of statusNotes(server, status)) console.log(note)
    if (tools.length === 0 && status.state === 'signed-out') return
    console.log(`connected — ${tools.length} tool(s):`)
    for (const t of tools)
      console.log(`  ${t.asks ? '(asks first) ' : ''}${t.name}\t${t.description}`)
  },
})

const signInCmd = defineCommand({
  meta: {
    name: 'sign-in',
    description: 'Sign in to the service behind a server: gives the page to open, and its code',
  },
  args: {
    id: serverArg,
    email: { type: 'string', description: 'The address to sign in with, where one is asked for' },
    done: {
      type: 'boolean',
      description: 'You signed in on the page: for a server that cannot tell by itself',
    },
  },
  async run({ args }) {
    const client = createClient()
    const check = (signedIn = false) =>
      client.post<McpCheckResponse>(apiPath('mcp-servers', args.id, 'check'), { signedIn })
    const finish = ({ server }: McpCheckResponse) => {
      if (server.status.state !== 'working')
        throw new Error(
          `${server.name} is not signed in${server.status.detail ? `: ${server.status.detail}` : ''}`,
        )
      const as = server.status.account ? ` as ${server.status.account}` : ''
      console.log(`${server.name} is signed in${as}`)
    }
    if (args.done) return finish(await check(true))
    const begin = (email?: string) => {
      const body: McpSignInRequest = email ? { email } : {}
      return client.post<McpSignInResponse>(apiPath('mcp-servers', args.id, 'sign-in'), body)
    }
    // One that works already is signed in to again, with another account say: how it is says nothing
    // about that until it is done.
    const again = (await check()).server.status.state === 'working'
    let step = await begin(args.email)
    if (step.state === 'needs-email') {
      const email = await askLine('Address to sign in with: ')
      if (!email) throw new UsageError('it asks which address to sign in with: pass --email')
      step = await begin(email)
    }
    if (step.state === 'signed-in') return finish(await check())
    if (step.state !== 'waiting') throw new Error('it asks for an address again')
    console.log(`Open ${step.url}`)
    if (step.code) console.log(`and enter the code ${step.code}`)
    if (step.way === 'email' || again) {
      if (!process.stdin.isTTY) {
        console.log(`Then: bazilion mcp sign-in ${args.id} --done`)
        return
      }
      await askLine('Press Enter once you have signed in there: ')
      return finish(await check(true))
    }
    console.log('Waiting for you to sign in there (Ctrl+C to stop waiting)…')
    for (;;) {
      const now = await check()
      if (now.server.status.state !== 'signed-out') return finish(now)
      await new Promise((resolve) => setTimeout(resolve, 2_000))
    }
  },
})

export const mcpCommand = defineCommand({
  meta: { name: 'mcp', description: 'Manage MCP servers' },
  subCommands: {
    add: addCmd,
    list: listCmd,
    show: showCmd,
    rm: rmCmd,
    enable: enableCmd,
    disable: disableCmd,
    test: testCmd,
    'sign-in': signInCmd,
    set: setCmd,
    presets: presetsCmd,
  },
})
