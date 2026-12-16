// The launcher against fake browser executables (shell scripts): what the child
// is given, what a failed start reports, and the profile it prepares. The real
// browser is exercised by browser-live.test.ts.

import { spawn } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test, vi } from 'vitest'
import { launchBrowser } from '../../src/lib/browser/launch.ts'
import { expectMode } from '../expect-mode.ts'

// Not on Windows: the browsers they start are shell scripts, and a browser there ends with the
// daemon (lib/process-tree.ts).
const posix = test.skipIf(process.platform === 'win32')

const root = mkdtempSync(join(tmpdir(), 'baz-browser-launch-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function fakeBrowser(name: string, body: string): string {
  const path = join(root, name)
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}

posix('the child gets the profile, the proxy and a scrubbed environment', async () => {
  const dir = join(root, 'agent-env')
  const out = join(root, 'env-out')
  const executablePath = fakeBrowser(
    'record.sh',
    `printf '%s\\n' "$@" > ${out}.args; env > ${out}.env; exit 3`,
  )
  process.env.BAZILION_TEST_SECRET = 'must-not-leak'
  try {
    await expect(
      launchBrowser({ executablePath, dir, headless: true, proxyUrl: 'http://127.0.0.1:9' }),
    ).rejects.toThrow(/exited during startup \(exit code 3\)/)
  } finally {
    delete process.env.BAZILION_TEST_SECRET
  }
  const args = readFileSync(`${out}.args`, 'utf8').trim().split('\n')
  expect(args).toEqual(
    expect.arrayContaining([
      '--remote-debugging-pipe',
      `--user-data-dir=${join(dir, 'user-data')}`,
      '--headless=new',
      '--proxy-server=http://127.0.0.1:9',
      '--proxy-bypass-list=<-loopback>',
      '--disable-quic',
      'about:blank',
    ]),
  )
  // It is driven over a pipe: a debugging port would answer every user of this computer.
  expect(args.filter((arg) => arg.startsWith('--remote-debugging'))).toEqual([
    '--remote-debugging-pipe',
  ])
  const env = readFileSync(`${out}.env`, 'utf8')
  expect(env).toContain(`HOME=${join(dir, 'home')}`)
  expect(env).not.toContain('must-not-leak')
  expect(env).not.toMatch(/^DISPLAY=/m)
  // The address of the bridge to that pipe, and the secret in it, stay in the daemon.
  for (const given of [args.join('\n'), env]) {
    expect(given).not.toMatch(/wss?:\/\//)
    expect(given).not.toMatch(/[0-9a-f]{64}/)
  }
})

test('an executable that cannot be run says so', async () => {
  await expect(
    launchBrowser({
      executablePath: join(root, 'no-such-browser'),
      dir: join(root, 'agent-missing'),
      headless: true,
    }),
  ).rejects.toThrow(/could not run .*no-such-browser \(.*ENOENT/)
})

posix('a browser that closes its pipe and stays is reported, and does not stay', async () => {
  const out = join(root, 'pipe-closed-pid')
  const executablePath = fakeBrowser(
    'no-pipe.sh',
    `echo $$ > ${out}; echo "no pipe for you" >&2; exec 3<&- 4>&-; sleep 60`,
  )
  await expect(
    launchBrowser({ executablePath, dir: join(root, 'agent-no-pipe'), headless: true }),
  ).rejects.toThrow(/closed its debugging pipe during startup:\nno pipe for you/)
  const pid = Number(readFileSync(out, 'utf8'))
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow())
})

test('a browser that answers and then goes: the failure does not name the address of the bridge', async () => {
  // It answers the first message, as a browser that is up does, and exits at the second one,
  // which is Playwright's: the error Playwright raises names the address it was attached to.
  const script = join(root, 'answers-once.cjs')
  writeFileSync(
    script,
    `const fs = require('node:fs')
let data = ''
let seen = 0
fs.createReadStream(null, { fd: 3 }).on('data', (chunk) => {
  data += chunk
  for (let end = data.indexOf('\\0'); end !== -1; end = data.indexOf('\\0')) {
    const message = JSON.parse(data.slice(0, end))
    data = data.slice(end + 1)
    if (++seen > 1) process.exit(5)
    fs.writeSync(4, JSON.stringify({ id: message.id, result: {} }) + '\\0')
  }
})
`,
  )
  const executablePath = fakeBrowser('answers-once.sh', `exec "${process.execPath}" "${script}"`)
  const failure = await launchBrowser({
    executablePath,
    dir: join(root, 'agent-answers-once'),
    headless: true,
  }).then(
    () => null,
    (error: Error) => error,
  )
  expect(failure).toBeInstanceOf(Error)
  expect(failure?.message).not.toMatch(/[0-9a-f]{64}/)
  expect(failure?.message).not.toMatch(/wss?:\/\/127\.0\.0\.1/)
  expect(failure?.stack ?? '').not.toMatch(/[0-9a-f]{64}/)
})

/** True once `pid` is gone (or a zombie waiting to be reaped). */
function isGone(pid: number): boolean {
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.startsWith('Z') ?? true
  } catch {
    return true
  }
}

posix('a helper the browser started dies with it', async () => {
  const out = join(root, 'helper-pid')
  const executablePath = fakeBrowser('helper.sh', `sleep 60 & echo $! > ${out}; exit 4`)
  await expect(
    launchBrowser({ executablePath, dir: join(root, 'agent-helper'), headless: true }),
  ).rejects.toThrow(/exit code 4/)
  const helper = Number(readFileSync(out, 'utf8'))
  await vi.waitFor(() => expect(isGone(helper)).toBe(true))
})

posix('a browser that exits during startup fails with its own stderr', async () => {
  const executablePath = fakeBrowser(
    'no-display.sh',
    'echo "ERROR: Missing X server or $DISPLAY" >&2; exit 1',
  )
  await expect(
    launchBrowser({ executablePath, dir: join(root, 'agent-fail'), headless: false }),
  ).rejects.toThrow(/exited during startup \(exit code 1\):\nERROR: Missing X server/)
})

test('the profile is private and set to open a blank tab, keeping other preferences', async () => {
  const dir = join(root, 'agent-prefs')
  mkdirSync(join(dir, 'user-data', 'Default'), { recursive: true })
  writeFileSync(
    join(dir, 'user-data', 'Default', 'Preferences'),
    JSON.stringify({ intl: { accept_languages: 'it' }, profile: { name: 'Baziu' } }),
  )
  const executablePath = fakeBrowser('exit.sh', 'exit 0')
  await expect(launchBrowser({ executablePath, dir, headless: true })).rejects.toThrow()
  expectMode(join(dir, 'home'), 0o700)
  const prefs = JSON.parse(readFileSync(join(dir, 'user-data', 'Default', 'Preferences'), 'utf8'))
  expect(prefs).toEqual({
    intl: { accept_languages: 'it' },
    profile: { name: 'Baziu', exit_type: 'Normal', exited_cleanly: true },
    session: { restore_on_startup: 5 },
  })
})

test('a new profile directory is created owner-only', async () => {
  const dir = join(root, 'agent-new')
  const executablePath = fakeBrowser('exit-new.sh', 'exit 0')
  await expect(launchBrowser({ executablePath, dir, headless: true })).rejects.toThrow()
  for (const created of [dir, join(dir, 'user-data'), join(dir, 'home')]) {
    expectMode(created, 0o700)
  }
})

posix('a browser left running on the profile by a dead daemon is killed first', async () => {
  const dir = join(root, 'agent-orphan')
  const userDataDir = join(dir, 'user-data')
  mkdirSync(userDataDir, { recursive: true })
  // Stands in for the orphaned browser: a long-lived process whose argv names the profile.
  const orphan = spawn(
    'sh',
    ['-c', 'echo up; sleep 60; :', 'sh', `--user-data-dir=${userDataDir}`],
    {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  )
  const exited = new Promise((resolve) => orphan.once('exit', resolve))
  // It has been running for a while, as a browser a daemon left has: just after a process
  // starts, Linux still shows no command line for it (1 or 2 in 3,000 on a busy CI runner), and
  // the check that it runs on this profile would then leave it alone.
  await new Promise((resolve, reject) => {
    orphan.stdout?.once('data', resolve)
    orphan.once('error', reject)
  })
  symlinkSync(`${hostname()}-${orphan.pid}`, join(userDataDir, 'SingletonLock'))
  const executablePath = fakeBrowser('exit-again.sh', 'exit 0')
  await expect(launchBrowser({ executablePath, dir, headless: true })).rejects.toThrow()
  await expect(exited).resolves.toBeDefined()
})
