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
  const vera = spawn('p', 'Vera')
  expect(
    (
      await call(`/api/agents/${vera.id}`, {
        method: 'PATCH',
        body: { modelOverride: 'lmstudio:other', reasoningLevel: 'high', fallbackModel: 'off' },
      })
    ).status,
  ).toBe(200)
  writeFileSync(join(vera.dir, 'SOUL.md'), '# Vera\n\nSells boats.\n')
  writeFileSync(join(vera.dir, 'ROLE.md'), '## How you work\n\n- Prices in euros.\n')
  writeFileSync(join(vera.dir, 'IDENTITY.md'), '- **Name:** Vera\n')
  skill('research')
  skill('boat-notes', vera)
  skill('gone')
  for (const name of ['research', 'boat-notes', 'gone'])
    core.agentRepo.attachSkill(ctx.db, vera.id, name)
  rmSync(join(ctx.paths.skillsDir, 'gone'), { recursive: true })
  const triggers = `/api/agents/${vera.id}/triggers`
  await call(triggers, {
    body: { kind: 'cron', cronExpr: '0 9 * * 1-5', message: 'Morning check', notify: false },
  })
  await call(triggers, {
    body: { kind: 'interval', intervalSec: 3600, message: 'Hourly', enabled: false },
  })
  await call(triggers, {
    body: { kind: 'once', runAt: Date.now() + 86_400_000, message: 'Tomorrow' },
  })
  core.triggerRepo.insert(ctx.db, {
    agentId: vera.id,
    kind: 'interval',
    intervalSec: 600,
    message: 'Look again',
    setBy: 'agent',
  })

  const { status, body } = await call<AgentAsTemplate>(`/api/agents/${vera.id}/as-template`)
  expect(status).toBe(200)
  expect(body).toEqual({
    agentId: vera.id,
    name: 'Vera',
    defaultModel: 'lmstudio:other',
    reasoningLevel: 'high',
    fallbackModel: 'off',
    abilityModels: {},
    skills: [
      { name: 'boat-notes', writtenByIt: true },
      { name: 'research', writtenByIt: false },
    ],
    files: {
      soul: '# Vera\n\nSells boats.\n',
      role: '## How you work\n\n- Prices in euros.\n',
      identity: '- **Name:** Vera\n',
    },
    schedules: [
      {
        kind: 'cron',
        cronExpr: '0 9 * * 1-5',
        message: 'Morning check',
        enabled: true,
        notify: false,
        setByIt: false,
      },
      {
        kind: 'interval',
        intervalSec: 3600,
        message: 'Hourly',
        enabled: false,
        notify: true,
        setByIt: false,
      },
      {
        kind: 'interval',
        intervalSec: 600,
        message: 'Look again',
        enabled: true,
        notify: true,
        setByIt: true,
      },
    ],
    onceSchedules: 1,
  })
  expect((await call('/api/agents/nobody/as-template')).status).toBe(404)
})

test('a template saved from an Agent with parts left out and edited spawns Agents that start as it says', async () => {
  const { ctx, call, spawn } = await setup()
  const vera = spawn('p', 'Vera')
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
    (await call<{ triggers: AgentTrigger[] }>(`/api/agents/${vera.id}/triggers`)).body.triggers,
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

test('a Team saved as a template makes no Agent template unless asked, and those asked for only with it', async () => {
  const { ctx, call, spawn } = await setup()
  const lead = spawn('p', 'Lead')
  const helper = spawn('p', 'Helper')
  await call(`/api/agents/${helper.id}`, { method: 'PATCH', body: { reasoningLevel: 'low' } })
  const profiles = async () => (await call<{ id: string }[]>('/api/profiles')).body.map((p) => p.id)
  const save = (body: Record<string, unknown>) =>
    call<TeamTemplate>('/api/teams/desk/policy/save-as-template', { body })

  // Saved as it is: each slot names the template its Agent was spawned from, and nothing is made.
  const plain = await save({ id: 'desk-plain', name: 'Desk plain' })
  expect(plain.status).toBe(201)
  expect(plain.body.slots).toMatchObject([
    { profileId: 'p', agentName: 'Lead' },
    { profileId: 'p', agentName: 'Helper', reasoningLevel: 'low' },
  ])
  expect(await profiles()).toEqual(['p'])

  // A new template asked for is checked as one created alone is, before anything is made.
  const leadTemplate = {
    id: 'lead',
    name: 'Lead',
    defaultModel: 'lmstudio:model',
    reasoningLevel: 'high',
    fallbackModel: 'off',
    skillsMode: 'selected',
    defaultSkills: [],
    soul: '# Lead, as it became\n',
    identity: '- **Name:** Lead\n',
    bootstrap: null,
    schedules: [{ kind: 'cron', cronExpr: '0 17 * * 5', message: 'Weekly summary' }],
  }
  for (const [body, problem] of [
    [{ newTemplates: { someone: leadTemplate } }, 'not an Agent of Desk'],
    [{ newTemplates: [leadTemplate] }, 'newTemplates is'],
    [
      {
        newTemplates: {
          [lead.id]: { ...leadTemplate, schedules: [{ kind: 'once', runAt: 1, message: 'x' }] },
        },
      },
      'repeats',
    ],
    [{ newTemplates: { [lead.id]: { ...leadTemplate, id: 'p' } } }, 'profile already exists: p'],
    [
      {
        newTemplates: { [lead.id]: leadTemplate, [helper.id]: { ...leadTemplate, name: 'Helper' } },
      },
      'two new Agent templates',
    ],
  ] as const) {
    const refused = await save({ id: 'desk-copy', name: 'Desk copy', ...body })
    expect(refused.status, JSON.stringify(body)).toBe(400)
    expect(JSON.stringify(refused.body)).toContain(problem)
  }
  expect(await profiles()).toEqual(['p'])
  expect(existsSync(ctx.paths.profileDir('lead'))).toBe(false)

  // Saved with it: the Lead's slot names the new template, the Helper's its own.
  const saved = await save({
    id: 'desk-copy',
    name: 'Desk copy',
    newTemplates: { [lead.id]: leadTemplate },
  })
  expect(saved.status).toBe(201)
  expect(saved.body.slots).toMatchObject([
    { profileId: 'lead', agentName: 'Lead', modelOverride: null, reasoningLevel: null },
    { profileId: 'p', agentName: 'Helper', reasoningLevel: 'low' },
  ])
  const made = (await call<LoadedProfile>('/api/profiles/lead')).body
  expect(made.profile).toMatchObject({ name: 'Lead', reasoningLevel: 'high', fallbackModel: 'off' })
  expect(made.files).toMatchObject({ soul: '# Lead, as it became\n', bootstrap: null })
  expect(made.schedules).toMatchObject([{ kind: 'cron', message: 'Weekly summary' }])

  // A Team made from it starts with the Agents as they were.
  const used = await call<{ agents: Agent[] }>('/api/team-templates/desk-copy/spawn', {
    body: { teamId: 'desk-two' },
  })
  expect(used.status).toBe(201)
  const [newLead, newHelper] = used.body.agents
  expect(newLead).toMatchObject({ name: 'Lead', reasoningLevel: 'high', profileId: 'lead' })
  expect(newHelper).toMatchObject({ name: 'Helper', reasoningLevel: 'low', profileId: 'p' })
  expect(readFileSync(join((newLead as Agent).dir, 'SOUL.md'), 'utf8')).toBe(
    '# Lead, as it became\n',
  )
  expect(
    (await call<{ triggers: AgentTrigger[] }>(`/api/agents/${(newLead as Agent).id}/triggers`)).body
      .triggers,
  ).toMatchObject([{ message: 'Weekly summary' }])

  // A save that fails once a template is made takes it back, files and all.
  ctx.db.raw.run(
    "CREATE TRIGGER refuse_team_template BEFORE INSERT ON team_templates BEGIN SELECT RAISE(ABORT, 'refused'); END",
  )
  const cut = await save({
    id: 'desk-cut',
    name: 'Desk cut',
    newTemplates: { [lead.id]: { ...leadTemplate, id: 'lead-cut' } },
  })
  expect(cut.status).toBeGreaterThanOrEqual(400)
  expect(await profiles()).not.toContain('lead-cut')
  expect(existsSync(ctx.paths.profileDir('lead-cut'))).toBe(false)
})

test('a role keeps its words in a template, not who added the Agent where, and a new role takes its place', async () => {
  const { core, ctx, call } = await setup()
  const writer = core.spawnAgent(ctx.db, ctx.paths, {
    profileId: 'p',
    name: 'Writer',
    teamId: 'desk',
    role: 'Writes the weekly newsletter.',
    addedBy: { id: 'agent-1', name: 'Lead' },
  })
  // Its rules, under the role, go with it into the template.
  const rules = '## How you work\n\n- One page at most.\n'
  const roleFile = join(writer.dir, 'ROLE.md')
  writeFileSync(roleFile, `${readFileSync(roleFile, 'utf8')}\n${rules}`)
  const own = readFileSync(roleFile, 'utf8')
  expect(own).toMatch(
    /^# Your role\n\nWrites the weekly newsletter\.\n\nLead \(Agent id agent-1\) added you/,
  )
  expect(readFileSync(join(writer.dir, 'SOUL.md'), 'utf8')).not.toContain('# Your role')

  const draft = (await call<AgentAsTemplate>(`/api/agents/${writer.id}/as-template`)).body
  expect(draft.files.role).toBe(`# Your role\n\nWrites the weekly newsletter.\n\n${rules}`)
  core.createProfile(ctx.db, ctx.paths, {
    id: 'writer',
    defaultModel: 'lmstudio:model',
    templates: {
      soul: draft.files.soul,
      role: draft.files.role,
      identity: draft.files.identity,
      bootstrap: null,
    },
  })

  // Without a role, an Agent from it knows the job; with one, the new role is its only one.
  const same = core.spawnAgent(ctx.db, ctx.paths, {
    profileId: 'writer',
    name: 'Same',
    teamId: 'desk',
  })
  expect(readFileSync(join(same.dir, 'ROLE.md'), 'utf8')).toBe(draft.files.role)
  expect(readFileSync(join(same.dir, 'SOUL.md'), 'utf8')).toBe(draft.files.soul)
  const other = core.spawnAgent(ctx.db, ctx.paths, {
    profileId: 'writer',
    name: 'Other',
    teamId: 'desk',
    role: 'Writes the release notes.',
  })
  const role = readFileSync(join(other.dir, 'ROLE.md'), 'utf8')
  expect(role.match(/# Your role/g)).toHaveLength(1)
  expect(role).toMatch(
    /^# Your role\n\nWrites the release notes\.\n\nThe operator added you to the Team Desk on /,
  )
  expect(role).not.toContain('newsletter')
  expect(role.endsWith(`\n\n${rules}`)).toBe(true)
})
