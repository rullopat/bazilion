import { existsSync } from 'node:fs'
import { defineCommand } from 'citty'
import { runningDaemonPort } from '../../../daemon/src/lib/daemon-liveness.ts'
import { ensureUnitStarted, serviceLayout, unitPorts } from '../linux-service.ts'
import { appLayout, DEFAULT_PORTS, installedPorts, servicePorts, startService } from '../mac-app.ts'
import { requestedHome } from '../paths.ts'
import { openBrowser, signIn } from '../sign-in.ts'
import { responds, waitFor } from './dashboard.ts'

/** A first start after an install or a restart reads a cold disk: give it time. */
const START_MS = 120_000

async function healthy(daemonUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${daemonUrl}/api/health`)
    return response.ok
  } catch {
    return false
  }
}

export const openCommand = defineCommand({
  meta: {
    name: 'open',
    description:
      'Open the dashboard in your browser, signed in; start the Bazilion app (macOS) or service (Linux) first when it is not running',
  },
  args: {
    port: {
      type: 'string',
      description: `Web UI port (default ${DEFAULT_PORTS.web}, or the service’s)`,
    },
    'daemon-port': {
      type: 'string',
      description: `Daemon port (default ${DEFAULT_PORTS.daemon}, or the service’s)`,
    },
    print: {
      type: 'boolean',
      description: 'Print the sign-in link instead of opening it (it works once, for 2 minutes)',
    },
  },
  async run({ args }) {
    // The background service of this home, when one is installed: the Bazilion app's on macOS
    // (`bazilion app install`), a systemd service on Linux (`bazilion service install`).
    const layout = process.platform === 'darwin' ? appLayout(requestedHome()) : null
    const app = layout && existsSync(layout.plist) ? layout : null
    const unitLayout = process.platform === 'linux' ? serviceLayout(requestedHome()) : null
    const unit = unitLayout && existsSync(unitLayout.file) ? unitLayout : null
    const ports = servicePorts(
      (app && installedPorts(app)?.named) ?? (unit && unitPorts(unit)?.named) ?? {},
    )
    const webUrl = `http://127.0.0.1:${args.port ?? ports.web}`
    const daemonUrl = `http://127.0.0.1:${args['daemon-port'] ?? ports.daemon}`

    if (!((await healthy(daemonUrl)) && (await responds(webUrl)))) {
      if (!app && !unit) {
        throw new Error(
          `Bazilion is not running at ${webUrl}. Start it with \`bazilion dashboard\`${
            process.platform === 'darwin'
              ? ', or install the Bazilion app: `bazilion app install`'
              : process.platform === 'linux'
                ? ', or have it run in the background: `bazilion service install`'
                : process.platform === 'win32'
                  ? ', or from the Start menu: Bazilion'
                  : ''
          }.`,
        )
      }
      if (app) await startService(app)
      else if (unit) ensureUnitStarted(unit)
      const said = app ? app.log : `journalctl --user -u ${unit?.unit}`
      try {
        await waitFor(`${daemonUrl}/api/health`, 'the Bazilion daemon', START_MS)
        await waitFor(webUrl, 'the Bazilion web UI', START_MS)
      } catch {
        throw new Error(
          `Bazilion did not start within ${START_MS / 60_000} minutes. What it said is in ${said}`,
        )
      }
    }

    // The token asks for the link: only the daemon of this home, on the port it says, gets it.
    if (runningDaemonPort(requestedHome()) !== Number(new URL(daemonUrl).port)) {
      throw new Error(
        `${daemonUrl} answers, but it is not the Bazilion of ${requestedHome()}: pass the ports it was started with (--port, --daemon-port).`,
      )
    }
    const target = await signIn(webUrl, daemonUrl)
    if (args.print) {
      console.log(target.url)
      return
    }
    // Without a link there is none to print either: the address, and the token to sign in with.
    const linked = target.expiresAt !== undefined
    const byHand = linked
      ? 'Open it yourself, with the link of `bazilion open --print`.'
      : 'Open it yourself, and sign in with the token of `bazilion token show-local`.'
    const opening = await openBrowser(target).catch((error: Error) => {
      throw new Error(`No browser could be started (${error.message}). ${byHand}`)
    })
    if ((await opening.ended) === 'unopened') {
      throw new Error(`No browser opened ${webUrl}${linked ? ' to sign in' : ''}. ${byHand}`)
    }
    console.log(`opened ${webUrl}${linked ? ', signed in' : ''}`)
  },
})
