// A Team is deleted with the Agents it has, all of them or none: only with exactly those named,
// only while none of them is working, and with what they had running stopped first.

import { existsSync } from 'node:fs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp } from '../../src/app.ts'
import { archiveAgent } from '../../src/core/agent/archive.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import * as providerModels from '../../src/core/repos/providerModels.ts'
import * as providerState from '../../src/core/repos/providerState.ts'
import * as teamRepo from '../../src/core/repos/teams.ts'
import * as webTokens from '../../src/core/repos/webTokens.ts'
import { registerTeam } from '../../src/core/team/register.ts'
import { isActiveAgent, registerAgent, unregisterAgent } from '../../src/lib/agent-cancel.ts'
import { closeMemory } from '../../src/lib/memory/service.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
let token: string
const stopped = vi.hoisted(() => ({ helpers: [] as string[], jobs: [] as string[] }))
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: token }),
}))
vi.mock('../../src/lib/helpers.ts', async (original) => ({
  ...(await original<typeof import('../../src/lib/helpers.ts')>()),
  stopAgentHelpers: async (id: string) => {
    stopped.helpers.push(id)
  },
}))
vi.mock('../../src/lib/jobs.ts', async (original) => ({
  ...(await original<typeof import('../../src/lib/jobs.ts')>()),
  stopAgentJobs: async (_paths: unknown, id: string) => {
    stopped.jobs.push(id)
  },
}))

let mira: string
let dev: string
let quill: string
let otto: string
beforeEach(() => {
  env = makeTestEnv()
  token = webTokens.create(env.db, 'test', { kind: 'bootstrap' }).token
  providerState.setEnabled(env.db, 'lmstudio', true)
  providerModels.replace(env.db, 'lmstudio', ['test'])
  createProfile(env.db, env.paths, { id: 'test', defaultModel: 'lmstudio:test' })
  registerTeam(env.db, { id: 'launch', name: 'Launch' }, env.paths)
  const spawn = (name: string, teamId = 'launch') =>
    spawnAgent(env.db, env.paths, { profileId: 'test', teamId, name }).id
  mira = spawn('Mira')
  dev = spawn('Dev')
  quill = spawn('Quill')
  archiveAgent(env.db, quill)
  otto = spawn('Otto', env.teamId)
  stopped.helpers.length = 0
  stopped.jobs.length = 0
})
afterEach(async () => {
  for (const id of [mira, dev, quill, otto]) unregisterAgent(id)
  // A deleted Team's notes leave the search index, which that opens: Windows removes no home
  // with an open file in it.
  await closeMemory(env.db)
  env.cleanup()
})

function remove(path: string, body?: unknown) {
  return createApp().request(`/api${path}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

const whole = () => {
  expect(teamRepo.get(env.db, 'launch', env.paths)).not.toBeNull()
  for (const id of [mira, dev, quill, otto]) expect(agentRepo.get(env.db, id)).not.toBeNull()
  expect(stopped).toEqual({ helpers: [], jobs: [] })
}

test('a Team with Agents is refused until they are named, and says who they are', async () => {
  const answer = await remove('/teams/launch')
  expect(answer.status).toBe(400)
  expect(await answer.json()).toEqual({
    error:
      'Launch still has 3 Agents: Mira, Dev and Quill. Delete them with the Team, or move them to another Team first.',
    code: 'team_has_agents',
  })
  whole()
})

test('named, its Agents go with it: what they had running is stopped, the rest stays', async () => {
  const dirs = [mira, dev, quill].map((id) => agentRepo.get(env.db, id)?.dir ?? '')
  const answer = await remove('/teams/launch', { agents: [mira, dev, quill] })
  expect(answer.status).toBe(204)
  expect(teamRepo.get(env.db, 'launch', env.paths)).toBeNull()
  for (const id of [mira, dev, quill]) expect(agentRepo.get(env.db, id)).toBeNull()
  for (const dir of dirs) expect(existsSync(dir)).toBe(false)
  expect(stopped.helpers.sort()).toEqual([mira, dev, quill].sort())
  expect(stopped.jobs.sort()).toEqual([mira, dev, quill].sort())
  // Nothing of it is held afterwards, and the other Team is as it was.
  for (const id of [mira, dev, quill]) expect(isActiveAgent(id)).toBe(false)
  expect(agentRepo.get(env.db, otto)).not.toBeNull()
  expect(teamRepo.get(env.db, env.teamId, env.paths)).not.toBeNull()
})

test('Agents that are working refuse the whole delete, by name, with nothing stopped', async () => {
  registerAgent(mira, new AbortController())
  registerAgent(dev, new AbortController())
  const answer = await remove('/teams/launch', { agents: [mira, dev, quill] })
  expect(answer.status).toBe(409)
  expect(await answer.json()).toEqual({
    error: 'Mira and Dev are working. Stop them or wait until they are done, then delete the Team.',
    code: 'agent_turn_active',
  })
  whole()
  // The one that was free is not left held by the refusal.
  expect(isActiveAgent(quill)).toBe(false)

  unregisterAgent(mira)
  const one = await remove('/teams/launch', { agents: [mira, dev, quill] })
  expect(((await one.json()) as { error: string }).error).toBe(
    'Dev is working. Stop it or wait until it is done, then delete the Team.',
  )
  whole()

  unregisterAgent(dev)
  expect((await remove('/teams/launch', { agents: [mira, dev, quill] })).status).toBe(204)
})

test('work that gives way does not hold a delete up: it is ended', async () => {
  const summary = new AbortController()
  registerAgent(mira, summary, { hold: { busy: 'summarizing its conversation' } })
  expect((await remove('/teams/launch', { agents: [mira, dev, quill] })).status).toBe(204)
  expect(summary.signal.aborted).toBe(true)
  expect(agentRepo.get(env.db, mira)).toBeNull()
})

test('Agents other than the ones named refuse the delete: nothing is stopped or deleted', async () => {
  for (const agents of [[mira, dev], [mira, dev, quill, otto], [mira, dev, otto], []]) {
    const answer = await remove('/teams/launch', { agents })
    expect(answer.status).toBe(409)
    expect(await answer.json()).toEqual({
      error:
        'The Agents of Launch are no longer the ones named. Look at the Team again, then delete it.',
      code: 'team_agents_changed',
    })
    whole()
  }
})

test('what is named must be a list of ids', async () => {
  for (const agents of ['all', [1, 2], [mira, null], { mira: true }]) {
    const answer = await remove('/teams/launch', { agents })
    expect(answer.status).toBe(400)
    expect(await answer.json()).toEqual({ error: 'agents must be a list of Agent ids' })
    whole()
  }
})

test('a Team without Agents needs none named', async () => {
  registerTeam(env.db, { id: 'empty' }, env.paths)
  expect((await remove('/teams/empty')).status).toBe(204)
  expect(teamRepo.get(env.db, 'empty', env.paths)).toBeNull()
  expect((await remove('/teams/empty')).status).toBe(404)
})

test('an Agent deleted alone has its helpers and its background jobs stopped first', async () => {
  registerAgent(otto, new AbortController())
  expect((await remove(`/agents/${otto}`)).status).toBe(409)
  expect(stopped).toEqual({ helpers: [], jobs: [] })
  unregisterAgent(otto)
  expect((await remove(`/agents/${otto}`)).status).toBe(204)
  expect(stopped).toEqual({ helpers: [otto], jobs: [otto] })
  expect(agentRepo.get(env.db, otto)).toBeNull()
})
