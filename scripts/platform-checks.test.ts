// Which checks of macOS and Windows a change needs, by what changed (platform-checks.mjs).

import { expect, test } from 'vitest'
import { platformChecks } from './platform-checks.mjs'

/** What changed, each file with its text before and after. */
const needs = (files: Record<string, [string | null, string | null]>) =>
  platformChecks(Object.keys(files), (file) => {
    const [before, after] = files[file] ?? [null, null]
    return { before, after }
  })

test('ordinary code, docs and browser tests need neither', () => {
  expect(
    needs({
      'apps/web/src/components/chat/Transcript.tsx': ['a', 'the context windows of a Mac'],
      'apps/daemon/src/lib/jobs.ts': ['const a = 1', 'const a = 2'],
      'docs/upgrades.md': ['', 'On macOS and Windows, process.platform is darwin or win32.'],
      'e2e/web.e2e.test.ts': ['', "process.platform === 'darwin'"],
    }),
  ).toEqual({ mac: [], windows: [] })
})

test('code that names a system needs its checks, listed or not, also when it no longer does', () => {
  const file = 'apps/daemon/src/lib/brand-new.ts'
  expect(needs({ [file]: [null, "if (process.platform === 'darwin') open()"] })).toEqual({
    mac: [file],
    windows: [],
  })
  expect(needs({ [file]: ["if (process.platform === 'win32') open()", null] })).toEqual({
    mac: [],
    windows: [file],
  })
})

test('a test that names Windows needs no installer: its unit tests run anyway', () => {
  const file = 'apps/daemon/test/core/teams.test.ts'
  expect(needs({ [file]: ['', "process.platform === 'win32' || 'darwin'"] })).toEqual({
    mac: [file],
    windows: [],
  })
})

test('installers count for their own system; dependencies, processes and CI for both', () => {
  expect(needs({ 'scripts/install.sh': ['a', 'b'] })).toEqual({
    mac: ['scripts/install.sh'],
    windows: [],
  })
  expect(needs({ 'scripts/install.ps1': ['a', 'b'] })).toEqual({
    mac: [],
    windows: ['scripts/install.ps1'],
  })
  for (const file of [
    'pnpm-lock.yaml',
    'apps/daemon/src/lib/process-tree.ts',
    'apps/cli/src/update.ts',
    '.github/workflows/ci.yml',
  ])
    expect(needs({ [file]: ['a', 'b'] })).toEqual({ mac: [file], windows: [file] })
})

test('a new version alone needs neither, a new dependency both', () => {
  const pkg = (version: string, dependencies = {}) => JSON.stringify({ version, dependencies })
  const wrap = (version: string) => JSON.stringify({ version, packages: { '': { version } } })
  expect(
    needs({
      'apps/cli/package.json': [pkg('1.0.0'), pkg('1.0.1')],
      'apps/cli/npm-shrinkwrap.json': [wrap('1.0.0'), wrap('1.0.1')],
      'apps/cli/CHANGELOG.md': ['', '## 1.0.1 on macOS and Windows'],
    }),
  ).toEqual({ mac: [], windows: [] })
  const changed = ['apps/cli/package.json']
  expect(
    needs({ 'apps/cli/package.json': [pkg('1.0.0'), pkg('1.0.1', { left: '1.0.0' })] }),
  ).toEqual({ mac: changed, windows: changed })
})
