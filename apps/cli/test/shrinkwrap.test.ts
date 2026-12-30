// The published package carries npm-shrinkwrap.json (scripts/shrinkwrap.mjs), and npm installs
// and updates Bazilion from it. It is checked here against what the package asks for, so that a
// dependency changed without writing it again is a failure, not a tree npm quietly resolves
// afresh; the pack smoke test (scripts/pack-smoke.mjs) checks that npm installs what it says.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

interface Entry {
  name?: string
  version?: string
  resolved?: string
  integrity?: string
  dev?: boolean
  optional?: boolean
  link?: boolean
  os?: string[]
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}

const cli = join(import.meta.dirname, '..')
const manifest = JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8')) as Entry
const lock = JSON.parse(readFileSync(join(cli, 'npm-shrinkwrap.json'), 'utf8')) as {
  name: string
  version: string
  lockfileVersion: number
  packages: Record<string, Entry>
}
const REGISTRY = 'https://registry.npmjs.org/'
const AGAIN = 'write it again with `pnpm shrinkwrap`'

test('the shrinkwrap is of this package, at its version, with the dependencies it asks for', () => {
  expect(lock.lockfileVersion).toBe(3)
  const root = lock.packages['']
  expect({ name: lock.name, version: lock.version }, AGAIN).toEqual({
    name: manifest.name,
    version: manifest.version,
  })
  expect({ name: root?.name, version: root?.version }, AGAIN).toEqual({
    name: manifest.name,
    version: manifest.version,
  })
  for (const field of [
    'dependencies',
    'optionalDependencies',
    'peerDependencies',
    'peerDependenciesMeta',
  ] as const) {
    expect(root?.[field], `${field}: ${AGAIN}`).toEqual(manifest[field])
  }
})

test('every package in it comes from the npm registry, with its checksum, and none is a dev one', () => {
  const unfit = Object.entries(lock.packages)
    .filter(([path]) => path !== '')
    .filter(
      ([, entry]) =>
        entry.link || entry.dev || !entry.resolved?.startsWith(REGISTRY) || !entry.integrity,
    )
    .map(([path]) => path)
  expect(unfit).toEqual([])
})

/** Where Node finds `name` from the package at `path`: its own node_modules, then each one above. */
function found(path: string, name: string): boolean {
  let from = path
  for (;;) {
    if (lock.packages[`${from ? `${from}/` : ''}node_modules/${name}`]) return true
    if (from === '') return false
    const above = from.lastIndexOf('/node_modules/')
    from = above < 0 ? '' : from.slice(0, above)
  }
}

test('every package any package needs is in it, those for other systems too', () => {
  const missing: string[] = []
  for (const [path, entry] of Object.entries(lock.packages)) {
    const needed = [
      ...Object.keys(entry.dependencies ?? {}),
      ...Object.keys(entry.optionalDependencies ?? {}),
      ...Object.keys(entry.peerDependencies ?? {}).filter(
        (name) => !entry.peerDependenciesMeta?.[name]?.optional,
      ),
    ]
    for (const name of needed)
      if (!found(path, name)) missing.push(`${path || 'bazilion'} → ${name}`)
  }
  expect(missing).toEqual([])
  // Made on one system, it still names the packages built for the others, when it has any
  // (none since qmd and its llama.cpp builds went, in 0.101.0).
  const systems = new Set(Object.values(lock.packages).flatMap((entry) => entry.os ?? []))
  if (systems.size > 0) expect([...systems]).toEqual(expect.arrayContaining(['linux', 'darwin']))
})
