// Command registry and dispatcher. Service commands run in the ⚙ bazilion topic and fill
// Telegram's slash menu; topic commands run inside an Agent topic and are listed by /help;
// `any` commands (/help) work in both.

import { handleAllow, handleAllowed, handleDeny } from './acl.ts'
import { handle as handleClose } from './close.ts'
import { handle as handleHealth } from './health.ts'
import { handle as handleHelp } from './help.ts'
import { handle as handleList } from './list.ts'
import { handleQueue, handleResume, handleStop } from './queue.ts'
import { handle as handleRebind } from './rebind.ts'
import { handle as handleSpawn } from './spawn.ts'
import { handle as handleSpawnTeam } from './spawn-team.ts'
import { handle as handleTalk } from './talk.ts'
import { handle as handleGroups } from './teams.ts'
import type {
  CommandContext,
  CommandCtx,
  CommandDescriptor,
  CommandResult,
  LaterResult,
} from './types.ts'
import { handle as handleUnbind } from './unbind.ts'
import { handle as handleWhoami } from './whoami.ts'

/**
 * Every command the bot knows about, regardless of context. SERVICE_COMMANDS
 * is derived from this list for setMyCommands.
 */
export const ALL_COMMANDS: readonly CommandDescriptor[] = [
  // Service-chat surface — registered in the slash menu.
  {
    name: 'talk',
    description: 'Open or create the topic for an agent',
    handle: handleTalk,
    waits: true,
  },
  {
    name: 'spawn',
    description: 'Create a new Agent from an Agent template',
    handle: handleSpawn,
    waits: true,
  },
  {
    // Telegram command names allow only [a-z0-9_] — hence the underscore.
    // `spawn-team` is accepted as a typed alias (our parser is lenient).
    name: 'spawn_team',
    description: 'Spawn a whole team template at once',
    handle: handleSpawnTeam,
    aliases: ['spawn-team'],
    waits: true,
  },
  {
    name: 'list',
    description: 'Show all agents grouped by bazilion team',
    handle: handleList,
    aliases: ['agents'],
  },
  { name: 'teams', description: 'Show bazilion teams with agent counts', handle: handleGroups },
  { name: 'health', description: 'Bot identity + polling state', handle: handleHealth },
  { name: 'whoami', description: 'Show your Telegram user id', handle: handleWhoami },
  { name: 'allowed', description: 'List allowlisted users', handle: handleAllowed },
  { name: 'allow', description: 'Allow a user by id (owner only)', handle: handleAllow },
  {
    name: 'deny',
    description: 'Remove a user from the allowlist (owner only)',
    handle: handleDeny,
  },

  // /help reads ctx.agent to decide which reference to show.
  { name: 'help', description: 'Command reference', handle: handleHelp, context: 'any' },

  // Topic commands, kept out of the slash menu.
  {
    name: 'queue',
    description: "List or drop this agent's waiting messages",
    handle: handleQueue,
    context: 'topic',
  },
  {
    name: 'stop',
    description: 'Pause the queue and cancel the running turn',
    handle: handleStop,
    context: 'topic',
  },
  { name: 'resume', description: 'Resume the queue', handle: handleResume, context: 'topic' },
  {
    name: 'close',
    description: 'Close this agent topic',
    handle: handleClose,
    context: 'topic',
    waits: true,
  },
  {
    name: 'rebind',
    description: 'Bind this topic to a different agent',
    handle: handleRebind,
    context: 'topic',
  },
  {
    name: 'unbind',
    description: "Clear this topic's agent binding",
    handle: handleUnbind,
    context: 'topic',
  },
]

/** The subset registered with Telegram's slash menu — service + any. */
export const SERVICE_COMMANDS: readonly CommandDescriptor[] = ALL_COMMANDS.filter(
  (c) => contextOf(c) === 'service' || contextOf(c) === 'any',
)

function contextOf(d: CommandDescriptor): CommandContext {
  return d.context ?? 'service'
}

const HANDLER_BY_NAME: Map<string, CommandDescriptor> = (() => {
  const m = new Map<string, CommandDescriptor>()
  for (const d of ALL_COMMANDS) {
    m.set(d.name, d)
    for (const alias of d.aliases ?? []) m.set(alias, d)
  }
  return m
})()

export interface ParsedCommand {
  name: string
  args: string
}

/**
 * Pull `{name, args}` out of a message body if it starts with a slash command.
 * Returns null when the body doesn't look like a command (no leading slash,
 * mention-only, etc.). Strips the `@botname` suffix Telegram adds to commands in
 * groups (`/talk@bazilion_bot foo` → `{name: 'talk', args: 'foo'}`).
 */
export function parseCommand(text: string | undefined): ParsedCommand | null {
  if (!text) return null
  const trimmed = text.trim()
  if (!trimmed.startsWith('/')) return null
  const spaceIdx = trimmed.indexOf(' ')
  const head = spaceIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIdx)
  const args = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim()
  const atIdx = head.indexOf('@')
  const name = (atIdx === -1 ? head : head.slice(0, atIdx)).toLowerCase()
  if (!name) return null
  return { name, args }
}

/**
 * Dispatch a parsed command. The `surface` arg constrains which commands
 * are accepted — a /close from the service chat returns `{unknown}`, and
 * a /spawn from an agent topic also returns `{unknown}`. /help and other
 * `context: 'any'` commands work in either.
 */
export async function dispatchCommand(
  parsed: ParsedCommand,
  ctx: Omit<CommandCtx, 'args'>,
  surface: 'service' | 'topic',
): Promise<CommandResult | LaterResult | { unknown: true; name: string }> {
  const desc = HANDLER_BY_NAME.get(parsed.name)
  if (!desc) return { unknown: true, name: parsed.name }
  const cmdContext = contextOf(desc)
  if (cmdContext !== 'any' && cmdContext !== surface) {
    return { unknown: true, name: parsed.name }
  }
  // Begun here, in the order the commands came; one that waits is not waited for.
  const answer = desc.handle({ ...ctx, args: parsed.args })
  return desc.waits ? { later: answer } : answer
}

export type { CommandCtx, CommandResult, LaterResult } from './types.ts'
