// The conversation: refused replies and their fallback, commands typed in the composer, the place
// kept, questions and follow-ups, and what turns elsewhere add to it.

import { expect as pw } from '@playwright/test'
import { expect, test } from 'vitest'
import { accessibilityProblems } from './accessibility.ts'
import { DEMO_MODEL } from './demo.ts'
import { ids, instance, open, startWeb } from './web.ts'

startWeb()

test('a reply the provider refused says who did not reply, why and what to do, live and opened again', async () => {
  type Listed = { selectedId: string | null }
  const listed = () => instance.api<Listed>(`/api/agents/${ids.quill}/conversations`)
  // Quill's conversation, which other tests read, is the active one again afterwards.
  const before = (await listed()).selectedId
  if (!before) throw new Error('Quill has a conversation in the demo')
  try {
    await instance.api(`/api/agents/${ids.quill}/conversations`, { method: 'POST', body: {} })
    for (const dark of [false, true]) {
      const session = await open({ dark })
      await session.go(`/?agent=${ids.quill}&panel=none`)
      const page = session.page
      const log = page.getByRole('log', { name: 'Conversation with Quill' })
      // Sent in the light page and seen as it ends; the dark one opens the conversation saved.
      if (!dark) {
        const composer = page.getByPlaceholder('Message Quill')
        await composer.fill('Ask a provider that refuses.')
        await composer.press('Enter')
      }
      const refused = log.getByRole('note').filter({ hasText: 'did not reply' })
      // The file's first turn, with a worker to start: a slow runner takes a while.
      await pw(refused).toContainText(`LM Studio (${DEMO_MODEL}) did not reply`, {
        timeout: 60_000,
      })
      // Over before the dark page opens it, and before Quill's conversation is chosen again.
      await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
      await pw(refused).toContainText('You have reached your usage limit for this week.')
      await pw(log).not.toContainText('This reply failed.')
      await pw(log).not.toContainText('[error]')
      const label = `${dark ? 'dark ' : ''}a reply the provider refused`
      expect(await accessibilityProblems(page, label)).toEqual([])
      // The way to another model: the Agent's tab, where its model is chosen.
      await refused.getByRole('link', { name: 'choose another model' }).click()
      await pw(page).toHaveURL(/panel=agent/)
      await pw(page.getByRole('heading', { name: 'Model', exact: true })).toBeVisible()
      expect(session.problems).toEqual([])
    }
  } finally {
    await instance.api(`/api/agents/${ids.quill}/conversations/${before}/select`, {
      method: 'POST',
    })
  }
})

test('a picture sent to a model that reads text only is said not to have reached it', async () => {
  type Listed = { selectedId: string | null }
  const before = (await instance.api<Listed>(`/api/agents/${ids.quill}/conversations`)).selectedId
  if (!before) throw new Error('Quill has a conversation in the demo')
  try {
    await instance.api(`/api/agents/${ids.quill}/conversations`, { method: 'POST', body: {} })
    for (const dark of [false, true]) {
      const session = await open({ dark })
      await session.go(`/?agent=${ids.quill}&panel=none`)
      const page = session.page
      const log = page.getByRole('log', { name: 'Conversation with Quill' })
      // Sent in the light page and seen as it ends; the dark one opens the conversation saved.
      if (!dark) {
        await page.locator('input[type=file]').setInputFiles({
          name: 'cover.png',
          mimeType: 'image/png',
          buffer: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            'base64',
          ),
        })
        const composer = page.getByPlaceholder('Message Quill')
        await composer.fill('What do you think of this cover?')
        await composer.press('Enter')
      }
      const said = log.getByText(
        `LM Studio (${DEMO_MODEL}) reads text only, as far as Bazilion knows: it got this message without its pictures.`,
      )
      await pw(said).toBeVisible({ timeout: 60_000 })
      await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 })
      await pw(said).toHaveCount(1)
      const label = `${dark ? 'dark ' : ''}a picture its model was not given`
      expect(await accessibilityProblems(page, label)).toEqual([])
      expect(session.problems).toEqual([])
    }
  } finally {
    await instance.api(`/api/agents/${ids.quill}/conversations/${before}/select`, {
      method: 'POST',
    })
  }
})

test('a refused reply is answered by the fallback, and the conversation says so', async () => {
  const fallback = 'paper-writer-8b'
  type Listed = { selectedId: string | null }
  const listed = () => instance.api<Listed>(`/api/agents/${ids.quill}/conversations`)
  const selected = (await listed()).selectedId
  if (!selected) throw new Error('Quill has a conversation in the demo')
  const { providers } = await instance.api<{ providers: Array<{ id: string; models: string[] }> }>(
    '/api/config/providers',
  )
  const models = providers.find((provider) => provider.id === 'lmstudio')?.models ?? []
  // A second model on the stand-in, with its window set by hand: the stand-in lists one model.
  await instance.api('/api/config/providers/lmstudio/models', {
    method: 'PUT',
    body: { models: [...models, fallback] },
  })
  await instance.api('/api/config/models/window', {
    method: 'PUT',
    body: { model: `lmstudio:${fallback}`, tokens: 32_768 },
  })
  await instance.api('/api/config/fields/BAZILION_FALLBACK_MODEL', {
    method: 'PUT',
    body: { value: `lmstudio:${fallback}` },
  })
  try {
    await instance.api(`/api/agents/${ids.quill}/conversations`, { method: 'POST', body: {} })
    for (const dark of [false, true]) {
      const session = await open({ dark })
      await session.go(`/?agent=${ids.quill}&panel=none`)
      const page = session.page
      const log = page.getByRole('log', { name: 'Conversation with Quill' })
      // Sent in the light page and seen as it ends; the dark one opens the conversation saved.
      if (!dark) {
        const composer = page.getByPlaceholder('Message Quill')
        await composer.fill('Ask a refusing provider with a fallback.')
        await composer.press('Enter')
      }
      const note = log.getByRole('note').filter({ hasText: 'answered instead' })
      // Two requests in one turn, and a worker to start: a slow runner takes a while.
      await pw(note).toContainText(`LM Studio (${DEMO_MODEL}) did not reply`, { timeout: 60_000 })
      // Over before the dark page opens it, and before Quill's conversation is chosen again.
      await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
      await pw(note).toContainText('You have reached your usage limit for this week.')
      await pw(note).toContainText(`LM Studio (${fallback}) answered instead.`)
      await pw(log).toContainText('The fallback wrote this reply.')
      await pw(log).toContainText(`Written by the fallback model, LM Studio · ${fallback}`)
      await pw(log).not.toContainText('choose another model')
      const label = `${dark ? 'dark ' : ''}a reply the fallback took over`
      expect(await accessibilityProblems(page, label)).toEqual([])
      expect(session.problems).toEqual([])
    }
  } finally {
    await instance.api('/api/config/fields/BAZILION_FALLBACK_MODEL', { method: 'DELETE' })
    // Taking the model out of Chat forgets its window too.
    await instance.api('/api/config/providers/lmstudio/models', { method: 'PUT', body: { models } })
    await instance.api(`/api/agents/${ids.quill}/conversations/${selected}/select`, {
      method: 'POST',
    })
  }
})

test('/new in the composer starts a new conversation in place; /help says what each command does', async () => {
  type Listed = { selectedId: string | null }
  const listed = () => instance.api<Listed>(`/api/agents/${ids.quill}/conversations`)
  // Quill's conversation, which other tests read, is the active one again afterwards.
  const before = (await listed()).selectedId
  if (!before) throw new Error('Quill has a conversation in the demo')
  try {
    const session = await open()
    await session.go(`/?agent=${ids.quill}&panel=none`)
    const page = session.page
    const log = page.getByRole('log', { name: 'Conversation with Quill' })
    const composer = page.getByPlaceholder('Message Quill')
    await composer.fill('/help')
    await composer.press('Enter')
    await pw(log).toContainText('/new: start a new conversation')
    await page.evaluate('window.keptAcrossNew = true')
    await composer.fill('/new Plan the launch')
    await composer.press('Enter')
    await pw.poll(async () => (await listed()).selectedId, { timeout: 5_000 }).not.toBe(before)
    await pw(page.getByRole('button', { name: /^Conversation \d+/ })).toBeVisible()
    // What was typed after /new waits in the field for the new conversation, not sent.
    await pw(composer).toHaveValue('Plan the launch')
    await pw(log).not.toContainText('Plan the launch')
    // Started, not offered: the conversation menu stays shut.
    await pw(page.getByRole('menu')).toHaveCount(0)
    // The page was not loaded again, and what was said about the conversation before went with it.
    expect(await page.evaluate('window.keptAcrossNew')).toBe(true)
    await pw(log).not.toContainText('/new: start a new conversation')
    expect(session.problems).toEqual([])
  } finally {
    await instance.api(`/api/agents/${ids.quill}/conversations/${before}/select`, {
      method: 'POST',
    })
  }
})

test('going to another Agent and back keeps where you were in the conversation', async () => {
  const session = await open({ width: 1280, height: 560 })
  await session.go(`/?agent=${ids.mira}`)
  const page = session.page
  const log = page.getByRole('log', { name: 'Conversation with Mira' })
  const scrollable = await log.evaluate((el) => el.scrollHeight - el.clientHeight)
  expect(scrollable).toBeGreaterThan(200)
  await log.evaluate((el) => {
    el.scrollTop = 120
  })
  await page.waitForTimeout(200)
  const rail = page.getByRole('navigation', { name: 'Teams and Agents' })
  await rail.getByRole('link').filter({ hasText: 'Dev' }).first().click()
  await pw(page.getByPlaceholder('Message Dev')).toBeVisible()
  // Dev opens at its own end, not where Mira was; scrolled to its top, it is somewhere else again.
  const devLog = page.getByRole('log', { name: 'Conversation with Dev' })
  await page.waitForTimeout(200)
  expect(await devLog.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(200)
  const devLeft = await devLog.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
  expect(devLeft).toBeLessThan(40)
  await devLog.evaluate((el) => {
    el.scrollTop = 0
  })
  await page.waitForTimeout(200)
  await rail.getByRole('link').filter({ hasText: 'Mira' }).first().click()
  await pw(page.getByPlaceholder('Message Mira')).toBeVisible()
  await page.waitForTimeout(200)
  const back = await log.evaluate((el) => el.scrollTop)
  expect(Math.abs(back - 120)).toBeLessThan(30)
  // A reload forgets the places, and nothing kept in the tab puts an offset back on a
  // conversation: each opens at its end.
  await page.reload()
  await pw(page.getByPlaceholder('Message Mira')).toBeVisible()
  await page.waitForTimeout(300)
  expect(await log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(
    40,
  )
  await rail.getByRole('link').filter({ hasText: 'Dev' }).first().click()
  await pw(page.getByPlaceholder('Message Dev')).toBeVisible()
  await page.waitForTimeout(300)
  expect(
    await devLog.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
  ).toBeLessThan(40)
  expect(session.problems).toEqual([])
})

test('a reader who scrolled up is offered the way down: to the end, or to the first message that came in below', async () => {
  // A laptop's window, where a view is tall and Mira's conversation still longer than it by more
  // than a turn of the wheel.
  const roomy = await open({ width: 1280, height: 720 })
  await roomy.go(`/?agent=${ids.mira}`)
  const roomyLog = roomy.page.getByRole('log', { name: 'Conversation with Mira' })
  expect(await roomyLog.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(200)
  const way = roomy.page.getByRole('button', { name: 'Go to the latest message' })
  await pw(way).toHaveCount(0)
  // A turn of the wheel, as a reader goes back a few lines: the way down is there at once, with
  // the end much less than a view away, and nothing stands over it.
  await roomyLog.hover()
  await roomy.page.mouse.wheel(0, -200)
  await pw(way).toBeVisible()
  const away = await roomyLog.evaluate((el) => ({
    left: el.scrollHeight - el.clientHeight - el.scrollTop,
    view: el.clientHeight,
  }))
  expect(away.left).toBeGreaterThan(40)
  expect(away.left).toBeLessThan(away.view / 2)
  expect(
    await roomy.page.evaluate(`(() => {
      const button = document.querySelector('button[aria-label="Go to the latest message"]')
      const box = button.getBoundingClientRect()
      const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return at !== null && button.contains(at)
    })()`),
  ).toBe(true)
  // Back at the end by the wheel, it is gone.
  await roomy.page.mouse.wheel(0, 400)
  await pw(way).toHaveCount(0)
  expect(roomy.problems).toEqual([])

  // A view short enough for more than one view of Mira's conversation to be above it.
  const session = await open({ width: 1280, height: 420 })
  await session.go(`/?agent=${ids.mira}`)
  const page = session.page
  const log = page.getByRole('log', { name: 'Conversation with Mira' })
  const left = () => log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
  const view = await log.evaluate((el) => el.clientHeight)
  expect(await log.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(view)
  // Half a view above the end: away from it.
  expect(view / 2).toBeGreaterThan(40)
  const aLittleUp = () =>
    log.evaluate((el) => {
      el.scrollTop = el.scrollHeight - el.clientHeight - el.clientHeight / 2
    })
  const toTheEnd = page.getByRole('button', { name: 'Go to the latest message' })
  const toTheNew = page.getByRole('button', { name: /new messages?$/ })
  // The way down is over once it is at the end. Until then the browser takes it on after the view
  // is put elsewhere (the step it was making), and half a view up can come back within reach of
  // the end, which the reader then follows: what comes in is no longer counted.
  const arrived = () => pw.poll(left, { timeout: 5_000 }).toBeLessThan(1)

  // At the end there is nothing to offer; a little above it, the way back.
  await pw(toTheEnd).toHaveCount(0)
  await aLittleUp()
  await pw(toTheEnd).toBeVisible()
  await toTheEnd.click()
  await arrived()
  await pw(toTheEnd).toHaveCount(0)

  // From the start of the conversation too, and it stays while the conversation moves down.
  await log.evaluate((el) => {
    el.scrollTop = 0
  })
  await pw(toTheEnd).toBeVisible()
  await pw(toTheNew).toHaveCount(0)
  await toTheEnd.click()
  await arrived()
  await pw(toTheEnd).toHaveCount(0)

  // A turn elsewhere adds messages below a reader who is a little above the end: they are
  // counted, and the reader stays where they are.
  await aLittleUp()
  await page.waitForTimeout(200)
  const before = await log.locator('[data-message]').count()
  const stayedAt = await log.evaluate((el) => el.scrollTop)
  await instance.chat(ids.mira, 'A note for later: the printer wants the files by Friday.')
  // The message and its answer: the page may hear of them one after the other.
  await pw(toTheNew).toHaveText('2 new messages', { timeout: 10_000 })
  expect(await log.locator('[data-message]').count()).toBe(before + 2)
  // (The browser keeps what is in view where it was while a message above it changes height.)
  expect(Math.abs((await log.evaluate((el) => el.scrollTop)) - stayedAt)).toBeLessThan(30)
  expect(await left()).toBeGreaterThan(view / 2)

  // It goes to the first of them, which is then at the top of what the reader sees.
  await toTheNew.click()
  const first = log.locator('[data-message]').nth(before)
  await pw(first).toContainText('the printer wants the files by Friday')
  await pw
    .poll(
      async () => {
        const [message, around] = await Promise.all([first.boundingBox(), log.boundingBox()])
        if (!message || !around) return 'not shown'
        // At the top of the view, or as near to it as the end of the conversation lets it come.
        return message.y >= around.y && ((await left()) < 40 || message.y - around.y < 40)
      },
      { timeout: 5_000 },
    )
    .toBe(true)
  // They are read now: nothing is counted any more.
  await pw(toTheNew).toHaveCount(0)
  expect(session.problems).toEqual([])
})

test('a question asked and answered elsewhere comes and goes in the open conversation', async () => {
  const session = await open()
  await session.go(`/?agent=${ids.quill}`, 1500)
  const questions = session.page.getByRole('region', { name: 'Agent questions' })
  // As a turn started from the terminal does.
  void instance
    .chat(ids.quill, 'Before you finalise it: ask me which headline to use.', {
      questionMode: 'web',
    })
    .catch(() => {})
  await pw(questions).toContainText('Which headline should the announcement use?', {
    timeout: 5_000,
  })
  const waiting = await instance.api<{ questions: Array<{ id: string }> }>(
    `/api/agents/${ids.quill}/questions`,
  )
  const asked = waiting.questions[0]?.id ?? ''
  // Answered elsewhere (the terminal, Telegram): the card goes.
  await instance.api(`/api/agents/${ids.quill}/questions/${asked}/answer`, {
    body: { answer: { kind: 'answers', answers: [{ kind: 'choice', index: 0 }] } },
  })
  await pw(questions).toHaveCount(0, { timeout: 5_000 })
  expect(session.problems).toEqual([])
})

test('a follow-up queued in the chat waits for a command to be allowed on the open conversation’s card', async () => {
  // Commands the classifier flags ask first.
  await instance.api('/api/config/fields/BAZILION_BASH_APPROVAL', {
    method: 'PUT',
    body: { value: 'ask' },
  })
  try {
    const session = await open()
    await session.go(`/?agent=${ids.pixel}`, 1500)
    const composer = session.page.getByPlaceholder('Message Pixel')
    await composer.fill('Think the week over first.')
    await composer.press('Enter')
    await pw(session.page.getByRole('button', { name: 'Queue follow-up' })).toBeVisible({
      timeout: 5_000,
    })
    await composer.fill("Then count the shell's variables.")
    await session.page.getByRole('button', { name: 'Queue follow-up' }).click()
    const log = session.page.getByRole('log', { name: /Conversation with/ })
    await pw(log).toContainText('Thought it over: the week looks calm.', { timeout: 15_000 })
    // The follow-up runs as a turn this tab does not stream: its command waits for an answer,
    // and the card shows in the conversation, without a reload.
    const card = session.page.getByRole('region', { name: 'Shell command approval' })
    await pw(card).toBeVisible({ timeout: 15_000 })
    await pw(card).toContainText('env | wc -l')
    await card.getByRole('button', { name: 'Allow once' }).click()
    await pw(log).toContainText('Counted the variables.', { timeout: 15_000 })
    await pw(card).toHaveCount(0, { timeout: 5_000 })
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/fields/BAZILION_BASH_APPROVAL', { method: 'DELETE' })
  }
})

test('what a turn elsewhere adds shows at once, its message marked, with its progress card and drawing', async () => {
  const session = await open()
  await session.go(`/?agent=${ids.sage}`, 1500)
  const log = session.page.getByRole('log', { name: /Conversation with/ })
  // As a turn started from the terminal does: nothing to click to see it. The message written
  // there is marked for a moment, and the turn is followed from there on (BAZ-160).
  void instance.chat(ids.sage, 'Please track the launch checklist for me.').catch(() => {})
  await pw(
    session.page.locator('.arrived-message', { hasText: 'Please track the launch checklist' }),
  ).toBeAttached({ timeout: 10_000 })
  await pw(log).toContainText('The checklist is two-thirds done.', { timeout: 10_000 })
  await pw(session.page.getByRole('button', { name: 'Show it' })).toHaveCount(0)
  // One card for the task, and the drawing as a picture, which runs nothing.
  const card = log.getByRole('region', { name: 'Progress: Launch checklist' })
  await pw(card).toHaveCount(1)
  await pw(card).toContainText('1 of 3 done')
  const drawing = log.getByRole('img', { name: 'launch-chart.svg' })
  await pw(drawing).toBeVisible({ timeout: 5_000 })
  await pw
    .poll(() => drawing.evaluate((image) => (image as { naturalWidth: number }).naturalWidth))
    .toBeGreaterThan(0)
  expect(session.problems).toEqual([])
})

test('the conversation menu shows older conversations a page at a time', async () => {
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name: 'Pager', teamId: 'research' },
  })
  try {
    for (let n = 1; n <= 23; n++) {
      await instance.api(`/api/agents/${agent.id}/conversations`, {
        body: { title: `Topic ${n}` },
      })
    }
    const session = await open()
    const page = session.page
    await session.go(`/?agent=${agent.id}`)
    await page.getByRole('button', { name: /conversations$/ }).click()
    const menu = page.getByRole('menu')
    await pw(menu.getByRole('menuitem', { name: /^Topic \d+/ })).toHaveCount(20)
    const older = menu.getByRole('menuitem', { name: /Show older/ })
    await pw(older).toContainText('3 more')
    await older.click()
    // The menu stays open, with the oldest ones under the others.
    await pw(menu.getByRole('menuitem', { name: /^Topic \d+/ })).toHaveCount(23)
    await pw(menu.getByRole('menuitem', { name: /^Topic 1\b/ })).toBeVisible()
    await pw(older).toHaveCount(0)
    await menu.getByRole('menuitem', { name: /^Topic 1\b/ }).click()
    const trigger = page.getByRole('button', { name: 'Topic 1: conversations' })
    await pw(trigger).toBeVisible()
    // A conversation started since hides none of those shown: the menu reads them all again.
    await instance.api(`/api/agents/${agent.id}/conversations`, { body: { title: 'Topic 24' } })
    await trigger.click()
    await pw(menu.getByRole('menuitem', { name: /^Topic \d+/ })).toHaveCount(24)
    for (const n of [24, 6, 1])
      await pw(menu.getByRole('menuitem', { name: new RegExp(`^Topic ${n}\\b`) })).toHaveCount(1)
    await pw(older).toHaveCount(0)
    expect(session.problems).toEqual([])
  } finally {
    await instance.api(`/api/agents/${agent.id}`, { method: 'DELETE' })
  }
})
