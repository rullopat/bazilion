// Updating Bazilion (BAZ-113), the part `bazilion dashboard` carries out: which installs it can
// replace, the new release staged beside the running one and swapped in, the previous one (with
// its database) put back when the new one does not start, and an update that was cut short gone
// on with. npm is a script that stands in for it; the installer's run in CI
// (scripts/install-check.sh) updates a real install.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UpdateFile } from '@bazilion/api-types'
import { afterAll, beforeEach, expect, test, vi } from 'vitest'
import {
  carryOutUpdate,
  databaseCopies,
  describeInstall,
  type Install,
  manualCommand,
  putBack,
  putDatabaseBack,
  readUpdateFile,
  type Started,
  stageRelease,
  swapIn,
  tryRelease,
  type UpdateSteps,
  unfinishedUpdate,
  updaterFor,
  writeUpdateFile,
} from '../src/update.ts'

// Updates are carried out on Linux and macOS only: on Windows, in beta, the installer updates, so
// these fake installs are of npm's layout there, with shell scripts for npm.
const posix = test.skipIf(process.platform === 'win32')

const scratch = mkdtempSync(join(tmpdir(), 'baz-update-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

let root: string
let home: string
beforeEach(() => {
  root = mkdtempSync(join(scratch, 'case-'))
  home = join(root, 'home')
  mkdirSync(join(home, 'upgrades'), { recursive: true })
})

/**
 * An install as the one-line installer leaves it, of release `version`. Its npm installs a
 * package that says which release it is; `bazilion@0.0.0` fails, as a release that is not there.
 */
function installed(version: string): Install {
  const prefix = join(root, 'share')
  const bin = join(prefix, 'node', 'bin')
  const dist = join(prefix, 'lib', 'node_modules', 'bazilion', 'dist')
  mkdirSync(bin, { recursive: true })
  mkdirSync(dist, { recursive: true })
  writeFileSync(join(dist, 'cli.js'), version)
  writeFileSync(join(bin, 'node'), '')
  writeFileSync(
    join(bin, 'npm'),
    `#!/bin/sh
# install --global --prefix <prefix> --no-fund --no-audit --loglevel=error bazilion@<version>
prefix="$4"
version="\${8#bazilion@}"
if [ "$version" = 0.0.0 ]; then echo "npm error 404 no such release" >&2; exit 1; fi
# A download that takes long: it ends when npm is told to stop. The mark comes once it runs: a stop
# while the shell was still starting it could miss it, and it would hold npm's output for 30 s.
if [ "$version" = 9.9.9 ]; then sleep 30 & touch "$prefix.started"; wait $!; fi
# One whose stop starts a process that misses it, as one npm was starting as the stop came would:
# it holds npm's output open after npm has ended.
if [ "$version" = 9.9.8 ]; then trap 'sleep 30 & exit 143' TERM; sleep 30 & touch "$prefix.started"; wait $!; fi
mkdir -p "$prefix/lib/node_modules/bazilion/dist"
[ "$version" = 0.0.1 ] || printf '%s' "$version" > "$prefix/lib/node_modules/bazilion/dist/cli.js"
echo "added 1 package"
`,
  )
  chmodSync(join(bin, 'npm'), 0o755)
  return describeInstall(join(dist, 'cli.js'), join(bin, 'node'))
}

const runs = (install: Install) =>
  readFileSync(join(install.packageDir ?? '', 'dist', 'cli.js'), 'utf8')
const modules = (install: Install) =>
  readdirSync(join(install.prefix ?? '', 'lib', 'node_modules')).sort()
const request = (to: string): UpdateFile => ({
  from: '1.0.0',
  to,
  requestedAt: 1_000,
  state: 'requested',
})

/** Bazilion as started from the install: it answers unless the release that runs is `broken`. */
function starter(install: Install, broken: string[] = []) {
  const started: string[] = []
  let stopped = 0
  const start = (): Started => {
    const release = runs(install)
    started.push(release)
    return {
      answers: Promise.resolve(broken.includes(release) ? 'no' : 'yes'),
      tail: () => `${release} said why`,
      stop: async () => {
        stopped++
      },
    }
  }
  return { start, started, stopped: () => stopped }
}

/** What `bazilion dashboard` gives the update: nobody tells Bazilion to stop unless `stop` does. */
function steps(
  install: Install,
  start: () => Started,
  more: Partial<UpdateSteps<Started>> = {},
): UpdateSteps<Started> {
  return { home, install, start, say: () => {}, stop: new AbortController().signal, ...more }
}

posix(
  'an install is one the installer made, one of npm, a source checkout or something else',
  () => {
    const byInstaller = installed('1.0.0')
    expect(byInstaller).toMatchObject({
      kind: 'installer',
      prefix: join(root, 'share'),
      packageDir: join(root, 'share', 'lib', 'node_modules', 'bazilion'),
      npm: join(root, 'share', 'node', 'bin', 'npm'),
      blocked: null,
    })
    expect(manualCommand(byInstaller)).toBe('curl -fsSL https://bazilion.com/install.sh | bash')
    expect(updaterFor(byInstaller, true)).toEqual({
      inPlace: true,
      command: 'curl -fsSL https://bazilion.com/install.sh | bash',
      // The installer brings the Node.js a release needs; npm, below, does not.
      bringsNode: true,
    })
    // `bazilion serve` does not start Bazilion again: the daemon is told so.
    const served = updaterFor(byInstaller, false)
    expect(served.inPlace).toBe(false)
    expect(served.why).toContain('bazilion serve')
    expect(served.command).toBe('curl -fsSL https://bazilion.com/install.sh | bash')

    // npm install -g, with a Node.js that lives elsewhere and has npm beside it.
    const elsewhere = join(root, 'nodejs', 'bin')
    mkdirSync(elsewhere, { recursive: true })
    writeFileSync(join(elsewhere, 'npm'), '')
    const entry = join(byInstaller.packageDir ?? '', 'dist', 'cli.js')
    const byNpm = describeInstall(entry, join(elsewhere, 'node'))
    expect(byNpm).toMatchObject({ kind: 'npm', blocked: null, npm: join(elsewhere, 'npm') })
    expect(updaterFor(byNpm, true)).toEqual({
      inPlace: true,
      command: 'npm install -g bazilion@latest',
    })

    // No npm beside that Node.js: it cannot be replaced from here.
    const bare = describeInstall(entry, join(root, 'no-npm', 'bin', 'node'))
    expect(bare.blocked).toContain('no npm beside the Node.js')
    expect(updaterFor(bare, true)).toMatchObject({ inPlace: false })

    expect(describeInstall(join(root, 'repo', 'apps', 'cli', 'src', 'index.ts'))).toMatchObject({
      kind: 'source',
      packageDir: null,
    })
    // The built package inside the repository is a checkout too.
    const built = describeInstall(join(root, 'repo', 'apps', 'cli', 'dist', 'cli.js'))
    expect(built.kind).toBe('source')
    expect(updaterFor(built, true)).toEqual({
      inPlace: false,
      why: 'It runs from a source checkout: update it with git.',
    })
    const npx = describeInstall(
      join(root, '_npx', 'ab12', 'node_modules', 'bazilion', 'dist', 'cli.js'),
    )
    expect(npx.kind).toBe('other')
    expect(npx.blocked).toContain('update it the way you installed it')
  },
)

test("on Windows an install is read from npm's layout there, and is updated while stopped", () => {
  const prefix = join(root, 'windows')
  const packageDir = join(prefix, 'node_modules', 'bazilion')
  const entry = join(packageDir, 'dist', 'cli.js')
  const byInstaller = describeInstall(entry, join(prefix, 'node', 'node.exe'), 'win32')
  expect(byInstaller).toMatchObject({
    kind: 'installer',
    prefix,
    packageDir,
    npm: join(prefix, 'node', 'npm.cmd'),
  })
  expect(byInstaller.blocked).toContain('stop it, then update it as you installed it')
  expect(updaterFor(byInstaller, true).inPlace).toBe(false)
  expect(manualCommand(byInstaller, 'win32')).toBe(
    'powershell -c "irm https://bazilion.com/install.ps1 | iex"',
  )
  const byNpm = describeInstall(entry, join(root, 'nodejs', 'node.exe'), 'win32')
  expect(byNpm.kind).toBe('npm')
  expect(manualCommand(byNpm, 'win32')).toBe('npm install -g bazilion@latest')
})

test.skipIf(process.getuid?.() === 0 || process.platform === 'win32')(
  'an install in a folder that is not yours to write says so',
  () => {
    const install = installed('1.0.0')
    const folder = join(install.prefix ?? '', 'lib', 'node_modules')
    chmodSync(folder, 0o555)
    try {
      const refused = describeInstall(
        join(install.packageDir ?? '', 'dist', 'cli.js'),
        install.node,
      )
      expect(refused.blocked).toContain('cannot be written by you')
      expect(updaterFor(refused, true).inPlace).toBe(false)
    } finally {
      chmodSync(folder, 0o755)
    }
  },
)

posix(
  'a release is staged beside the running one, which a failed install leaves as it was',
  async () => {
    const install = installed('1.0.0')
    const failed = await stageRelease(install, '0.0.0')
    expect(failed).toEqual({ ok: false, said: 'npm error 404 no such release' })
    expect(runs(install)).toBe('1.0.0')
    expect(modules(install)).toEqual(['bazilion'])
    // A package without the CLI is not a release either.
    expect(await stageRelease(install, '0.0.1')).toEqual({
      ok: false,
      said: 'the package npm installed has no dist/cli.js',
    })
    expect(modules(install)).toEqual(['bazilion'])

    const staged = await stageRelease(install, '1.1.0')
    if (!staged.ok) throw new Error(staged.said)
    expect(runs(install)).toBe('1.0.0')
    swapIn(install, staged.dir)
    expect(runs(install)).toBe('1.1.0')
    // The previous release is kept until the new one has started.
    expect(modules(install)).toEqual(['.bazilion-previous', 'bazilion'])
  },
)

posix('an update that goes well leaves the new release running and says so', async () => {
  const install = installed('1.0.0')
  writeUpdateFile(home, request('1.1.0'))
  const bazilion = starter(install)
  const said: string[] = []
  // While the release starts, `update.json` says who carries the update out and which copies
  // of the database were there before.
  writeFileSync(join(home, 'upgrades', 'bazilion-schema-4-2026-01-01T00-00-00-000Z.db'), 'older')
  let meanwhile: UpdateFile | null = null
  const start = (): Started => {
    meanwhile = readUpdateFile(home)
    return bazilion.start()
  }
  await carryOutUpdate(steps(install, start, { say: (line) => said.push(line) }))

  expect(meanwhile).toMatchObject({
    state: 'starting',
    by: process.pid,
    copies: ['bazilion-schema-4-2026-01-01T00-00-00-000Z.db'],
  })
  expect(bazilion.started).toEqual(['1.1.0'])
  expect(runs(install)).toBe('1.1.0')
  expect(modules(install)).toEqual(['bazilion'])
  expect(readUpdateFile(home)).toEqual({
    from: '1.0.0',
    to: '1.1.0',
    requestedAt: 1_000,
    state: 'done',
    finishedAt: expect.any(Number),
    message: 'Bazilion was updated from 1.0.0 to 1.1.0.',
  })
  expect(said.at(-1)).toBe('update: Bazilion was updated from 1.0.0 to 1.1.0.')
})

posix('a release that cannot be installed leaves the running one, started again', async () => {
  const install = installed('1.0.0')
  writeUpdateFile(home, request('0.0.0'))
  const bazilion = starter(install)
  await carryOutUpdate(steps(install, bazilion.start))

  expect(bazilion.started).toEqual(['1.0.0'])
  expect(modules(install)).toEqual(['bazilion'])
  expect(readUpdateFile(home)).toMatchObject({
    state: 'failed',
    message: 'Bazilion 0.0.0 could not be installed, so 1.0.0 runs on.',
    detail: 'npm error 404 no such release',
  })
})

posix('a release that does not start is stopped, and the previous one is back', async () => {
  const install = installed('1.0.0')
  writeUpdateFile(home, request('1.1.0'))
  const bazilion = starter(install, ['1.1.0'])
  const back = await carryOutUpdate(steps(install, bazilion.start))

  expect(bazilion.started).toEqual(['1.1.0', '1.0.0'])
  expect(bazilion.stopped()).toBe(1)
  expect(await back?.answers).toBe('yes')
  expect(runs(install)).toBe('1.0.0')
  expect(modules(install)).toEqual(['bazilion'])
  expect(readUpdateFile(home)).toMatchObject({
    state: 'failed',
    message: 'Bazilion 1.1.0 did not start, so 1.0.0 is back.',
    detail: '1.1.0 said why',
  })
})

posix('the database a release upgraded before it failed is put back as it was', async () => {
  const install = installed('1.0.0')
  const database = join(home, 'bazilion.db')
  writeFileSync(database, 'as 1.0.0 left it')
  // A copy from an earlier upgrade is nobody's to touch.
  writeFileSync(join(home, 'upgrades', 'bazilion-schema-4-2026-01-01T00-00-00-000Z.db'), 'older')
  writeUpdateFile(home, request('1.1.0'))
  const bazilion = starter(install, ['1.1.0'])
  // What the daemon of 1.1.0 does when it starts: a copy, then the upgrade.
  const start = (): Started => {
    if (runs(install) === '1.1.0') {
      writeFileSync(
        join(home, 'upgrades', 'bazilion-schema-5-2026-11-29T10-00-00-000Z.db'),
        'as 1.0.0 left it',
      )
      writeFileSync(database, 'upgraded by 1.1.0')
      writeFileSync(`${database}-wal`, 'its last writes')
    }
    return bazilion.start()
  }
  await carryOutUpdate(steps(install, start))

  expect(readFileSync(database, 'utf8')).toBe('as 1.0.0 left it')
  expect(existsSync(`${database}-wal`)).toBe(false)
  expect(databaseCopies(home)).toEqual(['bazilion-schema-4-2026-01-01T00-00-00-000Z.db'])
  const kept = readdirSync(join(home, 'upgrades')).filter((name) =>
    name.startsWith('bazilion-failed-update-1.1.0-'),
  )
  expect(kept).toHaveLength(2)
  const upgraded = kept.find((name) => name.endsWith('.db')) ?? ''
  expect(readFileSync(join(home, 'upgrades', upgraded), 'utf8')).toBe('upgraded by 1.1.0')
  expect(kept).toContain(`${upgraded}-wal`)
  const outcome = readUpdateFile(home)
  expect(outcome?.state).toBe('failed')
  expect(outcome?.message).toContain('with the database as it was before the update')
  expect(outcome?.message).toContain(upgraded)

  // A release that failed before it touched the database leaves it alone.
  expect(putDatabaseBack(home, databaseCopies(home), '1.2.0')).toBeNull()
  expect(readFileSync(database, 'utf8')).toBe('as 1.0.0 left it')
  // So does an update that does not know which copies were there before: an earlier copy is
  // never taken for the one this update made.
  expect(putDatabaseBack(home, null, '1.2.0')).toBeNull()
  expect(readFileSync(database, 'utf8')).toBe('as 1.0.0 left it')
  expect(databaseCopies(home)).toEqual(['bazilion-schema-4-2026-01-01T00-00-00-000Z.db'])
})

posix(
  'the copy put back is the one from before the first upgrade, whatever its schema number',
  () => {
    const database = join(home, 'bazilion.db')
    writeFileSync(database, 'at schema 11')
    writeFileSync(join(home, 'upgrades', 'bazilion-schema-9-2026-11-29T10-00-00-000Z.db'), 'at 9')
    writeFileSync(join(home, 'upgrades', 'bazilion-schema-10-2026-11-29T10-00-01-000Z.db'), 'at 10')
    expect(putDatabaseBack(home, [], '1.1.0')).not.toBeNull()
    expect(readFileSync(database, 'utf8')).toBe('at 9')
  },
)

posix(
  'Bazilion told to stop while the release starts keeps both releases for the next start',
  async () => {
    const install = installed('1.0.0')
    const database = join(home, 'bazilion.db')
    writeFileSync(database, 'as 1.0.0 left it')
    writeUpdateFile(home, request('1.1.0'))
    const stop = new AbortController()
    let stopped = 0
    // The release upgrades the database, then is told to stop before it has answered: its start
    // ends as one that failed would, and only the stop tells the two apart.
    const start = (): Started => {
      writeFileSync(join(home, 'upgrades', 'bazilion-schema-5-2026-11-29T10-00-00-000Z.db'), 'copy')
      writeFileSync(database, 'upgraded by 1.1.0')
      return {
        answers: new Promise((resolve) =>
          setTimeout(() => {
            stop.abort()
            resolve('no')
          }, 10),
        ),
        tail: () => '',
        stop: async () => {
          stopped++
        },
      }
    }
    expect(await carryOutUpdate(steps(install, start, { stop: stop.signal }))).toBeNull()

    expect(stopped).toBe(1)
    expect(runs(install)).toBe('1.1.0')
    expect(modules(install)).toEqual(['.bazilion-previous', 'bazilion'])
    expect(readFileSync(database, 'utf8')).toBe('upgraded by 1.1.0')
    expect(readUpdateFile(home)).toMatchObject({ state: 'starting', copies: [] })

    // The same when only the release was told to stop, by someone else.
    const told: Started = {
      answers: Promise.resolve('stopped'),
      tail: () => '',
      stop: async () => {},
    }
    const file = readUpdateFile(home)
    if (!file) throw new Error('no update.json')
    expect(
      await tryRelease(
        steps(install, () => told),
        file,
      ),
    ).toBeNull()
    expect(modules(install)).toEqual(['.bazilion-previous', 'bazilion'])
    expect(readUpdateFile(home)?.state).toBe('starting')
  },
)

/** Bazilion told to stop while npm installs `version`: nothing changes, and nothing is waited for. */
async function stoppedWhileInstalling(version: string): Promise<void> {
  const install = installed('1.0.0')
  writeUpdateFile(home, request(version))
  const stop = new AbortController()
  const bazilion = starter(install)
  const staging = join(install.prefix ?? '', 'lib', 'node_modules', '.bazilion-next')
  const carried = carryOutUpdate(steps(install, bazilion.start, { stop: stop.signal }))
  await expect.poll(() => existsSync(`${staging}.started`)).toBe(true)
  const before = Date.now()
  stop.abort()

  expect(await carried).toBeNull()
  // npm was ended, not waited for.
  expect(Date.now() - before).toBeLessThan(10_000)
  expect(bazilion.started).toEqual([])
  expect(runs(install)).toBe('1.0.0')
  expect(existsSync(staging)).toBe(false)
  expect(readUpdateFile(home)).toMatchObject({
    state: 'failed',
    message: `The update to Bazilion ${version} was stopped before it was installed, so 1.0.0 runs on.`,
  })
}

posix('Bazilion told to stop while npm installs stops npm and changes nothing', () =>
  stoppedWhileInstalling('9.9.9'),
)

posix('a process npm started as Bazilion was told to stop, which missed it, ends with npm', () =>
  stoppedWhileInstalling('9.9.8'),
)

posix(
  'the previous release comes back by renames, so a cut leaves a whole release in place',
  () => {
    const install = installed('1.0.0')
    const dir = join(install.prefix ?? '', 'lib', 'node_modules')
    mkdirSync(join(dir, '.bazilion-next', 'dist'), { recursive: true })
    writeFileSync(join(dir, '.bazilion-next', 'dist', 'cli.js'), '1.1.0')
    swapIn(install, join(dir, '.bazilion-next'))
    putBack(install)
    expect(runs(install)).toBe('1.0.0')
    // The release that failed is still whole, beside it, until the update is over.
    expect(readFileSync(join(dir, '.bazilion-failed', 'dist', 'cli.js'), 'utf8')).toBe('1.1.0')
    expect(modules(install)).toEqual(['.bazilion-failed', 'bazilion'])
  },
)

posix('without a request Bazilion is started as it is', async () => {
  const install = installed('1.0.0')
  const bazilion = starter(install)
  const said: string[] = []
  await carryOutUpdate(steps(install, bazilion.start, { say: (line) => said.push(line) }))
  expect(bazilion.started).toEqual(['1.0.0'])
  expect(said[0]).toContain('left no request')
  expect(readUpdateFile(home)).toBeNull()

  // Neither is a file that is not a request acted on.
  writeFileSync(join(home, 'update.json'), '{"to":"; rm -rf /","state":"requested"}')
  expect(readUpdateFile(home)).toBeNull()
})

/** The new release in place, the previous one kept: where an update is while the release starts. */
function midUpdate(): Install {
  const install = installed('1.0.0')
  const dir = join(install.prefix ?? '', 'lib', 'node_modules')
  mkdirSync(join(dir, '.bazilion-next', 'dist'), { recursive: true })
  writeFileSync(join(dir, '.bazilion-next', 'dist', 'cli.js'), '1.1.0')
  swapIn(install, join(dir, '.bazilion-next'))
  return install
}

posix(
  'an update cut short while the release started is gone on with, and can still go back',
  async () => {
    const install = midUpdate()
    const database = join(home, 'bazilion.db')
    const copy = 'bazilion-schema-5-2026-11-29T10-00-00-000Z.db'
    // The release had upgraded the database before the cut.
    writeFileSync(join(home, 'upgrades', copy), 'as 1.0.0 left it')
    writeFileSync(database, 'upgraded by 1.1.0')
    writeUpdateFile(home, { ...request('1.1.0'), state: 'starting', by: 999_999_999, copies: [] })

    // The release that starts next is the new one: it is not taken as done unseen.
    const file = unfinishedUpdate(home, install, '1.1.0')
    expect(file).toMatchObject({ state: 'starting', by: process.pid, copies: [] })
    expect(modules(install)).toEqual(['.bazilion-previous', 'bazilion'])
    if (!file) throw new Error('nothing to go on with')

    // It does not start this time either: the previous release and its database are back.
    const bazilion = starter(install, ['1.1.0'])
    await tryRelease(steps(install, bazilion.start), file)
    expect(bazilion.started).toEqual(['1.1.0', '1.0.0'])
    expect(runs(install)).toBe('1.0.0')
    expect(readFileSync(database, 'utf8')).toBe('as 1.0.0 left it')
    expect(modules(install)).toEqual(['bazilion'])
    expect(readUpdateFile(home)).toMatchObject({ state: 'failed' })
    expect(readUpdateFile(home)?.message).toContain('did not start, so 1.0.0 is back')
  },
)

posix(
  'an update cut short before the release ever started takes the copies that are there as earlier ones',
  () => {
    const install = midUpdate()
    writeFileSync(join(home, 'upgrades', 'bazilion-schema-4-2026-01-01T00-00-00-000Z.db'), 'older')
    writeUpdateFile(home, { ...request('1.1.0'), state: 'installing' })
    expect(unfinishedUpdate(home, install, '1.1.0')).toMatchObject({
      state: 'starting',
      copies: ['bazilion-schema-4-2026-01-01T00-00-00-000Z.db'],
    })
  },
)

posix('an update cut short is settled by which release is installed when nothing is kept', () => {
  // The release asked for runs and nothing is kept: it is done.
  const install = installed('1.1.0')
  writeUpdateFile(home, { ...request('1.1.0'), state: 'starting', copies: [] })
  expect(unfinishedUpdate(home, install, '1.1.0')).toBeNull()
  expect(readUpdateFile(home)).toMatchObject({
    state: 'done',
    message: 'Bazilion was updated from 1.0.0 to 1.1.0.',
  })

  // Another release runs: the update did not happen, and what it left beside it goes.
  const dir = join(install.prefix ?? '', 'lib', 'node_modules')
  for (const left of ['.bazilion-previous', '.bazilion-next', '.bazilion-failed']) {
    mkdirSync(join(dir, left))
  }
  writeUpdateFile(home, { ...request('1.2.0'), state: 'installing' })
  expect(unfinishedUpdate(home, install, '1.1.0')).toBeNull()
  expect(readUpdateFile(home)).toMatchObject({
    state: 'failed',
    message: 'The update to Bazilion 1.2.0 was interrupted, so 1.1.0 runs on.',
  })
  expect(modules(install)).toEqual(['bazilion'])

  // An outcome is left as it is, and so is a home without an update.
  expect(unfinishedUpdate(home, install, '1.2.0')).toBeNull()
  expect(readUpdateFile(home)?.state).toBe('failed')

  // A file there but unreadable (emptied by a power cut) keeps what an update kept beside.
  mkdirSync(join(dir, '.bazilion-previous'))
  writeFileSync(join(home, 'update.json'), '')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    expect(unfinishedUpdate(home, install, '1.1.0')).toBeNull()
    expect(warn.mock.calls.join(' ')).toContain('cannot be read')
  } finally {
    warn.mockRestore()
  }
  expect(modules(install)).toEqual(['.bazilion-previous', 'bazilion'])
})

posix(
  'a second `bazilion dashboard` refuses while the first still carries the update out',
  async () => {
    const install = midUpdate()
    // A process that runs, and is a `bazilion dashboard` by what it runs.
    const { spawn } = await import('node:child_process')
    const cli = join(root, 'cli.js')
    writeFileSync(cli, 'setTimeout(() => {}, 60000)')
    const other = spawn(process.execPath, [cli, 'dashboard', '--no-open'], { stdio: 'ignore' })
    // Not one: it only has the word in what it runs, as a test run of dashboard.test.ts has.
    const unrelated = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 60000)', 'apps/cli/test/dashboard.test.ts', 'dashboard'],
      { stdio: 'ignore' },
    )
    try {
      writeUpdateFile(home, { ...request('1.1.0'), state: 'starting', by: other.pid, copies: [] })
      expect(() => unfinishedUpdate(home, install, '1.1.0')).toThrow(
        `Bazilion is being updated to 1.1.0 by another \`bazilion dashboard\` (process ${other.pid})`,
      )
      expect(readUpdateFile(home)?.state).toBe('starting')

      // A process of that number that is something else (the number was given out again after a
      // restart of the computer) does not hold the update.
      writeUpdateFile(home, {
        ...request('1.1.0'),
        state: 'starting',
        by: unrelated.pid,
        copies: [],
      })
      expect(unfinishedUpdate(home, install, '1.1.0')).toMatchObject({ by: process.pid })
    } finally {
      other.kill('SIGKILL')
      unrelated.kill('SIGKILL')
    }
  },
)
