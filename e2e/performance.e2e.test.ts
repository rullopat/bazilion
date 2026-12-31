// How the web UI holds up with a lot in it: a home grown large, as months of real use make one,
// and for each part of the page that shows a collection, the interactions done beside it. An
// interaction that changes one item of a collection, or none, must not draw the collection again:
// each test counts the components drawn inside it (perf.ts) and expects fewer than it has items.
// The counts are the same on every computer; the times are reported, with
// `BAZILION_PERF_REPORT=<file>`. Run with `pnpm build && pnpm test:perf`.

import { expect as pw } from '@playwright/test'
import type { Browser } from 'playwright'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { closeBrowser, launchBrowser, type Session, signIn } from './browser.ts'
import { seedCompaction, seedLongConversation } from './demo.ts'
import { connectStandIn, type Instance, startInstance } from './instance.ts'
import { type LargeTeam, seedTeams } from './large.ts'
import { type ModelServer, type Script, startModelServer } from './model-server.ts'
import {
  expectNotRedrawn,
  installProbe,
  measure,
  measured,
  report,
  turnOf,
  type Work,
} from './perf.ts'

const MODEL = 'paper-coder-32b'
/** Questions in one card, and steps in one turn: enough that drawing them all shows. */
const QUESTIONS = 30
const STEPS = 120

const SCRIPTS: Script[] = [
  {
    match: /ask me many things/,
    steps: () => [
      {
        tools: [
          {
            name: 'ask_user',
            args: {
              questions: Array.from({ length: QUESTIONS }, (_, index) => ({
                prompt: `Question ${index + 1}: which launch day suits the team?`,
                choices: [{ label: 'Monday' }, { label: 'Tuesday' }, { label: 'Thursday' }],
              })),
            },
          },
        ],
      },
      { text: 'Thanks.' },
    ],
  },
  {
    // A turn another source runs (Telegram, a schedule): a few steps, each written as it ends.
    match: /work on it elsewhere/,
    steps: () => [
      ...Array.from({ length: 6 }, (_, index) => ({
        tools: [{ name: 'read', args: { path: `notes/elsewhere-${index + 1}.md` } }],
        delay: 400,
      })),
      { text: 'Done elsewhere.' },
    ],
  },
  {
    match: /work in many steps/,
    steps: () => [
      ...Array.from({ length: STEPS }, (_, index) => ({
        tools: [{ name: 'read', args: { path: `notes/step-${index + 1}.md` } }],
        delay: 30,
      })),
      { text: 'Done.' },
    ],
  },
]

let model: ModelServer
let instance: Instance
let browser: Browser
let crews: LargeTeam[]
const sessions: Session[] = []

beforeAll(async () => {
  model = await startModelServer(SCRIPTS, { model: MODEL })
  instance = await startInstance({ modelUrl: model.url })
  browser = await launchBrowser()
  await connectStandIn(instance, MODEL)
  // Twelve Teams of twelve Agents: the list on the left, the palette, Manage.
  crews = await seedTeams(instance, 12, 12)
})

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()))
})

afterAll(async () => {
  report('The workspace and the conversation')
  await instance?.stop()
  await model?.close()
  await closeBrowser(browser)
})

async function open(width = 1440): Promise<Session> {
  const session = await signIn(browser, instance, { width, height: 900 })
  sessions.push(session)
  await installProbe(session.context)
  return session
}

const RAIL = 'nav[aria-label="Teams and Agents"]'

/** Every Agent on the list, the ones the suite makes beside the Teams' included. */
async function listedAgents(): Promise<number> {
  return (await instance.api<unknown[]>('/api/agents?includeArchived=false')).length
}

test('the list of Agents draws only what changed: another Agent at work, choosing one, the side panel, a fold, its width', async () => {
  const items = await listedAgents()
  const [first, second] = crews[0]?.agents ?? []
  const busy = crews[5]?.agents[3]
  if (!first || !second || !busy) throw new Error('the Teams were not made')
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${first.id}`, 1500)
  const rail = page.getByRole('navigation', { name: 'Teams and Agents' })
  await pw(rail.locator('a[aria-current="page"]')).toContainText(first.name)

  const working = await measure(
    page,
    turnOf(page, busy.id, () => instance.chat(busy.id, 'Hello')),
    [RAIL],
  )
  expectNotRedrawn('Agent list', 'another Agent at work', items, RAIL, working, {
    perUpdate: true,
  })

  const choosing = await measure(page, async () => {
    const row = rail.getByRole('link', { name: new RegExp(`^${second.name}`) })
    await row.click()
    await pw(row).toHaveAttribute('aria-current', 'page')
    await pw(page.getByRole('heading', { level: 1, name: second.name })).toBeVisible()
  }, [RAIL])
  expectNotRedrawn('Agent list', 'choosing another Agent', items, RAIL, choosing)

  const show = page.getByRole('link', { name: 'Show the side panel' })
  if (await show.isVisible()) await show.click()
  const tabs = page.getByRole('tablist', { name: 'Side panel' })
  const panel = await measure(page, async () => {
    await tabs.getByRole('tab', { name: /^Team/ }).click()
    await pw(tabs.getByRole('tab', { name: /^Team/ })).toHaveAttribute('aria-selected', 'true')
  }, [RAIL])
  expectNotRedrawn('Agent list', 'a side panel tab', items, RAIL, panel)

  const fold = await measure(page, async () => {
    const arrow = rail.getByRole('button', { name: 'Agents of Crew 03' })
    await arrow.click()
    await pw(arrow).toHaveAttribute('aria-expanded', 'true')
  }, [RAIL])
  expectNotRedrawn('Agent list', 'opening a Team', items, RAIL, fold)

  const handle = page.getByRole('separator', { name: 'Width of the list of Teams' })
  const box = await handle.boundingBox()
  if (!box) throw new Error('the handle is not shown')
  const drag = (steps: number) => async () => {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    for (let step = 1; step <= steps; step++)
      await page.mouse.move(box.x + box.width / 2 + step * 4, box.y + box.height / 2)
    await page.mouse.up()
  }
  const once = await measure(page, drag(1), [RAIL])
  const resize = await measure(page, drag(30), [RAIL])
  expectNotRedrawn('Agent list', 'dragging its width', items, RAIL, resize)
  // The page is drawn once for the new width, not once for each move.
  expect(resize.drawn, 'drawn in all for thirty moves, against one').toBeLessThan(2 * once.drawn)

  // Pointing at rows loads nothing: not every Agent's conversation, one row at a time.
  const loads: string[] = []
  const onRequest = (request: { url: () => string }) => {
    if (request.url().includes('/_serverFn/')) loads.push(request.url())
  }
  page.on('request', onRequest)
  for (const agent of crews[0]?.agents.slice(2, 8) ?? []) {
    await rail.getByRole('link', { name: new RegExp(`^${agent.name}`) }).hover()
    await page.waitForTimeout(150)
  }
  page.off('request', onRequest)
  expect(loads, 'loaded while pointing at rows').toEqual([])
  expect(session.problems).toEqual([])
})

test('with the live feed down, the page asks again and draws nothing that did not change', async () => {
  const items = await listedAgents()
  const first = crews[1]?.agents[0]
  if (!first) throw new Error('the Teams were not made')
  const session = await open()
  const page = session.page
  await page.route('**/api/events', (route) => route.abort())
  await session.go(`/?agent=${first.id}`, 1500)
  await pw(page.getByRole('navigation', { name: 'Teams and Agents' })).toBeVisible()
  const quiet = await measure(page, () => page.waitForTimeout(7_000), [RAIL])
  expectNotRedrawn('Agent list', 'asking again with nothing changed', items, RAIL, quiet)
  expect(quiet.drawn, 'drawn in all with nothing changed').toBeLessThan(items)
})

async function newAgent(name: string, teamId = 'default'): Promise<string> {
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name, teamId },
  })
  return agent.id
}

test('a long conversation is not drawn again for each key typed, for another Agent at work, or for each reply', async () => {
  const archive = await newAgent('Archive')
  const other = await newAgent('Courier')
  await instance.chat(archive, 'Hello')
  // Hand-offs to Courier and progress cards among the steps: they read who is doing what.
  const replies = await seedLongConversation(instance, archive, 120, { teammate: 'Courier' })
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${archive}`, 1500)
  const log = page.getByRole('log', { name: 'Conversation with Archive' })
  await pw(log.locator('[data-message]').last()).toBeVisible()
  const messages = await log.locator('[data-message]').count()
  const inside = '[role="log"]'

  const composer = page.getByPlaceholder('Message Archive')
  await composer.click()
  const text = 'Where are the launch notes?'
  const typing = await measure(page, async () => {
    await page.keyboard.type(text, { delay: 30 })
    await pw(composer).toHaveValue(text)
  }, [inside])
  expectNotRedrawn('Conversation', 'typing in the composer', messages, inside, typing)

  const elsewhere = await measure(
    page,
    turnOf(page, other, () => instance.chat(other, 'Hello')),
    [inside],
  )
  expectNotRedrawn('Conversation', 'another Agent at work', messages, inside, elsewhere, {
    perUpdate: true,
  })

  const chat = page.waitForResponse(
    (response) => response.url().endsWith('/chat') && response.request().method() === 'POST',
  )
  const reply = await measure(page, async () => {
    await composer.press('Enter')
    // The first turn's reply said the same.
    await pw(log.getByText('Noted. Tell me what you would like me to do next.')).toHaveCount(2, {
      timeout: 20_000,
    })
  }, [inside])
  expectNotRedrawn('Conversation', 'a reply arriving', messages, inside, reply)
  // A reply parses its own Markdown, not every reply before it again.
  expect(reply.parsed, 'Markdown parsed for one reply').toBeLessThan(replies)
  // The turn's last frame brings what follows the messages on screen, not the conversation again.
  const done = (await (await chat).text())
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as { kind: string; messages?: unknown[]; from?: number })
    .find((frame) => frame.kind === 'done')
  expect(done?.from, 'where the last frame starts').toBeGreaterThan(0)
  expect(done?.messages?.length ?? 0, 'messages in the last frame').toBeLessThan(messages)
  expect(session.problems).toEqual([])
})

test('showing the earlier messages of a conversation draws them, not the part it opened with, and the timeline is not drawn for each key', async () => {
  const annals = await newAgent('Annals')
  await instance.chat(annals, 'Hello')
  await seedLongConversation(instance, annals, 80)
  // Half of it summarized: the conversation opens with the other half.
  await seedCompaction(instance, annals, 'The first forty briefs.', { summarized: 240 })
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${annals}`, 1500)
  const log = page.getByRole('log', { name: 'Conversation with Annals' })
  const latest = '[data-tail]'
  const timeline = '[data-timeline]'
  await pw(log.locator(`${latest} [data-message]`).last()).toBeVisible()
  const messages = await log.locator(`${latest} [data-message]`).count()
  const marksOf = () => page.locator(`${timeline} button`).count()
  const opened = await marksOf()
  expect(opened, 'marks on the timeline').toBeGreaterThan(30)

  const showing = await measure(page, async () => {
    await log.getByRole('button', { name: 'Show them' }).click()
    await pw(log.locator('[data-earlier] [data-message]').first()).toBeAttached()
  }, [latest])
  expectNotRedrawn('Conversation', 'showing its earlier messages', messages, latest, showing)
  expect(
    await log.locator('[data-earlier] [data-message]').count(),
    'earlier messages shown',
  ).toBeGreaterThan(messages / 2)

  // With them shown, and twice the marks on the timeline, a key typed draws neither.
  await pw.poll(marksOf).toBeGreaterThan(opened * 1.5)
  const marks = await marksOf()
  const composer = page.getByPlaceholder('Message Annals')
  await composer.click()
  const text = 'Where are the launch notes?'
  const typing = await measure(page, async () => {
    await page.keyboard.type(text, { delay: 30 })
    await pw(composer).toHaveValue(text)
  }, [latest, timeline])
  expectNotRedrawn('Conversation', 'typing beside earlier messages', messages, latest, typing)
  expectNotRedrawn('Timeline', 'typing in the composer', marks, timeline, typing, {
    rebuilt: true,
  })

  // A reply moves no mark: the timeline makes the new message's mark, not every mark again.
  const reply = await measure(page, async () => {
    await composer.press('Enter')
    await pw(log.getByText('Noted. Tell me what you would like me to do next.')).toBeVisible({
      timeout: 20_000,
    })
  }, [latest, timeline])
  expectNotRedrawn('Conversation', 'a reply beside earlier messages', messages, latest, reply)
  expectNotRedrawn('Timeline', 'a reply arriving', marks, timeline, reply, { rebuilt: true })
  expect(session.problems).toEqual([])
})

test('the overview, a Team and its day, and the strip beside a view draw only the Agent at work', async () => {
  const crew = crews[1]
  const busy = crew?.agents[4]
  if (!crew || !busy) throw new Error('the Teams were not made')
  // A day of work: each conversation a member had today is a line of the Team's day.
  for (const agent of crew.agents)
    for (let n = 1; n <= 5; n++)
      await instance.api(`/api/agents/${agent.id}/conversations`, {
        body: { title: `Launch notes ${n}` },
      })
  const session = await open()
  const page = session.page

  await session.go('/', 1500)
  // The Teams on the overview: an Agent at work changes its own Team's line. (Its row moves to
  // Working now and back, which is new each time, so the lists of Agents are not the measure.)
  const overview = 'section[aria-label="Overview"] ul.grid'
  await pw(page.locator(overview)).toBeVisible()
  const shown = await page.locator(`${overview} > li`).count()
  const atWork = turnOf(page, busy.id, () => instance.chat(busy.id, 'Hello'))
  expectNotRedrawn(
    'Overview',
    'another Agent at work (the Teams)',
    shown,
    overview,
    await measure(page, atWork, [overview]),
    { perUpdate: true },
  )

  await session.go(`/?team=${crew.id}`, 1500)
  const home = `section[aria-label="${crew.name}"]`
  await page.getByRole('button', { name: /^Show all \d+/ }).click()
  const day = `${home} ol.divide-y`
  const events = await page.locator(`${day} > li`).count()
  expect(events, 'the lines of the day').toBeGreaterThan(crew.agents.length)
  expectNotRedrawn(
    "A Team's day",
    'another Agent at work',
    events,
    day,
    await measure(page, atWork, [day]),
    { perUpdate: true },
  )
  const list = `${home} ul[aria-label="Members"]`
  const members = await page.locator(`${list} > li`).count()
  expect(members, "the Team's members").toBe(crew.agents.length)
  expectNotRedrawn(
    "A Team's members",
    'another Agent at work',
    members,
    list,
    await measure(page, atWork, [list]),
    { perUpdate: true },
  )

  await session.go(`/?team=${crew.id}&view=files`, 1500)
  const strip = 'nav[aria-label="Agents"]'
  await pw(page.locator(strip)).toBeVisible()
  const avatars = await listedAgents()
  expectNotRedrawn(
    'Agents beside a view',
    'another Agent at work',
    avatars,
    strip,
    await measure(page, atWork, [strip]),
    { perUpdate: true },
  )
  expect(session.problems).toEqual([])
})

test('the conversation menu with many conversations draws only what changed', async () => {
  const agent = crews[2]?.agents[0]
  const busy = crews[2]?.agents[1]
  if (!agent || !busy) throw new Error('the Teams were not made')
  for (let n = 1; n <= 80; n++)
    await instance.api(`/api/agents/${agent.id}/conversations`, { body: { title: `Brief ${n}` } })
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${agent.id}`, 1500)
  await page.getByRole('button', { name: /conversations$/i }).click()
  const menu = '[role="menu"]'
  for (let more = 0; more < 3; more++)
    await page.getByRole('menuitem', { name: /Show older/ }).click()
  const items = await page.locator(`${menu} a[role="menuitem"]`).count()
  expect(items, 'conversations listed').toBeGreaterThan(60)
  const working = await measure(
    page,
    turnOf(page, busy.id, () => instance.chat(busy.id, 'Hello')),
    [menu],
  )
  expectNotRedrawn('Conversation menu', 'another Agent at work', items, menu, working, {
    perUpdate: true,
  })
  const keys = await measure(page, async () => {
    for (let key = 0; key < 10; key++) await page.keyboard.press('ArrowDown')
  }, [menu])
  // Moving along the menu draws its items, each for its own highlight: the menu's parts (Radix)
  // keep the highlighted item where every item reads it. Measured, and left to them.
  measured.push({
    surface: 'Conversation menu',
    interaction: 'moving along it (10 keys; Radix)',
    items,
    drawnInside: keys.within[menu] ?? 0,
    work: keys,
  })
  expect(session.problems).toEqual([])
})

// Words that leave one Team's Agents: a list a tenth as long.
const WORDS = 'Hand 01-'

test('Jump to draws the options that change as words are typed, arrows pressed or the pointer moves', async () => {
  const session = await open()
  const page = session.page
  await session.go('/', 1500)
  await page.keyboard.press('Control+K')
  const box = page.getByRole('combobox', { name: 'Jump to or do anything' })
  await pw(box).toBeFocused()
  const list = '#jump-results'
  const rows = page.locator(`${list} [role="option"]`)
  await pw(rows.nth(100)).toBeAttached()
  const options = await rows.count()
  // What a key or a move draws, along the whole list and along a few options: the same when only
  // the options that change are drawn, as many times more as there are options when all are.
  const along = async () => {
    const arrows = await measure(page, async () => {
      for (let key = 0; key < 10; key++) await page.keyboard.press('ArrowDown')
    }, [list])
    const pointing = await measure(page, async () => {
      for (let row = 2; row < 12; row++) await rows.nth(row).hover()
    }, [list])
    return { arrows, pointing }
  }
  const all = await along()
  const typing = await measure(page, async () => {
    await box.pressSequentially(WORDS, { delay: 40 })
    await pw(rows.first()).toContainText(WORDS)
  }, [list])
  // The options left are drawn again or not; those that go are not drawing. Plain markup counts.
  expectNotRedrawn('Jump to', 'typing words', options, list, typing, {
    times: WORDS.length,
    rebuilt: true,
  })
  const few = await rows.count()
  expect(few, 'options left').toBeLessThan(options / 4)
  const some = await along()
  for (const [name, work] of [
    ['arrows down the list', all.arrows],
    ['the pointer over the list', all.pointing],
  ] as const)
    measured.push({
      surface: 'Jump to',
      interaction: `${name} (10)`,
      items: options,
      drawnInside: work.within[list] ?? 0,
      work,
    })
  const drawn = (work: Work) => work.within[list] ?? 0
  expect(
    drawn(all.arrows),
    'drawn by arrows along all the options, against a few',
  ).toBeLessThanOrEqual(2 * drawn(some.arrows))
  expect(
    drawn(all.pointing),
    'drawn by the pointer along all the options, against a few',
  ).toBeLessThanOrEqual(2 * drawn(some.pointing))
  expect(session.problems).toEqual([])
})

test('follow-ups and questions beside the message box draw only the one being written', async () => {
  const agent = crews[3]?.agents[0]
  const asker = crews[3]?.agents[1]
  if (!agent || !asker) throw new Error('the Teams were not made')
  const queue = `/api/agents/${agent.id}/queue`
  await instance.chat(agent.id, 'Hello')
  await instance.api(`${queue}/control`, { body: { paused: true } })
  const FOLLOW_UPS = 20
  for (let n = 1; n <= FOLLOW_UPS; n++)
    await instance.api(queue, {
      body: { message: `Follow-up ${n}: check the copy.`, attachments: [] },
    })
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${agent.id}`, 1500)
  const followUps = 'section[aria-label="Follow-up queue"]'
  await pw(page.locator(followUps)).toBeVisible()
  const composer = page.getByPlaceholder(/^Message /)
  await composer.click()
  const words = 'One more thing'
  const typing = await measure(page, () => page.keyboard.type(words, { delay: 30 }), [followUps])
  expectNotRedrawn('Follow-ups', 'typing in the message box', FOLLOW_UPS, followUps, typing, {
    times: words.length,
  })
  await page.locator(followUps).getByRole('button', { name: 'Edit' }).first().click()
  const edit = page.getByLabel('Edit follow-up')
  await edit.click()
  const more = ' And the title.'
  const editing = await measure(page, () => page.keyboard.type(more, { delay: 30 }), [followUps])
  expectNotRedrawn('Follow-ups', 'editing one', FOLLOW_UPS, followUps, editing, {
    times: more.length,
  })

  void instance.chat(asker.id, 'ask me many things', { questionMode: 'web' }).catch(() => {})
  await session.go(`/?agent=${asker.id}`, 1500)
  const questions = 'section[aria-label="Agent questions"]'
  const first = page.getByLabel('Question 1 in your own words')
  await pw(first).toBeVisible({ timeout: 20_000 })
  await first.click()
  const answer = 'Wednesday works'
  const answering = await measure(page, () => page.keyboard.type(answer, { delay: 30 }), [
    questions,
  ])
  expectNotRedrawn('Questions', 'answering one in words', QUESTIONS, questions, answering, {
    times: answer.length,
  })
  await page.getByRole('button', { name: 'Skip all' }).click()
  expect(session.problems).toEqual([])
})

test('a turn of many steps draws each step once, not all of them at each step', async () => {
  const agent = crews[4]?.agents[0]
  if (!agent) throw new Error('the Teams were not made')
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${agent.id}`, 1500)
  const log = '[role="log"]'
  const composer = page.getByPlaceholder(/^Message /)
  await composer.fill('Please work in many steps')
  const turn = await measure(page, async () => {
    await composer.press('Enter')
    await pw(page.locator(log).getByText('Done.')).toBeVisible({ timeout: 60_000 })
  }, [log])
  measured.push({
    surface: 'Conversation',
    interaction: `a turn of ${STEPS} steps`,
    items: STEPS,
    drawnInside: turn.within[log] ?? 0,
    work: turn,
  })
  // Drawing all the steps at each step grows with their square; each step once, with their number.
  expect(turn.within[log] ?? 0, 'drawn in the conversation over the turn').toBeLessThan(
    STEPS * STEPS,
  )
  expect(session.problems).toEqual([])
})

test('an earlier conversation is not drawn again for the page around it', async () => {
  const agent = crews[4]?.agents[1]
  if (!agent) throw new Error('the Teams were not made')
  await instance.chat(agent.id, 'Hello')
  await seedLongConversation(instance, agent.id, 60)
  const { selectedId: earlier } = await instance.api<{ selectedId: string }>(
    `/api/agents/${agent.id}/conversations?limit=1`,
  )
  await instance.api(`/api/agents/${agent.id}/conversations`, { body: { title: 'Fresh start' } })
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${agent.id}&conversation=${earlier}`, 1500)
  const history = 'section[aria-label="Conversation history"]'
  await pw(page.locator(`${history} [data-message]`).last()).toBeVisible()
  const messages = await page.locator(`${history} [data-message]`).count()
  const handle = page.getByRole('separator', { name: 'Width of the list of Teams' })
  await handle.focus()
  const widening = await measure(page, async () => {
    for (let key = 0; key < 5; key++) await page.keyboard.press('ArrowRight')
  }, [history])
  expectNotRedrawn(
    'Earlier conversation',
    'widening the list beside it',
    messages,
    history,
    widening,
  )
  const tabs = page.getByRole('tablist', { name: 'Side panel' })
  const show = page.getByRole('link', { name: 'Show the side panel' })
  if (await show.isVisible()) await show.click()
  const tab = await measure(page, async () => {
    await tabs.getByRole('tab', { name: /^Team/ }).click()
    await pw(tabs.getByRole('tab', { name: /^Team/ })).toHaveAttribute('aria-selected', 'true')
  }, [history])
  expectNotRedrawn('Earlier conversation', 'a side panel tab', messages, history, tab)
  expect(session.problems).toEqual([])
})

test('a turn run elsewhere sends the open conversation only what it adds, and it shows the same', async () => {
  const agent = crews[4]?.agents[2]
  if (!agent) throw new Error('the Teams were not made')
  await instance.chat(agent.id, 'Hello')
  await seedLongConversation(instance, agent.id, 80)
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${agent.id}`, 1500)
  const log = page.getByRole('log')
  await pw(log.locator('[data-message]').last()).toBeVisible()
  const whole = (
    await instance.api<{ messages: unknown[] }>(`/api/agents/${agent.id}/sessions/messages`)
  ).messages.length
  const received: number[] = []
  page.on('response', async (response) => {
    const url = response.url()
    if (url.includes('/sessions/messages')) {
      const body = (await response.json().catch(() => null)) as { messages?: unknown[] } | null
      if (body?.messages) received.push(body.messages.length)
    } else if (/\/api\/agents\/[^/]+\/turn\?/.test(url)) {
      // The turn joined while it runs (BAZ-160): what it saved since the messages on screen,
      // then its last frame.
      const frames = await response.text().catch(() => '')
      for (const line of frames.split('\n')) {
        if (!line.trim()) continue
        const frame = JSON.parse(line) as { messages?: unknown[] }
        if (frame.messages) received.push(frame.messages.length)
      }
    }
  })
  await instance.chat(agent.id, 'Please work on it elsewhere')
  await pw(log.getByText('Done elsewhere.')).toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(1_000)
  const shown = await log.locator('[data-message]').count()
  measured.push({
    surface: 'Conversation',
    interaction: `a turn elsewhere (${received.length} reads, ${received.reduce((a, b) => a + b, 0)} messages)`,
    items: whole,
    drawnInside: received.reduce((a, b) => a + b, 0),
    work: {
      drawn: 0,
      within: {},
      most: {},
      rebuilt: {},
      parsed: 0,
      interactions: [],
      blockedMs: 0,
      longestFrameMs: 0,
    },
  })
  expect(received.length, 'reads while the turn ran').toBeGreaterThan(0)
  // Each read carries what was added, not the conversation again: all of them less than one.
  expect(
    received.reduce((a, b) => a + b, 0),
    'messages read in all',
  ).toBeLessThan(whole)
  // What was joined on is what the conversation holds: the page loaded anew shows the same.
  await session.go(`/?agent=${agent.id}`, 1500)
  await pw(log.getByText('Done elsewhere.')).toBeVisible()
  expect(await log.locator('[data-message]').count(), 'messages shown, loaded anew').toBe(shown)
  expect(session.problems).toEqual([])
})
