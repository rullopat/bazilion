// Process-lifetime registry for long-lived, stateful agent resources:
//   - browser sessions (one persistent browser per agent, and beside it its tabs in the owner's
//     Chrome), and
//   - MCP server connections (one client per configured server).
//
// Neither fits the per-turn worker model (a fresh subprocess that holds no
// state and dies at turn end), so they live here in the daemon and the worker
// reaches them over IPC. Pinned to `globalThis` via a well-known Symbol — the
// same pattern as the scheduler and agent-cancel registry — so there is
// exactly one instance per process even if a bundler splits this module.
//
// An idle reaper closes anything untouched for longer than its `idleMs`. It is
// started lazily the first time a resource is created (no timer when nothing
// is open) and runs until shutdown, which closes everything.

import { disconnectRunningBrowsers } from './browser/attach.ts'
import { closeExtensionLink } from './browser/extension-link.ts'
import type { BrowserSession } from './browser/pool.ts'
import { reapIdleBrowserSessions } from './browser/pool.ts'
import { closeSsrfProxy } from './browser/proxy.ts'
import type { McpConnection } from './mcp/pool.ts'

const REGISTRY_KEY = Symbol.for('bazilion.resources')

const REAP_TICK_MS = 30_000

interface ResourceRegistry {
  /** Each agent's own browser: a process of the daemon's, held to BAZILION_BROWSER_MAX_SESSIONS. */
  browsers: Map<string, BrowserSession>
  /** Each agent's tabs in the owner's Chrome (or the browser at its attach address): no process. */
  attached: Map<string, BrowserSession>
  mcp: Map<string, McpConnection>
  reaper: NodeJS.Timeout | null
}

export function resources(): ResourceRegistry {
  const g = globalThis as unknown as Record<symbol, ResourceRegistry | undefined>
  let r = g[REGISTRY_KEY]
  if (!r) {
    r = { browsers: new Map(), attached: new Map(), mcp: new Map(), reaper: null }
    g[REGISTRY_KEY] = r
  }
  return r
}

interface Reapable {
  lastUsedAt: number
  idleMs: number
  /** Calls in flight; a busy entry is never reaped. */
  busy: number
  close(): Promise<void>
}

/** Close idle entries; each removes itself from its map once closed. */
function reapMap<T extends Reapable>(map: Map<string, T>, now: number): void {
  for (const entry of map.values()) {
    if (entry.busy === 0 && entry.idleMs > 0 && entry.lastUsedAt + entry.idleMs <= now) {
      void entry.close().catch(() => {})
    }
  }
}

/** Close every resource idle past its `idleMs` as of `now`. Exported for tests. */
export function reapIdleResources(now: number = Date.now()): void {
  const r = resources()
  // Browsers go through the pool's reaper (it skips busy sessions); MCP
  // connections use the generic reaper.
  reapIdleBrowserSessions(now)
  reapMap(r.mcp, now)
}

/** Start the idle reaper if it isn't already running. Idempotent. */
export function ensureResourceReaper(): void {
  const r = resources()
  if (r.reaper) return
  const timer = setInterval(() => {
    reapIdleResources(Date.now())
  }, REAP_TICK_MS)
  // Don't keep the event loop alive solely for the reaper.
  timer.unref()
  r.reaper = timer
}

/** Close every open resource and stop the reaper. Called on daemon shutdown. */
export async function shutdownResources(): Promise<void> {
  const r = resources()
  if (r.reaper) {
    clearInterval(r.reaper)
    r.reaper = null
  }
  // Browsers first: the shared proxy closes after they are gone. The Agents' tabs in the owner's
  // Chrome are not closed: the connection goes, the extension lets go of them, and they stay
  // open as the owner's.
  await Promise.all(
    [...r.browsers.values(), ...r.attached.values()].map((session) =>
      session.close({ leaveTabs: true }),
    ),
  )
  await disconnectRunningBrowsers()
  // Chrome lets go of the tabs it held for Agents; the extension finds the next start itself.
  closeExtensionLink()
  const { shutdownMcpConnections } = await import('./mcp/pool.ts')
  await shutdownMcpConnections()
  r.mcp.clear()
  await closeSsrfProxy().catch(() => {})
}
