// A skill whose file cannot take its place is not left recorded or attached: there is never a
// skill in the library that nobody is known to have written.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const failing = vi.hoisted(() => ({ on: false }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      if (failing.on && to.endsWith('SKILL.md')) throw new Error('no space left on device')
      fs.renameSync(from, to)
    },
  }
})

import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import * as skillMetaRepo from '../../src/core/repos/skillMeta.ts'
import { writeAgentSkill } from '../../src/core/skills/write.ts'
import { makeTestEnv, type TestEnv } from './helpers.ts'

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
  failing.on = false
})
afterEach(() => {
  failing.on = false
  env.cleanup()
})

const DEPLOY = { name: 'deploy-the-site', description: 'Deploys.', body: 'Run `make publish`.' }

test('a new skill whose file cannot be put in place is not recorded, attached or left behind', () => {
  createProfile(env.db, env.paths, { id: 'writer', defaultModel: 'lmstudio:test' })
  const rosa = spawnAgent(env.db, env.paths, { profileId: 'writer', teamId: env.teamId })
  failing.on = true
  expect(() => writeAgentSkill(env.db, env.paths, rosa, DEPLOY)).toThrow(/no space left/)
  expect(skillMetaRepo.get(env.db, DEPLOY.name)).toBeNull()
  expect(agentRepo.listAttachedSkills(env.db, rosa.id)).toEqual([])
  expect(existsSync(join(env.paths.skillsDir, DEPLOY.name))).toBe(false)

  // Once it can be written, it is, as a new skill.
  failing.on = false
  expect(writeAgentSkill(env.db, env.paths, rosa, DEPLOY)).toMatchObject({
    created: true,
    attached: true,
  })
})

test('a rewrite whose file cannot be put in place leaves the skill as it was', () => {
  createProfile(env.db, env.paths, { id: 'writer', defaultModel: 'lmstudio:test' })
  const rosa = spawnAgent(env.db, env.paths, { profileId: 'writer', teamId: env.teamId })
  writeAgentSkill(env.db, env.paths, rosa, DEPLOY)
  failing.on = true
  expect(() => writeAgentSkill(env.db, env.paths, rosa, { ...DEPLOY, body: 'New.' })).toThrow(
    /no space left/,
  )
  failing.on = false
  const dir = join(env.paths.skillsDir, DEPLOY.name)
  expect(readdirSync(dir)).toEqual(['SKILL.md'])
  expect(readFileSync(join(dir, 'SKILL.md'), 'utf8')).toContain('make publish')
  expect(skillMetaRepo.get(env.db, DEPLOY.name)?.writtenBy).toBe(rosa.id)
  expect(agentRepo.listAttachedSkills(env.db, rosa.id)).toEqual([DEPLOY.name])
})
