import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TeamPolicy, TeamTemplate } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

let home: string
let oldHome: string | undefined
let oldScheduler: string | undefined

beforeEach(() => {
  oldHome = process.env.BAZILION_HOME
  oldScheduler = process.env.BAZILION_SCHEDULER
  home = mkdtempSync(join(tmpdir(), 'bazilion-team-template-route-'))
  process.env.BAZILION_HOME = home
  process.env.BAZILION_SCHEDULER = 'off'
  vi.resetModules()
})

afterEach(async () => {
  try {
    const { getCtx } = await import('../../src/lib/ctx.ts')
    const { closeMemory } = await import('../../src/lib/memory/service.ts')
    // Windows removes no file that is still open: the memory index first, then the database.
    await closeMemory(getCtx().db)
    getCtx().db.close()
  } catch {}
  if (oldHome === undefined) delete process.env.BAZILION_HOME
  else process.env.BAZILION_HOME = oldHome
  if (oldScheduler === undefined) delete process.env.BAZILION_SCHEDULER
  else process.env.BAZILION_SCHEDULER = oldScheduler
  rmSync(home, { recursive: true, force: true })
  vi.resetModules()
})

async function setup() {
  const core = await import('../../src/core/index.ts')
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const { createApp } = await import('../../src/app.ts')
  const ctx = getCtx()
  core.providerStateRepo.setEnabled(ctx.db, 'lmstudio', true)
  core.providerModelRepo.replace(ctx.db, 'lmstudio', ['model'])
  // The other thing first run settles before the first Agent: where commands run.
  core.openConfig(ctx.db).set(core.COMMANDS_SETTING, 'off')
  core.createProfile(ctx.db, ctx.paths, { id: 'p', defaultModel: 'm' })
  const app = createApp()
  const call = (path: string, init: { method?: string; body?: unknown } = {}) =>
    app.request(path, {
      method: init.method ?? 'GET',
      headers: {
        authorization: `Bearer ${ctx.authToken}`,
        'content-type': 'application/json',
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })
  return { core, ctx, app, call }
}

const roster = {
  name: 'Review team',
  userMd: '# Review',
  policyMode: 'restricted',
  slots: [
    { profileId: 'p', agentName: 'author' },
    { profileId: 'p', agentName: 'reviewer', layoutPosition: { x: 10, y: 20 } },
  ],
  edges: [
    { from: 0, to: 1 },
    { from: 1, to: 0 },
    { from: 1, to: 'outside' },
  ],
}

test('templates are created, read, replaced and deleted as one plain document', async () => {
  const { app, call } = await setup()
  expect((await app.request('/api/team-templates')).status).toBe(401)

  const created = await call('/api/team-templates', {
    method: 'POST',
    body: { id: 'review', ...roster },
  })
  expect(created.status).toBe(201)
  expect((await created.json()) as TeamTemplate).toMatchObject({
    id: 'review',
    policyMode: 'restricted',
    slots: [
      { agentName: 'author', layoutPosition: null },
      { agentName: 'reviewer', layoutPosition: { x: 10, y: 20 } },
    ],
    edges: expect.arrayContaining([{ from: 1, to: 'outside' }]),
  })
  expect(
    (await call('/api/team-templates', { method: 'POST', body: { id: 'review', name: 'x' } }))
      .status,
  ).toBe(400)

  const replaced = await call('/api/team-templates/review', {
    method: 'PUT',
    body: { name: 'Solo', slots: [{ profileId: 'p', agentName: 'solo' }] },
  })
  expect(replaced.status).toBe(200)
  expect((await replaced.json()) as TeamTemplate).toMatchObject({
    name: 'Solo',
    policyMode: 'open',
    userMd: null,
    slots: [{ agentName: 'solo' }],
    edges: [],
  })
  expect(((await (await call('/api/team-templates')).json()) as TeamTemplate[]).length).toBe(1)

  expect((await call('/api/team-templates/review', { method: 'DELETE' })).status).toBe(204)
  expect((await call('/api/team-templates/review')).status).toBe(404)
  expect((await call('/api/team-templates/review', { method: 'DELETE' })).status).toBe(404)
})

test('invalid template bodies are refused without changing the stored template', async () => {
  const { call } = await setup()
  await call('/api/team-templates', { method: 'POST', body: { id: 'team', ...roster } })
  for (const body of [
    { ...roster, slots: [{ profileId: 'missing', agentName: 'x' }], edges: [] },
    { ...roster, edges: [{ from: 0, to: 2 }] },
    { ...roster, edges: [{ from: 0, to: 0 }] },
    { ...roster, edges: [{ from: 'outside', to: 'outside' }] },
    { ...roster, policyMode: 'closed' },
    { ...roster, name: '' },
  ]) {
    expect((await call('/api/team-templates/team', { method: 'PUT', body })).status).toBe(400)
  }
  expect(((await (await call('/api/team-templates/team')).json()) as TeamTemplate).name).toBe(
    'Review team',
  )
})

test('spawning into a new Team creates its Agents, edges, mode and USER.md', async () => {
  const { ctx, call } = await setup()
  await call('/api/team-templates', { method: 'POST', body: { id: 'review', ...roster } })

  const spawned = await call('/api/team-templates/review/spawn', {
    method: 'POST',
    body: { teamId: 'fresh' },
  })
  expect(spawned.status).toBe(201)
  const { agents, team } = (await spawned.json()) as {
    agents: Array<{ id: string; name: string }>
    team: TeamPolicy
  }
  expect(agents.map((agent) => agent.name)).toEqual(['author', 'reviewer'])
  const [author, reviewer] = agents.map((agent) => agent.id)
  expect(team).toMatchObject({ teamId: 'fresh', mode: 'restricted' })
  expect(team.edges).toEqual(
    expect.arrayContaining([
      { from: author, to: reviewer },
      { from: reviewer, to: author },
      { from: reviewer, to: 'outside' },
    ]),
  )
  expect(team.edges).toHaveLength(3)
  const fresh = (await (await call('/api/teams/fresh')).json()) as { userMd: string }
  expect(fresh.userMd).toBe('# Review')
  expect(existsSync(ctx.paths.teamDir('fresh'))).toBe(true)
})

test('spawning into an existing Team appends with unique names and keeps its mode', async () => {
  const { call } = await setup()
  await call('/api/team-templates', { method: 'POST', body: { id: 'review', ...roster } })
  await call('/api/team-templates/review/spawn', { method: 'POST', body: { teamId: 'shared' } })
  await call('/api/teams/shared/policy', { method: 'PATCH', body: { mode: 'open' } })

  const again = await call('/api/team-templates/review/spawn', {
    method: 'POST',
    body: { teamId: 'shared' },
  })
  expect(again.status).toBe(201)
  const policy = (await (await call('/api/teams/shared/policy')).json()) as TeamPolicy
  expect(policy.mode).toBe('open')
  expect(policy.members.map((agent) => agent.name).sort()).toEqual([
    'author',
    'author-2',
    'reviewer',
    'reviewer-2',
  ])
  expect(policy.edges).toHaveLength(6)
})

test('a slot named like an Agent of the Team in another case gets a number, not a refusal', async () => {
  const { call } = await setup()
  await call('/api/team-templates', { method: 'POST', body: { id: 'review', ...roster } })
  await call('/api/team-templates/review/spawn', { method: 'POST', body: { teamId: 'shared' } })
  await call('/api/team-templates', {
    method: 'POST',
    body: { id: 'shouty', ...roster, slots: [{ profileId: 'p', agentName: 'AUTHOR' }], edges: [] },
  })
  const spawned = await call('/api/team-templates/shouty/spawn', {
    method: 'POST',
    body: { teamId: 'shared' },
  })
  expect(spawned.status).toBe(201)
  const policy = (await (await call('/api/teams/shared/policy')).json()) as TeamPolicy
  expect(policy.members.map((agent) => agent.name)).toContain('AUTHOR-2')
})

test('a failed spawn leaves no new Team or Agent directories behind', async () => {
  const { ctx, call } = await setup()
  await call('/api/team-templates', { method: 'POST', body: { id: 'review', ...roster } })
  ctx.db.raw.run("UPDATE team_template_slots SET agent_name = '' WHERE position = 1")
  ctx.db.raw.run('DROP TABLE team_policy_edges')
  const failed = await call('/api/team-templates/review/spawn', {
    method: 'POST',
    body: { teamId: 'broken' },
  })
  // The dropped table makes the spawn fail inside the daemon.
  expect(failed.status).toBe(500)
  expect(existsSync(ctx.paths.teamDir('broken'))).toBe(false)
  // Nor its memory, which would keep the next Team of that name from being made.
  expect(existsSync(ctx.paths.teamMemoryDir('broken'))).toBe(false)
  expect(ctx.db.raw.query('SELECT id FROM agents').all()).toEqual([])
  expect(readdirSync(ctx.paths.agentsDir)).toEqual([])
})

test('a refused spawn target is never removed from disk', async () => {
  const { ctx, call } = await setup()
  await call('/api/team-templates', { method: 'POST', body: { id: 'review', ...roster } })
  const before = readdirSync(ctx.paths.home).sort()

  const escaping = await call('/api/team-templates/review/spawn', {
    method: 'POST',
    body: { teamId: '..' },
  })
  expect(escaping.status).toBe(400)
  expect(((await escaping.json()) as { error: string }).error).toContain('invalid slug')
  expect(readdirSync(ctx.paths.home).sort()).toEqual(before)
  expect(existsSync(ctx.paths.db)).toBe(true)
  expect(existsSync(ctx.paths.authFile)).toBe(true)

  // A slot already on disk without a Team row belongs to someone else: refuse, keep it.
  mkdirSync(ctx.paths.teamDir('stale'), { recursive: true })
  writeFileSync(join(ctx.paths.teamDir('stale'), 'notes.md'), 'keep me')
  const occupied = await call('/api/team-templates/review/spawn', {
    method: 'POST',
    body: { teamId: 'stale' },
  })
  expect(occupied.status).toBe(400)
  expect(((await occupied.json()) as { error: string }).error).toContain('already on disk')
  expect(readFileSync(join(ctx.paths.teamDir('stale'), 'notes.md'), 'utf8')).toBe('keep me')
  expect(ctx.db.raw.query('SELECT id FROM agents').all()).toEqual([])
  expect(readdirSync(ctx.paths.agentsDir)).toEqual([])
})

test('a live Team is saved as a template with its members, edges, mode and USER.md', async () => {
  const { call } = await setup()
  await call('/api/team-templates', { method: 'POST', body: { id: 'review', ...roster } })
  await call('/api/team-templates/review/spawn', { method: 'POST', body: { teamId: 'live' } })

  const saved = await call('/api/teams/live/policy/save-as-template', {
    method: 'POST',
    body: { id: 'copy', name: 'Copy' },
  })
  expect(saved.status).toBe(201)
  expect((await saved.json()) as TeamTemplate).toMatchObject({
    id: 'copy',
    name: 'Copy',
    userMd: '# Review',
    policyMode: 'restricted',
    slots: [{ agentName: 'author' }, { agentName: 'reviewer' }],
    edges: expect.arrayContaining([
      { from: 0, to: 1 },
      { from: 1, to: 0 },
      { from: 1, to: 'outside' },
    ]),
  })
  expect(
    (
      await call('/api/teams/live/policy/save-as-template', {
        method: 'POST',
        body: { id: 'copy', name: 'Again' },
      })
    ).status,
  ).toBe(400)
})

test('a connection for answers only is kept by a template, a Team made from it and a Team saved as one', async () => {
  const { call } = await setup()
  const made = await call('/api/team-templates', {
    method: 'POST',
    body: {
      id: 'desk',
      name: 'Desk',
      policyMode: 'restricted',
      slots: [
        { profileId: 'p', agentName: 'lead' },
        { profileId: 'p', agentName: 'worker' },
      ],
      edges: [
        { from: 0, to: 1 },
        { from: 1, to: 0, answersOnly: true },
        { from: 1, to: 'outside', answersOnly: false },
      ],
    },
  })
  expect(made.status).toBe(201)
  const edges = [
    { from: 0, to: 1 },
    { from: 1, to: 0, answersOnly: true },
    { from: 1, to: 'outside' },
  ]
  expect(((await made.json()) as TeamTemplate).edges).toEqual(edges)
  expect(((await (await call('/api/team-templates/desk')).json()) as TeamTemplate).edges).toEqual(
    edges,
  )

  const spawned = await call('/api/team-templates/desk/spawn', {
    method: 'POST',
    body: { teamId: 'desk-team' },
  })
  const { agents, team } = (await spawned.json()) as {
    agents: Array<{ id: string }>
    team: TeamPolicy
  }
  const [lead, worker] = agents.map((agent) => agent.id) as [string, string]
  expect(team.edges).toEqual(
    expect.arrayContaining([
      { from: lead, to: worker },
      { from: worker, to: lead, answersOnly: true },
      { from: worker, to: 'outside' },
    ]),
  )
  expect(team.edges).toHaveLength(3)

  // The worker writes to the lead only in answer, over HTTP as in a turn.
  const send = (from: string, to: string, text: string, replyTo?: string) =>
    call(`/api/agents/${to}/messages`, {
      method: 'POST',
      body: { from, payload: { text }, ...(replyTo ? { replyTo } : {}) },
    })
  const first = await send(worker, lead, 'May I start?')
  expect(first.status).toBe(403)
  expect(((await first.json()) as { error: string }).error).toMatch(
    /^Team Policy denied this message: worker can only answer lead/,
  )
  const asked = (await (await send(lead, worker, 'Start, and say when it is done.')).json()) as {
    id: string
  }
  expect((await send(worker, lead, 'Done.', asked.id)).status).toBe(201)
  expect((await send(worker, lead, 'And another thing.', asked.id)).status).toBe(403)

  const saved = await call('/api/teams/desk-team/policy/save-as-template', {
    method: 'POST',
    body: { id: 'desk-copy', name: 'Desk copy' },
  })
  expect(((await saved.json()) as TeamTemplate).edges).toEqual(expect.arrayContaining(edges))

  // A template's edge says once what it allows, as a Team's does.
  for (const wrong of [
    [{ from: 0, to: 1, answersOnly: 'yes' }],
    [
      { from: 0, to: 1 },
      { from: 0, to: 1, answersOnly: true },
    ],
  ]) {
    const refused = await call('/api/team-templates/desk', {
      method: 'PUT',
      body: {
        name: 'Desk',
        slots: [
          { profileId: 'p', agentName: 'lead' },
          { profileId: 'p', agentName: 'worker' },
        ],
        edges: wrong,
      },
    })
    expect(refused.status).toBe(400)
  }
})

test('the policy route sets the mode and edges, last write wins', async () => {
  const { core, ctx, call } = await setup()
  core.registerTeam(ctx.db, { id: 'team' }, ctx.paths)
  const a = core.spawnAgent(ctx.db, ctx.paths, { profileId: 'p', teamId: 'team' })
  const b = core.spawnAgent(ctx.db, ctx.paths, { profileId: 'p', teamId: 'team' })

  const shown = (await (await call('/api/teams/team/policy')).json()) as TeamPolicy
  expect(shown).toMatchObject({ teamId: 'team', mode: 'open', edges: [] })
  expect(shown.members.map((agent) => agent.id).sort()).toEqual([a.id, b.id].sort())

  const updated = await call('/api/teams/team/policy', {
    method: 'PATCH',
    body: { mode: 'restricted', edges: [{ from: a.id, to: b.id }] },
  })
  expect(updated.status).toBe(200)
  expect((await updated.json()) as TeamPolicy).toMatchObject({
    mode: 'restricted',
    edges: [{ from: a.id, to: b.id }],
  })
  const modeOnly = await call('/api/teams/team/policy', { method: 'PATCH', body: { mode: 'open' } })
  expect((await modeOnly.json()) as TeamPolicy).toMatchObject({
    mode: 'open',
    edges: [{ from: a.id, to: b.id }],
  })
  expect(
    (await call('/api/teams/team/policy', { method: 'PATCH', body: { mode: 'closed' } })).status,
  ).toBe(400)
  expect(
    (
      await call('/api/teams/team/policy', {
        method: 'PATCH',
        body: { edges: [{ from: a.id, to: 'someone-else' }] },
      })
    ).status,
  ).toBe(400)
  expect((await call('/api/teams/missing/policy')).status).toBe(404)
})

test('spawn, move and delete need no revision; moved Agents leave their edges behind', async () => {
  const { core, ctx, call } = await setup()
  core.registerTeam(ctx.db, { id: 'source' }, ctx.paths)
  core.registerTeam(ctx.db, { id: 'destination' }, ctx.paths)
  const spawned = await call('/api/agents', {
    method: 'POST',
    body: { profileId: 'p', teamId: 'source' },
  })
  expect(spawned.status).toBe(201)
  const { agent } = (await spawned.json()) as { agent: { id: string; dir: string } }
  const peer = core.spawnAgent(ctx.db, ctx.paths, { profileId: 'p', teamId: 'source' })
  core.teamPolicyRepo.update(ctx.db, 'source', {
    edges: [
      { from: agent.id, to: peer.id },
      { from: peer.id, to: 'outside' },
    ],
  })

  const moved = await call(`/api/agents/${agent.id}/team`, {
    method: 'PATCH',
    body: { teamId: 'destination' },
  })
  expect(moved.status).toBe(200)
  expect(core.teamPolicyRepo.edges(ctx.db, 'source')).toEqual([{ from: peer.id, to: 'outside' }])
  expect(core.agentRepo.get(ctx.db, agent.id)?.teamId).toBe('destination')

  expect((await call(`/api/agents/${agent.id}`, { method: 'DELETE' })).status).toBe(204)
  expect((await call('/api/teams/destination', { method: 'DELETE' })).status).toBe(204)
  expect(core.teamPolicyRepo.get(ctx.db, 'destination')).toBeNull()
  expect((await call('/api/teams/source', { method: 'DELETE' })).status).toBe(400)
})

test('the About you switch is part of making a Team, and a template remembers it', async () => {
  const { call } = await setup()
  const team = async (id: string) =>
    (await (await call(`/api/teams/${id}`)).json()) as { readsAboutYou: boolean; userMd: string }
  const template = async (id: string) =>
    (await (await call(`/api/team-templates/${id}`)).json()) as TeamTemplate

  // A Team reads About you unless it is made not to.
  expect((await call('/api/teams', { method: 'POST', body: { id: 'ours' } })).status).toBe(201)
  expect((await team('ours')).readsAboutYou).toBe(true)
  const client = await call('/api/teams', {
    method: 'POST',
    body: { id: 'client', readsAboutYou: false },
  })
  expect(((await client.json()) as { readsAboutYou: boolean }).readsAboutYou).toBe(false)
  expect(
    (await call('/api/teams', { method: 'POST', body: { id: 'x', readsAboutYou: 'no' } })).status,
  ).toBe(400)
  expect((await call('/api/teams/x')).status).toBe(404)

  // A template says so too; one that says nothing makes Teams that read it.
  await call('/api/team-templates', { method: 'POST', body: { id: 'review', ...roster } })
  expect((await template('review')).readsAboutYou).toBe(true)
  await call('/api/team-templates', {
    method: 'POST',
    body: { id: 'for-clients', ...roster, readsAboutYou: false },
  })
  expect((await template('for-clients')).readsAboutYou).toBe(false)
  expect(
    (
      await call('/api/team-templates', {
        method: 'POST',
        body: { id: 'bad', ...roster, readsAboutYou: 'no' },
      })
    ).status,
  ).toBe(400)

  // A new Team is as its template says, unless the spawn says otherwise.
  await call('/api/team-templates/for-clients/spawn', { method: 'POST', body: { teamId: 'acme' } })
  expect((await team('acme')).readsAboutYou).toBe(false)
  await call('/api/team-templates/for-clients/spawn', {
    method: 'POST',
    body: { teamId: 'friends', readsAboutYou: true },
  })
  expect((await team('friends')).readsAboutYou).toBe(true)
  await call('/api/team-templates/review/spawn', {
    method: 'POST',
    body: { teamId: 'quiet', readsAboutYou: false },
  })
  expect((await team('quiet')).readsAboutYou).toBe(false)
  // What is not yes or no is refused, and makes nothing.
  for (const readsAboutYou of ['false', 0, null]) {
    const refused = await call('/api/team-templates/for-clients/spawn', {
      method: 'POST',
      body: { teamId: 'unsure', readsAboutYou },
    })
    expect(refused.status, JSON.stringify(readsAboutYou)).toBe(400)
  }
  expect((await call('/api/teams/unsure')).status).toBe(404)
  // A Team that exists keeps its own, whatever the template or the spawn says.
  await call('/api/team-templates/for-clients/spawn', {
    method: 'POST',
    body: { teamId: 'ours', readsAboutYou: false },
  })
  expect((await team('ours')).readsAboutYou).toBe(true)

  // Saved from a Team, a template is as that Team is.
  await call('/api/teams/acme/policy/save-as-template', {
    method: 'POST',
    body: { id: 'acme-copy', name: 'Acme copy' },
  })
  expect((await template('acme-copy')).readsAboutYou).toBe(false)
  await call('/api/teams/ours/policy/save-as-template', {
    method: 'POST',
    body: { id: 'ours-copy', name: 'Ours copy' },
  })
  expect((await template('ours-copy')).readsAboutYou).toBe(true)

  // A replacement that does not say (an older CLI) leaves the switch as it is; one that does,
  // changes it.
  await call('/api/team-templates/for-clients', { method: 'PUT', body: { ...roster, name: 'New' } })
  expect(await template('for-clients')).toMatchObject({ name: 'New', readsAboutYou: false })
  await call('/api/team-templates/for-clients', {
    method: 'PUT',
    body: { ...roster, readsAboutYou: true },
  })
  expect((await template('for-clients')).readsAboutYou).toBe(true)
})
