// The Bazilion app on macOS: what `bazilion app install` writes. The builders run everywhere; the
// app itself is built on macOS only, with the system's osacompile and codesign, in a scratch
// folder. The installer's run on a Mac in CI starts the service and opens the app.

import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  appLayout,
  appScript,
  buildApp,
  DEFAULT_PORTS,
  installedPorts,
  launchAgentPlist,
  madeByBazilion,
  PORTS_CHOSEN,
  portFlags,
  portsToInstall,
  serviceEnvironment,
  servicePorts,
  writeService,
} from '../src/mac-app.ts'

const scratch = mkdtempSync(join(tmpdir(), 'baz-mac-app-'))
const realAgents = join(userInfo().homedir, 'Library', 'LaunchAgents')
const agentsBefore = existsSync(realAgents) ? readdirSync(realAgents) : []
// Every test runs with a scratch HOME, so nothing lands in the user's own Library (USERPROFILE is
// the home on Windows).
beforeEach(() => {
  vi.stubEnv('HOME', join(scratch, 'user'))
  vi.stubEnv('USERPROFILE', join(scratch, 'user'))
})
afterEach(() => vi.unstubAllEnvs())
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
  expect(existsSync(realAgents) ? readdirSync(realAgents) : []).toEqual(agentsBefore)
})

// Not on Windows: the home directory there is USERPROFILE's, and the app is macOS's.
test.skipIf(process.platform === 'win32')(
  'the default home has the plain service; another home, or HOME, keeps to itself',
  () => {
    const own = appLayout(join(userInfo().homedir, '.bazilion'))
    expect(own.label).toBe('com.bazilion.dashboard')
    expect(own.customHome).toBe(false)
    const other = appLayout(join(scratch, 'home'), join(scratch, 'Apps'))
    expect(other.label).toMatch(/^com\.bazilion\.dashboard\.[0-9a-f]{10}$/)
    expect(other.customHome).toBe(true)
    expect(other.app).toBe(join(scratch, 'Apps', 'Bazilion.app'))
    expect(appLayout(join(scratch, 'home')).label).toBe(other.label)
    expect(appLayout(join(scratch, 'elsewhere')).label).not.toBe(other.label)

    // A scratch HOME (every test here has one) keeps the service file, the log and the app inside it.
    expect(homedir()).toBe(join(scratch, 'user'))
    const kept = appLayout(join(scratch, 'home'))
    expect(kept.customUserHome).toBe(true)
    expect(kept.plist).toBe(join(scratch, 'user', 'Library', 'LaunchAgents', `${kept.label}.plist`))
    expect(kept.log.startsWith(join(scratch, 'user', 'Library', 'Logs', 'Bazilion'))).toBe(true)
    expect(kept.app).toBe(join(scratch, 'user', 'Applications', 'Bazilion.app'))
    const env = serviceEnvironment(kept)
    expect(env.HOME).toBe(join(scratch, 'user'))
    expect(env.BAZILION_HOME).toBe(kept.home)
    expect(env.PATH?.split(':')[0]).toBe(join(process.execPath, '..'))
  },
)

test('the service runs the dashboard from login on, restarts it when it fails, and says its ports', () => {
  const layout = appLayout(join(scratch, 'home'), join(scratch, 'Apps'))
  const plist = launchAgentPlist({
    label: layout.label,
    command: [
      '/opt/node & co/bin/node',
      '/x/cli.js',
      'dashboard',
      '--no-open',
      '--port',
      '4422',
      '--daemon-port',
      '4421',
    ],
    env: { PATH: '/a:/b', BAZILION_HOME: '/h <1>' },
    log: '/l/x.log',
    workingDirectory: '/w',
  })
  expect(plist).toContain(`<string>${layout.label}</string>`)
  expect(plist).toContain('<string>/opt/node &amp; co/bin/node</string>')
  expect(plist).toContain('<string>/h &lt;1&gt;</string>')
  expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/)
  expect(plist).toMatch(/<key>SuccessfulExit<\/key>\s*<false\/>/)
  // A minute to stop, as the Linux service gets: the daemon lets its turns settle first.
  expect(plist).toMatch(/<key>ExitTimeOut<\/key>\s*<integer>60<\/integer>/)
  mkdirSync(join(layout.plist, '..'), { recursive: true })
  writeFileSync(layout.plist, plist)
  expect(installedPorts(layout)?.named).toEqual({ web: '4422', daemon: '4421' })
  if (process.platform === 'darwin') {
    const lint = spawnSync('/usr/bin/plutil', ['-lint', layout.plist], { encoding: 'utf8' })
    expect(lint.stdout).toContain('OK')
  }
})

test('a service on the default ports names none, and follows the defaults when they change', () => {
  const layout = appLayout(join(scratch, 'home'), join(scratch, 'Apps'))
  expect(DEFAULT_PORTS).toEqual({ web: '22945', daemon: '22946' })
  writeService(layout, DEFAULT_PORTS)
  expect(readFileSync(layout.plist, 'utf8')).not.toMatch(/--(daemon-)?port/)
  expect(installedPorts(layout)?.named).toEqual({})
  expect(servicePorts({})).toEqual(DEFAULT_PORTS)
  // A port that was chosen is named, the other one left to the default.
  writeService(layout, { web: '8800', daemon: DEFAULT_PORTS.daemon })
  expect(installedPorts(layout)?.named).toEqual({ web: '8800' })
  expect(servicePorts({ web: '8800' })).toEqual({ web: '8800', daemon: '22946' })
  expect(portFlags({ web: '8800', daemon: '9900' })).toEqual([
    '--port',
    '8800',
    '--daemon-port',
    '9900',
  ])
})

test('installing again keeps the ports chosen, and moves a service on the defaults of before 0.73.0', () => {
  const layout = appLayout(join(scratch, 'home'), join(scratch, 'Apps'))
  // What is given wins; then what the service file chose; then the defaults.
  expect(portsToInstall({ web: '7000' }, { web: '8800', daemon: '9900' })).toEqual({
    web: '7000',
    daemon: '9900',
  })
  expect(portsToInstall({}, { web: '8800' })).toEqual({ web: '8800', daemon: '22946' })
  expect(portsToInstall({}, {})).toEqual(DEFAULT_PORTS)

  // Before 0.73.0 every file named its ports, the defaults of then included: those were no
  // choice. The service runs on them until it is installed again.
  const before = (web: string, daemon: string) =>
    writeFileSync(
      layout.plist,
      launchAgentPlist({
        label: layout.label,
        command: [
          '/n',
          '/cli.js',
          'dashboard',
          '--no-open',
          '--port',
          web,
          '--daemon-port',
          daemon,
        ],
        env: {},
        log: '/l',
        workingDirectory: '/w',
      }).replace(PORTS_CHOSEN, ''),
    )
  mkdirSync(join(layout.plist, '..'), { recursive: true })
  before('4322', '4321')
  expect(installedPorts(layout)).toEqual({ named: { web: '4322', daemon: '4321' }, chosen: {} })
  before('8800', '4321')
  expect(installedPorts(layout)?.chosen).toEqual({ web: '8800', daemon: '4321' })
  // Since then a file names only ports chosen, so the same two chosen again are kept.
  writeService(layout, { web: '4322', daemon: '4321' })
  expect(installedPorts(layout)?.chosen).toEqual({ web: '4322', daemon: '4321' })
})

test("the app's script quotes paths for the shell and for AppleScript", () => {
  const script = appScript(["/Users/a b/it's/node", '/x/cli.js', 'open'], {
    BAZILION_HOME: '/h "q"',
  })
  expect(script).toContain(
    `do shell script "BAZILION_HOME='/h \\"q\\"' '/Users/a b/it'\\\\''s/node' '/x/cli.js' 'open'"`,
  )
  expect(script).toContain('display dialog message')
})

test.skipIf(process.platform !== 'darwin')(
  'the app is built, sealed for this Mac, and replaced only when Bazilion made it',
  { timeout: 60_000 },
  () => {
    const layout = appLayout(join(scratch, 'home'), join(scratch, 'Built'))
    const script = appScript(['/usr/bin/true'], {})
    buildApp(layout, script)
    expect(madeByBazilion(layout.app)).toBe(true)
    const marker = JSON.parse(
      readFileSync(join(layout.app, 'Contents', 'Resources', 'bazilion-app.json'), 'utf8'),
    )
    expect(marker).toEqual({ label: layout.label, home: layout.home })
    const verify = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', layout.app], {
      encoding: 'utf8',
    })
    expect(verify.status, verify.stderr).toBe(0)
    const decompiled = spawnSync(
      '/usr/bin/osadecompile',
      [join(layout.app, 'Contents', 'Resources', 'Scripts', 'main.scpt')],
      { encoding: 'utf8' },
    )
    expect(decompiled.stdout).toContain(`do shell script "'/usr/bin/true'"`)
    // Made again over its own app; nothing is left beside it.
    buildApp(layout, script)
    expect(spawnSync('ls', ['-A', layout.applications], { encoding: 'utf8' }).stdout.trim()).toBe(
      'Bazilion.app',
    )

    const stranger = appLayout(join(scratch, 'home'), join(scratch, 'Stranger'))
    mkdirSync(join(stranger.app, 'Contents'), { recursive: true })
    expect(() => buildApp(stranger, script)).toThrow('was not made by Bazilion')
  },
)
