// citty takes a flag it does not know without a word: `agent list --json` printed a table and a
// typo such as `--no-notfy` was dropped. This walks the command tree as citty does and names the
// first flag the command it reaches does not define.

interface ArgDef {
  type?: string
  alias?: string | string[]
}
interface Cmd {
  meta?: unknown
  args?: Record<string, ArgDef>
  subCommands?: Record<string, Cmd>
}

const camel = (name: string) => name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase())
const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)

/** Every spelling of each flag the command takes, and which of them take a value. */
function flagsOf(cmd: Cmd): { known: Set<string>; booleans: Set<string>; valued: Set<string> } {
  const known = new Set(['help', 'h'])
  const booleans = new Set<string>()
  const valued = new Set<string>()
  for (const [key, def] of Object.entries(cmd.args ?? {})) {
    if (def.type === 'positional') continue
    const aliases = Array.isArray(def.alias) ? def.alias : def.alias ? [def.alias] : []
    for (const name of [key, camel(key), kebab(key), ...aliases]) {
      known.add(name)
      if (def.type === 'boolean') booleans.add(name)
      else valued.add(name)
    }
  }
  return { known, booleans, valued }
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

/** The first flag among `rawArgs` (up to `end`) that `cmd` does not take. */
function firstUnknown(
  rawArgs: readonly string[],
  end: number,
  flags: ReturnType<typeof flagsOf>,
): string | undefined {
  for (let i = 0; i < end; i++) {
    const arg = rawArgs[i] as string
    if (arg === '--') return undefined
    if (!arg.startsWith('-') || arg === '-') continue
    const name = arg.replace(/^-{1,2}/, '').split('=', 1)[0] as string
    if (arg.startsWith('--no-') && flags.booleans.has(name.slice(3))) continue
    if (!flags.known.has(name)) return arg.split('=', 1)[0]
    // A value given apart is the flag's, whatever it looks like (`--chat -100123`).
    if (!arg.includes('=') && flags.valued.has(name)) i++
  }
  return undefined
}

/**
 * The first flag no command on the way takes, with the command it was given to, or undefined.
 * An unknown command is left to citty, which says so.
 */
export function unknownFlag(
  root: Cmd,
  rawArgs: readonly string[],
  path: string[] = [],
): { flag: string; command: string } | undefined {
  const flags = flagsOf(root)
  const subs = root.subCommands
  if (subs && Object.keys(subs).length > 0) {
    const index = subCommandIndex(rawArgs, flags.valued)
    const name = index >= 0 ? rawArgs[index] : undefined
    const sub = name ? subs[name] : undefined
    if (name && sub) {
      const before = firstUnknown(rawArgs, index, flags)
      if (before) return { flag: before, command: path.join(' ') }
      return unknownFlag(sub, rawArgs.slice(index + 1), [...path, name])
    }
    if (name) return undefined
  }
  const flag = firstUnknown(rawArgs, rawArgs.length, flags)
  return flag ? { flag, command: path.join(' ') } : undefined
}
