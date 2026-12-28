// About you over the API: read, saved with what the editor started from, capped; and the Team's
// switch that leaves it out of its Agents' instructions.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AboutYou, Team } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

let home: string
let oldHome: string | undefined

beforeEach(() => {
  oldHome = process.env.BAZILION_HOME
  home = mkdtempSync(join(tmpdir(), 'bazilion-about-you-route-'))
  process.env.BAZILION_HOME = home
  vi.resetModules()
})

afterEach(async () => {
  try {
    ;(await import('../../src/lib/ctx.ts')).getCtx().db.close()
  } catch {}
  if (oldHome === undefined) delete process.env.BAZILION_HOME
  else process.env.BAZILION_HOME = oldHome
  rmSync(home, { recursive: true, force: true })
  vi.resetModules()
})

async function open() {
  const { createApp } = await import('../../src/app.ts')
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const ctx = getCtx()
  const now = Date.now()
  // First run settled: a chat model in use, and where commands run.
  ctx.db.raw.run(
    "INSERT INTO provider_state (provider_id, enabled, updated_at) VALUES ('lmstudio', 1, ?)",
    [now],
  )
  ctx.db.raw.run(
    "INSERT INTO provider_models (provider, model, added_at) VALUES ('lmstudio', 'qa', ?)",
    [now],
  )
  ctx.db.raw.run(
    "INSERT INTO config (key, value, updated_at) VALUES ('BAZILION_BASH_SANDBOX', 'off', ?)",
    [now],
  )
  const { registerTeam } = await import('../../src/core/index.ts')
  registerTeam(ctx.db, { id: 'team', name: 'Team' }, ctx.paths)
  const app = createApp()
  const headers = { authorization: `Bearer ${ctx.authToken}`, 'content-type': 'application/json' }
  const send = (path: string, method: string, body?: object) =>
    app.request(path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { ctx, send }
}

test('About you is empty in a new home, then reads what was saved', async () => {
  const { send } = await open()
  expect((await (await send('/api/about-you', 'GET')).json()) as AboutYou).toEqual({
    text: '',
    updatedAt: null,
  })
  const saved = (await (
    await send('/api/about-you', 'PUT', { text: 'I am Lena.' })
  ).json()) as AboutYou
  expect(saved.text).toBe('I am Lena.')
  expect(saved.updatedAt).toEqual(expect.any(Number))
  expect(((await (await send('/api/about-you', 'GET')).json()) as AboutYou).text).toBe('I am Lena.')
})

test('a save from an editor that is behind an Agent is refused, and nothing changes', async () => {
  const { send } = await open()
  expect((await send('/api/about-you', 'PUT', { text: 'Name: Lena' })).status).toBe(200)
  const stale = await send('/api/about-you', 'PUT', { text: 'Call me L.', expected: '' })
  expect(stale.status).toBe(409)
  expect(((await stale.json()) as { code: string }).code).toBe('about_you_changed')
  expect(((await (await send('/api/about-you', 'GET')).json()) as AboutYou).text).toBe('Name: Lena')
  const fresh = await send('/api/about-you', 'PUT', { text: 'Call me L.', expected: 'Name: Lena' })
  expect(fresh.status).toBe(200)
})

test('About you is capped as a Team’s notes are, and needs a text', async () => {
  const { send } = await open()
  const { USER_MD_MAX_BYTES } = await import('../../src/lib/user-md-host.ts')
  expect(
    (await send('/api/about-you', 'PUT', { text: 'x'.repeat(USER_MD_MAX_BYTES + 1) })).status,
  ).toBe(413)
  expect(
    (await send('/api/about-you', 'PUT', { text: 'x'.repeat(USER_MD_MAX_BYTES) })).status,
  ).toBe(200)
  expect((await send('/api/about-you', 'PUT', {})).status).toBe(400)
})

test('a Team reads About you until it is told not to, and its Agents are then not told it', async () => {
  const { ctx, send } = await open()
  const { createProfile, spawnAgent, resolveAgent } = await import('../../src/core/index.ts')
  await send('/api/about-you', 'PUT', { text: 'I am Lena.' })
  const team = (await (await send('/api/teams/team', 'GET')).json()) as Team
  expect(team.readsAboutYou).toBe(true)
  createProfile(ctx.db, ctx.paths, { id: 'p', defaultModel: 'lmstudio:qa' })
  const agent = spawnAgent(ctx.db, ctx.paths, { profileId: 'p', teamId: 'team' })
  expect(resolveAgent(ctx.db, ctx.paths, agent.id).aboutYou).toBe('I am Lena.')

  const off = await send('/api/teams/team/about-you', 'PUT', { reads: false })
  expect(((await off.json()) as Team).readsAboutYou).toBe(false)
  expect(resolveAgent(ctx.db, ctx.paths, agent.id).aboutYou).toBeNull()
  // About you itself is as it was.
  expect(((await (await send('/api/about-you', 'GET')).json()) as AboutYou).text).toBe('I am Lena.')

  expect((await send('/api/teams/team/about-you', 'PUT', { reads: 'no' })).status).toBe(400)
  expect((await send('/api/teams/none/about-you', 'PUT', { reads: true })).status).toBe(404)
})

test('About you can be read and written before first run is settled; Teams cannot', async () => {
  const { createApp } = await import('../../src/app.ts')
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const ctx = getCtx()
  const app = createApp()
  const headers = { authorization: `Bearer ${ctx.authToken}`, 'content-type': 'application/json' }
  // No provider and no place for commands yet: the daemon answers only what Setup needs.
  const teams = await app.request('/api/teams', { headers })
  expect(teams.status).toBe(409)
  expect(((await teams.json()) as { error: string }).error).toContain('setup incomplete')
  const saved = await app.request('/api/about-you', {
    method: 'PUT',
    headers,
    body: JSON.stringify({ text: 'I am Lena.' }),
  })
  expect(saved.status).toBe(200)
  expect(((await (await app.request('/api/about-you', { headers })).json()) as AboutYou).text).toBe(
    'I am Lena.',
  )
  // Without a token it is as closed as everything else.
  expect((await app.request('/api/about-you')).status).toBe(401)
  // The voices of a speech model chosen on Setup → What Agents can do are asked for there: the answer is
  // about speech (none is chosen here), not about first run.
  const voices = await app.request('/api/speech/voices', { headers })
  expect(((await voices.json()) as { error: string }).error).not.toContain('setup incomplete')
  // What speaks stays closed.
  const speak = await app.request('/api/speech', { method: 'POST', headers, body: '{}' })
  expect(((await speak.json()) as { error: string }).error).toContain('setup incomplete')
})
