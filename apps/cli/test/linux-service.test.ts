// Bazilion in the background on Linux: what `bazilion service install` writes. The builders run
// everywhere; the service itself is started by the installer's run on Linux in CI, where systemd
// runs services for the user.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest'
import { serviceLayout, serviceUnit, unitPorts, writeUnit } from '../src/linux-service.ts'
import { DEFAULT_PORTS, serviceEnvironment } from '../src/mac-app.ts'

const scratch = mkdtempSync(join(tmpdir(), 'baz-linux-service-'))
// Every test runs with a scratch HOME, so nothing lands in the user's own configuration.
beforeEach(() => {
  vi.stubEnv('HOME', join(scratch, 'user'))
  vi.stubEnv('XDG_RUNTIME_DIR', join(scratch, 'run'))
  vi.stubEnv('XDG_CONFIG_HOME', undefined)
  vi.stubEnv('npm_config_registry', undefined)
})
afterEach(() => vi.unstubAllEnvs())
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

test('the default home has the plain service; another home has one of its own', () => {
  // The user's own HOME: the unit is in their configuration, and starts at login.
  vi.stubEnv('HOME', userInfo().homedir)
  const own = serviceLayout(join(userInfo().homedir, '.bazilion'))
  expect(own).toMatchObject({
    unit: 'bazilion.service',
    customHome: false,
    customUserHome: false,
    atLogin: true,
    file: join(userInfo().homedir, '.config', 'systemd', 'user', 'bazilion.service'),
  })
  vi.stubEnv('XDG_CONFIG_HOME', join(scratch, 'config'))
  expect(serviceLayout(join(userInfo().homedir, '.bazilion')).file).toBe(
    join(scratch, 'config', 'systemd', 'user', 'bazilion.service'),
  )
  const other = serviceLayout(join(scratch, 'home'))
  expect(other.unit).toMatch(/^bazilion-[0-9a-f]{10}\.service$/)
  expect(other.customHome).toBe(true)
  expect(serviceLayout(join(scratch, 'home')).unit).toBe(other.unit)
  expect(serviceLayout(join(scratch, 'elsewhere')).unit).not.toBe(other.unit)
})

// Not on Windows: the home directory there is USERPROFILE's, and the service is Linux's.
test.skipIf(process.platform === 'win32')(
  'a scratch HOME keeps its unit where a restart of the computer forgets it',
  () => {
    expect(homedir()).toBe(join(scratch, 'user'))
    const kept = serviceLayout(join(scratch, 'home'))
    expect(kept).toMatchObject({
      customUserHome: true,
      atLogin: false,
      file: join(scratch, 'run', 'systemd', 'user', kept.unit),
    })
    const env = serviceEnvironment(kept)
    expect(env.HOME).toBe(join(scratch, 'user'))
    expect(env.BAZILION_HOME).toBe(kept.home)
    expect(env.PATH?.split(':')[0]).toBe(join(process.execPath, '..'))
    expect(env).not.toHaveProperty('npm_config_registry')
    // The registry the installing shell names is the one updates are looked for in.
    vi.stubEnv('npm_config_registry', 'https://npm.example.test/')
    expect(serviceEnvironment(kept).npm_config_registry).toBe('https://npm.example.test/')
  },
)

test('the unit runs the dashboard, again when it fails, with every word as it was given', () => {
  const unit = serviceUnit({
    command: ['/opt/my node/bin/node', '/opt/100% "mine"/cli.js', 'dashboard', '--port', '4322'],
    env: { PATH: '/usr/bin:/bin', BAZILION_HOME: '/home/me/50% $HOME' },
    workingDirectory: '/home/me',
  })
  expect(unit).toContain(
    'ExecStart="/opt/my node/bin/node" "/opt/100%% \\"mine\\"/cli.js" "dashboard" "--port" "4322"\n',
  )
  // In a setting a dollar is a dollar; in a command it would start a variable.
  expect(unit).toContain('Environment="BAZILION_HOME=/home/me/50%% $HOME"\n')
  expect(
    serviceUnit({ command: ['/bin/echo', '$HOME'], env: {}, workingDirectory: '/' }),
  ).toContain('ExecStart="/bin/echo" "$$HOME"')
  expect(unit).toContain('Restart=on-failure')
  expect(unit).toContain('TimeoutStopSec=60')
  expect(unit).toContain('WantedBy=default.target')
  expect(unit).toContain('WorkingDirectory=/home/me\n')
})

test('the unit that was written says which ports the dashboard is on', () => {
  const layout = serviceLayout(join(scratch, 'home'))
  expect(unitPorts(layout)).toBeNull()
  mkdirSync(join(scratch, 'run'), { recursive: true })
  writeUnit(layout, { web: '5322', daemon: '5321' })
  expect(unitPorts(layout)?.named).toEqual({ web: '5322', daemon: '5321' })
  // The defaults are not named, so that the service follows them.
  writeUnit(layout, DEFAULT_PORTS)
  expect(unitPorts(layout)?.named).toEqual({})
})
