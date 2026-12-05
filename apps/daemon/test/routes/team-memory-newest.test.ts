// The Team tab's glance at the shared memory: the notes changed last and how many there are,
// without every note's text.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MemoryNewestResponse } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

let home: string
let oldHome: string | undefined
let oldScheduler: string | undefined

beforeEach(() => {
  oldHome = process.env.BAZILION_HOME
  oldScheduler = process.env.BAZILION_SCHEDULER
  home = mkdtempSync(join(tmpdir(), 'bazilion-team-memory-newest-'))
  process.env.BAZILION_HOME = home
  process.env.BAZILION_SCHEDULER = 'off'
  vi.resetModules()
  const notes = Array.from({ length: 8 }, (_, n) => ({
    key: `notes/${n}.md`,
    content: `# Note ${n}`,
    updatedAt: 1_000 + ((n * 5) % 8),
  }))
  vi.doMock('../../src/runtime/memory/qmd.ts', () => ({
    qmdBackend: () => ({ init: async () => {}, list: async () => notes }),
  }))
})

afterEach(async () => {
  try {
    const { getCtx } = await import('../../src/lib/ctx.ts')
    getCtx().db.close()
  } catch {}
  if (oldHome === undefined) delete process.env.BAZILION_HOME
  else process.env.BAZILION_HOME = oldHome
  if (oldScheduler === undefined) delete process.env.BAZILION_SCHEDULER
  else process.env.BAZILION_SCHEDULER = oldScheduler
  rmSync(home, { recursive: true, force: true })
  vi.doUnmock('../../src/runtime/memory/qmd.ts')
  vi.resetModules()
})

test('the newest notes come first, as many as asked, with how many there are', async () => {
  const { registerTeam } = await import('../../src/core/index.ts')
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const ctx = getCtx()
  registerTeam(ctx.db, { id: 'g' }, ctx.paths)
  const { teamMemoryRouter } = await import('../../src/routes/team-memory.ts')

  const body = (await (
    await teamMemoryRouter.request('/g/memory/newest?limit=3')
  ).json()) as MemoryNewestResponse
  expect(body.total).toBe(8)
  expect(body.notes.map((note) => note.updatedAt)).toEqual([1_007, 1_006, 1_005])

  expect((await teamMemoryRouter.request('/g/memory/newest?limit=0')).status).toBe(400)
})
