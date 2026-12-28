// How an app is, as Setup says it: whether it works, is signed in, and which of its tools Agents
// do not get.

import {
  MCP_PRESETS,
  type McpPreset,
  type McpServer,
  type McpSkippedTool,
  type McpStatus,
} from '@bazilion/api-types'
import type { Tone } from './model-facts'

/** The common app a server was made from: the same command and package. */
export function presetOf(server: Pick<McpServer, 'command' | 'args'>): McpPreset | undefined {
  return MCP_PRESETS.find((preset) => {
    const pkg = preset.args.find((arg) => !arg.startsWith('-'))
    return server.command === preset.command && pkg !== undefined && server.args.includes(pkg)
  })
}

export function appStatus(server: Pick<McpServer, 'enabled' | 'status'>): {
  label: string
  tone: Tone
} {
  if (!server.enabled) return { label: 'Turned off', tone: 'neutral' }
  switch (server.status?.state) {
    case 'working':
      return { label: 'Working', tone: 'success' }
    case 'signed-out':
      return { label: 'Signed out', tone: 'warning' }
    case 'failing':
      return { label: 'Not working', tone: 'warning' }
    default:
      return { label: 'Not used yet', tone: 'neutral' }
  }
}

/** The app's row under its name: what it is, whose account, how many tools. */
export function appLine(server: McpServer): string {
  const preset = presetOf(server)
  const { status } = server
  const skipped = status?.skipped?.length ?? 0
  return [
    preset && preset.title.toLowerCase() !== server.name.toLowerCase() ? preset.title : null,
    !preset
      ? server.transport === 'stdio'
        ? `${server.command ?? ''} ${server.args.join(' ')}`.trim()
        : server.url
      : null,
    status?.account ?? null,
    status?.tools !== undefined ? toolCount(status.tools) : null,
    skipped > 0 ? `${skipped} left out` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

export function toolCount(count: number): string {
  return count === 1 ? '1 tool' : `${count} tools`
}

/** An app in use that has to be signed in again. */
export function isSignedOut(server: Pick<McpServer, 'enabled' | 'status'>): boolean {
  return server.enabled && server.status?.state === 'signed-out'
}

/** The tools Agents do not get, by why. */
export function skippedByReason(
  status: McpStatus | undefined,
): Record<McpSkippedTool['reason'], string[]> {
  const of = (reason: McpSkippedTool['reason']) =>
    (status?.skipped ?? []).filter((tool) => tool.reason === reason).map((tool) => tool.name)
  return { 'name-too-long': of('name-too-long'), unusable: of('unusable') }
}
