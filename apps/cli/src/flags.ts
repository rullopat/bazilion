// citty takes what a command does not define without a word: `agent list --json` printed a table,
// a typo such as `--no-notfy` was dropped, `memory write t k We launch` stored "We", and
// `--token --disabled` took `--disabled` for the token. This walks the command tree as citty does
// and says what the command it reaches would have ignored or misread.

interface ArgDef {
  type?: string
  alias?: string | string[]
}
interface Cmd {
  meta?: unknown
  args?: Record<string, ArgDef>
  subCommands?: Record<string, Cmd>
}

/** Commands that take any number of words after their own (`config set A=1 B=2`). */
const TAKE_MORE_WORDS = new Set(['agent order', 'team order', 'config set'])

const camel = (name: string) => name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase())
const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)

/** Every spelling of each flag the command takes, and which of them take a value. */
function flagsOf(cmd: Cmd): {
  known: Set<string>
  booleans: Set<string>
  valued: Set<string>
  positionals: number
} {
  const known = new Set(['help', 'h'])
  const booleans = new Set<string>()
  const valued = new Set<string>()
  let positionals = 0
  for (const [key, def] of Object.entries(cmd.args ?? {})) {
    if (def.type === 'positional') {
      positionals++
      continue
    }
    const aliases = Array.isArray(def.alias) ? def.alias : def.alias ? [def.alias] : []
    for (const name of [key, camel(key), kebab(key), ...aliases]) {
      known.add(name)
      if (def.type === 'boolean') booleans.add(name)
      else valued.add(name)
    }
  }
  return { known, booleans, valued, positionals }
}

/** The index of the subcommand's name, as citty finds it: the first word not a flag's value. */
function subCommandIndex(rawArgs: readonly string[], valued: Set<string>): number {
  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i] as string
    if (arg === '--') return -1
    if (arg.startsWith('-')) {
      if (!arg.includes('=') && valued.has(arg.replace(/^-{1,2}/, ''))) i++
      continue
    }
    return i
  }
  return -1
}

/** What among `rawArgs` (up to `end`) `cmd` would ignore or misread, said for `command`. */
function problem(
  rawArgs: readonly string[],
  end: number,
  flags: ReturnType<typeof flagsOf>,
  command: string,
  leaf: boolean,
): string | undefined {
  let words = 0
  for (let i = 0; i < end; i++) {
    const arg = rawArgs[i] as string
    if (arg === '--') {
      words += end - i - 1
      break
    }
    if (!arg.startsWith('-') || arg === '-') {
      words++
      continue
    }
    const name = arg.replace(/^-{1,2}/, '').split('=', 1)[0] as string
    if (arg.startsWith('--no-') && flags.booleans.has(name.slice(3))) continue
    if (!flags.known.has(name)) {
      const flag = arg.split('=', 1)[0]
      const hint = /^-\d/.test(arg) ? '; put `--` before a word that starts with -' : ''
      return `${command} has no ${flag} flag (see \`${command} --help\`)${hint}`
    }
    if (arg.includes('=') || !flags.valued.has(name)) continue
    // A value given apart is the flag's, whatever it looks like (`--chat -100123`), but another
    // flag in its place means it was left out.
    const value = rawArgs[i + 1]
    if (value === undefined || /^--[a-zA-Z][\w-]*(=|$)/.test(value)) {
      return `${command}: ${arg} needs a value (for one that starts with --, write ${arg}=<value>)`
    }
    i++
  }
  if (
    leaf &&
    words > flags.positionals &&
    !TAKE_MORE_WORDS.has(command.replace(/^bazilion /, ''))
  ) {
    const takes = flags.positionals === 0 ? 'no words' : `${flags.positionals} at most`
    return `${command} takes ${takes} besides its flags, and got ${words}: put text with spaces in quotes`
  }
  return undefined
}

/**
 * What the command line would have the command it reaches ignore or misread, as a message, or
 * undefined. An unknown command is left to citty, which says so.
 */
export function commandLineProblem(
  root: Cmd,
  rawArgs: readonly string[],
  path: string[] = ['bazilion'],
): string | undefined {
  const flags = flagsOf(root)
  const command = path.join(' ')
  const subs = root.subCommands
  if (subs && Object.keys(subs).length > 0) {
    const index = subCommandIndex(rawArgs, flags.valued)
    const name = index >= 0 ? rawArgs[index] : undefined
    const sub = name ? subs[name] : undefined
    if (name && sub) {
      return (
        problem(rawArgs, index, flags, command, false) ??
        commandLineProblem(sub, rawArgs.slice(index + 1), [...path, name])
      )
    }
    if (name) return undefined
  }
  return problem(rawArgs, rawArgs.length, flags, command, true)
}
