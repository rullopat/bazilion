// Telegram makes Agents without passing the HTTP gate, so it asks the same question itself
// (BAZ-114): no Agent before it has been said where commands run.

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  agentRepo,
  COMMANDS_SETTING,
  createProfile,
  openConfig,
  profileRepo,
} from '../../src/core/index.ts'
import { spawnAndBind } from '../../src/lib/telegram/commands/spawn.ts'
import { spawnTeamAndBind } from '../../src/lib/telegram/commands/spawn-team.ts'
import type { CommandApi } from '../../src/lib/telegram/commands/types.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
  vi.stubEnv(COMMANDS_SETTING, undefined)
  createProfile(env.db, env.paths, { id: 'p', defaultModel: 'lmstudio:qa' })
})
afterEach(() => {
  env.cleanup()
  vi.unstubAllEnvs()
})

// A refusal comes before any topic is made: Telegram is not asked until the Agent exists.
const api = {
  createForumTopic: vi.fn(async () => ({ message_thread_id: 7, name: 'first', icon_color: 0 })),
} as unknown as CommandApi

// Not on Windows: the Docker sandbox is not offered there.
test.skipIf(process.platform === 'win32')(
  '/spawn and /spawn_team make nothing until it has been said where commands run',
  async () => {
    const ctx = { db: env.db, paths: env.paths, api, chatId: -100 }
    const profile = profileRepo.get(env.db, 'p')
    if (!profile) throw new Error('no profile')

    const refused = await spawnAndBind(ctx, profile, 'first', env.teamId)
    expect(refused.text).toContain('First run is not finished')
    expect(refused.text).toContain('bazilion config set BAZILION_BASH_SANDBOX docker')
    const team = await spawnTeamAndBind(ctx, 'no-such-template', null)
    expect(team.text).toContain('First run is not finished')
    expect(agentRepo.list(env.db, { includeArchived: true })).toEqual([])
    expect(api.createForumTopic).not.toHaveBeenCalled()

    // Said: the Agent is made, and its topic with it.
    openConfig(env.db).set(COMMANDS_SETTING, 'docker')
    const made = await spawnAndBind(ctx, profile, 'first', env.teamId)
    expect(made.text).toContain('Spawned <code>first</code>')
    expect(agentRepo.list(env.db).map((agent) => agent.name)).toEqual(['first'])
    expect(api.createForumTopic).toHaveBeenCalledTimes(1)
  },
)
