// Which tab group of the owner's Chrome an Agent's tabs go into (BAZILION_BROWSER_TAB_GROUPS).

import { afterEach, beforeEach, expect, test } from 'vitest'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import { registerTeam } from '../../src/core/team/register.ts'
import { tabGroupFor } from '../../src/lib/browser/tab-groups.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
  createProfile(env.db, env.paths, { id: 'writer', defaultModel: 'lmstudio:test' })
})
afterEach(() => env.cleanup())

test('one Bazilion group, unless each Team has its own, named after it in a colour of its own', () => {
  const paperboat = registerTeam(env.db, { id: 'paperboat', name: 'Paperboat' }, env.paths)
  const home = () => env
  const a = spawnAgent(env.db, env.paths, { profileId: 'writer', teamId: paperboat.id }).id
  const b = spawnAgent(env.db, env.paths, { profileId: 'writer', teamId: paperboat.id }).id
  const c = spawnAgent(env.db, env.paths, { profileId: 'writer', teamId: env.teamId }).id

  expect(tabGroupFor(a, 'bazilion', home)).toEqual({ title: 'Bazilion', color: 'blue' })
  const group = tabGroupFor(a, 'team', home)
  expect(group.title).toBe('Bazilion · Paperboat')
  // The same Team, the same group; another Team, a group of its own.
  expect(tabGroupFor(b, 'team', home)).toEqual(group)
  expect(tabGroupFor(c, 'team', home).title).toBe('Bazilion · test')
  expect(group.color).not.toBe('grey')
  // An Agent Bazilion does not know of goes into Bazilion's group.
  expect(tabGroupFor('nobody', 'team', home)).toEqual({ title: 'Bazilion', color: 'blue' })
})
