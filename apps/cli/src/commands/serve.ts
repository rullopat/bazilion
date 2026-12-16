import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_DAEMON_PORT } from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { ASKABLE_STDIO, askToStop } from '../../../daemon/src/lib/process-tree.ts'
import { describeInstall, updaterFor } from '../update.ts'

// A published build has dist/daemon.js beside dist/cli.js; a source checkout runs the .ts entry.
const bundledDaemonEntry = join(import.meta.dirname, 'daemon.js')
export const daemonEntry = existsSync(bundledDaemonEntry)
  ? bundledDaemonEntry
  : join(import.meta.dirname, '..', '..', '..', 'daemon', 'src', 'index.ts')

/** Arguments for `process.execPath`: a source `.ts` entry loads through tsx. */
export function nodeArgs(entry: string): string[] {
  return entry.endsWith('.ts') ? ['--import', import.meta.resolve('tsx/esm'), entry] : [entry]
}

export const serveCommand = defineCommand({
  meta: {
    name: 'serve',
    description: 'Start the daemon alone (the HTTP API), without the web UI',
  },
  args: {
    'daemon-port': {
      type: 'string',
      description: `Daemon port (default ${DEFAULT_DAEMON_PORT}), as for \`bazilion dashboard\``,
    },
    'daemon-host': {
      type: 'string',
      description:
        'Daemon host (default 127.0.0.1). Put a TLS proxy in front before binding 0.0.0.0',
    },
  },
  async run({ args }) {
    if (!existsSync(daemonEntry)) throw new Error(`bazilion daemon not found at ${daemonEntry}`)
    // The daemon alone is not started again after an update: it says how to update by hand.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      BAZILION_UPDATER: JSON.stringify(updaterFor(describeInstall(), false)),
    }
    if (args['daemon-port']) env.BAZILION_DAEMON_PORT = args['daemon-port']
    if (args['daemon-host']) env.BAZILION_DAEMON_HOST = args['daemon-host']
    console.log("web UI: run 'bazilion dashboard' (it reuses this daemon)")

    // The daemon prints its own startup log and handles SIGINT/SIGTERM; Ctrl+C reaches it
    // through the foreground process group (on Windows, the console), so this process only
    // forwards SIGTERM and waits.
    const proc = spawn(process.execPath, nodeArgs(daemonEntry), { env, stdio: ASKABLE_STDIO })
    let signalled = false
    process.on('SIGINT', () => {
      signalled = true
    })
    for (const signal of ['SIGTERM', 'SIGHUP'] as const) {
      process.on(signal, () => {
        signalled = true
        askToStop(proc)
      })
    }
    await new Promise<void>((resolve, reject) => {
      proc.on('error', reject)
      proc.on('close', (code) => {
        // A signalled stop exits 0, so a `pnpm tsx … serve` wrapper reports no failure.
        if (!signalled && code) process.exitCode = code
        resolve()
      })
    })
  },
})
