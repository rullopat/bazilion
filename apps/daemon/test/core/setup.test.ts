// What first run settles (BAZ-114): a model, and where commands run, which a new home is asked
// and a home that already has Agents has answered by living with it.

import { afterEach, beforeEach, expect, test } from 'vitest'
import {
  agentRepo,
  COMMANDS_SETTING,
  createProfile,
  isSetupComplete,
  keepWhereCommandsRun,
  openConfig,
  providerModelRepo,
  providerStateRepo,
  setupMissing,
  setupState,
  spawnAgent,
} from '../../src/core/index.ts'
import { makeTestEnv, type TestEnv } from './helpers.ts'

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
})
afterEach(() => env.cleanup())

function connectModel() {
  providerStateRepo.setEnabled(env.db, 'lmstudio', true)
  providerModelRepo.replace(env.db, 'lmstudio', ['qa'])
}

test('a new home has both to settle, and is told the one that is missing', () => {
  expect(setupState(env.db, {})).toEqual({ model: false, commands: false })
  expect(setupMissing(setupState(env.db, {}))).toContain('connect a model provider first')

  connectModel()
  // A model alone does not open the rest: nobody has said where commands run.
  expect(setupState(env.db, {})).toEqual({ model: true, commands: false })
  expect(isSetupComplete(env.db, {})).toBe(false)
  const missing = setupMissing(setupState(env.db, {}))
  expect(missing).toContain('say where Agents run commands first')
  expect(missing).toContain('bazilion config set BAZILION_BASH_SANDBOX docker')
  expect(missing).toContain('bazilion config set BAZILION_BASH_SANDBOX off')
})

test('where commands run is said by the stored setting or by the daemon’s environment', () => {
  connectModel()
  for (const value of ['off', 'docker']) {
    openConfig(env.db).set(COMMANDS_SETTING, value)
    expect(setupState(env.db, {})).toEqual({ model: true, commands: true })
    expect(setupMissing(setupState(env.db, {}))).toBeNull()
  }
  // Taken away again before any Agent exists, it is asked again.
  openConfig(env.db).set(COMMANDS_SETTING, '  ')
  expect(isSetupComplete(env.db, {})).toBe(false)
  openConfig(env.db).remove(COMMANDS_SETTING)
  expect(isSetupComplete(env.db, {})).toBe(false)

  expect(isSetupComplete(env.db, { [COMMANDS_SETTING]: 'docker' })).toBe(true)
  expect(isSetupComplete(env.db, { [COMMANDS_SETTING]: ' ' })).toBe(false)
  // Saying where commands run does not stand in for a model.
  providerStateRepo.setEnabled(env.db, 'lmstudio', false)
  expect(setupState(env.db, { [COMMANDS_SETTING]: 'off' })).toEqual({
    model: false,
    commands: true,
  })
})

test('a home that already has Agents goes on as it is, with nothing stored', () => {
  connectModel()
  createProfile(env.db, env.paths, { id: 'p', defaultModel: 'lmstudio:qa' })
  const agent = spawnAgent(env.db, env.paths, { profileId: 'p', teamId: env.teamId })
  // As a home from before 0.69.0 is: Agents, and no stored answer.
  expect(openConfig(env.db).get(COMMANDS_SETTING)).toBeUndefined()
  expect(setupState(env.db, {})).toEqual({ model: true, commands: true })
  // An archived Agent has run commands too.
  agentRepo.archive(env.db, agent.id)
  expect(isSetupComplete(env.db, {})).toBe(true)
})

test('a start stores an answer given without the question, so that it cannot go away', () => {
  const stored = () => openConfig(env.db).get(COMMANDS_SETTING)
  // A new home, and nothing said: nothing is stored, and the question stays.
  expect(keepWhereCommandsRun(env.db, {})).toBeNull()
  expect(stored()).toBeUndefined()
  // The environment names no place: every command is refused as it is; nothing is kept.
  expect(keepWhereCommandsRun(env.db, { [COMMANDS_SETTING]: 'true' })).toBeNull()
  expect(stored()).toBeUndefined()

  // The environment answers: a later start without it must not fall back to this computer.
  expect(keepWhereCommandsRun(env.db, { [COMMANDS_SETTING]: ' docker ' })).toEqual({
    from: 'environment',
    place: 'docker',
  })
  expect(stored()).toBe('docker')
  expect(isSetupComplete(env.db, {})).toBe(false)
  connectModel()
  expect(isSetupComplete(env.db, {})).toBe(true)
  // What is stored is never replaced by a start.
  expect(keepWhereCommandsRun(env.db, { [COMMANDS_SETTING]: 'off' })).toBeNull()
  expect(keepWhereCommandsRun(env.db, {})).toBeNull()
  expect(stored()).toBe('docker')
})

test('a home from before the question has what it lived with stored, and is not asked later', () => {
  connectModel()
  createProfile(env.db, env.paths, { id: 'p', defaultModel: 'lmstudio:qa' })
  const agent = spawnAgent(env.db, env.paths, { profileId: 'p', teamId: env.teamId })
  expect(keepWhereCommandsRun(env.db, {})).toEqual({ from: 'before', place: 'off' })
  expect(openConfig(env.db).get(COMMANDS_SETTING)).toBe('off')
  // Its last Agent deleted, it still has its answer: the question does not come back.
  agentRepo.remove(env.db, agent.id)
  expect(agentRepo.list(env.db, { includeArchived: true })).toEqual([])
  expect(setupState(env.db, {})).toEqual({ model: true, commands: true })
})
