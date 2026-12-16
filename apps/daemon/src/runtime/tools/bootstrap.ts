import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { readRegularFileNoFollow } from '../safe-files.ts'
import type { ToolHandler } from './types.ts'

/**
 * Whether the Agent's first-run ritual is still to be had or finished: its BOOTSTRAP.md is there.
 * What speaks of the file (the ritual's tool, the home tools) is offered for as long.
 */
export function firstRunPending(agentDir: string): boolean {
  try {
    return readRegularFileNoFollow(join(agentDir, 'BOOTSTRAP.md')).trim() !== ''
  } catch {
    // None, or one the prompt refuses to read (a link), which stops the turn there.
    return false
  }
}

export function bootstrapTool(agentDir: string): ToolHandler {
  return {
    def: {
      name: 'bootstrap_done',
      description:
        'Call this once you have finished your bootstrap conversation (introduced yourself, learned the user, updated IDENTITY.md). Removes BOOTSTRAP.md so it does not appear in future sessions.',
      parameters: { type: 'object', properties: {} },
    },
    async invoke() {
      const path = join(agentDir, 'BOOTSTRAP.md')
      if (existsSync(path)) {
        rmSync(path)
        return 'BOOTSTRAP.md removed. Bootstrap is complete.'
      }
      return 'BOOTSTRAP.md was already removed.'
    },
  }
}
