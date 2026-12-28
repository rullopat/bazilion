// How the panels, the full-width views, the sheets and the Setup and Manage pages hold up with a lot
// in them: many files, changes, requests, notes, schedules, messages, jobs, failed runs, skills,
// models and a month of use. As in performance.e2e.test.ts, an interaction that changes one item
// of a collection, or none, must draw fewer components inside it than it has items (perf.ts).

import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect as pw } from '@playwright/test'
import type { Browser, Page } from 'playwright'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { closeBrowser, launchBrowser, type Session, signIn } from './browser.ts'
import { connectStandIn, type Instance, startInstance } from './instance.ts'
import {
  type LargeTeam,
  phrase,
  seedMemory,
  seedSkills,
  seedTeams,
  writeDeliveries,
  writeFailedRuns,
  writeJobs,
  writeRepository,
  writeRequests,
  writeUsage,
} from './large.ts'
import { type ModelServer, type Script, startModelServer } from './model-server.ts'
import { expectNotRedrawn, installProbe, measure, report, turnOf } from './perf.ts'

const MODEL = 'paper-coder-32b'
/** A local server's long list, as LM Studio lists every model it has downloaded. */
const LISTED = Array.from({ length: 300 }, (_, n) => `perf-model-${String(n + 1).padStart(3, '0')}`)
const FILES = 60

let deliveries: string[] = []
const SCRIPTS: Script[] = [
  {
    match: /deliver the briefs/,
    steps: () => [
      { tools: deliveries.map((path) => ({ name: 'deliver_file', args: { path } })) },
      { text: 'Delivered.' },
    ],
  },
]

let model: ModelServer
let instance: Instance
let browser: Browser
let crews: LargeTeam[]
const sessions: Session[] = []

beforeAll(async () => {
  model = await startModelServer(SCRIPTS, { model: MODEL, models: [MODEL, ...LISTED] })
  // Telegram answered in the daemon itself: a bot can be configured, and nothing reaches Telegram.
  const standIn = `--import ${join(import.meta.dirname, 'telegram-stand-in.mjs')}`
  instance = await startInstance({
    modelUrl: model.url,
    env: { NODE_OPTIONS: [process.env.NODE_OPTIONS, standIn].filter(Boolean).join(' ') },
  })
  browser = await launchBrowser()
  await connectStandIn(instance, MODEL)
  crews = await seedTeams(instance, 6, 12)
})

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()))
})

afterAll(async () => {
  report('Panels, views, sheets, Setup and Manage')
  await instance?.stop()
  await model?.close()
  await closeBrowser(browser)
})

async function open(): Promise<Session> {
  const session = await signIn(browser, instance, { width: 1440, height: 900 })
  sessions.push(session)
  await installProbe(session.context)
  return session
}

const crew = (index: number) => {
  const found = crews[index]
  if (!found) throw new Error('the Teams were not made')
  return found
}
const agentOf = (index: number, at = 0) => {
  const found = crew(index).agents[at]
  if (!found) throw new Error('the Teams were not made')
  return found
}

/** Another Agent's turn: the activity it raises, and the reloads its end brings. */
const atWork = (page: Page, agentId: string) =>
  turnOf(page, agentId, () => instance.chat(agentId, 'Hello'))

async function selectedConversation(agentId: string): Promise<string> {
  const { selectedId } = await instance.api<{ selectedId: string }>(
    `/api/agents/${agentId}/conversations?limit=1`,
  )
  return selectedId
}

async function count(page: Page, selector: string): Promise<number> {
  return page.locator(selector).count()
}

test('Files draws only the tile that changes: another Agent at work, choosing a file', async () => {
  const team = crew(0)
  deliveries = writeDeliveries(instance, team.id, FILES)
  await instance.chat(agentOf(0).id, 'Please deliver the briefs')
  const session = await open()
  const page = session.page
  await session.go(`/?team=${team.id}&view=files`, 1500)
  // The grid of tiles; choosing one also opens its details beside them, which are new.
  const view = `section[aria-label="Files of ${team.name}"] div[class*="repeat(auto-fill"]`
  await pw(page.locator(`${view} figure`).nth(20)).toBeVisible()
  const tiles = await count(page, `${view} figure`)
  expectNotRedrawn(
    'Files',
    'another Agent at work',
    tiles,
    view,
    await measure(page, atWork(page, agentOf(0, 1).id), [view]),
    { perUpdate: true },
  )
  const choosing = await measure(page, async () => {
    await page.locator(`${view} figure`).nth(5).getByRole('link').first().click()
    await pw(page.getByRole('button', { name: 'Close the details' })).toBeVisible()
  }, [view])
  expectNotRedrawn('Files', 'choosing a file', tiles, view, choosing)
  expect(session.problems).toEqual([])
})

test('Changes draws only what changes: a comment opened on a line, the review note typed, a file chosen', async () => {
  const project = writeRepository(120, 800)
  await instance.api('/api/teams', { body: { id: 'works', name: 'Works', link: project } })
  await instance.api('/api/agents', {
    body: { profileId: 'default', name: 'Builder', teamId: 'works' },
  })
  const session = await open()
  const page = session.page
  await session.go('/?team=works&view=changes&file=long.txt', 2000)
  const files = 'section[aria-label="Changes of Works"] ul.divide-y'
  const diff = 'section[aria-label="Changes of Works"] div.grid.font-mono'
  await pw(page.locator(`${files} > li`).nth(100)).toBeAttached()
  await pw(page.locator(diff)).toBeVisible()
  const changed = await count(page, `${files} > li`)
  const lines = await page
    .locator(diff)
    .getByRole('button', { name: /^Comment on line \d+$/ })
    .count()

  const opening = await measure(page, async () => {
    await page.getByRole('button', { name: 'Comment on line 5', exact: true }).click()
    await pw(page.getByRole('textbox', { name: 'Comment on line 5' })).toBeVisible()
  }, [diff, files])
  expectNotRedrawn('Changes', 'opening a comment on a line', lines, diff, opening)
  await page.getByRole('textbox', { name: 'Comment on line 5' }).fill('Say it shorter.')
  await page.getByRole('button', { name: 'Add to the review' }).click()

  const note = page.getByRole('textbox', { name: 'About the review as a whole (optional)' })
  await note.click()
  const words = 'Mostly fine; tighten the copy.'
  const typing = await measure(page, () => page.keyboard.type(words, { delay: 25 }), [diff, files])
  expectNotRedrawn('Changes', 'typing the review note (diff)', lines, diff, typing, {
    times: words.length,
  })
  expectNotRedrawn('Changes', 'typing the review note (files)', changed, files, typing, {
    times: words.length,
    rebuilt: true,
  })

  const choosing = await measure(page, async () => {
    await page
      .locator(files)
      .getByRole('button', { name: /page-010/ })
      .click()
    await pw(page.locator(files).getByRole('button', { name: /page-010/ })).toHaveAttribute(
      'aria-current',
      'true',
    )
  }, [files])
  expectNotRedrawn('Changes', 'choosing another file', changed, files, choosing)
  // A short file chosen draws less than the long diff it takes the place of: the old one is not
  // drawn again under the new one's name while it loads.
  expect(choosing.drawn, 'drawn in all choosing a short file').toBeLessThan(lines)
  expect(session.problems).toEqual([])
})

test('the requests to the model draw only the bar or row that changes', async () => {
  const agent = agentOf(1)
  await instance.chat(agent.id, 'Hello')
  const conversation = await selectedConversation(agent.id)
  const REQUESTS = 120
  writeRequests(instance, agent.id, conversation, REQUESTS)
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${agent.id}&section=requests`, 2000)
  const bars = '[role="toolbar"][aria-label="Prompt tokens of each request, oldest first"]'
  const sheet = '[role="dialog"]'
  await pw(page.locator(`${bars} button`).nth(REQUESTS - 1)).toBeAttached()
  const pointing = await measure(page, async () => {
    for (let bar = 40; bar < 60; bar++) await page.locator(`${bars} button`).nth(bar).hover()
  }, [bars])
  // The bars are plain markup: what is made again of them counts.
  expectNotRedrawn('Requests', 'the pointer along the bars', REQUESTS, bars, pointing, {
    times: 20,
    rebuilt: true,
  })
  expectNotRedrawn(
    'Requests',
    'another Agent at work',
    REQUESTS,
    sheet,
    await measure(page, atWork(page, agentOf(1, 1).id), [sheet]),
    { perUpdate: true },
  )
  const picking = await measure(page, async () => {
    await page.locator(`${bars} button`).nth(30).click()
    await pw(page.locator(`${bars} button`).nth(30)).toHaveAttribute('aria-current', 'true')
  }, [bars, 'ol[aria-label="Requests, oldest first"]'])
  expectNotRedrawn('Requests', 'choosing one (bars)', REQUESTS, bars, picking, { rebuilt: true })
  expectNotRedrawn(
    'Requests',
    'choosing one (list)',
    REQUESTS,
    'ol[aria-label="Requests, oldest first"]',
    picking,
  )
  expect(session.problems).toEqual([])
})

test('Connections draws only what changes: another Agent at work, one permission toggled', async () => {
  const team = crew(2)
  const ids = team.agents.map((agent) => agent.id)
  const edges = ids.flatMap((from) => ids.filter((to) => to !== from).map((to) => ({ from, to })))
  await instance.api(`/api/teams/${team.id}/policy`, {
    method: 'PATCH',
    body: { mode: 'restricted', edges },
  })
  const session = await open()
  const page = session.page
  await session.go(`/?team=${team.id}&view=connections`, 2000)
  const view = `section[aria-label="Connections of ${team.name}"]`
  await pw(page.locator('.react-flow__node').nth(ids.length - 1)).toBeVisible({ timeout: 20_000 })
  // The map itself: the bar above it is drawn again when the Team's messages are read again.
  const map = `${view} .react-flow`
  expectNotRedrawn(
    'Connections map',
    'another Agent at work',
    ids.length,
    map,
    await measure(page, atWork(page, agentOf(3).id), [map]),
    { perUpdate: true },
  )
  await page.getByRole('group', { name: 'Show as' }).getByRole('button', { name: 'Table' }).click()
  const table = `${view} table`
  await pw(page.locator(table)).toBeVisible()
  const cells = (ids.length + 1) * (ids.length + 1)
  const toggling = await measure(page, async () => {
    const cell = page
      .locator(table)
      .getByRole('button', { name: /^Deny / })
      .nth(3)
    await cell.click()
  }, [table])
  expectNotRedrawn('Connections table', 'one permission toggled', cells, table, toggling)
  expect(session.problems).toEqual([])
})

test('a Team template with many members draws nothing of its map while its name is typed', async () => {
  const SLOTS = 20
  await instance.api('/api/team-templates', { body: { id: 'big-crew', name: 'Big crew' } })
  await instance.api('/api/team-templates/big-crew', {
    method: 'PUT',
    body: {
      name: 'Big crew',
      policyMode: 'restricted',
      userMd: '',
      slots: Array.from({ length: SLOTS }, (_, n) => ({
        profileId: 'default',
        agentName: `Member ${n + 1}`,
        modelOverride: null,
        reasoningLevel: null,
        layoutPosition: null,
      })),
      edges: Array.from({ length: SLOTS - 1 }, (_, n) => ({ from: n, to: n + 1 })),
    },
  })
  const session = await open()
  const page = session.page
  await session.go('/templates/teams/big-crew', 2000)
  const editor = 'section[aria-label="Roster and connections"]'
  await pw(page.locator('.react-flow__node').nth(SLOTS - 1)).toBeVisible({ timeout: 20_000 })
  const name = page.getByLabel('Name', { exact: true }).first()
  await name.click()
  await page.keyboard.press('End')
  const words = ' for the spring'
  const typing = await measure(page, () => page.keyboard.type(words, { delay: 25 }), [editor])
  expectNotRedrawn('Team template', 'typing its name', SLOTS, editor, typing, {
    times: words.length,
  })
  expect(session.problems).toEqual([])
})

test('the shared memory, schedules, mailbox and jobs sheets draw only the row that changes', async () => {
  const team = crew(4)
  const agent = agentOf(4)
  const NOTES = await seedMemory(instance, team.id, 100)
  const SCHEDULES = 100
  for (let n = 1; n <= SCHEDULES; n++)
    await instance.api(`/api/agents/${agent.id}/triggers`, {
      body: {
        kind: 'cron',
        cronExpr: `${n % 60} 9 * * 1-5`,
        message: `Brief ${n}: ${phrase(6, n)}`,
      },
    })
  const MAIL = 60
  for (let n = 1; n <= MAIL; n++)
    await instance.api(`/api/agents/${agent.id}/messages`, {
      body: { from: agentOf(4, 1 + (n % 5)).id, payload: { text: `Note ${n}: ${phrase(8, n)}` } },
    })
  const JOBS = 50
  writeJobs(instance, agent.id, JOBS)
  const session = await open()
  const page = session.page

  // The Agent tab says after every turn how many schedules, unread messages and secrets there
  // are: it asks for the counts, and the lists are read only when their section opens.
  await session.go(`/?agent=${agent.id}`, 2000)
  const show = page.getByRole('link', { name: 'Show the side panel' })
  if (await show.isVisible()) await show.click()
  const tabs = page.getByRole('tablist', { name: 'Side panel' })
  await tabs.getByRole('tab', { name: /^Agent/ }).click()
  await pw(page.getByText(`${SCHEDULES} on`)).toBeVisible()
  const asked: string[] = []
  const onAgent = (request: { url: () => string }) => {
    const path = new URL(request.url()).pathname
    const own = `/api/agents/${agent.id}/`
    if (path.startsWith(own)) asked.push(path.slice(own.length))
  }
  page.on('request', onAgent)
  // The tab's refresh after the turn: the counts, or the lists 0.80.0 read.
  const refreshed = page.waitForResponse((response) =>
    /^(counts|triggers|messages|secrets)$/.test(
      new URL(response.url()).pathname.replace(`/api/agents/${agent.id}/`, ''),
    ),
  )
  await atWork(page, agentOf(4, 3).id)()
  await refreshed
  page.off('request', onAgent)
  expect(
    asked.filter((path) => /^(triggers|messages|secrets)$/.test(path)),
    'lists the Agent tab reads after a turn',
  ).toEqual([])

  // The Team tab reads the notes again after every turn: the few it shows, not all of them.
  await session.go(`/?team=${team.id}&panel=team`, 2000)
  const read: number[] = []
  const onNotes = async (response: { url: () => string; json: () => Promise<unknown> }) => {
    if (!/\/memory(\/newest)?(\?|$)/.test(response.url())) return
    const body = (await response.json().catch(() => null)) as
      | { notes?: unknown[] }
      | unknown[]
      | null
    read.push(Array.isArray(body) ? body.length : (body?.notes?.length ?? 0))
  }
  page.on('response', onNotes)
  await atWork(page, agentOf(4, 3).id)()
  await page.waitForTimeout(1_000)
  page.off('response', onNotes)
  expect(read.length, 'the notes read again after the turn').toBeGreaterThan(0)
  expect(Math.max(...read), 'notes read at once by the Team tab').toBeLessThan(NOTES)

  await session.go(`/?team=${team.id}&panel=team&section=memory`, 2000)
  const notes = 'section[aria-labelledby="team-notes"] ul'
  await pw(page.locator(`${notes} > li`).nth(NOTES - 1)).toBeAttached()
  await page.locator(`${notes} > li`).first().getByRole('button').click()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const text = page.getByRole('textbox', { name: 'Text' })
  await text.click()
  await page.keyboard.press('End')
  const added = ' And one more line.'
  const editing = await measure(page, () => page.keyboard.type(added, { delay: 25 }), [notes])
  expectNotRedrawn('Shared memory', 'editing a note', NOTES, notes, editing, {
    times: added.length,
    rebuilt: true,
  })

  await session.go(`/?agent=${agent.id}&section=schedules`, 2000)
  const schedules = 'section[aria-labelledby="agent-schedules"] ul'
  await pw(page.locator(`${schedules} > li`).nth(SCHEDULES - 1)).toBeAttached()
  const pausing = await measure(page, async () => {
    const toggle = page.locator(schedules).getByRole('switch').nth(3)
    await toggle.click()
    await pw(toggle).toHaveAttribute('aria-checked', 'false')
  }, [schedules])
  expectNotRedrawn('Schedules', 'pausing one', SCHEDULES, schedules, pausing)

  await session.go(`/?agent=${agent.id}&section=mailbox`, 2000)
  const mailbox = 'section[aria-labelledby="agent-mailbox"] ul'
  await pw(page.locator(`${mailbox} > li`).nth(MAIL - 1)).toBeAttached()
  const marking = await measure(page, async () => {
    await page
      .locator(mailbox)
      .getByRole('button', { name: /^Mark the message from / })
      .first()
      .click()
    await pw(
      page.locator(mailbox).getByRole('button', { name: /^Mark the message from / }),
    ).toHaveCount(MAIL - 1)
  }, [mailbox])
  expectNotRedrawn('Mailbox', 'marking one read', MAIL, mailbox, marking)

  await session.go(`/?agent=${agent.id}&section=jobs`, 2000)
  const jobs = 'section[aria-labelledby="agent-jobs"] ul'
  await pw(page.locator(`${jobs} > li`).nth(JOBS - 1)).toBeAttached()
  expectNotRedrawn(
    'Background jobs',
    'another Agent at work',
    JOBS,
    jobs,
    await measure(page, atWork(page, agentOf(4, 2).id), [jobs]),
    { perUpdate: true },
  )
  const output = await measure(page, async () => {
    await page.locator(jobs).getByRole('button', { name: 'Output' }).nth(2).click()
    await pw(page.locator(jobs).getByRole('button', { name: 'Hide output' })).toBeVisible()
  }, [jobs])
  expectNotRedrawn('Background jobs', 'showing one output', JOBS, jobs, output)
  expect(session.problems).toEqual([])
})

test('Attention draws only the item that changes when one is acknowledged', async () => {
  const agent = agentOf(5)
  await instance.chat(agent.id, 'Hello')
  const { trigger } = await instance.api<{ trigger: { id: string } }>(
    `/api/agents/${agent.id}/triggers`,
    { body: { kind: 'interval', intervalSec: 3600, message: 'Check the inbox', enabled: false } },
  )
  const FAILED = 120
  writeFailedRuns(instance, agent.id, trigger.id, await selectedConversation(agent.id), FAILED)
  const session = await open()
  const page = session.page
  await session.go('/attention', 2000)
  const list = 'section[aria-labelledby="attention-items"] ul'
  await pw(page.locator(`${list} > li`).nth(100)).toBeAttached()
  const items = await count(page, `${list} > li`)
  const acknowledging = await measure(page, async () => {
    const before = await page.locator(list).getByRole('button', { name: 'Acknowledge' }).count()
    await page.locator(list).getByRole('button', { name: 'Acknowledge' }).first().click()
    await pw(page.locator(list).getByRole('button', { name: 'Acknowledge' })).toHaveCount(
      before - 1,
    )
  }, [list])
  expectNotRedrawn('Attention', 'acknowledging one', items, list, acknowledging)
  expect(session.problems).toEqual([])
})

test('Manage → Agents and Skills draw only the rows that come or go as words are typed', async () => {
  const SKILLS = await seedSkills(instance, 80)
  const session = await open()
  const page = session.page
  await session.go('/agents', 2000)
  const agents = 'section[aria-labelledby="manage-agents"]'
  await pw(page.locator(`${agents} ul > li`).nth(60)).toBeAttached()
  const listed = await count(page, `${agents} ul > li`)
  await page.getByRole('searchbox', { name: 'Find an Agent' }).click()
  const words = 'Hand 0'
  const finding = await measure(page, () => page.keyboard.type(words, { delay: 40 }), [agents])
  expectNotRedrawn('Manage Agents', 'typing in the search', listed, agents, finding, {
    times: words.length,
  })

  await session.go('/skills', 2000)
  const skills = 'section[aria-labelledby="manage-skills"] ul'
  await pw(page.locator(`${skills} > li`).nth(SKILLS - 1)).toBeAttached()
  await page.getByRole('searchbox', { name: 'Find a skill' }).click()
  const name = 'perf-skill'
  const typing = await measure(page, () => page.keyboard.type(name, { delay: 40 }), [skills])
  expectNotRedrawn('Manage Skills', 'typing in the search', SKILLS, skills, typing, {
    times: name.length,
  })
  expect(session.problems).toEqual([])
})

test('Usage draws the chart, not the table and breakdowns, when money and tokens are switched', async () => {
  const agents = crews.flatMap((team) => team.agents).slice(0, 30)
  writeUsage(
    instance,
    agents.map((agent) => agent.id),
    60,
  )
  const session = await open()
  const page = session.page
  await session.go('/usage?days=90', 2500)
  const days = 'section[aria-labelledby="usage-days"] table'
  const breakdowns = 'section[aria-labelledby="usage-agents"]'
  await pw(page.locator(breakdowns)).toBeVisible()
  const rows = await count(page, `${days} tbody tr`)
  const switching = await measure(page, async () => {
    await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Tokens' }).click()
    await pw(
      page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Tokens' }),
    ).toHaveAttribute('aria-pressed', 'true')
  }, [days, breakdowns])
  expectNotRedrawn('Usage', 'money to tokens (the days table)', rows, days, switching, {
    rebuilt: true,
  })
  expectNotRedrawn('Usage', 'money to tokens (by Agent)', agents.length, breakdowns, switching)
  expect(session.problems).toEqual([])
})

test("a provider's long list of models draws nothing as its key is typed, and only what comes or goes as it is searched", async () => {
  const session = await open()
  const page = session.page
  await session.go('/config/accounts?add=openrouter', 2500)
  const dialog = page.getByRole('dialog', { name: 'Connect OpenRouter' })
  await pw(dialog).toBeVisible()
  await dialog.getByRole('button', { name: /^See all \d+$/ }).click()
  const list = '[role="dialog"] fieldset'
  await pw(page.locator(`${list} input[type="checkbox"]`).nth(40)).toBeAttached()
  const rows = await count(page, `${list} input[type="checkbox"]`)
  await dialog.getByLabel('API key').click()
  const key = 'sk-or-v1-not-a-real-key'
  const typing = await measure(page, () => page.keyboard.type(key, { delay: 20 }), [list])
  // Its rows are plain markup inside: what is made again of them counts.
  expectNotRedrawn('Add a provider', 'typing its key', rows, list, typing, {
    times: key.length,
    rebuilt: true,
  })
  await dialog.getByRole('searchbox', { name: 'Search OpenRouter models' }).click()
  const words = 'claude'
  const searching = await measure(page, () => page.keyboard.type(words, { delay: 40 }), [list])
  expectNotRedrawn('Add a provider', 'searching its models', rows, list, searching, {
    times: words.length,
    rebuilt: true,
  })
  await page.keyboard.press('Escape')

  await instance.api('/api/config/providers/lmstudio/models', {
    method: 'PUT',
    body: { models: [MODEL, ...LISTED.slice(0, 40)] },
  })
  await session.go('/config/accounts?pick=true', 2500)
  const picker = '[role="dialog"] section[aria-label="LM Studio"]'
  await pw(page.locator(`${picker} input[type="checkbox"]`).nth(40)).toBeAttached()
  const shown = await count(page, `${picker} input[type="checkbox"]`)
  await page.getByRole('searchbox', { name: 'Search models' }).click()
  const term = 'perf-model-0'
  const picking = await measure(page, () => page.keyboard.type(term, { delay: 40 }), [picker])
  expectNotRedrawn('Chat models', 'searching them', shown, picker, picking, {
    times: term.length,
    rebuilt: true,
  })
  expect(session.problems).toEqual([])
})

test("an Agent template's form draws nothing of its models and skills while its name is typed", async () => {
  const session = await open()
  const page = session.page
  await session.go('/templates/agents/default', 2500)
  const settings = 'section[aria-labelledby="template-settings"]'
  await pw(page.locator(settings)).toBeVisible()
  await page.locator(settings).getByRole('radio', { name: 'Chosen skills' }).check()
  await pw(page.locator(`${settings} input[type="checkbox"]`).nth(40)).toBeAttached()
  const choices = await count(page, `${settings} input[type="checkbox"]`)
  const name = page.locator(settings).getByLabel('Name', { exact: true })
  await name.click()
  await page.keyboard.press('End')
  const words = ' for briefs'
  const typing = await measure(page, () => page.keyboard.type(words, { delay: 25 }), [settings])
  expectNotRedrawn('Agent template', 'typing its name', choices, settings, typing, {
    times: words.length,
  })
  expect(session.problems).toEqual([])
})

test("typing in a long SOUL.md draws nothing of the template's models and skills (BAZ-130)", async () => {
  const soulPath = '/api/profiles/default/files/SOUL.md'
  const { content: before } = await instance.api<{ content: string }>(soulPath)
  // A SOUL.md grown long: many rules, each a heading and its words.
  const soul = Array.from({ length: 300 }, (_, n) => `## Rule ${n + 1}\n\n${phrase(40, n)}\n`)
  await instance.api(soulPath, { method: 'PUT', body: { content: soul.join('\n') } })
  try {
    const session = await open()
    const page = session.page
    await session.go('/templates/agents/default', 2500)
    const settings = 'section[aria-labelledby="template-settings"]'
    await page.locator(settings).getByRole('radio', { name: 'Chosen skills' }).check()
    await pw(page.locator(`${settings} input[type="checkbox"]`).nth(40)).toBeAttached()
    const choices = await count(page, `${settings} input[type="checkbox"]`)
    const text = page.getByRole('textbox', { name: 'SOUL.md contents' })
    await pw(text).toBeVisible()
    await text.click()
    await page.keyboard.press('ControlOrMeta+End')
    const words = ' Keep it short.'
    const typing = await measure(page, () => page.keyboard.type(words, { delay: 25 }), [settings])
    expectNotRedrawn('Agent template', 'typing in a long SOUL.md', choices, settings, typing, {
      times: words.length,
    })
    // Written, not previewed: no Markdown is drawn while the keys go in.
    expect(typing.parsed).toBe(0)
    expect(session.problems).toEqual([])
  } finally {
    await instance.api(soulPath, { method: 'PUT', body: { content: before } })
  }
})

test("an Agent's secrets and skills sheets draw only the row that changes", async () => {
  const agent = agentOf(5, 3)
  const SECRETS = 60
  for (let n = 1; n <= SECRETS; n++)
    await instance.api(`/api/agents/${agent.id}/secrets/TOKEN_${String(n).padStart(3, '0')}`, {
      method: 'PUT',
      body: { value: `not-a-real-token-${n}`, reason: phrase(6, n) },
    })
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${agent.id}&section=secrets`, 2000)
  const secrets = 'section[aria-labelledby="agent-secrets"] ul'
  await pw(page.locator(`${secrets} > li`).nth(SECRETS - 1)).toBeAttached()
  const adding = await measure(page, async () => {
    await page.getByRole('button', { name: 'Add a secret' }).first().click()
    await pw(page.getByRole('dialog').last()).toBeVisible()
  }, [secrets])
  expectNotRedrawn('Secrets', 'opening Add a secret', SECRETS, secrets, adding)
  await page.keyboard.press('Escape')

  const library = (await instance.api<unknown[]>('/api/skills')).length
  expect(library, 'skills in the library').toBeGreaterThan(40)
  await session.go(`/?agent=${agent.id}&section=skills`, 2000)
  const skills = 'section[aria-labelledby="agent-skills"] ul'
  await pw(page.locator(`${skills} > li`).nth(library - 1)).toBeAttached()
  const switching = await measure(page, async () => {
    const toggle = page.locator(skills).getByRole('switch', { name: /^perf-skill-010: off$/ })
    await toggle.click()
    await pw(
      page.locator(skills).getByRole('switch', { name: /^perf-skill-010: on$/ }),
    ).toBeVisible()
  }, [skills])
  expectNotRedrawn('Skills', 'switching one on', library, skills, switching)
  expect(session.problems).toEqual([])
})

test("An app's tools draw nothing as its settings are typed in, and an ability's Agents as one is opened", async () => {
  const SERVERS = 12
  const TOOLS = 120
  const fixture = join(import.meta.dirname, 'mcp-many-tools.mjs')
  for (let n = 1; n <= SERVERS; n++)
    await instance.api('/api/mcp-servers', {
      method: 'POST',
      body: {
        name: `service_${String(n).padStart(2, '0')}`,
        transport: 'stdio',
        command: process.execPath,
        args: [fixture, String(TOOLS)],
      },
    })
  const session = await open()
  const page = session.page
  await session.go('/config/accounts', 2000)
  await page.getByRole('link', { name: /^service_01/ }).click()
  const list = 'section[aria-labelledby="app-tools"] fieldset'
  await pw(page.locator(`${list} input[type="checkbox"]`).nth(TOOLS - 1)).toBeAttached({
    timeout: 20_000,
  })
  await page.getByRole('region', { name: 'Settings' }).getByLabel('Name').click()
  const more = '_renamed'
  const typing = await measure(page, () => page.keyboard.type(more, { delay: 30 }), [list])
  // Its tools are plain rows: what is made again of them counts.
  expectNotRedrawn('An app', 'typing its new name', TOOLS, list, typing, {
    times: more.length,
    rebuilt: true,
  })
  const ticking = await measure(page, async () => {
    await page.locator(list).getByRole('checkbox').nth(4).click()
  }, [list])
  expectNotRedrawn('An app', 'ticking one tool', TOOLS, list, ticking, { rebuilt: true })

  // Many Agents on an ability's page: what one is changed to is chosen over the list.
  await session.go('/config?open=chat', 2000)
  const who = 'section[aria-labelledby="ability-who"]'
  const rows = await count(page, `${who} li`)
  expect(rows).toBeGreaterThan(20)
  const first = page.locator(`${who} li button`).first()
  const opening = await measure(page, async () => {
    await first.click()
    await pw(page.getByRole('dialog')).toBeVisible()
  }, [who])
  expectNotRedrawn('Chat', "opening one Agent's choice", rows, who, opening)
  expect(session.problems).toEqual([])
})

test("Telegram's allowed users draw nothing while another one is typed in", async () => {
  await instance.api('/api/config/telegram', {
    method: 'PUT',
    body: { botToken: '7000000001:stand-in-token', chatId: '-1001234567890' },
  })
  // The bot polls the stand-in: nothing went to Telegram, and the bot is at work.
  await pw
    .poll(
      async () =>
        (
          await instance.api<{ polling: { lastSuccessfulPollAt: number | null } | null }>(
            '/api/config/telegram/health',
          )
        ).polling?.lastSuccessfulPollAt ?? null,
      { timeout: 20_000 },
    )
    .not.toBeNull()
  const USERS = 60
  const db = new DatabaseSync(join(instance.home, 'bazilion.db'))
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const insert = db.prepare(
      'INSERT INTO telegram_allowed_users (user_id,username,label,role,added_at) VALUES (?,?,?,?,?)',
    )
    for (let n = 0; n < USERS; n++)
      insert.run(
        100_000 + n,
        `member_${n}`,
        `Member ${n}`,
        n === 0 ? 'owner' : 'member',
        Date.now(),
      )
  } finally {
    db.close()
  }
  const session = await open()
  const page = session.page
  await session.go('/config/you?open=telegram', 2500)
  const users = 'section[aria-labelledby="telegram-allowed"] ul'
  await pw(page.locator(`${users} > li`).nth(USERS - 1)).toBeAttached()
  await page.getByLabel('Telegram user ID').click()
  const id = '123456789'
  const typing = await measure(page, () => page.keyboard.type(id, { delay: 30 }), [users])
  expectNotRedrawn('Telegram', 'typing a user to allow', USERS, users, typing, { times: id.length })
  expect(session.problems).toEqual([])
})
