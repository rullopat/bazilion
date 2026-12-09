#!/usr/bin/env node
// Write apps/cli/npm-shrinkwrap.json, the dependency tree the published package installs. npm
// follows it for every install and update of a release, so each gets the packages that release
// was checked with, not whatever the registry holds at that moment (docs/upgrades.md).
//
//   node scripts/shrinkwrap.mjs            what the CLI's dependencies allow, keeping what is locked
//   node scripts/shrinkwrap.mjs --fresh    every package resolved again, at its newest allowed
//   node scripts/shrinkwrap.mjs version    only the CLI's version written into it (after
//                                          `changeset version`, which bumps package.json alone)

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = join(import.meta.dirname, '../apps/cli')
const shrinkwrap = join(cli, 'npm-shrinkwrap.json')
const manifest = JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8'))
/** What npm installs a published package's tree from; devDependencies are not part of it. */
const INSTALLED = [
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
]

const write = (lock) => writeFileSync(shrinkwrap, `${JSON.stringify(lock, null, 2)}\n`)

const mode = process.argv[2]
if (mode === 'version') {
  const lock = JSON.parse(readFileSync(shrinkwrap, 'utf8'))
  lock.version = manifest.version
  lock.packages[''].version = manifest.version
  write(lock)
} else if (mode === undefined || mode === '--fresh') {
  const work = mkdtempSync(join(tmpdir(), 'bazilion-shrinkwrap-'))
  try {
    const staged = { name: manifest.name, version: manifest.version }
    for (const field of INSTALLED) if (manifest[field]) staged[field] = manifest[field]
    writeFileSync(join(work, 'package.json'), `${JSON.stringify(staged, null, 2)}\n`)
    if (mode !== '--fresh' && existsSync(shrinkwrap)) {
      copyFileSync(shrinkwrap, join(work, 'package-lock.json'))
    }
    // --prefer-online: a list of versions npm kept can be older than one it fetches now, and the
    // two together can name a version the kept list lacks (an update failed so on 2026-12-09).
    execFileSync(
      'npm',
      [
        'install',
        '--package-lock-only',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--prefer-online',
      ],
      { cwd: work, stdio: 'inherit' },
    )
    write(JSON.parse(readFileSync(join(work, 'package-lock.json'), 'utf8')))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
} else {
  console.error('usage: node scripts/shrinkwrap.mjs [--fresh | version]')
  process.exit(2)
}
