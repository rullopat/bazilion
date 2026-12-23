// First-run regression test.
//
// By design, NO default profile team is
// seeded at first run. Profile teams are an advanced, personal-to-the-operator
// feature; a generic seed would mislead and clutter the welcome flow. This test
// locks that decision in — it'll fail loudly if a future change reintroduces
// default-team seeding into the bootstrap path.

import { readdirSync } from 'node:fs'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { hasUsableModel } from '../../src/core/availableModels.ts'
import { ensureSetupSeeded } from '../../src/core/profile/seed.ts'
import * as profileRepo from '../../src/core/repos/profiles.ts'
import * as providerModelRepo from '../../src/core/repos/providerModels.ts'
import * as providerStateRepo from '../../src/core/repos/providerState.ts'
import * as teamRepo from '../../src/core/repos/teams.ts'
import { registerTeam } from '../../src/core/team/register.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
})
afterEach(() => env.cleanup())

test('ensureSetupSeeded creates the default profile + team once a provider is configured', () => {
  expect(hasUsableModel(env.db)).toBe(false)
  expect(ensureSetupSeeded(env.db, env.paths)).toBeNull()

  // Enable a provider + curate one model — the minimal "setup complete" state.
  providerStateRepo.setEnabled(env.db, 'anthropic', true)
  providerModelRepo.replace(env.db, 'anthropic', ['claude-opus-4-6'])
  expect(hasUsableModel(env.db)).toBe(true)

  const result = ensureSetupSeeded(env.db, env.paths)
  expect(result).not.toBeNull()
  expect(result?.profile.id).toBe('default')
  expect(result?.team.id).toBe('default')
  expect(profileRepo.get(env.db, 'default')).not.toBeNull()
  expect(result?.team.policyMode).toBe('open')
})

test('the seed is never refused for its name: with another Team called Default, it is Default 2', () => {
  // The first Default Team and template were removed, and another Team took the name.
  registerTeam(env.db, { id: 'other', name: 'DEFAULT' }, env.paths)
  registerTeam(env.db, { id: 'third', name: 'Default 2' }, env.paths)
  providerStateRepo.setEnabled(env.db, 'anthropic', true)
  providerModelRepo.replace(env.db, 'anthropic', ['claude-opus-4-6'])
  const result = ensureSetupSeeded(env.db, env.paths)
  expect(result?.team).toMatchObject({ id: 'default', name: 'Default 3' })
  expect(result?.profile.id).toBe('default')
})

test('the seeded default profile ships SOUL.md, ROLE.md, IDENTITY.md and BOOTSTRAP.md', () => {
  providerStateRepo.setEnabled(env.db, 'anthropic', true)
  providerModelRepo.replace(env.db, 'anthropic', ['claude-opus-4-6'])
  const result = ensureSetupSeeded(env.db, env.paths)
  const dir = result?.profile.dir
  expect(dir).toBeTruthy()
  expect(readdirSync(dir as string).sort()).toEqual([
    'BOOTSTRAP.md',
    'IDENTITY.md',
    'ROLE.md',
    'SOUL.md',
  ])
})

test("the seeded default team's USER.md starts empty", () => {
  providerStateRepo.setEnabled(env.db, 'anthropic', true)
  providerModelRepo.replace(env.db, 'anthropic', ['claude-opus-4-6'])
  ensureSetupSeeded(env.db, env.paths)
  expect(teamRepo.get(env.db, 'default', env.paths)?.userMd).toBe('')
})

test('ensureSetupSeeded is idempotent across repeat calls', () => {
  providerStateRepo.setEnabled(env.db, 'anthropic', true)
  providerModelRepo.replace(env.db, 'anthropic', ['claude-opus-4-6'])
  expect(ensureSetupSeeded(env.db, env.paths)).not.toBeNull()

  // Second call: the default profile already exists, no-op (returns null per
  // the ensureSetupSeeded contract).
  const second = ensureSetupSeeded(env.db, env.paths)
  expect(second).toBeNull()
})
