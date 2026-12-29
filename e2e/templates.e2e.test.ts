// BAZ-140 in a real browser on the built package: an Agent saved as a template from its panel,
// with its parts chosen and edited first; a template's schedules, fallback and reasoning on its
// page; a Team saved as a template, with a new Agent template only for an Agent it asks one of,
// and nothing saved before it is.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect as pw } from '@playwright/test'
import type { Browser } from 'playwright'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import type { Agent, LoadedProfile, TeamTemplate } from '../packages/api-types/src/entities.ts'
import { accessibilityProblems } from './accessibility.ts'
import { closeBrowser, launchBrowser, type Session, signIn } from './browser.ts'
import { connectStandIn, type Instance, startInstance } from './instance.ts'
import { type ModelServer, startModelServer } from './model-server.ts'

const MODEL = 'harbour-writer-8b'
const TEAM = 'boats'
const SKILL = 'boat-lore'

let model: ModelServer
let instance: Instance
let browser: Browser
let ravi: Agent
const sessions: Session[] = []

beforeAll(async () => {
  model = await startModelServer([], { model: MODEL })
  instance = await startInstance({ modelUrl: model.url })
  browser = await launchBrowser()
  await connectStandIn(instance, MODEL)
  await instance.api('/api/teams', { body: { id: TEAM, name: 'Boats' } })
  const folder = mkdtempSync(join(tmpdir(), 'bazilion-skills-'))
  try {
    mkdirSync(join(folder, SKILL))
    writeFileSync(
      join(folder, SKILL, 'SKILL.md'),
      `---\nname: ${SKILL}\ndescription: What boats are called.\n---\n\n# Boat lore\n`,
    )
    await instance.api('/api/skills/import', { body: { source: folder, force: true } })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  const spawn = async (name: string) =>
    (
      await instance.api<{ agent: Agent }>('/api/agents', {
        body: { profileId: 'default', name, teamId: TEAM },
      })
    ).agent
  ravi = await spawn('Ravi')
  await spawn('Lina')
  await instance.api(`/api/agents/${ravi.id}`, {
    method: 'PATCH',
    body: { reasoningLevel: 'high', fallbackModel: 'off' },
  })
  await instance.api(`/api/agents/${ravi.id}/skills`, { body: { skill: SKILL } })
  const triggers = `/api/agents/${ravi.id}/triggers`
  await instance.api(triggers, {
    body: { kind: 'cron', cronExpr: '0 9 * * 1-5', message: 'Morning check', notify: false },
  })
  await instance.api(triggers, {
    body: { kind: 'once', runAt: Date.now() + 7 * 86_400_000, message: 'Next week' },
  })
  // One Ravi set for itself, as its schedule tools would.
  const own = await instance.api<{ trigger: { id: string } }>(triggers, {
    body: { kind: 'interval', intervalSec: 3600, message: 'Tidy the harbour notes' },
  })
  const db = new DatabaseSync(join(instance.home, 'bazilion.db'))
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    db.prepare("UPDATE agent_triggers SET set_by = 'agent' WHERE id = ?").run(own.trigger.id)
  } finally {
    db.close()
  }
})

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()))
})

afterAll(async () => {
  await instance?.stop()
  await model?.close()
  await closeBrowser(browser)
})

async function open(options: { dark?: boolean } = {}): Promise<Session> {
  const session = await signIn(browser, instance, options)
  sessions.push(session)
  return session
}

test('an Agent is saved as a template from its panel, its parts chosen and edited first', async () => {
  const session = await open()
  const { page } = session
  await session.go(`/?agent=${ravi.id}&panel=agent`)
  await page.getByRole('link', { name: 'Save as a template' }).click()
  await pw(page).toHaveURL(new RegExp(`/templates/agents/from/${ravi.id}$`))
  // The page says what it does and what it never copies, where it is read: no tab names it.
  await pw(
    page.getByRole('heading', { name: 'Save Ravi as a template', exact: true, level: 1 }),
  ).toBeVisible()
  const neverCopied = page.getByText(/secrets, browser logins and Telegram are never copied/)
  expect((await neverCopied.boundingBox())?.height).toBeGreaterThan(10)

  // What it starts from is Ravi's own.
  const name = page.getByRole('textbox', { name: 'Name' })
  await pw(name).toHaveValue('Ravi')
  await pw(page.getByRole('textbox', { name: 'ID', exact: true })).toHaveValue('ravi')
  await pw(page.getByRole('combobox', { name: 'Reasoning' })).toContainText('high')
  await pw(page.getByRole('combobox', { name: 'Fallback' })).toContainText('None')
  const skill = page.getByRole('checkbox', { name: new RegExp(SKILL) })
  await pw(skill).toBeChecked()
  const schedule = page.getByRole('checkbox', { name: 'Weekdays at 09:00', exact: true })
  await pw(schedule).toBeChecked()
  // One Ravi set for itself starts unticked, its message in view, and says who set it.
  const schedulesCard = page.locator('section[aria-labelledby="from-agent-schedules"]')
  await pw(page.getByRole('checkbox', { name: 'Every hour', exact: true })).not.toBeChecked()
  await pw(schedulesCard).toContainText('Tidy the harbour notes')
  await pw(schedulesCard.getByText('Set by Ravi itself')).toBeVisible()
  await pw(schedulesCard.getByText('Set by you')).toBeVisible()
  await pw(page.getByText('Ravi’s one-time schedule is not offered')).toBeVisible()
  await pw(
    page.getByRole('checkbox', {
      name: /^Notify my devices when each run ends\W+weekdays at 09:00$/,
    }),
  ).not.toBeChecked()
  expect(await accessibilityProblems(page, 'the review of an Agent as a template')).toEqual([])

  // A name a template has gives an ID none has.
  await name.fill('Default')
  await pw(page.getByRole('textbox', { name: 'ID', exact: true })).toHaveValue('default-2')

  // Chosen and edited: a name, no skill, a word more in SOUL.md, a message of its own.
  await name.fill('Boat seller')
  await pw(page.getByRole('textbox', { name: 'ID', exact: true })).toHaveValue('boat-seller')
  await skill.uncheck()
  const soul = page.getByRole('textbox', { name: 'SOUL.md' })
  await soul.click()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End')
  await page.keyboard.type('\nSells boats.')
  const message = page.getByRole('textbox', { name: 'Message, weekdays at 09:00' })
  await message.fill('Check the harbour.')

  // Leaving now would lose it: the page asks first.
  await page.getByRole('link', { name: 'Agent templates' }).first().click()
  const leave = page.getByRole('dialog', { name: 'Discard unsaved template?' })
  await pw(leave).toBeVisible()
  await leave.getByRole('button', { name: 'Cancel' }).click()

  await page.getByRole('button', { name: 'Save the template' }).click()
  await pw(page).toHaveURL(/\/templates\/agents\/boat-seller$/)
  await pw(page.getByRole('heading', { name: 'Boat seller' })).toBeVisible()
  const schedules = page.locator('section[aria-labelledby="template-schedules"]')
  await pw(schedules).toContainText('Weekdays at 09:00')
  await pw(schedules).toContainText('Check the harbour.')
  await pw(schedules).toContainText('No notification')

  const saved = await instance.api<LoadedProfile>('/api/profiles/boat-seller')
  expect(saved.profile).toMatchObject({
    name: 'Boat seller',
    reasoningLevel: 'high',
    fallbackModel: 'off',
    skillsMode: 'selected',
  })
  expect(saved.defaultSkills).toEqual([])
  expect(saved.files.soul).toContain('Sells boats.')
  expect(saved.files.bootstrap).toBeNull()
  expect(saved.schedules).toMatchObject([
    { kind: 'cron', cronExpr: '0 9 * * 1-5', message: 'Check the harbour.', notify: false },
  ])
  // Ravi is as it was.
  const kept = await instance.api<{ triggers: Array<{ message: string }> }>(
    `/api/agents/${ravi.id}/triggers`,
  )
  expect(kept.triggers.map((trigger) => trigger.message)).toEqual([
    'Morning check',
    'Next week',
    'Tidy the harbour notes',
  ])
  expect(session.problems).toEqual([])
})

test("a template's schedules, fallback and reasoning are changed on its page", async () => {
  for (const dark of [false, true]) {
    const session = await open({ dark })
    await session.go('/templates/agents/default')
    expect(
      await accessibilityProblems(session.page, `${dark ? 'dark ' : ''}an Agent template`),
    ).toEqual([])
    expect(session.problems).toEqual([])
  }
  const session = await open()
  const { page } = session
  await session.go('/templates/agents/default')
  // Its own name, under the tabs of Manage.
  await pw(page.getByRole('heading', { name: 'Default', exact: true, level: 1 })).toBeVisible()
  const schedules = page.locator('section[aria-labelledby="template-schedules"]')
  await pw(schedules).toContainText('No schedules')

  // Added: a template's schedule repeats, so Once is not offered.
  await schedules.getByRole('button', { name: 'Add a schedule' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a schedule' })
  await pw(dialog).toBeVisible()
  await dialog.getByRole('combobox', { name: 'Repeat' }).click()
  await pw(page.getByRole('option', { name: 'Once', exact: true })).toHaveCount(0)
  await page.getByRole('option', { name: 'Every few minutes' }).click()
  await dialog.getByRole('textbox', { name: 'Every how many minutes' }).fill('15')
  await dialog.getByRole('textbox', { name: 'Message' }).fill('Look at the inbox')
  await pw(dialog).toContainText('Each Agent gets it: every 15 minutes')
  expect(await accessibilityProblems(page, "a template's schedule dialog")).toEqual([])
  await dialog.getByRole('button', { name: 'Add the schedule' }).click()
  await pw(dialog).toHaveCount(0)
  await pw(schedules).toContainText('Every 15 minutes')

  // Paused, changed, then deleted.
  await schedules.getByRole('switch', { name: 'Every 15 minutes: on' }).click()
  await pw(schedules).toContainText('Starts paused')
  await schedules.getByRole('button', { name: 'More for Every 15 minutes' }).click()
  await page.getByRole('menuitem', { name: 'Change…' }).click()
  const change = page.getByRole('dialog', { name: 'Change this schedule' })
  await change.getByRole('textbox', { name: 'Message' }).fill('Look at the inbox, then plan.')
  await change.getByRole('button', { name: 'Save the schedule' }).click()
  await pw(schedules).toContainText('Look at the inbox, then plan.')
  const [stored] = (await instance.api<LoadedProfile>('/api/profiles/default')).schedules
  expect(stored).toMatchObject({ kind: 'interval', intervalSec: 900, enabled: false })
  await schedules.getByRole('button', { name: 'More for Every 15 minutes' }).click()
  await page.getByRole('menuitem', { name: 'Delete…' }).click()
  await page.getByRole('button', { name: 'Delete the schedule' }).click()
  await pw(schedules).toContainText('No schedules')

  // Fallback and reasoning are saved with the other settings.
  const settings = page.locator('section[aria-labelledby="template-settings"]')
  await settings.getByRole('combobox', { name: 'Fallback' }).click()
  await page.getByRole('option', { name: /^None/ }).click()
  await settings.getByRole('combobox', { name: 'Reasoning' }).click()
  await page.getByRole('option', { name: 'low' }).click()
  await settings.getByRole('button', { name: 'Save' }).click()
  await pw(settings).toContainText('Saved.')
  expect((await instance.api<LoadedProfile>('/api/profiles/default')).profile).toMatchObject({
    fallbackModel: 'off',
    reasoningLevel: 'low',
  })
  expect(session.problems).toEqual([])
})

test('a Team saved as a template makes a new Agent template only for an Agent asked, and only on Save', async () => {
  const session = await open()
  const { page } = session
  await session.go(`/?team=${TEAM}&section=settings`)
  await page
    .locator('section[aria-labelledby="team-save-template"]')
    .getByRole('link', { name: 'Save as a template…' })
    .click()
  await pw(page).toHaveURL(new RegExp(`/templates/teams/from/${TEAM}$`))
  await pw(
    page.getByRole('heading', { name: 'Save Boats as a template', exact: true, level: 1 }),
  ).toBeVisible()

  // Each Agent stays on the template it was spawned from unless asked otherwise.
  const ravis = page.getByRole('region', { name: 'Ravi', exact: true })
  const linas = page.getByRole('region', { name: 'Lina', exact: true })
  await pw(linas.getByRole('radio', { name: /^The .+ template/ })).toBeChecked()
  await pw(ravis.getByRole('radio', { name: /^The .+ template/ })).toBeChecked()
  await pw(ravis.getByRole('textbox', { name: 'Name' })).toHaveCount(0)
  await page.getByRole('textbox', { name: 'Template name' }).fill('Harbour crew')
  await pw(page.getByRole('textbox', { name: 'Template ID' })).toHaveValue('harbour-crew')

  // A new one for Ravi is reviewed here, its parts chosen and edited as on Ravi's own page.
  await ravis.getByRole('radio', { name: 'A new template made from Ravi' }).check()
  await pw(ravis.getByRole('textbox', { name: 'Name' })).toHaveValue('Ravi')
  await pw(ravis.getByRole('textbox', { name: 'ID', exact: true })).toHaveValue('harbour-crew-ravi')
  await pw(ravis.getByRole('checkbox', { name: 'Every hour', exact: true })).not.toBeChecked()
  await pw(ravis).toContainText('Tidy the harbour notes')
  await ravis.getByRole('textbox', { name: 'Message, weekdays at 09:00' }).fill('Check the boats.')
  const save = page.locator('section[aria-labelledby="from-team-save"]')
  await pw(save).toContainText('Ravi: a new Agent template Ravi harbour-crew-ravi')
  await pw(save).toContainText(/Lina: the .+ template, as it is/)
  expect(await accessibilityProblems(page, 'a Team saved as a template')).toEqual([])
  const dark = await open({ dark: true })
  await dark.go(`/templates/teams/from/${TEAM}`)
  await dark.page
    .getByRole('region', { name: 'Ravi', exact: true })
    .getByRole('radio', { name: 'A new template made from Ravi' })
    .check()
  expect(await accessibilityProblems(dark.page, 'dark a Team saved as a template')).toEqual([])
  expect(dark.problems).toEqual([])

  // Nothing is saved until Save.
  const profiles = async () =>
    (await instance.api<Array<{ id: string }>>('/api/profiles')).map((profile) => profile.id)
  expect(await profiles()).not.toContain('harbour-crew-ravi')
  expect(await instance.api<TeamTemplate[]>('/api/team-templates')).toEqual([])

  await save.getByRole('button', { name: 'Save the Team template' }).click()
  await pw(page).toHaveURL(/\/templates\/teams\/harbour-crew$/)
  const saved = await instance.api<TeamTemplate>('/api/team-templates/harbour-crew')
  expect(saved.slots).toMatchObject([
    { agentName: 'Ravi', profileId: 'harbour-crew-ravi' },
    { agentName: 'Lina', profileId: 'default' },
  ])
  const made = await instance.api<LoadedProfile>('/api/profiles/harbour-crew-ravi')
  expect(made.profile).toMatchObject({ name: 'Ravi', reasoningLevel: 'high', fallbackModel: 'off' })
  expect(made.defaultSkills).toEqual([SKILL])
  expect(made.schedules).toMatchObject([{ message: 'Check the boats.', notify: false }])
  expect(session.problems).toEqual([])
})
