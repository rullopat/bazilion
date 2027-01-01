// Teams and Agents: the list, the overview, connections, templates, and what a Team is told.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect as pw } from '@playwright/test'
import { expect, test } from 'vitest'
import { accessibilityProblems } from './accessibility.ts'
import { signIn } from './browser.ts'
import { DEMO_ABOUT_YOU, DEMO_ABOUT_YOU_LEARNED, DEMO_MODEL } from './demo.ts'
import { connectStandIn, startInstance } from './instance.ts'
import {
  ANIMATIONS_OVER,
  browser,
  editorText,
  ids,
  instance,
  model,
  open,
  removeAgent,
  sessions,
  startWeb,
  withWriter,
} from './web.ts'

startWeb()

test("a Team template's map reads on a computer and on a phone, drawn as a Team's Connections", async () => {
  await instance.api('/api/team-templates', {
    body: {
      id: 'map-crew',
      name: 'Map crew',
      policyMode: 'restricted',
      slots: ['Lead', 'Builder', 'Writer', 'Designer'].map((agentName) => ({
        profileId: 'default',
        agentName,
      })),
      edges: [
        { from: 0, to: 1 },
        { from: 1, to: 0 },
        { from: 0, to: 'outside' },
      ],
    },
  })
  try {
    for (const width of [1440, 390]) {
      const session = await open({ width, height: 1000 })
      await session.go('/templates/teams/map-crew')
      const page = session.page
      const name = page.locator('.react-flow__node').getByText('Designer', { exact: true })
      await pw(name).toBeAttached()
      // A name reads at 11px or more whatever the width: a narrow map is panned, not shrunk.
      const px = (await page.evaluate(`(() => {
        const element = [...document.querySelectorAll('.react-flow__node span')].find(
          (span) => span.textContent === 'Designer',
        )
        const viewport = element.closest('.react-flow__viewport')
        const zoom = new DOMMatrix(getComputedStyle(viewport).transform).a
        return Number.parseFloat(getComputedStyle(element).fontSize) * zoom
      })()`)) as number
      expect(px, `width ${width}`).toBeGreaterThanOrEqual(11)
      // One line per pair, an arrowhead for each way: Lead and Builder have one, as Lead and the
      // other Teams do.
      await pw(page.locator('.react-flow__edge')).toHaveCount(2)
      expect(session.problems).toEqual([])
    }
  } finally {
    await instance.api('/api/team-templates/map-crew', { method: 'DELETE' }).catch(() => {})
  }
})

test('a text file shows its first lines on its tile in Files', async () => {
  const session = await open()
  await session.go(`/?agent=${ids.quill}&view=files`)
  await pw(session.page.locator('figure pre').first()).toContainText('# Paperboat 2.0 is here')
  expect(session.problems).toEqual([])
})

test('Teams and Agents move in the list and stay there; the list is as wide as it is dragged', async () => {
  const session = await open()
  await session.go('/', 1500)
  const before = await instance.api<Array<{ id: string; name: string }>>('/api/teams')
  const second = before[1]
  if (!second) throw new Error('the demo has fewer than two Teams')
  await session.page.getByRole('button', { name: `More for ${second.name}` }).click()
  await session.page.getByRole('menuitem', { name: 'Move up' }).click()
  await pw
    .poll(async () => (await instance.api<Array<{ id: string }>>('/api/teams'))[0]?.id, {
      timeout: 5_000,
    })
    .toBe(second.id)
  // The page shows the order the daemon keeps.
  const rail = session.page.getByRole('navigation', { name: 'Teams and Agents' })
  const firstTeam = rail.getByRole('button', { name: /^Agents of / }).first()
  await pw(firstTeam).toHaveAccessibleName(`Agents of ${second.name}`)
  // Back as it was, for the other tests, and shown so: the page redraws the list when it hears.
  await instance.api('/api/teams/order', {
    method: 'PUT',
    body: { ids: before.map((team) => team.id) },
  })
  await pw(firstTeam).toHaveAccessibleName(`Agents of ${before[0]?.name ?? ''}`)

  const handle = session.page.getByRole('separator', { name: 'Width of the list of Teams' })
  await handle.focus()
  await session.page.keyboard.press('ArrowRight')
  await pw(handle).toHaveAttribute('aria-valuenow', '19')
  expect(await session.page.evaluate('document.cookie')).toContain('bz_rail_width=19')
  await session.page.keyboard.press('Home')
  await pw(handle).toHaveAttribute('aria-valuenow', '14')
  await handle.dblclick()
  await pw(handle).toHaveAttribute('aria-valuenow', '18')
  expect(session.problems).toEqual([])
})

test('an Agent dragged with the mouse moves in its Team', async () => {
  const session = await open()
  await session.go(`/?agent=${ids.scout}`, 1500)
  const names = async () =>
    (await instance.api<Array<{ name: string; teamId: string }>>('/api/agents'))
      .filter((agent) => agent.teamId === 'research')
      .map((agent) => agent.name)
  const before = await names()
  const rail = session.page.getByRole('navigation', { name: 'Teams and Agents' })
  const last = before.at(-1) ?? ''
  const first = before[0] ?? ''
  const row = (name: string) => rail.getByRole('link').filter({ hasText: name }).first()
  await row(last).dragTo(row(first), { targetPosition: { x: 40, y: 4 } })
  await pw.poll(names, { timeout: 5_000 }).toEqual([last, ...before.slice(0, -1)])
  await instance.api('/api/teams/research/agents/order', { method: 'PUT', body: { ids: before } })
  expect(session.problems).toEqual([])
})

test('a Team and an Agent made outside the page show up without a reload', async () => {
  const session = await open()
  // Dev's Team, Mira's too, is open in the list.
  await session.go(`/?agent=${ids.dev}`, 1500)
  const rail = session.page.getByRole('navigation', { name: 'Teams and Agents' })
  // As `bazilion team add` does, or an Agent running it.
  await instance.api('/api/teams', { method: 'POST', body: { id: 'garden', name: 'Garden' } })
  await pw(rail).toContainText('Garden', { timeout: 5_000 })
  // An Agent asked for a teammate adds it with agent_create.
  await instance.chat(ids.mira, 'Please add a fact-checker to the Team.')
  await pw(rail.getByRole('link').filter({ hasText: 'Fact Checker' })).toBeVisible({
    timeout: 5_000,
  })
  const agents =
    await instance.api<
      Array<{ name: string; teamId: string; identity: { emoji?: string } | null }>
    >('/api/agents')
  const checker = agents.find((agent) => agent.name === 'Fact Checker')
  expect(checker?.teamId).toBe(agents.find((agent) => agent.name === 'Mira')?.teamId)
  // It starts with the look Mira gave it, beside its name in the list.
  expect(checker?.identity?.emoji).toBe('🔎')
  await pw(rail.getByRole('link').filter({ hasText: 'Fact Checker' })).toContainText('🔎')
  expect(session.problems).toEqual([])
})

test('an open Team says its members need no connections, and what saved ones are for', async () => {
  // Research is open; two connections between its members are saved anyway.
  await instance.api('/api/teams/research/policy', {
    method: 'PATCH',
    body: {
      edges: [
        { from: ids.scout, to: ids.sage },
        { from: ids.sage, to: ids.scout },
      ],
    },
  })
  try {
    const session = await open()
    await session.go(`/?agent=${ids.scout}&panel=connections`)
    const card = session.page.getByText('Everyone can message everyone').locator('..')
    await pw(card).toContainText('with no connections needed')
    await pw(card).toContainText('2 connections between teammates are saved; they apply then.')
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/teams/research/policy', { method: 'PATCH', body: { edges: [] } })
  }
})

test('an Agent added from the web is given no role, and a Team has each name once', async () => {
  const session = await open()
  await session.go('/?team=launch', 1500)
  const home = session.page.getByRole('region', { name: 'Launch' })
  const dialog = session.page.getByRole('dialog', { name: 'Add an Agent' })
  await home.getByRole('button', { name: 'Add an Agent' }).click()
  await dialog.getByLabel('Name').fill('Rhea')
  await pw(dialog.getByLabel('What is it for?')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Add the Agent' }).click()
  await pw(dialog).toBeHidden()
  const agents = await instance.api<Array<{ id: string; name: string }>>('/api/agents')
  const rhea = agents.find((agent) => agent.name === 'Rhea')
  expect(rhea).toBeDefined()
  try {
    // It starts with the first-run questions of its template.
    const dir = join(instance.home, 'agents', rhea?.id ?? '')
    expect(existsSync(join(dir, 'BOOTSTRAP.md'))).toBe(true)
    expect(readFileSync(join(dir, 'SOUL.md'), 'utf8')).not.toMatch(/^# Your role/)
    expect(readFileSync(join(dir, 'ROLE.md'), 'utf8')).toBe('')
    // Adding it opened its conversation, its first line ready to be typed.
    await pw(session.page.getByPlaceholder('Message Rhea')).toBeVisible()
    // Another "mira" in Launch is refused, whatever its case. Jump to adds to the open Agent's
    // Team, without leaving the page while it is still loading, and chosen before the palette's
    // lists arrive (held back here), the dialog still gets them.
    const lists = '**/api/teams'
    await session.page.route(lists, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      await route.continue()
    })
    await session.page.keyboard.press('Control+k')
    await session.page.keyboard.type('Add an Agent')
    await session.page
      .getByRole('option', { name: /Add an Agent/ })
      .first()
      .click()
    await pw(dialog.getByLabel('Team')).toContainText('Launch')
    await session.page.unroute(lists)
    await dialog.getByLabel('Name').fill('mira')
    await dialog.getByRole('button', { name: 'Add the Agent' }).click()
    await pw(dialog.getByRole('alert')).toContainText('Launch already has an Agent named mira.')
    expect(session.problems.filter((problem) => !problem.includes('409'))).toEqual([])
  } finally {
    if (rhea) await instance.api(`/api/agents/${rhea.id}`, { method: 'DELETE' })
  }
})

test('an Agent that calls itself something else shows both names and can take its own', async () => {
  const identity = join(instance.home, 'agents', ids.quill, 'IDENTITY.md')
  const before = readFileSync(identity, 'utf8')
  writeFileSync(identity, before.replace('- **Name:** Quill', '- **Name:** Quillon'))
  try {
    const session = await open()
    await session.go(`/?agent=${ids.quill}&panel=agent`, 1500)
    await pw(session.page.getByRole('heading', { level: 1 })).toContainText('Quillon')
    await session.page.getByRole('button', { name: 'Use Quillon as its name' }).click()
    const rail = session.page.getByRole('navigation', { name: 'Teams and Agents' })
    await pw(rail.getByRole('link').filter({ hasText: 'Quillon' })).toBeVisible({ timeout: 5_000 })
    await pw(session.page.getByRole('button', { name: 'Use Quillon as its name' })).toBeHidden()
    expect(session.problems).toEqual([])
  } finally {
    writeFileSync(identity, before)
    await instance.api(`/api/agents/${ids.quill}`, { method: 'PATCH', body: { name: 'Quill' } })
  }
})

test('connecting two teammates of an open Team asks to switch it to Connections only', async () => {
  const session = await open()
  await session.go(`/?agent=${ids.scout}&view=connections`, 1500)
  const modes = session.page.getByRole('group', { name: 'Who can message whom' })
  await pw(modes.getByRole('button', { name: 'Everyone' })).toHaveAttribute('aria-pressed', 'true')
  await session.page
    .getByRole('group', { name: 'Show as' })
    .getByRole('button', { name: 'Table' })
    .click()
  await session.page.getByRole('button', { name: 'Allow Scout to Sage' }).click()
  const question = session.page.getByRole('dialog', {
    name: 'Switch the Team to Connections only?',
  })
  await pw(question).toBeVisible()
  await question.getByRole('button', { name: 'Switch and connect' }).click()
  await pw(modes.getByRole('button', { name: 'Connections only' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await pw(session.page.getByRole('button', { name: 'Deny Scout to Sage' })).toBeVisible()
  // Nothing is saved until Save.
  const policy = await instance.api<{ mode: string }>('/api/teams/research/policy')
  expect(policy.mode).toBe('open')
  expect(session.problems).toEqual([])
})

test('a connection is made one for answers only beside the table, and saved it refuses a first message', async () => {
  // A Team of its own, where only connections count: one Agent asks, the other is to answer.
  await instance.api('/api/teams', { method: 'POST', body: { id: 'desk', name: 'Desk' } })
  const add = async (name: string) =>
    (
      await instance.api<{ agent: { id: string } }>('/api/agents', {
        body: { profileId: 'default', name, teamId: 'desk' },
      })
    ).agent.id
  const asker = await add('Asker')
  const answerer = await add('Answerer')
  try {
    await instance.api('/api/teams/desk/policy', {
      method: 'PATCH',
      body: { mode: 'restricted', edges: [{ from: asker, to: answerer }] },
    })
    const session = await open()
    const page = session.page
    await session.go(`/?agent=${asker}&view=connections`, 1500)
    await page
      .getByRole('group', { name: 'Show as' })
      .getByRole('button', { name: 'Table' })
      .click()
    // A cell connects, and its pair is what the view is about: each direction with its tick.
    await page.getByRole('button', { name: 'Allow Answerer to Asker' }).click()
    const about = page.getByRole('complementary', { name: 'About the selection' })
    const only = about.getByRole('checkbox', { name: 'Answerer only answers Asker' })
    await pw(only).not.toBeChecked()
    await only.check()
    await pw(about).toContainText('One message for each message Asker sent, and none first.')
    await pw(about).not.toContainText('nothing to answer')
    const cell = page.getByRole('button', { name: 'Deny Answerer to Asker, answers only' })
    await pw(cell).toHaveAttribute('title', 'Answers only: Answerer to Asker')
    // Two Agents that only answer each other never start: the view says so, of both.
    const other = about.getByRole('checkbox', { name: 'Asker only answers Answerer' })
    await other.check()
    await pw(about.getByText('there is nothing to answer')).toHaveCount(2)
    await other.uncheck()
    await pw(about.getByText('there is nothing to answer')).toHaveCount(0)

    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const saved = () =>
      instance.api<{ edges: Array<{ from: string; to: string; answersOnly?: boolean }> }>(
        '/api/teams/desk/policy',
      )
    await pw.poll(async () => (await saved()).edges.length, { timeout: 5_000 }).toBe(2)
    expect((await saved()).edges).toEqual(
      expect.arrayContaining([
        { from: asker, to: answerer },
        { from: answerer, to: asker, answersOnly: true },
      ]),
    )
    // On the map the pair is one line, selected as it was in the table, with the same ticks.
    await page.getByRole('group', { name: 'Show as' }).getByRole('button', { name: 'Map' }).click()
    await pw(about.getByRole('checkbox', { name: 'Answerer only answers Asker' })).toBeChecked()

    // Saved, it acts: the Answerer writes first to nobody, and answers what it was asked, once.
    const send = (from: string, to: string, text: string, replyTo?: string) =>
      instance.api<{ id: string }>(`/api/agents/${to}/messages`, {
        body: { from, payload: { text }, ...(replyTo ? { replyTo } : {}) },
      })
    await expect(send(answerer, asker, 'May I start?')).rejects.toThrow(
      /403 .*Answerer can only answer Asker/,
    )
    const asked = await send(asker, answerer, 'How far is the report?')
    await send(answerer, asker, 'Half done.', asked.id)
    await expect(send(answerer, asker, 'And one more thing.', asked.id)).rejects.toThrow(
      /403 .*has answered message/,
    )

    // The Team's Connections tab says it of both: whom the Asker writes to, and that the
    // Answerer only answers.
    await session.go(`/?agent=${asker}&panel=connections`, 1500)
    await pw(page.getByTitle('Asker can message Answerer, which only answers')).toHaveText([
      'Answerer',
      'only answers Asker',
    ])

    // In a Team where everyone can message everyone no connection is needed, and the tick is
    // there all the same: it asks for no switch of the Team, and it holds.
    await instance.api('/api/teams/desk/policy', {
      method: 'PATCH',
      body: { mode: 'open', edges: [] },
    })
    await session.go(`/?agent=${asker}&view=connections`, 1500)
    await page
      .getByRole('group', { name: 'Show as' })
      .getByRole('button', { name: 'Table' })
      .click()
    await page.getByRole('button', { name: 'Answerer', exact: true }).first().click()
    const free = about.getByRole('switch', { name: /Answerer.*Asker/ })
    await pw(free).toContainText('No connection needed')
    await about.getByRole('checkbox', { name: 'Answerer only answers Asker' }).check()
    await pw(free).toContainText('Answers only')
    await pw(about).toContainText('One message for each message Asker sent, and none first.')
    await pw(about).not.toContainText('nothing to answer')
    await pw(page.getByRole('dialog')).toHaveCount(0)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await pw
      .poll(async () => (await saved()).edges, { timeout: 5_000 })
      .toEqual([{ from: answerer, to: asker, answersOnly: true }])
    expect((await instance.api<{ mode: string }>('/api/teams/desk/policy')).mode).toBe('open')
    // What the Asker sent before is not there to answer: the rule starts when it is set.
    await expect(send(answerer, asker, 'About the report again.', asked.id)).rejects.toThrow(
      /403 .*before that was so/,
    )
    await expect(send(answerer, asker, 'May I start?')).rejects.toThrow(
      /403 .*Answerer can only answer Asker/,
    )
    const again = await send(asker, answerer, 'And the rest?')
    await send(answerer, asker, 'Tomorrow.', again.id)
    await session.go(`/?agent=${asker}&panel=connections`, 1500)
    await pw(page.getByTitle('Asker can message Answerer, which only answers')).toHaveText([
      'Answerer',
      'only answers Asker',
    ])
    await pw(page.getByText('Everyone else in the Team')).toHaveCount(1)
    expect(session.problems).toEqual([])
  } finally {
    await instance.api(`/api/agents/${asker}/cancel`, { method: 'POST' }).catch(() => {})
    await instance.api(`/api/agents/${answerer}/cancel`, { method: 'POST' }).catch(() => {})
    await removeAgent(asker)
    await removeAgent(answerer)
    await instance.api('/api/teams/desk', { method: 'DELETE' }).catch(() => {})
  }
})

test("a Team's overview shows its day so far", async () => {
  // The day starts at the page's midnight: the page's clock is put at the demo history's end, so a
  // run that crosses midnight after the history was written still has it today.
  const { messages } = await instance.api<{ messages: Array<{ createdAt: number }> }>(
    '/api/teams/launch/messages',
  )
  const written = Math.max(...messages.map((message) => message.createdAt))
  const session = await open()
  await session.page.clock.setFixedTime(written)
  await session.go('/?team=launch', 1500)
  const home = session.page.getByRole('region', { name: 'Launch' })
  await pw(home.getByRole('heading', { name: 'Today' })).toBeVisible()
  // Mira handed the launch work to her teammates in the demo history.
  await pw(home.getByRole('link').filter({ hasText: 'Mira handed off to' }).first()).toBeVisible()
  await pw(home.getByRole('link').filter({ hasText: 'delivered' }).first()).toBeVisible()
  expect(session.problems).toEqual([])
})

test("a Team's page keeps its ways to Connections and Files whole, beside the panel and alone", async () => {
  // A new Team, whose folder is no Git repository: Changes is left out, and two ways are left.
  // With an Agent: a Team without one shows no ways yet.
  await instance.api('/api/teams', { body: { id: 'apiary', name: 'Apiary Management' } })
  const { agent: keeper } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name: 'Keeper', teamId: 'apiary' },
  })
  try {
    const session = await open()
    const page = session.page
    for (const [width, panel, rail] of [
      [1000, true, 20],
      [1280, true, 18],
      [1440, true, 18],
      [1280, false, 18],
      [390, false, 18],
    ] as const) {
      const at = `width ${width}, list ${rail}rem${panel ? ', panel' : ''}`
      await session.context.addCookies([
        { name: 'bz_rail_width', value: String(rail), domain: '127.0.0.1', path: '/' },
      ])
      await page.setViewportSize({ width, height: width < 600 ? 844 : 900 })
      await session.go(`/?team=apiary${panel ? '&panel=team' : ''}`)
      const home = page.getByRole('region', { name: 'Apiary Management' })
      const ways = home.getByRole('link').filter({ hasText: /^(Connections|Changes|Files)/ })
      await pw(ways, at).toHaveCount(2)
      const cards = await ways.evaluateAll((links) =>
        links.map((link) => {
          const box = link.getBoundingClientRect()
          const title = link.querySelector('.font-semibold')
          return {
            left: box.left,
            right: box.right,
            top: box.top,
            bottom: box.bottom,
            spills: link.scrollWidth > link.clientWidth,
            cut: title ? title.scrollWidth > title.clientWidth : true,
          }
        }),
      )
      for (const card of cards) {
        expect(card.spills, `${at}: nothing comes out of a card`).toBe(false)
        expect(card.cut, `${at}: its name is whole`).toBe(false)
      }
      const [one, two] = cards
      if (!one || !two) throw new Error('two ways')
      const apart =
        one.right <= two.left ||
        two.right <= one.left ||
        one.bottom <= two.top ||
        two.bottom <= one.top
      expect(apart, `${at}: the cards do not overlap`).toBe(true)
    }
    expect(session.problems).toEqual([])
  } finally {
    await removeAgent(keeper.id)
    await instance.api('/api/teams/apiary', { method: 'DELETE' }).catch(() => {})
  }
})

test('an emoji an Agent gives itself shows in the list and above its conversation at once, with nothing else opened', async () => {
  await withWriter('Chameleon', async ({ page, say }) => {
    const rail = page.getByRole('navigation', { name: 'Teams and Agents' })
    const row = rail.getByRole('link', { name: /^Chameleon/ })
    const bar = page.getByRole('heading', { level: 1, name: 'Chameleon' }).locator('..')
    await pw(row).not.toContainText('🐙')
    const address = page.url()
    await say('Take another emoji: an octopus.')
    // It writes the file in its turn, with no write through the API; the page hears of it from
    // the live feed, and shows it where it is.
    await pw(row).toContainText('🐙', { timeout: 60_000 })
    await pw(bar).toContainText('🐙')
    expect(page.url()).toBe(address)
  })
})

test("a Team's name opens it, its arrow folds it, and the panel's switch is the same above a Team and a conversation", async () => {
  await instance.api('/api/teams', { body: { id: 'hive', name: 'Hive Office' } })
  try {
    for (const dark of [false, true]) {
      const session = await open({ dark, width: 1440, height: 900 })
      const page = session.page
      // The panel hidden, as a reader may have left it.
      await session.go('/?panel=none')
      const rail = page.getByRole('navigation', { name: 'Teams and Agents' })
      // The list has the panel's icon nowhere: a Team is opened by its name.
      await pw(rail.getByRole('link', { name: /side panel|about you, memory/ })).toHaveCount(0)
      const fold = rail.getByRole('button', { name: 'Agents of Hive Office' })
      await pw(fold).toHaveAttribute('aria-expanded', 'false')
      // The arrow shows the Team's Agents, here none, and goes nowhere.
      await fold.click()
      await pw(fold).toHaveAttribute('aria-expanded', 'true')
      // In its own list: other tests leave empty Teams of their own.
      const agents = rail.locator(`#${await fold.getAttribute('aria-controls')}`)
      await pw(agents.getByText('No Agents in this Team')).toBeVisible()
      await pw(page).not.toHaveURL(/team=hive/)
      await fold.click()
      await pw(agents.getByText('No Agents in this Team')).toBeHidden()

      // The name opens the Team's page, and the panel stays as it was left: hidden.
      await rail.getByRole('link', { name: /^Hive Office/ }).click()
      await pw(page).toHaveURL(/team=hive/)
      const home = page.getByRole('region', { name: 'Hive Office' })
      await pw(home.getByRole('heading', { name: 'Hive Office', level: 1 })).toBeVisible()
      await pw(rail.getByRole('link', { name: /^Hive Office/ })).toHaveAttribute(
        'aria-current',
        'page',
      )
      await pw(page.getByRole('complementary', { name: 'About the work' })).toHaveCount(0)
      // Empty, it says what a Team is for and offers one thing: an Agent to add. The ways to
      // Connections and Files wait until there is something in them.
      await pw(home).toContainText('share its folder and its memory')
      await pw(home.getByRole('button', { name: 'Add an Agent' })).toBeVisible()
      await pw(home.getByRole('link').filter({ hasText: /^(Connections|Files)/ })).toHaveCount(0)
      const label = `${dark ? 'dark ' : ''}an empty Team's page`
      expect(await accessibilityProblems(page, label)).toEqual([])

      // The page has the panel's switch where a conversation has it, and it opens the panel on
      // the Team: no Agent tab while no Agent is open.
      await home.getByRole('link', { name: 'Show the side panel' }).click()
      const panel = page.getByRole('complementary', { name: 'About the work' })
      await pw(panel).toBeVisible()
      const tabs = panel.getByRole('tablist', { name: 'Side panel' })
      await pw(tabs.getByRole('tab', { name: 'Team' })).toHaveAttribute('aria-selected', 'true')
      await pw(tabs.getByRole('tab', { name: /^Agent/ })).toHaveCount(0)
      expect(await accessibilityProblems(page, `${label}, with the panel`)).toEqual([])
      await home.getByRole('link', { name: 'Hide the side panel' }).click()
      await pw(panel).toHaveCount(0)

      // The Team's menu in the list has its settings, as an Agent's has: the panel's Team tab.
      await rail.getByRole('link', { name: /^Hive Office/ }).hover()
      await rail.getByRole('button', { name: 'More for Hive Office' }).click()
      await page.getByRole('menuitem', { name: 'Team settings' }).click()
      await pw(tabs.getByRole('tab', { name: 'Team' })).toHaveAttribute('aria-selected', 'true')
      await pw(panel).toContainText('About you in this Team')
      expect(session.problems).toEqual([])
    }
  } finally {
    await instance.api('/api/teams/hive', { method: 'DELETE' }).catch(() => {})
  }
})

test('About you is written once for every Team; a Team adds its notes, and can leave About you out', async () => {
  const told = async (agentId: string) =>
    (await instance.api<{ aboutYou: string | null }>(`/api/agents/${agentId}`)).aboutYou
  await instance.api('/api/about-you', { method: 'PUT', body: { text: DEMO_ABOUT_YOU } })
  try {
    const session = await open()
    const page = session.page

    // What an Agent learns about you goes to About you, from any Team.
    await session.go(`/?agent=${ids.scout}`, 1500)
    const log = page.getByRole('log', { name: 'Conversation with Scout' })
    const composer = page.getByPlaceholder('Message Scout')
    await composer.fill('I read reports on my phone in the morning, keep that in mind.')
    await composer.press('Enter')
    await pw(log.getByText('Noted for every Team: reports that fit one phone screen.')).toBeVisible(
      { timeout: 20_000 },
    )
    await pw(log.getByRole('button', { name: /Updated About you/ })).toBeVisible()
    // An Agent of another Team is told it too.
    expect(await told(ids.mira)).toBe(DEMO_ABOUT_YOU_LEARNED)

    // About you in Setup shows what the Agent added, and takes your own edit.
    await session.go('/config/you?open=about-you')
    const about = page.getByRole('region', { name: 'About you' })
    const text = about.getByRole('textbox', { name: 'About you' })
    await expect.poll(() => editorText(text)).toBe(DEMO_ABOUT_YOU_LEARNED)
    await text.fill(`${DEMO_ABOUT_YOU_LEARNED}\nCall me Lena.\n`)
    await about.getByRole('button', { name: 'Save' }).click()
    await pw(about).toContainText('Saved. Agents read it from their next turn.')
    expect(await told(ids.scout)).toContain('Call me Lena.')

    // Every Team reads it; open one from the list to its own notes.
    const teams = page.getByRole('region', { name: 'Teams' })
    const research = teams.getByRole('listitem').filter({ hasText: 'Research' })
    await pw(research).toContainText('Reads About you')
    await research.getByRole('link', { name: 'Open' }).click()
    const card = page.getByRole('region', { name: 'About you in this Team' })
    const reads = card.getByRole('switch', { name: 'Read About you' })
    await pw(reads).toBeChecked()
    await card.getByLabel('This Team’s notes').fill('Here I am the client’s editor.')
    await reads.click()
    await card.getByRole('button', { name: 'Save' }).click()
    await pw(card).toContainText('Saved. Members read it from their next turn.')
    expect(await accessibilityProblems(page, "a Team's notes about you")).toEqual([])

    // Research's Agents are now told its notes alone; Launch's still read About you.
    expect(await told(ids.scout)).toBeNull()
    expect(await told(ids.mira)).toContain('Call me Lena.')
    const team = await instance.api<{ userMd: string; readsAboutYou: boolean }>(
      '/api/teams/research',
    )
    expect(team).toMatchObject({ userMd: 'Here I am the client’s editor.', readsAboutYou: false })
    await session.go('/config/you?open=about-you')
    await pw(
      page
        .getByRole('region', { name: 'Teams' })
        .getByRole('listitem')
        .filter({ hasText: 'Research' }),
    ).toContainText('Its own notes only')
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/about-you', { method: 'PUT', body: { text: DEMO_ABOUT_YOU } })
    await instance.api('/api/teams/research/about-you', { method: 'PUT', body: { reads: true } })
    await instance.api('/api/teams/research/user-md', { method: 'PUT', body: { userMd: '' } })
  }
})

test('making a Team asks whether it reads About you, and a template keeps the answer', async () => {
  const reads = async (teamId: string) =>
    (await instance.api<{ readsAboutYou: boolean }>(`/api/teams/${teamId}`)).readsAboutYou
  try {
    const session = await open()
    const page = session.page

    // Create a Team: the switch is there, on; off for a Team that works for someone else.
    await session.go('/teams')
    await page.getByRole('button', { name: 'Create a Team' }).first().click()
    const create = page.getByRole('dialog', { name: 'Create a Team' })
    await create.getByLabel('Name').fill('Client work')
    const asked = create.getByRole('switch', { name: 'Read About you' })
    await pw(asked).toBeChecked()
    await asked.click()
    await create.getByRole('button', { name: 'Create Team' }).click()
    await pw(create).toHaveCount(0)
    expect(await reads('client-work')).toBe(false)
    // Its card says so.
    await session.go('/?team=client-work&panel=team&section=user-md')
    await pw(
      page
        .getByRole('region', { name: 'About you in this Team' })
        .getByRole('switch', { name: 'Read About you' }),
    ).not.toBeChecked()

    // A template for such Teams: its page has the switch, off, and a Team made from it starts
    // that way, unless the dialog says otherwise for that one Team.
    await instance.api('/api/team-templates', {
      body: {
        id: 'for-clients',
        name: 'For clients',
        readsAboutYou: false,
        slots: [{ profileId: 'default', agentName: 'Lead' }],
      },
    })
    await session.go('/templates/teams/for-clients')
    await pw(page.getByRole('switch', { name: 'Read About you' })).not.toBeChecked()
    expect(await accessibilityProblems(page, 'a Team template with the About you switch')).toEqual(
      [],
    )
    await page.getByRole('button', { name: 'Use this template' }).click()
    const use = page.getByRole('dialog', { name: 'Use For clients' })
    // Named as Create a Team names one: the ID follows the name until it is typed in itself.
    await pw(use.getByLabel('Name', { exact: true })).toHaveValue('For clients')
    await pw(use.getByLabel('ID', { exact: true })).toHaveValue('for-clients')
    await use.getByLabel('Name', { exact: true }).fill('Acme')
    await pw(use.getByLabel('ID', { exact: true })).toHaveValue('acme')
    await pw(use.getByRole('switch', { name: 'Read About you' })).not.toBeChecked()
    // Once the dialog has faded in: its colours are measured as they are shown.
    await page.waitForTimeout(600)
    expect(await accessibilityProblems(page, 'using a Team template')).toEqual([])
    await use.getByRole('button', { name: 'Add 1 Agent' }).click()
    await pw(use).toHaveCount(0)
    expect(await reads('acme')).toBe(false)
    expect((await instance.api<{ name: string }>('/api/teams/acme')).name).toBe('Acme')

    await session.go('/templates/teams/for-clients')
    await page.getByRole('button', { name: 'Use this template' }).click()
    const again = page.getByRole('dialog', { name: 'Use For clients' })
    await again.getByLabel('ID', { exact: true }).fill('friends')
    await again.getByRole('switch', { name: 'Read About you' }).click()
    await again.getByRole('button', { name: 'Add 1 Agent' }).click()
    await pw(again).toHaveCount(0)
    expect(await reads('friends')).toBe(true)
    expect(session.problems).toEqual([])
  } finally {
    for (const team of ['acme', 'friends']) {
      const agents = await instance
        .api<{ id: string; teamId: string }[]>('/api/agents')
        .catch(() => [])
      for (const agent of agents.filter((entry) => entry.teamId === team)) {
        await instance.api(`/api/agents/${agent.id}`, { method: 'DELETE' }).catch(() => {})
      }
    }
    for (const team of ['client-work', 'acme', 'friends']) {
      await instance.api(`/api/teams/${team}`, { method: 'DELETE' }).catch(() => {})
    }
    await instance.api('/api/team-templates/for-clients', { method: 'DELETE' }).catch(() => {})
  }
})

test('a Team is renamed in its settings, and keeps its ID', async () => {
  const session = await open()
  const page = session.page
  try {
    await session.go('/?team=research&panel=team&section=settings')
    const card = page.getByRole('region', { name: 'Name', exact: true })
    const name = card.getByLabel('Name', { exact: true })
    await pw(name).toHaveValue('Research')
    await pw(card).toContainText('Its ID, research, stays')
    // Another Team's name, whatever its case, is refused before anything is sent.
    await name.fill('launch')
    await pw(card).toContainText('Another Team has this name')
    await pw(card.getByRole('button', { name: 'Rename' })).toBeDisabled()
    await name.fill('Research desk')
    await card.getByRole('button', { name: 'Rename' }).click()
    await pw(card.getByRole('status')).toContainText('Renamed.')
    expect((await instance.api<{ name: string }>('/api/teams/research')).name).toBe('Research desk')
    // The sheet and the list call it so at once.
    await pw(page.getByRole('heading', { name: 'Research desk: settings' })).toBeVisible()
    expect(await accessibilityProblems(page, 'renaming a Team')).toEqual([])
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/teams/research', { method: 'PATCH', body: { name: 'Research' } })
  }
})

/**
 * What the list draws, line by line under its name: a line's ground and edge, those of the box
 * it is in (a Team's band), how heavy its name is and how tall the box; with the page's ground
 * and the one the list is on. Run in the page.
 */
const LIST_DRAWN = `(() => {
  const nav = document.querySelector('[aria-label="Teams and Agents"]')
  const ground = (box) => getComputedStyle(box).backgroundColor
  let behind = ''
  for (let box = nav; box && !behind; box = box.parentElement) {
    if (ground(box) !== 'rgba(0, 0, 0, 0)') behind = ground(box)
  }
  const lines = {}
  for (const link of nav.querySelectorAll('a')) {
    const name = link.querySelector('span.truncate')
    const band = link.parentElement
    if (!name || !band) continue
    lines[name.textContent] = {
      ground: ground(link),
      edge: getComputedStyle(link).borderTopColor,
      bandGround: ground(band),
      bandEdge: getComputedStyle(band).borderTopColor,
      weight: Number(getComputedStyle(name).fontWeight),
      height: band.getBoundingClientRect().height,
    }
  }
  return { page: ground(document.body), behind, lines }
})()`

interface ListDrawn {
  page: string
  behind: string
  lines: Record<
    string,
    {
      ground: string
      edge: string
      bandGround: string
      bandEdge: string
      weight: number
      height: number
    }
  >
}

test('in the list a Team is a band apart from its Agents: outlined when in view, tinted when its page is open', async () => {
  for (const dark of [false, true]) {
    const session = await open({ dark })
    const page = session.page
    const rail = page.getByRole('navigation', { name: 'Teams and Agents' })
    const team = (name: string) => rail.getByRole('link', { name: new RegExp(`^${name}`) })
    // Read with the pointer off the list: a line that is pointed at is drawn as one, whichever
    // it is.
    const drawn = async () => {
      await page.mouse.move(700, 450)
      await page.evaluate(ANIMATIONS_OVER)
      return (await page.evaluate(LIST_DRAWN)) as ListDrawn
    }
    const NONE = 'rgba(0, 0, 0, 0)'

    // An Agent is open: its Team is the one in view. A Team that is not starts folded: its line
    // is all there is of it.
    await session.go(`/?agent=${ids.mira}`)
    const fold = rail.getByRole('button', { name: 'Agents of Research' })
    await pw(fold).toHaveAttribute('aria-expanded', 'false')
    await pw(rail.getByRole('link', { name: /Scout/ })).toBeHidden()
    await fold.click()
    await pw(fold).toHaveAttribute('aria-expanded', 'true')
    const list = await drawn()
    const { Launch: launch, Research: research, Mira: mira, Scout: scout } = list.lines
    if (!launch || !research || !mira || !scout) throw new Error(JSON.stringify(list))
    // Every Team is a band in the page's colour, which the list it is on is not; an Agent that
    // is not open has no ground of its own.
    expect(research.bandGround).toBe(list.page)
    expect(research.bandGround).not.toBe(list.behind)
    expect(launch.bandGround).toBe(research.bandGround)
    expect(scout.ground).toBe(NONE)
    // Its name is heavier than an Agent's, and the line is no taller than it was.
    expect(research.weight).toBeGreaterThan(scout.weight)
    expect(research.height).toBe(32)
    // The Team in view has an outline, and the others none.
    expect(launch.bandEdge).not.toBe(NONE)
    expect(research.bandEdge).toBe(NONE)
    await pw(team('Launch')).not.toHaveAttribute('aria-current', 'page')

    // Its name opens the Team's own page: then it is what is open, drawn as an open Agent is.
    await team('Research').click()
    await pw(page).toHaveURL(/team=research/)
    await pw(team('Research')).toHaveAttribute('aria-current', 'page')
    const opened = await drawn()
    expect(opened.lines.Research?.bandGround).toBe(mira.ground)
    expect(opened.lines.Research?.bandEdge).toBe(mira.edge)
    expect(opened.lines.Research?.bandGround).not.toBe(research.bandGround)
    expect(opened.lines.Launch?.bandEdge).toBe(NONE)

    // The arrow folds its Agents away again; the band stays, as it was drawn.
    await fold.click()
    await pw(fold).toHaveAttribute('aria-expanded', 'false')
    await pw(rail.getByRole('link', { name: /Scout/ })).toBeHidden()
    await pw(team('Research')).toBeVisible()
    expect((await drawn()).lines.Research?.bandGround).toBe(opened.lines.Research?.bandGround)
    expect(session.problems).toEqual([])
  }
})

/** A Team made for one test, with Agents by name; those in `archived` are archived. */
async function makeTeam(id: string, name: string, agents: string[] = [], archived: string[] = []) {
  await instance.api('/api/teams', { body: { id, name } })
  const made: Record<string, string> = {}
  for (const agent of agents) {
    const spawned = await instance.api<{ agent: { id: string } }>('/api/agents', {
      body: { profileId: 'default', name: agent, teamId: id },
    })
    made[agent] = spawned.agent.id
    if (archived.includes(agent)) {
      await instance.api(`/api/agents/${spawned.agent.id}/archive`, { method: 'POST' })
    }
  }
  return made
}

const agentsOf = async (team: string) =>
  (
    await instance.api<Array<{ id: string; name: string; teamId: string }>>(
      '/api/agents?includeArchived=true',
    )
  ).filter((agent) => agent.teamId === team)

const teamIds = async () =>
  (await instance.api<Array<{ id: string }>>('/api/teams')).map((team) => team.id)

/** What a test left: the Team and whatever Agents it still has, stopped first. */
async function dropTeam(id: string): Promise<void> {
  if (!(await teamIds()).includes(id)) return
  const agents = (await agentsOf(id)).map((agent) => agent.id)
  for (const agent of agents) {
    await instance.api(`/api/agents/${agent}/cancel`, { method: 'POST' }).catch(() => {})
  }
  await instance.api(`/api/teams/${id}`, { method: 'DELETE', body: { agents } }).catch(() => {})
}

test('a Team is deleted with its Agents from the list: they are named first, and one that joined since is shown before anything goes', async () => {
  const session = await open()
  const page = session.page
  try {
    const made = await makeTeam('trial', 'Trial', ['Ada', 'Bo', 'Cy'], ['Cy'])
    // One of its Agents is open: the Team that goes is the one in view.
    await session.go(`/?agent=${made.Ada}`)
    const rail = page.getByRole('navigation', { name: 'Teams and Agents' })
    const ask = async () => {
      await rail.getByRole('link', { name: /^Trial/ }).hover()
      await page.getByRole('button', { name: 'More for Trial' }).click()
      await page.getByRole('menuitem', { name: 'Delete…' }).click()
    }
    await ask()
    const dialog = page.getByRole('dialog', { name: 'Delete Trial and its 3 Agents?' })
    const listed = dialog.getByRole('list', { name: 'Agents of Trial' }).getByRole('listitem')
    // Each with its picture before its name. The archived one is not in the list beside it, and
    // goes too: it is named here.
    await pw(listed).toHaveText([/Ada$/, /Bo$/, /Cy\s*archived$/])
    await pw(dialog).toContainText(
      'with their conversations, messages, schedules and private files',
    )
    await pw(dialog).toContainText('A project folder it links to is kept.')
    await pw(dialog).toContainText('This cannot be undone.')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'deleting a Team with its Agents')).toEqual([])
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await pw(dialog).toHaveCount(0)
    expect(await agentsOf('trial')).toHaveLength(3)

    // An Agent joins while the question is open: what was shown is no longer what would go.
    await ask()
    await pw(listed).toHaveCount(3)
    await instance.api('/api/agents', {
      body: { profileId: 'default', name: 'Dee', teamId: 'trial' },
    })
    await dialog.getByRole('button', { name: 'Delete the Team and its 3 Agents' }).click()
    const again = page.getByRole('dialog', { name: 'Delete Trial and its 4 Agents?' })
    await pw(again.getByRole('alert')).toHaveText(
      'The Agents of Trial changed while this was open, so nothing was deleted. The list above shows them as they are now.',
    )
    await pw(again.getByRole('list', { name: 'Agents of Trial' }).getByRole('listitem')).toHaveText(
      [/Ada$/, /Bo$/, /Cy\s*archived$/, /Dee$/],
    )
    expect(await agentsOf('trial')).toHaveLength(4)
    expect(await teamIds()).toContain('trial')

    await again.getByRole('button', { name: 'Delete the Team and its 4 Agents' }).click()
    await pw(again).toHaveCount(0)
    await pw(rail.getByRole('link', { name: /^Trial/ })).toHaveCount(0)
    // Nothing of it is open any more: the page is the overview.
    await pw(page).not.toHaveURL(/agent=|team=/)
    expect(await teamIds()).not.toContain('trial')
    expect(await agentsOf('trial')).toEqual([])
    for (const team of ['default', 'launch', 'research']) expect(await teamIds()).toContain(team)
    // The one refusal is the delete of Agents that were not the ones shown.
    const refused = /HTTP 409 DELETE \/api\/teams\/trial|status of 409/
    expect(session.problems.filter((problem) => !refused.test(problem))).toEqual([])
    expect(session.problems.filter((problem) => problem.startsWith('HTTP'))).toHaveLength(1)
  } finally {
    await dropTeam('trial')
  }
})

test('a Team is not deleted while one of its Agents works: the question says who, and it goes once the Agent is stopped', async () => {
  const session = await open()
  const page = session.page
  try {
    const made = await makeTeam('busy', 'Busy', ['Fay', 'Gus'])
    const working = async () =>
      (await instance.api<{ turnActive: boolean }>(`/api/agents/${made.Fay}/queue`)).turnActive
    // A reply the model holds back: the turn stays in progress.
    const turn = instance.chat(made.Fay as string, 'Find out what our competitors charge.')
    turn.catch(() => {})
    await expect.poll(working, { timeout: 30_000 }).toBe(true)

    await session.go('/teams')
    await page
      .getByRole('listitem')
      .filter({ hasText: 'Busy' })
      .getByRole('button', { name: 'More for Busy' })
      .click()
    await page.getByRole('menuitem', { name: 'Delete…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Delete Busy and its 2 Agents?' })
    const go = dialog.getByRole('button', { name: 'Delete the Team and its 2 Agents' })
    await go.click()
    await pw(dialog.getByRole('alert')).toHaveText(
      'Fay is working. Stop it or wait until it is done, then delete the Team.',
    )
    // Nothing of the Team went, and nothing of the Agent's turn was touched.
    expect(await agentsOf('busy')).toHaveLength(2)
    expect(await working()).toBe(true)
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'a Team whose Agent is working')).toEqual([])

    await instance.api(`/api/agents/${made.Fay}/cancel`, { method: 'POST' })
    await expect.poll(working, { timeout: 30_000 }).toBe(false)
    await go.click()
    await pw(dialog).toHaveCount(0)
    expect(await teamIds()).not.toContain('busy')
    expect(await agentsOf('busy')).toEqual([])
    const refused = /HTTP 409 DELETE \/api\/teams\/busy|status of 409/
    expect(session.problems.filter((problem) => !refused.test(problem))).toEqual([])
  } finally {
    await dropTeam('busy')
  }
})

test('a Team is deleted from Manage and from its own settings, with or without Agents', async () => {
  const session = await open()
  const page = session.page
  try {
    await makeTeam('spare', 'Spare')
    await makeTeam('pilot', 'Pilot', ['Eve'])
    await session.go('/teams')
    const row = (name: string) => page.getByRole('listitem').filter({ hasText: name })
    // A Team with an Agent is no longer refused: it asks, with the Agent named.
    await row('Pilot').getByRole('button', { name: 'More for Pilot' }).click()
    await page.getByRole('menuitem', { name: 'Delete…' }).click()
    const withOne = page.getByRole('dialog', { name: 'Delete Pilot and its Agent?' })
    await pw(
      withOne.getByRole('list', { name: 'Agents of Pilot' }).getByRole('listitem'),
    ).toHaveText([/Eve$/])
    await pw(withOne).toContainText('This Agent is deleted with it, with its conversations')
    await withOne.getByRole('button', { name: 'Cancel' }).click()

    await row('Spare').getByRole('button', { name: 'More for Spare' }).click()
    await page.getByRole('menuitem', { name: 'Delete…' }).click()
    const empty = page.getByRole('dialog', { name: 'Delete Spare?' })
    await pw(empty.getByRole('list')).toHaveCount(0)
    await pw(empty).toContainText('its folder in the Bazilion home go. A project folder')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'deleting a Team without Agents')).toEqual([])
    await empty.getByRole('button', { name: 'Delete the Team', exact: true }).click()
    await pw(row('Spare')).toHaveCount(0)
    await pw(row('Pilot')).toHaveCount(1)
    expect(await teamIds()).not.toContain('spare')

    // From the Team's own settings, which are no more afterwards: the page is the overview.
    await session.go('/?team=pilot&panel=team&section=settings')
    const card = page.getByRole('region', { name: 'Delete this Team' })
    await card.getByRole('button', { name: 'Delete…' }).click()
    await page
      .getByRole('dialog', { name: 'Delete Pilot and its Agent?' })
      .getByRole('button', { name: 'Delete the Team and its Agent' })
      .click()
    await pw(page).not.toHaveURL(/team=|section=/)
    await pw(
      page
        .getByRole('navigation', { name: 'Teams and Agents' })
        .getByRole('link', { name: /^Pilot/ }),
    ).toHaveCount(0)
    expect(await teamIds()).not.toContain('pilot')
    expect(await agentsOf('pilot')).toEqual([])
    expect(session.problems).toEqual([])
  } finally {
    await dropTeam('spare')
    await dropTeam('pilot')
  }
})

test('a Team template is exported to its file and imported back from one', async () => {
  const session = await open()
  const page = session.page
  const folder = mkdtempSync(join(tmpdir(), 'bazilion-e2e-template-'))
  await instance.api('/api/team-templates', {
    body: {
      id: 'review-pair',
      name: 'Review pair',
      slots: [
        { profileId: 'default', agentName: 'Author' },
        { profileId: 'default', agentName: 'Reviewer' },
      ],
      edges: [{ from: 0, to: 1 }],
    },
  })
  try {
    await session.go('/templates/teams')
    await page.getByRole('button', { name: 'More for Review pair' }).click()
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: 'Export' }).click(),
    ])
    expect(download.suggestedFilename()).toBe('review-pair.json')
    const exported = join(folder, 'review-pair.json')
    await download.saveAs(exported)
    const file = JSON.parse(readFileSync(exported, 'utf8'))
    // The CLI's file: its words, not the API's.
    expect(file).toMatchObject({ id: 'review-pair', name: 'Review pair' })
    expect(file).toHaveProperty('aboutYou')
    expect(file.slots[0]).toHaveProperty('agentTemplate')
    expect(JSON.stringify(file)).not.toContain('profileId')

    // Imported under another ID, it is a new template.
    const copy = join(folder, 'copy.json')
    writeFileSync(copy, JSON.stringify({ ...file, id: 'review-copy', name: 'Review copy' }))
    await page.getByRole('button', { name: 'Import…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Import a Team template' })
    await dialog.locator('input[type=file]').setInputFiles(copy)
    await pw(dialog).toContainText('Review copy')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'importing a Team template')).toEqual([])
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()
    await pw(dialog).toBeHidden()
    await pw(page.getByRole('link', { name: 'Review copy' })).toBeVisible()

    // The same ID again replaces it, after saying so; a file from before 0.77.0 is refused.
    await page.getByRole('button', { name: 'Import…' }).click()
    const old = join(folder, 'old.json')
    writeFileSync(
      old,
      JSON.stringify({ id: 'review-copy', name: 'Old', userMd: '', slots: [], edges: [] }),
    )
    await dialog.locator('input[type=file]').setInputFiles(old)
    await pw(dialog.getByRole('alert')).toContainText('exported before 0.77.0')
    await pw(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
    // A malformed one says what is wrong with it.
    const malformed = join(folder, 'malformed.json')
    writeFileSync(malformed, JSON.stringify({ id: 'review-copy', slots: [null] }))
    await dialog.locator('input[type=file]').setInputFiles(malformed)
    await pw(dialog.getByRole('alert')).toContainText('Slot 0 must be an object.')
    await pw(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
    await dialog.locator('input[type=file]').setInputFiles(exported)
    await pw(dialog).toContainText('It replaces the Review pair template')
    await dialog.getByRole('button', { name: 'Replace Review pair' }).click()
    await pw(dialog).toBeHidden()
    expect(session.problems).toEqual([])
  } finally {
    for (const id of ['review-pair', 'review-copy'])
      await instance.api(`/api/team-templates/${id}`, { method: 'DELETE' }).catch(() => {})
    rmSync(folder, { recursive: true, force: true })
  }
})

test('an archived Agent with no other Team to move to is deleted by a button, not a menu', async () => {
  // A home of its own with one Team: the demo's Teams would give the Agent somewhere to move.
  const own = await startInstance({ modelUrl: model.url })
  try {
    await connectStandIn(own, DEMO_MODEL)
    const teams = await own.api<Array<{ id: string }>>('/api/teams')
    expect(teams).toHaveLength(1)
    const { agent } = await own.api<{ agent: { id: string } }>('/api/agents', {
      body: { profileId: 'default', name: 'Old hand', teamId: teams[0]?.id },
    })
    await own.api(`/api/agents/${agent.id}/archive`, { method: 'POST' })
    const session = await signIn(browser, own)
    sessions.push(session)
    const { page } = session
    await session.go('/agents')
    await page.getByRole('button', { name: /^Archived / }).click()
    const row = page.getByRole('listitem').filter({ hasText: 'Old hand' })
    await pw(row.getByRole('button', { name: 'Restore' })).toBeVisible()
    await pw(row.getByRole('button', { name: /^More for / })).toHaveCount(0)
    expect(await accessibilityProblems(page, 'an archived Agent in the only Team')).toEqual([])
    await row.getByRole('button', { name: 'Delete Old hand permanently' }).click()
    await page
      .getByRole('dialog', { name: 'Delete Old hand permanently?' })
      .getByRole('button', { name: 'Delete permanently' })
      .click()
    await pw(row).toHaveCount(0)
    expect(
      (await own.api<Array<{ id: string }>>('/api/agents?includeArchived=true')).map(
        (entry) => entry.id,
      ),
    ).not.toContain(agent.id)
    expect(session.problems).toEqual([])
  } finally {
    await own.stop()
  }
})
