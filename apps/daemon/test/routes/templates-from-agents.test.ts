// BAZ-140: an Agent or a Team saved as a template as it has become, and templates that carry
// schedules.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  Agent,
  AgentAsTemplate,
  AgentTrigger,
  LoadedProfile,
  TeamTemplate,
  TemplateSchedule,
} from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

let home: string
let oldHome: string | undefined
let oldScheduler: string | undefined

beforeEach(() => {
  oldHome = process.env.BAZILION_HOME
  oldScheduler = process.env.BAZILION_SCHEDULER
  home = mkdtempSync(join(tmpdir(), 'bazilion-templates-from-agents-'))
  process.env.BAZILION_HOME = home
  process.env.BAZILION_SCHEDULER = 'off'
  vi.resetModules()
})

afterEach(async () => {
  try {
    const { getCtx } = await import('../../src/lib/ctx.ts')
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
  core.providerModelRepo.replace(ctx.db, 'lmstudio', ['model', 'other'])
  core.openConfig(ctx.db).set(core.COMMANDS_SETTING, 'off')
  core.createProfile(ctx.db, ctx.paths, { id: 'p', defaultModel: 'lmstudio:model' })
  core.registerTeam(ctx.db, { id: 'desk', name: 'Desk' }, ctx.paths)
  const app = createApp()
  const call = async <T = unknown>(
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<{ status: number; body: T }> => {
    const response = await app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        authorization: `Bearer ${ctx.authToken}`,
        'content-type': 'application/json',
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })
    const text = await response.text()
    return { status: response.status, body: (text ? JSON.parse(text) : null) as T }
  }
  /** A skill in the library; `writtenBy` makes it one that Agent wrote for itself. */
  const skill = (name: string, writtenBy?: Agent) => {
    const dir = join(ctx.paths.skillsDir, name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${name}\n---\n\nDo it.\n`,
    )
    if (writtenBy) {
      core.skillMetaRepo.recordWritten(ctx.db, {
        name,
        agentId: writtenBy.id,
        agentName: writtenBy.name,
      })
    }
  }
  const spawn = (profileId: string, name: string, teamId = 'desk') =>
    core.spawnAgent(ctx.db, ctx.paths, { profileId, name, teamId })
  return { core, ctx, call, skill, spawn }
}

test('an Agent read as a template holds its model, files, skills and repeating schedules', async () => {
  const { core, ctx, call, skill, spawn } = await setup()
  const markus = spawn('p', 'Markus')
  expect(
    (
      await call(`/api/agents/${markus.id}`, {
        method: 'PATCH',
        body: { modelOverride: 'lmstudio:other', reasoningLevel: 'high', fallbackModel: 'off' },
      })
    ).status,
  ).toBe(200)
  writeFileSync(join(markus.dir, 'SOUL.md'), '# Markus\n\nSells boats.\n')
  writeFileSync(join(markus.dir, 'IDENTITY.md'), '- **Name:** Markus\n')
  skill('research')
  skill('boat-notes', markus)
  skill('gone')
  for (const name of ['research', 'boat-notes', 'gone'])
    core.agentRepo.attachSkill(ctx.db, markus.id, name)
  rmSync(join(ctx.paths.skillsDir, 'gone'), { recursive: true })
  const triggers = `/api/agents/${markus.id}/triggers`
  await call(triggers, {
    body: { kind: 'cron', cronExpr: '0 9 * * 1-5', message: 'Morning check', notify: false },
  })
  await call(triggers, {
    body: { kind: 'interval', intervalSec: 3600, message: 'Hourly', enabled: false },
  })
  await call(triggers, {
    body: { kind: 'once', runAt: Date.now() + 86_400_000, message: 'Tomorrow' },
  })

  const { status, body } = await call<AgentAsTemplate>(`/api/agents/${markus.id}/as-template`)
  expect(status).toBe(200)
  expect(body).toEqual({
    agentId: markus.id,
    name: 'Markus',
    defaultModel: 'lmstudio:other',
    reasoningLevel: 'high',
    fallbackModel: 'off',
    skills: [
      { name: 'boat-notes', writtenByIt: true },
      { name: 'research', writtenByIt: false },
    ],
    files: { soul: '# Markus\n\nSells boats.\n', identity: '- **Name:** Markus\n' },
    schedules: [
      {
        kind: 'cron',
        cronExpr: '0 9 * * 1-5',
        message: 'Morning check',
        enabled: true,
        notify: false,
      },
      { kind: 'interval', intervalSec: 3600, message: 'Hourly', enabled: false, notify: true },
    ],
    onceSchedules: 1,
  })
  expect((await call('/api/agents/nobody/as-template')).status).toBe(404)
})

test('a template saved from an Agent with parts left out and edited spawns Agents that start as it says', async () => {
  const { ctx, call, spawn } = await setup()
  const markus = spawn('p', 'Markus')
  const created = await call('/api/profiles', {
    body: {
      id: 'boat-seller',
      name: 'Boat seller',
      defaultModel: 'lmstudio:other',
      reasoningLevel: 'high',
      fallbackModel: 'off',
      skillsMode: 'selected',
      defaultSkills: ['research'],
      soul: '# Boat seller\n',
      identity: '- **Name:**\n',
      bootstrap: null,
      schedules: [
        { kind: 'cron', cronExpr: '0 9 * * 1-5', message: 'Morning check', notify: false },
      ],
    },
  })
  expect(created.status).toBe(201)
  const loaded = (await call<LoadedProfile>('/api/profiles/boat-seller')).body
  expect(loaded.profile).toMatchObject({ reasoningLevel: 'high', fallbackModel: 'off' })
  expect(loaded.files.bootstrap).toBeNull()
  expect(loaded.schedules).toMatchObject([
    {
      kind: 'cron',
      cronExpr: '0 9 * * 1-5',
      message: 'Morning check',
      enabled: true,
      notify: false,
    },
  ])

  const copy = spawn('boat-seller', 'Nina')
  expect(copy).toMatchObject({ reasoningLevel: 'high', fallbackModel: 'off', modelOverride: null })
  expect(readFileSync(join(copy.dir, 'SOUL.md'), 'utf8')).toBe('# Boat seller\n')
  expect(existsSync(join(copy.dir, 'BOOTSTRAP.md'))).toBe(false)
  const { triggers } = (await call<{ triggers: AgentTrigger[] }>(`/api/agents/${copy.id}/triggers`))
    .body
  expect(triggers).toMatchObject([
    {
      kind: 'cron',
      cronExpr: '0 9 * * 1-5',
      message: 'Morning check',
      enabled: true,
      notify: false,
      setBy: 'owner',
      conversationId: null,
    },
  ])
  // The Agent it was made from is as it was.
  expect(
    (await call<{ triggers: AgentTrigger[] }>(`/api/agents/${markus.id}/triggers`)).body.triggers,
  ).toEqual([])

  // A one-time schedule, a wrong fallback or a wrong level is refused, and nothing is left behind.
  for (const wrong of [
    { schedules: [{ kind: 'once', runAt: Date.now() + 60_000, message: 'Once' }] },
    { schedules: [{ kind: 'cron', cronExpr: 'never', message: 'Bad' }] },
    { schedules: [{ kind: 'interval', intervalSec: 60, message: ' ' }] },
    { fallbackModel: 'not a model' },
    { reasoningLevel: 'loud' },
  ]) {
    const refused = await call('/api/profiles', {
      body: { id: 'refused', defaultModel: 'lmstudio:model', ...wrong },
    })
    expect(refused.status, JSON.stringify(wrong)).toBe(400)
    expect(existsSync(ctx.paths.profileDir('refused'))).toBe(false)
  }
})

test("a template's schedules are added, changed and deleted, and only repeating ones", async () => {
  const { call } = await setup()
  const added = await call<{ schedule: TemplateSchedule }>('/api/profiles/p/schedules', {
    body: { kind: 'interval', intervalSec: 900, message: 'Look at the inbox' },
  })
  expect(added.status).toBe(201)
  const id = added.body.schedule.id
  expect(added.body.schedule).toMatchObject({ profileId: 'p', enabled: true, notify: true })

  const changed = await call<{ schedule: TemplateSchedule }>(`/api/template-schedules/${id}`, {
    method: 'PATCH',
    body: {
      kind: 'cron',
      cronExpr: '30  8 * * *',
      message: 'Plan the day',
      enabled: false,
      notify: false,
    },
  })
  expect(changed.body.schedule).toMatchObject({
    kind: 'cron',
    cronExpr: '30 8 * * *',
    intervalSec: null,
    message: 'Plan the day',
    enabled: false,
    notify: false,
  })
  for (const wrong of [
    { kind: 'once', runAt: Date.now() + 60_000 },
    { kind: 'interval', intervalSec: 0 },
    { message: '' },
    { notify: 'yes' },
  ]) {
    expect(
      (await call(`/api/template-schedules/${id}`, { method: 'PATCH', body: wrong })).status,
      JSON.stringify(wrong),
    ).toBe(400)
  }
  expect(
    (await call<{ schedules: TemplateSchedule[] }>('/api/profiles/p/schedules')).body.schedules,
  ).toMatchObject([{ id, message: 'Plan the day' }])
  expect(
    (await call<{ schedule: TemplateSchedule }>(`/api/template-schedules/${id}`)).body,
  ).toMatchObject({
    schedule: { id, message: 'Plan the day' },
  })
  expect(
    (await call('/api/profiles/p/schedules', { body: { kind: 'once', message: 'x' } })).status,
  ).toBe(400)
  expect((await call('/api/profiles/nope/schedules')).status).toBe(404)

  expect((await call(`/api/template-schedules/${id}`, { method: 'DELETE' })).status).toBe(204)
  expect((await call(`/api/template-schedules/${id}`, { method: 'DELETE' })).status).toBe(404)
  expect(
    (await call<{ schedules: TemplateSchedule[] }>('/api/profiles/p/schedules')).body.schedules,
  ).toEqual([])

  // A template's reasoning and fallback are changed like its other settings.
  const patched = await call('/api/profiles/p', {
    method: 'PATCH',
    body: { reasoningLevel: 'low', fallbackModel: 'lmstudio:other' },
  })
  expect(patched.body).toMatchObject({ reasoningLevel: 'low', fallbackModel: 'lmstudio:other' })
  expect(
    (await call('/api/profiles/p', { method: 'PATCH', body: { fallbackModel: null } })).body,
  ).toMatchObject({ reasoningLevel: 'low', fallbackModel: null })
})

test('a Team saved as a template makes a template of each Agent as it is, unless it keeps its own', async () => {
  const { ctx, call, spawn } = await setup()
  const lead = spawn('p', 'Lead')
  const helper = spawn('p', 'Helper')
  writeFileSync(join(lead.dir, 'SOUL.md'), '# Lead\n')
  await call(`/api/agents/${lead.id}`, { method: 'PATCH', body: { reasoningLevel: 'high' } })
  await call(`/api/agents/${lead.id}/triggers`, {
    body: { kind: 'cron', cronExpr: '0 17 * * 5', message: 'Weekly summary' },
  })

  // Something wrong is refused before any template is made.
  const stranger = await call('/api/teams/desk/policy/save-as-template', {
    body: { id: 'desk-copy', name: 'Desk copy', keepTemplates: ['someone-else'] },
  })
  expect(stranger.status).toBe(400)
  expect((await call<unknown[]>('/api/profiles')).body).toHaveLength(1)

  // A template id already taken is moved along.
  ctx.db.raw.run(
    "INSERT INTO profiles (id, name, default_model, created_at, updated_at) VALUES ('desk-copy-lead', 'Taken', 'lmstudio:model', 1, 1)",
  )
  const saved = await call<TeamTemplate>('/api/teams/desk/policy/save-as-template', {
    body: { id: 'desk-copy', name: 'Desk copy', keepTemplates: [helper.id] },
  })
  expect(saved.status).toBe(201)
  expect(saved.body.slots).toMatchObject([
    { profileId: 'desk-copy-lead-2', agentName: 'Lead', modelOverride: null, reasoningLevel: null },
    { profileId: 'p', agentName: 'Helper', reasoningLevel: 'medium' },
  ])
  const made = (await call<LoadedProfile>('/api/profiles/desk-copy-lead-2')).body
  expect(made.profile).toMatchObject({
    name: 'Lead',
    reasoningLevel: 'high',
    defaultModel: 'lmstudio:model',
  })
  expect(made.files).toMatchObject({ soul: '# Lead\n', bootstrap: null })
  expect(made.schedules).toMatchObject([{ kind: 'cron', message: 'Weekly summary' }])

  // A Team made from it starts with the Agents as they were.
  const used = await call<{ agents: Agent[] }>('/api/team-templates/desk-copy/spawn', {
    body: { teamId: 'desk-two' },
  })
  expect(used.status).toBe(201)
  const [newLead] = used.body.agents
  expect(newLead).toMatchObject({ name: 'Lead', reasoningLevel: 'high' })
  expect(readFileSync(join((newLead as Agent).dir, 'SOUL.md'), 'utf8')).toBe('# Lead\n')
  expect(
    (await call<{ triggers: AgentTrigger[] }>(`/api/agents/${(newLead as Agent).id}/triggers`)).body
      .triggers,
  ).toMatchObject([{ message: 'Weekly summary' }])
})
