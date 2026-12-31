// Daemon entry point. Reads BAZILION_DAEMON_HOST/BAZILION_DAEMON_PORT env, boots the Hono app, and waits on
// SIGINT/SIGTERM/SIGHUP for shutdown.
//
// This process is the single owner of `~/.bazilion`. The web app, CLI, and
// remote clients all talk to it over HTTP.

import { rmSync, writeSync } from 'node:fs'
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
  messageRepo,
  NewerDatabaseError,
  resolvePaths,
} from './core/index.ts'
import { removeFilesOfNoResult } from './core/repos/results.ts'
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
import { holdCutTurns } from './lib/cut-turns.ts'
import { claimDaemonPidFile } from './lib/daemon-liveness.ts'
import { stopDaemonWork } from './lib/daemon-stop.ts'
import { recoverJobs } from './lib/jobs.ts'
import { recoverMedia } from './lib/media/background.ts'
import { syncConversationsLater } from './lib/memory/conversations.ts'
import { closeMemory, startMemory } from './lib/memory/service.ts'
import { startNotifications } from './lib/notifications.ts'
import { onAskedToStop } from './lib/process-tree.ts'
import { startPushNotifier } from './lib/push/notifier.ts'
import { startScheduledBackups } from './lib/scheduled-backup.ts'
import { startScheduler } from './lib/scheduler.ts'
import { startSummariesAhead } from './lib/summaries-ahead.ts'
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

// Every Team's memory is in the home's search index before the first turn
// (lib/memory/service.ts).
await startMemory(getCtx().db, resolvePaths())
// What the Agents' conversations said is read into it afterwards, in the background: a turn
// brings its own conversation up to date before it searches.
syncConversationsLater(getCtx().db, resolvePaths())

// Jobs a previous daemon left (their containers were removed above): stopped, and their Agents
// told when the scheduler next runs.
recoverJobs(resolvePaths())
// Videos and sounds a previous daemon was making, or had made but not told of: their Agents are
// told when the scheduler next runs.
recoverMedia(resolvePaths())
// What a daemon killed during a backup left in the temporary folder: the database and its token.
removeStaleBackupSnapshots(resolvePaths().home)
// Files a previous daemon's browsers were given by their path for their pages. Its own
// browsers ended with it, and so did its tabs in the owner's Chrome, but for those the owner took
// (Cancel on Chrome's debugging bar): what Chrome was to read for one of those goes with that
// (`giveFiles` in lib/browser/pool.ts).
rmSync(resolvePaths().browserUploadsDir, { recursive: true, force: true })
// Files a previous daemon's workers were copying for deliver_file, and the files of results that
// are gone: a save cut short, a removed Team's.
rmSync(resolvePaths().resultsIncomingDir, { recursive: true, force: true })
removeFilesOfNoResult(getCtx().db)
// Messages between Agents a previous daemon's turns were working on: those turns are gone, so the
// messages wait again and wake their recipients (lib/request-states.ts).
messageRepo.releaseAllWorking(getCtx().db)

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
  // The turns the last stop cut short hold their Agents again before anything else starts one,
  // and go on; what Agents had asked the owner waits for them as before (lib/cut-turns.ts).
  holdCutTurns()
  startSummariesAhead()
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
  // Turns, helpers, jobs, media, the scheduler, the follow-up queue and a scheduled backup being
  // written; once they have ended, browsers (the Agents' tabs in the owner's Chrome close too),
  // the link to Chrome and MCP servers (lib/daemon-stop.ts).
  const resourcesStop = stopDaemonWork(resolvePaths(), [queuePump, backupPump]).then(() =>
    // The memory index, once no turn uses it.
    closeMemory(getCtx().db).catch((error) =>
      console.error(
        'memory: closing the index failed:',
        error instanceof Error ? error.message : error,
      ),
    ),
  )
  console.log(
    reason === 'update'
      ? '\nbazilion daemon is stopping for the update…'
      : `\nbazilion daemon caught ${reason}, shutting down…`,
  )
  // Stop the telegram bot before HTTP server close, in parallel with the server's connection
  // drain: the long poll ends at once, and what the bot still had to post (a reply paced behind
  // others) goes out first, within the cap below. The DB stays open until process.exit so any
  // late watermark writes from the poll loop don't crash on a closed handle.
  const botStop = isTelegramBotRunning()
    ? stopTelegramBot({ finishSending: true }).catch((e) =>
        console.error('telegram: stop on shutdown failed:', e instanceof Error ? e.message : e),
      )
    : Promise.resolve()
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
// On Windows, where there is no SIGTERM, the dashboard asks the same through the IPC channel.
onAskedToStop(() => shutdown('SIGTERM'))
