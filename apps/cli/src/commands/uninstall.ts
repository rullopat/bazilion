import { existsSync, lstatSync, readdirSync, rmdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { UPDATE_FILE } from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { removeTeamsDir } from '../../../daemon/src/core/team/slot.ts'
import {
  assertDaemonStopped,
  DAEMON_PID_FILE,
  DAEMON_PORT_FILE,
} from '../../../daemon/src/lib/daemon-liveness.ts'
import { askFirst, yesFlag } from '../command-helpers.ts'
import { serviceLayout } from '../linux-service.ts'
import { appLayout } from '../mac-app.ts'
import { canonicalPath, requestedHome } from '../paths.ts'

// The reset deletes these and keeps installed skills; --all deletes the skills too.
const RESET_ENTRIES = [
  'profiles',
  'agents',
  'teams',
  // Every Team's memory (from 0.92.0 in the home rather than in the Team's folder).
  'memory',
  // Saved results: the files Agents delivered (BAZ-129).
  'results',
  'browsers',
  'upgrades',
  // Bazilion's extension for Chrome: written again at the next start, with the home's new key.
  'chrome-extension',
  UPDATE_FILE,
  DAEMON_PID_FILE,
  DAEMON_PORT_FILE,
  'bazilion.db-wal',
  'bazilion.db-shm',
  'bazilion.db-journal',
  'bazilion.db',
  'auth.json',
]
const ALL_ENTRIES = [...RESET_ENTRIES, 'skills']

/**
 * Refuse to delete a folder that is not a Bazilion home: your home directory, or a folder given
 * by mistake, which has no bazilion.db and holds what Bazilion never puts in a home.
 */
export function assertBazilionHome(home: string, doing: string): void {
  if (home === canonicalPath(homedir())) {
    throw new Error(
      `refusing to ${doing} your home directory ${home}; delete Bazilion's files by hand`,
    )
  }
  const unmanaged = readdirSync(home).filter((entry) => !ALL_ENTRIES.includes(entry))
  if (!existsSync(join(home, 'bazilion.db')) && unmanaged.length > 0) {
    throw new Error(
      `${home} is not a Bazilion home: no bazilion.db, and it holds ${unmanaged.join(', ')}`,
    )
  }
}

export const uninstallCommand = defineCommand({
  meta: {
    name: 'uninstall',
    description: 'Delete the Bazilion data in ~/.bazilion (or BAZILION_HOME)',
  },
  args: {
    home: { type: 'string', description: 'Uninstall this home instead of BAZILION_HOME' },
    yes: yesFlag,
    all: { type: 'boolean', description: 'Also delete installed skills, then the emptied home' },
  },
  async run({ args }) {
    const requested = requestedHome(args.home)
    const home = canonicalPath(requested)
    if (!existsSync(home)) {
      console.log(`nothing to remove: ${home} does not exist`)
      return
    }
    assertBazilionHome(home, 'uninstall')
    // The Bazilion app's service would start the daemon again: it goes first.
    if (process.platform === 'darwin' && existsSync(appLayout(home).plist)) {
      throw new Error(
        'Bazilion runs in the background as the Bazilion app: remove it first with `bazilion app remove`, then run this again',
      )
    }
    if (process.platform === 'linux' && existsSync(serviceLayout(home).file)) {
      throw new Error(
        'Bazilion runs in the background as a service: remove it first with `bazilion service remove`, then run this again',
      )
    }
    assertDaemonStopped(home)

    const scope = args.all
      ? `all Bazilion data in ${home}, installed skills included`
      : `the database, auth.json, profiles, Agents, Teams and browser profiles in ${home}`
    if (!(await askFirst(args.yes, `delete ${scope}?`))) return console.log('nothing was changed')
    // Again: a daemon may have started while the question was open.
    assertDaemonStopped(home)
    for (const entry of args.all ? ALL_ENTRIES : RESET_ENTRIES) {
      // Linked Teams' folders are links: each goes alone, never what it leads to.
      if (entry === 'teams') removeTeamsDir(join(home, entry))
      else rmSync(join(home, entry), { recursive: true, force: true })
    }
    if (!args.all) {
      console.log(`reset ${home}; installed skills are kept`)
      console.log('run `bazilion dashboard` to start again with a fresh database and auth.json')
      return
    }
    const left = readdirSync(home).sort()
    if (left.length > 0) {
      console.log(`removed the Bazilion data; kept ${home}, which also holds ${left.join(', ')}`)
    } else if (lstatSync(requested).isSymbolicLink()) {
      // Deleting the link's target would leave BAZILION_HOME dangling.
      console.log(`emptied ${home}`)
    } else {
      rmdirSync(home)
      console.log(`removed ${home}`)
    }
  },
})
