import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import {
  assertDaemonStopped,
  claimDaemonPidFile,
  DAEMON_PID_FILE,
  DAEMON_PORT_FILE,
  runningDaemonPid,
  runningDaemonPort,
} from '../../src/lib/daemon-liveness.ts'

let home: string
let pidfile: string
beforeEach(() => {
  home = join(mkdtempSync(join(tmpdir(), 'bazilion-pidfile-')), 'home')
  pidfile = join(home, DAEMON_PID_FILE)
})
afterEach(() => rmSync(join(home, '..'), { recursive: true, force: true }))

function exitedProcessId(): number {
  const result = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {
    encoding: 'utf8',
  })
  return Number.parseInt(result.stdout, 10)
}

test('the daemon claims a home with a pidfile and releases it on shutdown', () => {
  expect(runningDaemonPid(home)).toBeNull()
  const release = claimDaemonPidFile(home)
  expect(readFileSync(pidfile, 'utf8')).toBe(`${process.pid}\n`)
  release()
  expect(existsSync(pidfile)).toBe(false)
})

test('a pidfile naming another live process refuses a second daemon, restore and uninstall', async () => {
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  const exited = new Promise((resolve) => other.once('close', resolve))
  try {
    mkdirSync(home)
    writeFileSync(pidfile, `${other.pid}\n`)
    expect(runningDaemonPid(home)).toBe(other.pid)
    expect(() => claimDaemonPidFile(home)).toThrow(
      `a bazilion daemon (pid ${other.pid}) is running`,
    )
    expect(() => assertDaemonStopped(home)).toThrow(`if none is running, delete ${pidfile}`)
    expect(readFileSync(pidfile, 'utf8')).toBe(`${other.pid}\n`)
  } finally {
    other.kill('SIGKILL')
    await exited
  }
})

test('a pidfile left before a restart, its number now another program, is stale', async () => {
  // What a reboot leaves: the pidfile is older than the process that now has its number.
  const started = async (...args: string[]) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', ...args], {
      stdio: 'ignore',
    })
    await new Promise((resolve) => child.once('spawn', resolve))
    return child
  }
  // Another program: on Windows, where a Node.js is taken for the daemon, not a Node.js.
  const other =
    process.platform === 'win32'
      ? spawn(
          join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'PING.EXE'),
          ['-n', '600', '127.0.0.1'],
          { stdio: 'ignore' },
        )
      : await started()
  if (process.platform === 'win32') await new Promise((resolve) => other.once('spawn', resolve))
  const daemon = await started('bazilion-daemon')
  try {
    mkdirSync(home)
    const anHourAgo = new Date(Date.now() - 3_600_000)
    writeFileSync(pidfile, `${other.pid}\n`)
    utimesSync(pidfile, anHourAgo, anHourAgo)
    expect(runningDaemonPid(home)).toBeNull()
    expect(() => assertDaemonStopped(home)).not.toThrow()
    // A Bazilion is never taken for another program, whatever the clock said.
    writeFileSync(pidfile, `${daemon.pid}\n`)
    utimesSync(pidfile, anHourAgo, anHourAgo)
    expect(runningDaemonPid(home)).toBe(daemon.pid)
  } finally {
    for (const child of [other, daemon]) child.kill('SIGKILL')
  }
})

test.each([
  ['names a process that has exited', () => `${exitedProcessId()}\n`],
  ['is not a PID', () => 'garbage'],
  ['names this process, its PID reused after a reboot', () => `${process.pid}\n`],
])('a pidfile that %s is stale and replaced', (_name, content) => {
  mkdirSync(home)
  writeFileSync(pidfile, content())
  expect(runningDaemonPid(home)).toBeNull()
  expect(() => assertDaemonStopped(home)).not.toThrow()
  const release = claimDaemonPidFile(home)
  expect(readFileSync(pidfile, 'utf8')).toBe(`${process.pid}\n`)
  release()
  expect(existsSync(pidfile)).toBe(false)
})

test('a port file beside the pidfile says where the daemon listens, while it runs', async () => {
  const portfile = join(home, DAEMON_PORT_FILE)
  const release = claimDaemonPidFile(home, 22946)
  // The pidfile holds the PID alone, as scripts that read it expect.
  expect(readFileSync(pidfile, 'utf8')).toBe(`${process.pid}\n`)
  expect(readFileSync(portfile, 'utf8')).toBe(`${process.pid} 22946\n`)
  release()
  expect(existsSync(pidfile)).toBe(false)
  expect(existsSync(portfile)).toBe(false)
  // A daemon on a port the system picks leaves none, and removes one a dead daemon left.
  writeFileSync(portfile, '1 5000\n')
  const releasePicked = claimDaemonPidFile(home)
  expect(existsSync(portfile)).toBe(false)
  releasePicked()

  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  const exited = new Promise((resolve) => other.once('close', resolve))
  try {
    writeFileSync(pidfile, `${other.pid}\n`)
    writeFileSync(portfile, `${other.pid} 5123\n`)
    expect(runningDaemonPort(home)).toBe(5123)
    writeFileSync(portfile, `${other.pid} 80a\n`)
    expect(runningDaemonPort(home)).toBeNull()
    // Left by another daemon, which died without removing it: a release that writes none (after
    // a downgrade) holds the home now.
    writeFileSync(portfile, `${exitedProcessId()} 5123\n`)
    expect(runningDaemonPort(home)).toBeNull()
    // A daemon from before 0.73.0 writes none.
    rmSync(portfile)
    expect(runningDaemonPort(home)).toBeNull()
  } finally {
    other.kill('SIGKILL')
    await exited
  }
  // A daemon that has gone says nothing about where it listened.
  const gone = exitedProcessId()
  writeFileSync(pidfile, `${gone}\n`)
  writeFileSync(portfile, `${gone} 5123\n`)
  expect(runningDaemonPort(home)).toBeNull()
})

test('release leaves a pidfile that another daemon wrote', () => {
  const release = claimDaemonPidFile(home)
  writeFileSync(pidfile, '4242\n')
  release()
  expect(readFileSync(pidfile, 'utf8')).toBe('4242\n')
})
