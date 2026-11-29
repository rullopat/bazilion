// Updating Bazilion (BAZ-113), the part `bazilion dashboard` carries out: which installs it can
// replace, the new release staged beside the running one and swapped in, and the previous one
// (with its database) put back when the new one does not start. npm is a script that stands in
// for it; the installer's run in CI (scripts/install-check.sh) updates a real install.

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
import { afterAll, beforeEach, expect, test } from 'vitest'
import {
  carryOutUpdate,
  databaseCopies,
  describeInstall,
  type Install,
  manualCommand,
  putDatabaseBack,
  readUpdateFile,
  type Started,
  settleInterruptedUpdate,
  stageRelease,
  swapIn,
  updaterFor,
  writeUpdateFile,
} from '../src/update.ts'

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
      answers: Promise.resolve(!broken.includes(release)),
      tail: () => `${release} said why`,
      stop: async () => {
        stopped++
      },
    }
  }
  return { start, started, stopped: () => stopped }
}

test('an install is one the installer made, one of npm, a source checkout or something else', () => {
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
})

test.skipIf(process.getuid?.() === 0)(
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

test('a release is staged beside the running one, which a failed install leaves as it was', async () => {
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
})

test('an update that goes well leaves the new release running and says so', async () => {
  const install = installed('1.0.0')
  writeUpdateFile(home, request('1.1.0'))
  const bazilion = starter(install)
  const said: string[] = []
  await carryOutUpdate({ home, install, start: bazilion.start, say: (line) => said.push(line) })

  expect(bazilion.started).toEqual(['1.1.0'])
  expect(runs(install)).toBe('1.1.0')
  expect(modules(install)).toEqual(['bazilion'])
  expect(readUpdateFile(home)).toMatchObject({
    state: 'done',
    message: 'Bazilion was updated from 1.0.0 to 1.1.0.',
  })
  expect(said.at(-1)).toBe('update: Bazilion was updated from 1.0.0 to 1.1.0.')
})

test('a release that cannot be installed leaves the running one, started again', async () => {
  const install = installed('1.0.0')
  writeUpdateFile(home, request('0.0.0'))
  const bazilion = starter(install)
  await carryOutUpdate({ home, install, start: bazilion.start, say: () => {} })

  expect(bazilion.started).toEqual(['1.0.0'])
  expect(modules(install)).toEqual(['bazilion'])
  expect(readUpdateFile(home)).toMatchObject({
    state: 'failed',
    message: 'Bazilion 0.0.0 could not be installed, so 1.0.0 runs on.',
    detail: 'npm error 404 no such release',
  })
})

test('a release that does not start is stopped, and the previous one is back', async () => {
  const install = installed('1.0.0')
  writeUpdateFile(home, request('1.1.0'))
  const bazilion = starter(install, ['1.1.0'])
  const back = await carryOutUpdate({ home, install, start: bazilion.start, say: () => {} })

  expect(bazilion.started).toEqual(['1.1.0', '1.0.0'])
  expect(bazilion.stopped()).toBe(1)
  expect(await back.answers).toBe(true)
  expect(runs(install)).toBe('1.0.0')
  expect(modules(install)).toEqual(['bazilion'])
  expect(readUpdateFile(home)).toMatchObject({
    state: 'failed',
    message: 'Bazilion 1.1.0 did not start, so 1.0.0 is back.',
    detail: '1.1.0 said why',
  })
})

test('the database a release upgraded before it failed is put back as it was', async () => {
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
  await carryOutUpdate({ home, install, start, say: () => {} })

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
})

test('without a request Bazilion is started as it is', async () => {
  const install = installed('1.0.0')
  const bazilion = starter(install)
  const said: string[] = []
  await carryOutUpdate({ home, install, start: bazilion.start, say: (line) => said.push(line) })
  expect(bazilion.started).toEqual(['1.0.0'])
  expect(said[0]).toContain('left no request')
  expect(readUpdateFile(home)).toBeNull()

  // Neither is a file that is not a request acted on.
  writeFileSync(join(home, 'update.json'), '{"to":"; rm -rf /","state":"requested"}')
  expect(readUpdateFile(home)).toBeNull()
})

test('an update that was cut short is settled by which release runs at the next start', () => {
  const install = installed('1.1.0')
  mkdirSync(join(install.prefix ?? '', 'lib', 'node_modules', '.bazilion-previous'))
  writeUpdateFile(home, { ...request('1.1.0'), state: 'starting' })
  settleInterruptedUpdate(home, install, '1.1.0')
  expect(readUpdateFile(home)).toMatchObject({ state: 'done' })
  expect(modules(install)).toEqual(['bazilion'])

  writeUpdateFile(home, { ...request('1.2.0'), state: 'installing' })
  settleInterruptedUpdate(home, install, '1.1.0')
  expect(readUpdateFile(home)).toMatchObject({
    state: 'failed',
    message: 'The update to Bazilion 1.2.0 was interrupted, so 1.1.0 runs on.',
  })
  // An outcome is left as it is.
  settleInterruptedUpdate(home, install, '1.2.0')
  expect(readUpdateFile(home)?.state).toBe('failed')
})
