// Daemon entry point. Reads BAZILION_DAEMON_HOST/BAZILION_DAEMON_PORT env, boots the Hono app, and waits on
// SIGINT/SIGTERM/SIGHUP for shutdown.
//
// This process is the single owner of `~/.bazilion`. The web app, CLI, and
// remote clients all talk to it over HTTP.

import { writeSync } from 'node:fs'
import type { Server } from 'node:http'
import type { Socket } from 'node:net'
import {
  DEFAULT_DAEMON_PORT,
  isLoopbackHost,
  publicOriginConfig,
  UPDATE_EXIT_CODE,
} from '@bazilion/api-types'
import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import {
  DatabaseUpgradeError,
  IncompatibleDatabaseError,
  mergeSecretsIntoEnv,
  NewerDatabaseError,
  resolvePaths,
} from './core/index.ts'
import { stopAgentTurns } from './lib/agent-cancel.ts'
import { removeBackupSnapshots, removeStaleBackupSnapshots } from './lib/backup.ts'
import { isBrowserEnabled, resolveBrowserConfig } from './lib/browser/config.ts'
import {
  chromeExtensionKey,
  chromeExtensionMemory,
  extensionHost,
  writeChromeExtension,
} from './lib/browser/extension-files.ts'
import { acceptChromeExtension } from './lib/browser/extension-link.ts'
import { prepareBrowser } from './lib/browser/install.ts'
import { closeCtxForShutdown, getCtx, IncompatibleBootstrapIdentityError } from './lib/ctx.ts'
import { claimDaemonPidFile } from './lib/daemon-liveness.ts'
import { stopAllHelpers } from './lib/helpers.ts'
import { recoverJobs, stopAllJobs } from './lib/jobs.ts'
import { recoverMedia, stopAllMedia } from './lib/media/background.ts'
import { startNotifications } from './lib/notifications.ts'
import { startPushNotifier } from './lib/push/notifier.ts'
import { shutdownResources } from './lib/resources.ts'
import { startScheduledBackups } from './lib/scheduled-backup.ts'
import { startScheduler, stopScheduler } from './lib/scheduler.ts'
import { isTelegramBotRunning, maybeStartTelegramBot, stopTelegramBot } from './lib/telegram/bot.ts'
import { startUpdates, stopUpdates } from './lib/update.ts'
import { startUserQueuePump } from './lib/user-queue.ts'
import { homeContainerPrefix, removeDockerContainers } from './runtime/shell/docker.ts'

const host = process.env.BAZILION_DAEMON_HOST ?? '127.0.0.1'
const port = Number.parseInt(process.env.BAZILION_DAEMON_PORT ?? String(DEFAULT_DAEMON_PORT), 10)
// A public address named in the environment, before the home is opened. One that is stored is
// left aside by a daemon that listens beyond this computer (lib/public-origin.ts).
if (publicOriginConfig(process.env.BAZILION_PUBLIC_ORIGIN).production && !isLoopbackHost(host)) {
  console.error('BAZILION_PUBLIC_ORIGIN requires the daemon to bind loopback only')
  process.exit(1)
}

// Write the pidfile before bootstrap opens SQLite, so a second daemon, a restore or an uninstall
// refuses this home even before the port is bound.
let releasePidFile: () => void
try {
  // A port the system picks (`BAZILION_DAEMON_PORT=0`, in tests) is not known yet, and not named.
  releasePidFile = claimDaemonPidFile(resolvePaths().home, port > 0 ? port : undefined)
} catch (error) {
  console.error('bazilion daemon failed to start:', error instanceof Error ? error.message : error)
  process.exit(1)
}
// Sandbox containers a previous daemon of this home left running. No turn can start before this.
await removeDockerContainers(homeContainerPrefix(resolvePaths().home))
// Eagerly bootstrap ~/.bazilion (mkdir, openDb, initSchema, mint token,
// write auth.json) before binding the port. Otherwise the first request
// would race with bootstrap and the operator wouldn't see the bootstrap
// message until something actually hits the daemon.
try {
  getCtx()
} catch (error) {
  const detail =
    error instanceof IncompatibleDatabaseError ||
    error instanceof NewerDatabaseError ||
    error instanceof DatabaseUpgradeError ||
    error instanceof IncompatibleBootstrapIdentityError
      ? error.message
      : error instanceof Error
        ? (error.stack ?? error.message)
        : String(error)
  writeSync(process.stderr.fd, `bazilion daemon failed to start: ${detail}\n`)
  try {
    closeCtxForShutdown()
  } catch {
    // Bootstrap owns and closes a not-yet-published DB handle. This is only a
    // defensive cleanup in case a later startup step publishes one first.
  }
  releasePidFile()
  process.exit(1)
}

// Jobs a previous daemon left (their containers were removed above): stopped, and their Agents
// told when the scheduler next runs.
recoverJobs(resolvePaths())
// Videos and sounds a previous daemon was making, or had made but not told of: their Agents are
// told when the scheduler next runs.
recoverMedia(resolvePaths())
// What a daemon killed during a backup left in the temporary folder: the database and its token.
removeStaleBackupSnapshots(resolvePaths().home)

const app = createApp()
let shuttingDown = false
let queuePump: ReturnType<typeof startUserQueuePump> | undefined
let notificationPump: ReturnType<typeof startNotifications> | undefined
let pushNotifier: ReturnType<typeof startPushNotifier> | undefined
let backupPump: ReturnType<typeof startScheduledBackups> | undefined

const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
  console.log(`bazilion daemon listening at http://${info.address}:${info.port}`)
  if (!isLoopbackHost(host)) {
    console.error('')
    console.error(`⚠ binding to ${host} — the daemon is now reachable beyond loopback.`)
    console.error('  anyone on this network who has a valid token can reach every API.')
    console.error('  put a TLS proxy in front for untrusted networks.')
    console.error('')
  }
  // Background bot boot. Errors are logged but never crash the daemon — the
  // user can fix credentials via the web UI even if the bot can't start.
  const { db, authToken } = getCtx()
  // Bazilion's extension for Chrome, and where it finds this daemon (lib/browser/extension-files.ts).
  try {
    writeChromeExtension(resolvePaths().home, {
      host: extensionHost(info.address),
      port: info.port,
      key: chromeExtensionKey(db, authToken),
    })
  } catch (error) {
    console.error(
      'chrome extension: could not write it into the home:',
      error instanceof Error ? error.message : error,
    )
  }
  if (process.env.BAZILION_SCHEDULER !== 'off') startScheduler()
  queuePump = startUserQueuePump()
  notificationPump = startNotifications(db)
  // The owner's devices hear of Agents that start waiting, while Bazilion is closed.
  pushNotifier = startPushNotifier(db)
  // The backups Bazilion makes by itself: one now when one is due, then whenever one is.
  backupPump = startScheduledBackups()
  maybeStartTelegramBot(db, authToken).catch((err) => {
    console.error('telegram: background start failed:', err instanceof Error ? err.message : err)
  })
  // A machine without a browser gets Chromium now, so the first browser action need not wait.
  const env = mergeSecretsIntoEnv(db, authToken)
  const browser = resolveBrowserConfig(env)
  if (isBrowserEnabled(env) && !browser.attach) prepareBrowser(browser.executablePath)
  // Which release is out; an update asked for ends the daemon as any stop does, with the status
  // that has whoever started it install the release (lib/update.ts).
  startUpdates(() => shutdown('update'))
})

// Every connection the server holds, upgraded ones included: closing the server waits for each
// to end, and `closeAllConnections` reaches only those still speaking HTTP.
const connections = new Set<Socket>()
;(server as Server).on('connection', (socket: Socket) => {
  connections.add(socket)
  socket.once('close', () => connections.delete(socket))
})

// The one upgrade the daemon answers: Bazilion's extension in the owner's Chrome. Its key is the
// home's as it is at each connection.
;(server as Server).on(
  'upgrade',
  acceptChromeExtension(
    () => {
      const { db, authToken } = getCtx()
      return chromeExtensionKey(db, authToken)
    },
    chromeExtensionMemory(() => getCtx().db),
  ),
)

const shutdown = (reason: NodeJS.Signals | 'update'): void => {
  if (shuttingDown) return
  shuttingDown = true
  stopUpdates()
  notificationPump?.stop()
  pushNotifier?.stop()
  const schedulerStop = stopScheduler()
  const turnsStop = stopAgentTurns()
  // Background jobs stop with the daemon; the next start tells their Agents.
  // Helpers are turns of their own; they stop with the daemon, as the Agents' turns do.
  const helpersStop = stopAllHelpers().catch((e) =>
    console.error('helpers: stop on shutdown failed:', e instanceof Error ? e.message : e),
  )
  const jobsStop = stopAllJobs(resolvePaths()).catch((e) =>
    console.error('jobs: stop on shutdown failed:', e instanceof Error ? e.message : e),
  )
  // Videos and sounds being made are given up; the next start tells their Agents.
  stopAllMedia()
  const queueStop = queuePump?.stop() ?? Promise.resolve()
  // A scheduled backup being written ends here, with no unfinished file left; the next start
  // makes it.
  const backupStop = backupPump?.stop() ?? Promise.resolve()
  console.log(
    reason === 'update'
      ? '\nbazilion daemon is stopping for the update…'
      : `\nbazilion daemon caught ${reason}, shutting down…`,
  )
  // Stop the telegram bot before HTTP server close — the in-flight getUpdates
  // long-poll can hold us for up to ~25s, so we run it in parallel with the
  // server's connection drain. The DB stays open until process.exit so any
  // late watermark writes from the poll loop don't crash on a closed handle.
  const botStop = isTelegramBotRunning()
    ? stopTelegramBot().catch((e) =>
        console.error('telegram: stop on shutdown failed:', e instanceof Error ? e.message : e),
      )
    : Promise.resolve()
  // Settle the scheduler, the follow-up queue and registered workers while IPC hosts and the DB
  // remain available.
  const resourcesStop = Promise.all([
    schedulerStop,
    turnsStop,
    queueStop,
    jobsStop,
    helpersStop,
    backupStop,
  ])
    // Browsers, the connection to the owner's Chrome (whose Agent tabs stay open), MCP servers.
    .then(() => shutdownResources())
    .catch((e) => console.error('resources: shutdown failed:', e instanceof Error ? e.message : e))
  Promise.race([
    Promise.all([botStop, resourcesStop]),
    new Promise((r) => setTimeout(r, 30_000)), // hard cap: don't wait forever
  ]).finally(() => {
    // A request still open after the cap (a long compaction, say) must not keep the daemon up,
    // nor may a connection that is no longer HTTP (the extension's): the server is closed to new
    // ones first, then every one still open is ended.
    server.close((err) => {
      if (err) {
        console.error('shutdown error:', err)
        process.exit(1)
      }
      // A backup still being read loses its snapshot: a copy of the database with its token.
      removeBackupSnapshots()
      try {
        closeCtxForShutdown()
      } catch (closeError) {
        console.error(
          'database shutdown error:',
          closeError instanceof Error ? closeError.message : closeError,
        )
        // The pidfile stays; its dead PID makes it stale once this process exits.
        process.exit(1)
      }
      // Release the home only after the SQLite handle is closed.
      releasePidFile()
      process.exit(reason === 'update' ? UPDATE_EXIT_CODE : 0)
    })
    if ('closeAllConnections' in server) server.closeAllConnections()
    for (const socket of connections) socket.destroy()
  })
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
// The terminal that started it closed: stop as cleanly as for SIGTERM, pidfile included.
process.on('SIGHUP', () => shutdown('SIGHUP'))
