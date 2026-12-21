// Updates in the web UI (BAZ-113): what the Version card says in each state, and how a page
// follows an update from its first sign to its outcome.

import type { UpdateStatus } from '@bazilion/api-types'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, test, vi } from 'vitest'
import { VersionCard } from '../src/components/setup/SystemCards.tsx'
import { _resetBuildForTest, noteServerBuild } from '../src/lib/build.ts'
import { _resetUpdateForTest, noteUpdateStatus, useUpdateStore } from '../src/lib/update.tsx'

const idle: UpdateStatus = {
  revision: 10,
  current: '0.68.0',
  latest: '0.68.0',
  available: false,
  checks: true,
  checksFromEnvironment: false,
  checkedAt: 1_795_000_000_000,
  checkError: null,
  needsNode: null,
  updater: { inPlace: true, command: 'curl -fsSL https://bazilion.com/install.sh | bash' },
  phase: 'idle',
  target: null,
  running: { turns: 0, media: 0, jobs: 0 },
  last: null,
  whatsNew: 'https://bazilion.com/docs/whats-new/',
}
const newer: UpdateStatus = { ...idle, latest: '0.69.0', available: true }

afterEach(() => {
  _resetUpdateForTest()
  _resetBuildForTest()
  vi.unstubAllGlobals()
})

function card(update: UpdateStatus | null): string {
  return renderToStaticMarkup(createElement(VersionCard, { version: '0.68.0', update }))
}
/** The store as a component reads it. */
function store() {
  let value: ReturnType<typeof useUpdateStore> | undefined
  renderToStaticMarkup(
    createElement(() => {
      value = useUpdateStore()
      return null
    }),
  )
  if (!value) throw new Error('the store was not read')
  return value
}

test('the card says which release runs, and that it is the newest', () => {
  const html = card(idle)
  expect(html).toContain('Up to date')
  expect(html).toContain('0.68.0, the one that runs')
  expect(html).toContain('href="https://bazilion.com/docs/whats-new/"')
  expect(html).not.toContain('Update now')
  expect(html).toContain('role="switch" aria-checked="true" aria-label="Look for new releases"')
  // Without an answer of the daemon it still says the version.
  expect(card(null)).toContain('0.68.0')
  expect(card(null)).not.toContain('Newest release')
})

test('a newer release offers Update now where Bazilion can install it', () => {
  const html = card(newer)
  expect(html).toContain('Update available')
  expect(html).toContain('Bazilion 0.69.0 is out.')
  expect(html).toContain('If 0.69.0 does not start, 0.68.0 comes back by itself.')
  expect(html).toContain('Update now')
})

test('where it cannot, the card says why and gives the command', () => {
  const html = card({
    ...newer,
    updater: {
      inPlace: false,
      why: 'It runs from a source checkout: update it with git.',
    },
  })
  expect(html).toContain('This install cannot update itself. It runs from a source checkout')
  expect(html).not.toContain('Update now')
  expect(html).not.toContain('In a terminal:')

  const sudo = card({
    ...newer,
    updater: {
      inPlace: false,
      why: 'Not yours to write.',
      command: 'npm install -g bazilion@latest',
    },
  })
  expect(sudo).toContain('In a terminal:')
  expect(sudo).toContain('npm install -g bazilion@latest')

  // A release that needs another Node.js is left to the installer, which brings it.
  const node = card({
    ...newer,
    needsNode: '^28.0.0',
    updater: { ...newer.updater, bringsNode: true },
  })
  expect(node).toContain('Bazilion 0.69.0 needs Node.js ^28.0.0')
  expect(node).toContain('curl -fsSL https://bazilion.com/install.sh | bash')
  expect(node).not.toContain('Install that Node.js first')
  expect(node).not.toContain('Update now')
  // npm would install the release for a Node.js that refuses to run it.
  const byNpm = card({
    ...newer,
    needsNode: '^28.0.0',
    updater: { inPlace: true, command: 'npm install -g bazilion@latest' },
  })
  expect(byNpm).toContain('Install that Node.js first, then update Bazilion.')
  expect(byNpm).toContain('npm install -g bazilion@latest')
  expect(byNpm).not.toContain('Update now')
})

test('an update that waits says for what, and the last one how it went', () => {
  const waiting = card({
    ...newer,
    phase: 'waiting',
    target: '0.69.0',
    running: { turns: 2, media: 0, jobs: 0 },
  })
  expect(waiting).toContain('once the 2 turns that are running have finished')
  expect(waiting).toContain('Do not update')
  expect(waiting).not.toContain('Update now')
  // A video or a sound being made is waited for too: the provider bills it either way.
  expect(
    card({
      ...newer,
      phase: 'waiting',
      target: '0.69.0',
      running: { turns: 1, media: 1, jobs: 0 },
    }),
  ).toContain(
    'once the turn that is running and the picture, video or sound being made have finished',
  )

  const failed = card({
    ...newer,
    last: {
      from: '0.68.0',
      to: '0.69.0',
      at: 1,
      ok: false,
      message: 'Bazilion 0.69.0 did not start, so 0.68.0 is back.',
      detail: 'the daemon said <why>',
    },
  })
  expect(failed).toContain('role="alert"')
  expect(failed).toContain('Bazilion 0.69.0 did not start, so 0.68.0 is back.')
  expect(failed).toContain('the daemon said &lt;why&gt;')
  // It can be tried again.
  expect(failed).toContain('Update now')
})

test('the switch says when the daemon’s environment decides, and what was not looked for', () => {
  const off = card({
    ...idle,
    latest: null,
    checkedAt: null,
    checks: false,
    checksFromEnvironment: true,
  })
  expect(off).toContain('Not looked for')
  expect(off).toContain('BAZILION_UPDATE_CHECK')
  expect(off).toMatch(
    /role="switch" aria-checked="false" aria-label="Look for new releases" disabled/,
  )
  expect(card({ ...idle, latest: null, checkError: 'fetch failed' })).toContain(
    'The registry could not be asked: fetch failed',
  )
})

test('a page follows an update until the daemon says how it went', () => {
  const reload = vi.fn()
  vi.stubGlobal('window', { location: { reload } })

  noteUpdateStatus(newer)
  expect(store()).toMatchObject({ following: null, away: false })
  noteUpdateStatus({ ...newer, revision: 11, phase: 'waiting', target: '0.69.0' })
  expect(store().following).toBe('0.69.0')
  // An answer from before the update began, overtaken on its way, changes nothing.
  noteUpdateStatus(newer)
  expect(store()).toMatchObject({ following: '0.69.0', status: { phase: 'waiting' } })
  noteUpdateStatus({ ...newer, revision: 12, phase: 'restarting', target: '0.69.0' })
  expect(store().following).toBe('0.69.0')

  // The release before is back (a later daemon: a higher revision): the outcome says why.
  const back: UpdateStatus = {
    ...newer,
    revision: 500,
    last: { from: '0.68.0', to: '0.69.0', at: 2, ok: false, message: 'It did not start.' },
  }
  noteUpdateStatus(back)
  expect(store()).toMatchObject({ following: null, away: false, status: { last: { ok: false } } })
  expect(reload).not.toHaveBeenCalled()
})

test('when the release it installed answers, a page of the release before loads that release', () => {
  const reload = vi.fn()
  vi.stubGlobal('window', { location: { reload } })
  // The server has answered from another build than this page's.
  noteServerBuild(
    new Headers({ 'cache-control': 'no-store', 'x-bazilion-build': 'the build of 0.69.0' }),
  )
  noteUpdateStatus({ ...newer, phase: 'restarting', target: '0.69.0' })
  // Still being looked at by whoever started it.
  noteUpdateStatus({
    ...idle,
    revision: 900,
    current: '0.69.0',
    latest: '0.69.0',
    phase: 'restarting',
    target: '0.69.0',
  })
  expect(reload).not.toHaveBeenCalled()
  noteUpdateStatus({ ...idle, revision: 900, current: '0.69.0', latest: '0.69.0' })
  expect(reload).toHaveBeenCalledTimes(1)
  // Until the new page is there, this one still says that Bazilion is updating.
  expect(store()).toMatchObject({ following: '0.69.0', away: true })
})

test('a page that is the new release already does not load itself again', () => {
  const reload = vi.fn()
  vi.stubGlobal('window', { location: { reload } })
  // Loaded since the update, it is handed the last thing the live feed kept: still restarting.
  noteUpdateStatus({ ...idle, current: '0.69.0', phase: 'restarting', target: '0.69.0' })
  expect(store().following).toBe('0.69.0')
  noteUpdateStatus({ ...idle, current: '0.69.0', latest: '0.69.0' })
  expect(reload).not.toHaveBeenCalled()
  expect(store()).toMatchObject({ following: null, away: false })
})
