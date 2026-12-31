// What the daemon stops when it stops, and in which order (index.ts). The turns first: that marks
// the daemon as stopping (`isStopping`). Then, once they have ended, the resources they used:
// browsers (the Agents' tabs in the owner's Chrome close with them), the link to Chrome, MCP
// servers.

import type { Paths } from '../core/paths.ts'
import { stopAgentTurns } from './agent-cancel.ts'
import { stopAllHelpers } from './helpers.ts'
import { stopAllJobs } from './jobs.ts'
import { stopAllMedia } from './media/background.ts'
import { shutdownResources } from './resources.ts'
import { stopScheduler } from './scheduler.ts'
import { stopSummariesAhead } from './summaries-ahead.ts'

const failed = (what: string) => (error: unknown) =>
  console.error(`${what}: stop on shutdown failed:`, error instanceof Error ? error.message : error)

/**
 * Stop the turns, helpers, background jobs and media, summaries being made ahead, the scheduler
 * and `pumps` (the follow-up queue, scheduled backups), then the resources. Never throws.
 */
export function stopDaemonWork(
  paths: Paths,
  pumps: ReadonlyArray<{ stop(): Promise<void> } | undefined> = [],
): Promise<void> {
  const schedulerStop = stopScheduler()
  const turnsStop = stopAgentTurns()
  // Helpers are turns of their own; they stop with the daemon, as the Agents' turns do.
  const helpersStop = stopAllHelpers().catch(failed('helpers'))
  // Background jobs stop with the daemon; the next start tells their Agents.
  const jobsStop = stopAllJobs(paths).catch(failed('jobs'))
  // Videos and sounds being made are given up; the next start tells their Agents.
  stopAllMedia()
  // A summary being made ahead of time is given up, and nothing of it is waited for: a later
  // turn's end asks for it again.
  stopSummariesAhead()
  // The follow-up queue, and a scheduled backup being written, which leaves no unfinished file.
  const pumpsStop = pumps.map((pump) => pump?.stop() ?? Promise.resolve())
  // Settle all of it while IPC hosts and the database remain available.
  return Promise.all([schedulerStop, turnsStop, jobsStop, helpersStop, ...pumpsStop])
    .then(() => shutdownResources())
    .catch(failed('resources'))
}
