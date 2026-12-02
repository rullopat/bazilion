import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { defineCommand } from 'citty'
import {
  lingers,
  removeUnit,
  serviceLayout,
  startUnit,
  unitPorts,
  unitState,
  userManagerRuns,
  writeUnit,
} from '../linux-service.ts'
import { DEFAULT_PORTS, portsToInstall, servicePorts } from '../mac-app.ts'
import { requestedHome } from '../paths.ts'
import { moved } from './app.ts'
import { responds, waitFor } from './dashboard.ts'

const START_MS = 120_000

function linuxOnly(): void {
  if (process.platform === 'darwin') {
    throw new Error('on macOS the background service comes with the app: `bazilion app install`')
  }
  if (process.platform !== 'linux') {
    throw new Error('the background service is for Linux; elsewhere, run `bazilion dashboard`')
  }
}

/** Shorten the user's home to ~ in what is printed. */
function shown(path: string): string {
  const home = homedir()
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

const installCmd = defineCommand({
  meta: {
    name: 'install',
    description:
      'Run Bazilion in the background from login on (Linux, systemd); again after moving the install',
  },
  args: {
    port: {
      type: 'string',
      description: `Web UI port (default ${DEFAULT_PORTS.web}, or the one chosen before)`,
    },
    'daemon-port': {
      type: 'string',
      description: `Daemon port (default ${DEFAULT_PORTS.daemon}, or the one chosen before)`,
    },
  },
  async run({ args }) {
    linuxOnly()
    if (!userManagerRuns()) {
      throw new Error(
        'systemd runs no services for this user here (`systemctl --user` does not answer); run `bazilion dashboard` instead',
      )
    }
    const layout = serviceLayout(requestedHome())
    const before = unitPorts(layout)
    const ports = portsToInstall(
      { web: args.port, daemon: args['daemon-port'] },
      before?.chosen ?? {},
    )
    // A Bazilion this service does not run, such as `bazilion dashboard` in a terminal, keeps
    // the ports: the service's dashboard then uses it and ends, and runs it at the next login.
    const elsewhere =
      !unitState(layout).active && (await responds(`http://127.0.0.1:${ports.daemon}/api/health`))
    writeUnit(layout, ports)
    startUnit(layout)
    const webUrl = `http://127.0.0.1:${ports.web}`
    try {
      await waitFor(`http://127.0.0.1:${ports.daemon}/api/health`, 'the daemon', START_MS)
      await waitFor(webUrl, 'the web UI', START_MS)
    } catch {
      throw new Error(`Bazilion did not start; what it said: journalctl --user -u ${layout.unit}`)
    }
    console.log(
      elsewhere
        ? `service:   ${layout.unit}; another Bazilion already runs on these ports (a terminal?), so this one starts when you next log in, or once that one has stopped and you run \`bazilion open\``
        : `service:   ${layout.unit}, running${layout.atLogin ? '; it starts again when you log in' : ''}`,
    )
    console.log(`dashboard: ${webUrl}`)
    console.log(`log:       journalctl --user -u ${layout.unit}`)
    const was = before && servicePorts(before.named).web
    if (was && was !== ports.web) console.log(moved(was))
    // On a server reached over SSH the user's services stop with the last session.
    if (layout.atLogin && lingers() === false) {
      console.log('')
      console.log(
        'It stops when you log out of this computer. To keep it running: loginctl enable-linger',
      )
    }
  },
})

const removeCmd = defineCommand({
  meta: {
    name: 'remove',
    description: 'Stop Bazilion running in the background and remove its service (keeps your data)',
  },
  async run() {
    linuxOnly()
    const layout = serviceLayout(requestedHome())
    console.log(
      removeUnit(layout)
        ? `removed the service ${layout.unit} (${shown(layout.file)})`
        : 'the service is not installed',
    )
    console.log(`your data in ${shown(layout.home)} is kept; \`bazilion uninstall\` deletes it`)
  },
})

const statusCmd = defineCommand({
  meta: {
    name: 'status',
    description: 'Whether the background service is installed and running (Linux)',
  },
  async run() {
    linuxOnly()
    const layout = serviceLayout(requestedHome())
    if (!existsSync(layout.file)) {
      console.log('not installed: `bazilion service install` adds it')
      return
    }
    const state = unitState(layout)
    const named = unitPorts(layout)?.named
    const web = named ? `http://127.0.0.1:${servicePorts(named).web}` : null
    console.log(
      `service:   ${layout.unit}, ${state.active ? `running${state.pid ? ` (pid ${state.pid})` : ''}` : 'not running'}`,
    )
    if (web) console.log(`dashboard: ${web}${(await responds(web)) ? '' : ' (not answering)'}`)
    console.log(`log:       journalctl --user -u ${layout.unit}`)
  },
})

export const serviceCommand = defineCommand({
  meta: {
    name: 'service',
    description: 'Bazilion in the background on Linux: a systemd service of yours',
  },
  subCommands: { install: installCmd, remove: removeCmd, status: statusCmd },
})
