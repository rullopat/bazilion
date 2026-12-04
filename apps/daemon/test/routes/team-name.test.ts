// A Team's name: given when it is made (also from a Team template), changed by PATCH, one line
// and no other Team's, whatever its case. Its ID never changes.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

let home: string
let oldHome: string | undefined
let oldScheduler: string | undefined

beforeEach(() => {
  oldHome = process.env.BAZILION_HOME
  oldScheduler = process.env.BAZILION_SCHEDULER
  home = mkdtempSync(join(tmpdir(), 'bazilion-team-name-route-'))
  process.env.BAZILION_HOME = home
  process.env.BAZILION_SCHEDULER = 'off'
  vi.resetModules()
})

afterEach(async () => {
  try {
    ;(await import('../../src/lib/ctx.ts')).getCtx().db.close()
  } catch {}
  if (oldHome === undefined) delete process.env.BAZILION_HOME
  else process.env.BAZILION_HOME = oldHome
  if (oldScheduler === undefined) delete process.env.BAZILION_SCHEDULER
  else process.env.BAZILION_SCHEDULER = oldScheduler
  rmSync(home, { recursive: true, force: true })
  vi.resetModules()
})

async function startApp() {
  const core = await import('../../src/core/index.ts')
  const { createApp } = await import('../../src/app.ts')
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const ctx = getCtx()
  // A chat model in use and where commands run: the daemon answers nothing else until then.
  core.providerStateRepo.setEnabled(ctx.db, 'lmstudio', true)
  core.providerModelRepo.replace(ctx.db, 'lmstudio', ['model'])
  core.openConfig(ctx.db).set(core.COMMANDS_SETTING, 'off')
  core.createProfile(ctx.db, ctx.paths, { id: 'p', defaultModel: 'm' })
  const app = createApp()
  const headers = { authorization: `Bearer ${ctx.authToken}`, 'content-type': 'application/json' }
  const call = async (method: string, path: string, body?: object) => {
    const response = await app.request(path, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  }
  return { call }
}

test('a Team is renamed, its ID stays, and a name another Team has is refused in any case', async () => {
  const { call } = await startApp()
  expect((await call('POST', '/api/teams', { id: 'launch', name: 'Launch' })).status).toBe(201)
  expect((await call('POST', '/api/teams', { id: 'support', name: 'Support' })).status).toBe(201)

  const renamed = await call('PATCH', '/api/teams/launch', { name: '  Launch crew  ' })
  expect(renamed.status).toBe(200)
  expect(renamed.body).toMatchObject({ id: 'launch', name: 'Launch crew' })
  expect((await call('GET', '/api/teams/launch')).body.name).toBe('Launch crew')
  // Its own name in another case is its own to take.
  expect((await call('PATCH', '/api/teams/launch', { name: 'LAUNCH CREW' })).status).toBe(200)

  const taken = await call('PATCH', '/api/teams/launch', { name: 'support' })
  expect(taken.status).toBe(409)
  expect(taken.body.error).toBe('A Team is already named support: choose another name.')
  expect((await call('PATCH', '/api/teams/launch', { name: '   ' })).status).toBe(400)
  expect((await call('PATCH', '/api/teams/launch', { name: 'Two\nlines' })).body.error).toBe(
    'A name is one line of text, without control characters.',
  )
  expect((await call('PATCH', '/api/teams/launch', {})).status).toBe(400)
  expect((await call('PATCH', '/api/teams/ghost', { name: 'Ghost' })).status).toBe(404)
  expect((await call('GET', '/api/teams/launch')).body.name).toBe('LAUNCH CREW')

  // Making a Team keeps to the same rules; a name left out is its ID.
  expect((await call('POST', '/api/teams', { id: 'other', name: 'Support' })).status).toBe(409)
  expect((await call('POST', '/api/teams', { id: 'other', name: 'Bad\u0007' })).status).toBe(400)
  expect((await call('POST', '/api/teams', { id: 'other', name: 7 })).status).toBe(400)
  const plain = await call('POST', '/api/teams', { id: 'other', name: '  ' })
  expect(plain.body).toMatchObject({ id: 'other', name: 'other' })
  // A Team made without a name is never refused for it: its ID, numbered when another has it.
  expect((await call('PATCH', '/api/teams/other', { name: 'Fresh' })).status).toBe(200)
  const unnamed = await call('POST', '/api/teams', { id: 'fresh' })
  expect(unnamed.status).toBe(201)
  expect(unnamed.body).toMatchObject({ id: 'fresh', name: 'fresh 2' })
})

test("first run's seed is not refused when another Team is called Default, and saving models works", async () => {
  const { call } = await startApp()
  // The Default Team and template are gone, and another Team took the name, in another case.
  await call('DELETE', '/api/teams/default')
  await call('DELETE', '/api/profiles/default')
  expect((await call('GET', '/api/teams/default')).status).toBe(404)
  expect((await call('POST', '/api/teams', { id: 'mine', name: 'DEFAULT' })).status).toBe(201)

  // Saving the models seeds them again, and answers as a save does.
  const saved = await call('PUT', '/api/config/providers/lmstudio/models', { models: ['model'] })
  expect(saved.status, JSON.stringify(saved.body)).toBe(200)
  expect((await call('GET', '/api/teams/default')).body).toMatchObject({ name: 'Default 2' })
  expect((await call('GET', '/api/profiles/default')).status).toBe(200)
})

test('a Team template names the Team it makes, and refuses a name for one that exists', async () => {
  const { call } = await startApp()
  expect(
    (
      await call('POST', '/api/team-templates', {
        id: 'launch-crew',
        name: 'Launch crew',
        slots: [{ profileId: 'p', agentName: 'Lead' }],
      })
    ).status,
  ).toBe(201)

  const made = await call('POST', '/api/team-templates/launch-crew/spawn', {
    teamId: 'launch',
    teamName: 'Launch',
  })
  expect(made.status, JSON.stringify(made.body)).toBe(201)
  expect((await call('GET', '/api/teams/launch')).body.name).toBe('Launch')

  // Into a Team that exists: it keeps its name, and a name given for it is refused.
  const named = await call('POST', '/api/team-templates/launch-crew/spawn', {
    teamId: 'launch',
    teamName: 'Other',
  })
  expect(named.status).toBe(400)
  expect(named.body.error).toContain('a name is given only to a Team this makes')
  // A new Team cannot take a name another has.
  const clash = await call('POST', '/api/team-templates/launch-crew/spawn', {
    teamId: 'second',
    teamName: 'launch',
  })
  expect(clash.status).toBe(409)
  expect((await call('GET', '/api/teams/second')).status).toBe(404)
  // Without a name, as before, the new Team is called by its ID.
  expect(
    (await call('POST', '/api/team-templates/launch-crew/spawn', { teamId: 'third' })).status,
  ).toBe(201)
  expect((await call('GET', '/api/teams/third')).body.name).toBe('third')
})
