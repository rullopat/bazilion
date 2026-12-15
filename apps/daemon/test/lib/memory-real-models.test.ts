// Memory search by meaning with the real models (BAZ-142), opt-in: BAZILION_TEST_MODELS names a
// folder that holds them, as a home's `models/` does (or as qmd's own cache names them). Nothing
// is downloaded here.

import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { MemoryModelRole } from '@bazilion/api-types'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import * as teamRepo from '../../src/core/repos/teams.ts'
import { modelFile, neededModels } from '../../src/lib/memory/models.ts'
import {
  closeMemory,
  embedLater,
  memorySearchStatus,
  teamMemory,
} from '../../src/lib/memory/service.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

const folder = process.env.BAZILION_TEST_MODELS

/** The model's file in the folder: by its own name, or qmd's cache's (`hf_<owner>_<file>`). */
function found(role: MemoryModelRole, paths: TestEnv['paths']): string | undefined {
  if (!folder) return undefined
  const name = basename(modelFile(paths, role))
  const candidates = [name, ...['ggml-org', 'tobil'].map((owner) => `hf_${owner}_${name}`)]
  return candidates.map((candidate) => join(folder, candidate)).find((path) => existsSync(path))
}

const NOTES: Record<string, string> = {
  'garden.md': '# Garden\n\nWater the tomatoes at dusk, so that the leaves dry before night.\n',
  'car.md':
    '---\nstatus: open\n---\n# Car\n\nThe tyres were changed in March; the next service is due in the autumn.\n',
  'trip.md':
    '# Trip\n\nWe take the night train to the coast. The tickets are in the blue folder.\n',
}

let env: TestEnv

describe.skipIf(!folder)('memory search with the real models', () => {
  beforeEach(() => {
    env = makeTestEnv()
  })
  afterEach(async () => {
    await closeMemory(env.db)
    process.env.BAZILION_MEMORY_SEARCH = 'keywords'
    env.cleanup()
  })

  /** The home with the search's models in place, and the notes written and embedded. */
  async function memoryFor(method: 'meaning' | 'reranked') {
    mkdirSync(env.paths.modelsDir, { recursive: true })
    for (const role of neededModels(method, false)) {
      const file = found(role, env.paths)
      if (!file)
        throw new Error(`BAZILION_TEST_MODELS holds no ${basename(modelFile(env.paths, role))}`)
      symlinkSync(file, modelFile(env.paths, role))
    }
    process.env.BAZILION_MEMORY_SEARCH = method
    const team = teamRepo.get(env.db, env.teamId, env.paths)
    if (!team) throw new Error('no Team')
    const memory = teamMemory(env.db, env.paths, team)
    for (const [key, content] of Object.entries(NOTES)) await memory.write(key, content)
    embedLater(env.db, env.paths)
    const until = Date.now() + 120_000
    for (;;) {
      const status = await memorySearchStatus(env.db, env.paths)
      expect(status.inUse).toBe(method)
      if (status.error) throw new Error(status.error)
      if (status.waiting === 0) break
      if (Date.now() > until) throw new Error(`${status.waiting} notes still to embed`)
      await new Promise((done) => setTimeout(done, 200))
    }
    return memory
  }

  test('by meaning, a question finds the note that answers it in other words', async () => {
    const memory = await memoryFor('meaning')
    expect(memory.method).toBe('meaning')
    const [first] = await memory.search('vehicle maintenance schedule')
    // The note is one piece of text to the model: the hit is where that piece starts, under the
    // note's front matter.
    expect(first).toMatchObject({ key: 'car.md', line: 4 })
    expect(first?.snippet).toContain('next service is due')
    expect(first?.snippet).not.toContain('status')
  }, 180_000)

  test('reranked, the question is widened and what is found put in order', async () => {
    const memory = await memoryFor('reranked')
    const [first] = await memory.search('how do we get to the seaside')
    expect(first?.key).toBe('trip.md')
  }, 300_000)
})
