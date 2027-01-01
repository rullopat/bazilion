// A long conversation: its compacted parts, the timeline, and the bar above it at every width.

import { expect as pw } from '@playwright/test'
import type { Locator } from 'playwright'
import { expect, test } from 'vitest'
import { accessibilityProblems } from './accessibility.ts'
import { seedCompaction, seedLongConversation } from './demo.ts'
import {
  besideTheMarks,
  FOCUSED,
  FOCUSED_ON,
  ids,
  instance,
  open,
  RAIL,
  type Rail,
  removeAgent,
  startWeb,
  withWriter,
} from './web.ts'

startWeb()

const middleOf = (rail: Rail) => (rail.handle.top + rail.handle.bottom) / 2

/** How far of its way along the rail the handle has gone, from 0 to 1. */
const wayOf = (rail: Rail) =>
  (rail.handle.top - rail.top) / (rail.bottom - rail.top - (rail.handle.bottom - rail.handle.top))

/** Where the meter's parts are drawn, its figures and then its bar. Run in the page. */
const METER_PARTS = `(() =>
  Array.from(document.querySelector('[role="meter"]').children).map((part) => {
    const around = part.getBoundingClientRect()
    return { left: around.left, right: around.right, top: around.top, bottom: around.bottom }
  }))()`

/** One of the parts a compacted conversation had before the one it opens with. */
interface Part {
  from: number
  to: number
}

/**
 * An Agent in Launch whose conversation was compacted twice: a first exchange with a word found
 * nowhere else, a long run of work, a compaction a third of the way and another after two
 * thirds. Remove it with `removeAgent` when the test is over.
 */
async function compactedTwice(name: string) {
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name, teamId: 'launch' },
  })
  await instance.chat(agent.id, 'Keep the harbour codeword in mind: zanzibar-quince.')
  await seedLongConversation(instance, agent.id, 30)
  await seedCompaction(instance, agent.id, 'The codeword, and the first notes.', {
    summarized: 40,
  })
  await seedCompaction(instance, agent.id, 'The codeword, and two thirds of the notes.', {
    summarized: 110,
  })
  const opened = await instance.api<{
    messages: unknown[]
    earlier?: Part[]
    head: { conversationId: string }
  }>(`/api/agents/${agent.id}/sessions/messages?part=latest`)
  const earlier = opened.earlier ?? []
  const [first, second] = earlier
  if (!first || !second || earlier.length !== 2) throw new Error('not compacted twice')
  return {
    id: agent.id,
    conversationId: opened.head.conversationId,
    first,
    second,
    /** How many messages the conversation holds. */
    count: second.to + opened.messages.length,
  }
}

test('a compacted conversation keeps its earlier messages under a divider, the Agent can reread them, and a meter says how full it is', async () => {
  // Something of yours in the part that is kept: the page is given the part before it too while
  // your last message is there.
  await instance.chat(ids.dev, 'Count to thirty.')
  // The first two messages summarized, the rest kept.
  const firstText = (
    await seedCompaction(
      instance,
      ids.dev,
      'Dev and Mira agreed on the dark-mode release checklist.',
    )
  ).slice(0, 40)

  const session = await open()
  await session.go(`/?agent=${ids.dev}`)
  const page = session.page
  const log = page.getByRole('log', { name: 'Conversation with Dev' })
  const divider = log.getByText(/Older messages summarized to make room \(24k tokens\)/)
  await pw(divider).toBeVisible()
  // What was kept starts with Dev at work, on a step: the line of the day stands above it, not
  // between the step and the words that follow it.
  expect(
    await page.evaluate(`(() => {
      const tail = document.querySelector('[role="log"] [data-tail]')
      const day = tail.querySelector('[data-mark="day"]')
      const step = [...tail.querySelectorAll('code')].find(
        (code) => code.textContent === 'site/index.html',
      )
      if (!day || !step) return 'day ' + !!day + ', step ' + !!step
      return day.compareDocumentPosition(step) & Node.DOCUMENT_POSITION_FOLLOWING ? 'above' : 'below'
    })()`),
  ).toBe('above')
  // The summarized messages are one line above it, and are read when they are asked for. (The
  // part kept starts at a message of yours or the Agent's: the third is a tool's result.)
  const earlier = log.getByRole('region', { name: /^Earlier messages/ })
  await pw(earlier).toContainText('3 messages')
  await pw(log).not.toContainText(firstText)
  await earlier.getByRole('button', { name: 'Show them' }).click()
  await pw(earlier).toContainText(firstText)
  await pw(earlier.getByRole('button', { name: 'Hide them' })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await log.getByText('Show the summary').click()
  await pw(log).toContainText('Dev and Mira agreed on the dark-mode release checklist.')
  // The model has not replied since: only the window is known.
  await pw(page.getByText('33k window')).toBeVisible()

  const composer = page.getByPlaceholder('Message Dev')
  await composer.fill('Thanks, that is all for now.')
  await composer.press('Enter')
  await pw(log.getByText('Noted. Tell me what you would like me to do next.')).toBeVisible({
    timeout: 15_000,
  })
  // The turn's end keeps the divider and the earlier messages that were shown, and the meter has
  // the model's own count.
  await pw(divider).toBeVisible()
  await pw(earlier).toContainText(firstText)
  await pw(page.getByRole('meter', { name: 'Conversation size' })).toHaveAttribute(
    'aria-valuetext',
    /^\d+(\.\d)?k \/ 33k tokens$/,
  )
  // The summary opened above is still open: the earlier messages, the divider, its summary and
  // the meter, checked.
  await pw(log.getByText('Hide the summary')).toBeVisible()
  expect(await accessibilityProblems(page, 'a compacted conversation')).toEqual([])

  // The Agent rereads what the summary replaced: the step says so, and its output is the
  // summarized messages themselves, by number.
  await composer.fill('What did I first ask you here?')
  await composer.press('Enter')
  await pw(log.getByText('From before the summary: your first ask was')).toBeVisible({
    timeout: 15_000,
  })
  await log.getByRole('button', { name: /Searched older messages for dark-mode/ }).click()
  await pw(log).toContainText(/summarized messages holds? every word of "dark-mode"/)
  await pw(log).toContainText('#1 · user')

  // At laptop widths beside the side panel, on a wide screen and on a phone, the meter beside
  // the message box shows its figures whole over its bar, and the bar above the conversation
  // keeps its panel button.
  for (const [width, panel] of [
    [1280, true],
    [1366, true],
    [1440, true],
    [1536, true],
    [1920, true],
    [1280, false],
    [390, false],
  ] as const) {
    await page.setViewportSize({ width, height: width < 600 ? 844 : 900 })
    await session.go(`/?agent=${ids.dev}${panel ? '&panel=team' : ''}`)
    const meter = page.getByRole('meter', { name: 'Conversation size' })
    await pw(meter, `width ${width}`).toBeVisible()
    const cut = await meter.evaluate((element) =>
      [element, ...element.querySelectorAll('*')].some(
        (part) => part.scrollWidth > part.clientWidth + 1,
      ),
    )
    expect(cut, `the meter is cut at ${width}`).toBe(false)
    // The figures are over the bar, which is as wide as they are: the meter takes the row no
    // more than its figures do.
    const [figures, bar] = (await page.evaluate(METER_PARTS)) as Array<{
      left: number
      right: number
      top: number
      bottom: number
    }>
    if (!figures || !bar) throw new Error(`the meter has no bar at ${width}`)
    expect(bar.top, `the bar under the figures at ${width}`).toBeGreaterThanOrEqual(figures.bottom)
    expect(
      Math.abs(bar.left - figures.left) + Math.abs(bar.right - figures.right),
      `the bar as wide as the figures at ${width}`,
    ).toBeLessThan(1)
    const box = await meter.boundingBox()
    if (!box) throw new Error(`no meter at ${width}`)
    expect(box.x + box.width, `width ${width}`).toBeLessThanOrEqual(width)
    if (width >= 1024) {
      // The bar is the heading's grandparent: the Agent and its Team are one group in it.
      const bar = page.getByRole('heading', { name: 'Dev', level: 1 }).locator('xpath=../..')
      const button = page.getByRole('link', { name: /side panel/ })
      const [barBox, buttonBox] = [await bar.boundingBox(), await button.boundingBox()]
      if (!barBox || !buttonBox) throw new Error(`no bar at ${width}`)
      expect(buttonBox.x + buttonBox.width, `width ${width}`).toBeLessThanOrEqual(
        barBox.x + barBox.width,
      )
      // A short name takes no more room than it needs: the Team follows its last letter after the
      // bar's gap, not after a wider box.
      const nameEnd = await page
        .getByRole('heading', { name: 'Dev', level: 1 })
        .evaluate((element) => {
          const range = element.ownerDocument.createRange()
          range.selectNodeContents(element)
          return range.getBoundingClientRect().right
        })
      const teamBox = await bar.getByRole('link', { name: 'Launch', exact: true }).boundingBox()
      if (!teamBox) throw new Error(`no Team at ${width}`)
      expect(teamBox.x - nameEnd, `the gap after the name at ${width}`).toBeLessThanOrEqual(11)
    }
  }
  expect(session.problems).toEqual([])
})

test('a conversation compacted more than once opens at what the latest compaction kept, and each earlier part is a line read when asked for', async () => {
  const ledger = await compactedTwice('Ledger')
  try {
    const session = await open({ width: 1280, height: 700 })
    const page = session.page
    // What the page asks of the daemon about the earlier parts.
    const asked: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (/\/conversations\/[^/]+\/messages$/.test(url.pathname)) asked.push(url.search)
    })
    await session.go(`/?agent=${ledger.id}`)
    const log = page.getByRole('log', { name: 'Conversation with Ledger' })
    const lines = log.getByRole('region', { name: /^Earlier messages/ })
    await pw(lines).toHaveCount(2)
    await pw(lines.nth(0)).toContainText(`${ledger.first.to - ledger.first.from} messages`)
    await pw(lines.nth(1)).toContainText(`${ledger.second.to - ledger.second.from} messages`)
    // Nothing of them is on the page, and nothing was asked for: it opens at its end, as ever.
    await pw(log).not.toContainText('zanzibar-quince')
    await pw(log.getByText(/Older messages summarized/)).toHaveCount(1)
    expect(asked).toEqual([])
    const left = () => log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
    expect(await left()).toBeLessThan(40)
    // The frame around the conversation has nothing to scroll: what is placed inside the
    // conversation stays inside it. Otherwise bringing something into view (a click Playwright
    // retries, a screen reader at a message) moves the whole frame, for good.
    const frameOverflow = () =>
      log.evaluate((el) => {
        const frame = el.closest('section') ?? el
        return frame.scrollHeight - frame.clientHeight
      })
    expect(await frameOverflow()).toBe(0)

    // The second part, asked for: it alone is read, and its messages follow its line, which
    // stays where it was.
    await log.evaluate((el) => {
      el.scrollTop = 0
    })
    const second = lines.nth(1)
    // The line says its times once the page runs in the browser, which can make it a line longer:
    // where it stands is read then, not from the server's page while that is still being taken in.
    await pw(second).toHaveAccessibleName(/^Earlier messages, /)
    const before = await second.getByRole('button', { name: 'Show them' }).boundingBox()
    await second.getByRole('button', { name: 'Show them' }).click()
    await pw(second.locator('[data-message]').first()).toBeVisible()
    expect(asked).toEqual([`?from=${ledger.second.from}&to=${ledger.second.to}`])
    const after = await second.getByRole('button', { name: 'Hide them' }).boundingBox()
    expect(Math.abs((after?.y ?? 0) - (before?.y ?? -100))).toBeLessThan(2)
    // Whatever it says, the button is as wide: the line wraps the same, on any day and at any time
    // its times are written with.
    expect(Math.abs((after?.width ?? 0) - (before?.width ?? -100))).toBeLessThan(0.5)
    // The summary that replaced it stands where the latest part starts, once.
    await pw(log.getByText(/Older messages summarized/)).toHaveCount(1)

    // The first part ends with the summary that replaced it, and goes when it is hidden.
    const first = lines.nth(0)
    await first.getByRole('button', { name: 'Show them' }).click()
    await pw(first).toContainText('zanzibar-quince')
    await pw(first.getByText(/Older messages summarized/)).toHaveCount(1)
    await first.getByText('Show the summary').click()
    await pw(first).toContainText('The codeword, and the first notes.')
    expect(await accessibilityProblems(page, 'earlier parts of a conversation')).toEqual([])
    await first.getByRole('button', { name: 'Hide them' }).click()
    await pw(log).not.toContainText('zanzibar-quince')
    await pw(first.getByRole('button', { name: 'Show them' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )

    // With a part shown above them, the messages that come in below are counted as before, and
    // the first of them is where the reader is taken.
    const tail = log.locator('[data-tail] [data-message]')
    const had = await tail.count()
    await log.evaluate((el) => {
      el.scrollTop = el.scrollHeight - el.clientHeight - el.clientHeight / 2
    })
    await page.waitForTimeout(200)
    await instance.chat(ledger.id, 'One more note: the harbour opens at six.')
    const toTheNew = page.getByRole('button', { name: /new messages?$/ })
    await pw(toTheNew).toHaveText('2 new messages', { timeout: 10_000 })
    await toTheNew.click()
    await pw(tail.nth(had)).toContainText('the harbour opens at six')
    await pw(tail.nth(had)).toBeInViewport()
    expect(await frameOverflow()).toBe(0)
    await pw(toTheNew).toHaveCount(0)

    // A turn from this page says how many messages the conversation holds up to the page's last
    // one, and is sent only what follows them.
    const composer = page.getByPlaceholder('Message Ledger')
    const reply = log.getByText('Noted. Tell me what you would like me to do next.')
    const replies = await reply.count()
    const turn = async (text: string) => {
      const chat = page.waitForResponse(
        (response) => response.url().endsWith('/chat') && response.request().method() === 'POST',
      )
      await composer.fill(text)
      await composer.press('Enter')
      const answer = await chat
      const known = (answer.request().postDataJSON() as { known?: { count: number } }).known
      const done = (await answer.text())
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as { kind: string; from?: number; earlier?: unknown })
        .find((frame) => frame.kind === 'done')
      return { known, done }
    }
    const asking = await turn('And the tide?')
    await pw(reply).toHaveCount(replies + 1, { timeout: 20_000 })
    expect(asking.known?.count).toBe(ledger.count + 2)
    expect(asking.done?.from).toBe(ledger.count + 2)
    expect(asking.done?.earlier).toBeUndefined()
    await pw(lines).toHaveCount(2)
    await pw(second.locator('[data-message]').first()).toBeAttached()
    const marks = page.getByRole('toolbar', { name: 'Timeline of the conversation' })
    await pw(marks.getByRole('button', { name: /And the tide\?/ })).toHaveCount(1)

    // The last message, edited: what is kept is counted over the conversation, not over the part
    // on the page, so the turn before it stays.
    await log.getByText('And the tide?').hover()
    await log.getByRole('button', { name: 'Edit' }).click()
    await pw(composer).toHaveValue('And the tide?')
    await turn('And the moon?')
    await pw(log.getByText('And the moon?')).toBeVisible({ timeout: 20_000 })
    await pw(reply).toHaveCount(replies + 1, { timeout: 20_000 })
    await pw(log.getByText('And the tide?')).toHaveCount(0)
    const whole = await instance.api<{ messages: { role: string; content: string }[] }>(
      `/api/agents/${ledger.id}/sessions/messages`,
    )
    expect(whole.messages).toHaveLength(ledger.count + 4)
    expect(whole.messages.filter((message) => message.role === 'user').at(-2)?.content).toBe(
      'One more note: the harbour opens at six.',
    )
    // The new message stands where the old one did, and the timeline's mark says the new words.
    await pw(marks.getByRole('button', { name: /And the moon\?/ })).toHaveCount(1)
    await pw(marks.getByRole('button', { name: /And the tide\?/ })).toHaveCount(0)

    // Older messages are summarized once more while the reader is at another Agent. Back here,
    // the page they had is the one that opens, and it reads what it missed.
    const rail = page.getByRole('navigation', { name: 'Teams and Agents' })
    const toMira = rail.getByRole('link').filter({ hasText: 'Mira' }).first()
    const toLedger = rail.getByRole('link').filter({ hasText: 'Ledger' }).first()
    /** The page's data for Ledger, read again: what the next visit opens with. */
    const readAgain = () =>
      page.waitForResponse(
        (response) =>
          response.url().includes('/_serverFn/') &&
          `${response.url()} ${response.request().postData() ?? ''}`.includes(ledger.id),
      )
    await toMira.click()
    await pw(page.getByPlaceholder('Message Mira')).toBeVisible()
    await seedCompaction(instance, ledger.id, 'The codeword, and nearly all the notes.', {
      summarized: ledger.second.to + 30,
    })
    const again = readAgain()
    await toLedger.click()
    await pw(composer).toBeVisible()
    await again
    // A place kept now is counted in the part this page holds, which the next visit does not
    // open with: its latest part starts further on.
    await pw
      .poll(async () => {
        await tail.nth(2).evaluate((element) => element.scrollIntoView({ block: 'start' }))
        await page.waitForTimeout(200)
        return left()
      })
      .toBeGreaterThan(400)
    await toMira.click()
    await pw(page.getByPlaceholder('Message Mira')).toBeVisible()
    await toLedger.click()
    await pw(composer).toBeVisible()
    await pw(lines).toHaveCount(3)
    // So it is not put back on whichever message now stands at that count: the conversation
    // opens at its end.
    await page.waitForTimeout(200)
    expect(await log.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(400)
    expect(await left()).toBeLessThan(40)

    // A search result in an earlier part: the parts are shown, and the message is found there.
    await session.go(`/?agent=${ledger.id}&find=zanzibar-quince&match=0`)
    await pw(page.locator('.found-message')).toContainText('zanzibar-quince')
    await pw(page).not.toHaveURL(/find=/)
    await pw(lines.nth(0).getByRole('button', { name: 'Hide them' })).toBeVisible()

    // Read as an earlier conversation, it opens the same way.
    await instance.api(`/api/agents/${ledger.id}/conversations`, { body: {} })
    await session.go(`/?agent=${ledger.id}&conversation=${ledger.conversationId}`)
    const reading = page.getByRole('region', { name: 'An earlier conversation with Ledger' })
    const read = reading.getByRole('region', { name: /^Earlier messages/ })
    await pw(read).toHaveCount(3)
    // (Its title, above, is its first message: the transcript is what does not hold it.)
    await pw(read.nth(0)).not.toContainText('zanzibar-quince')
    await pw(reading.getByText('And the moon?')).toBeVisible()
    await read.nth(0).getByRole('button', { name: 'Show them' }).click()
    await pw(read.nth(0)).toContainText('zanzibar-quince')
    expect(await accessibilityProblems(page, 'an earlier conversation in parts')).toEqual([])
    expect(session.problems).toEqual([])
  } finally {
    await removeAgent(ledger.id)
  }
})

test('the timeline at the right of a conversation marks your messages, the days and the earlier parts, goes to the one chosen, and can be hidden', async () => {
  const almanac = await compactedTwice('Almanac')
  try {
    const session = await open({ width: 1280, height: 700 })
    const page = session.page
    await session.go(`/?agent=${almanac.id}`)
    const log = page.getByRole('log', { name: 'Conversation with Almanac' })
    const rail = page.locator('[data-timeline]')
    const timeline = page.getByRole('toolbar', { name: 'Timeline of the conversation' })
    await pw(timeline).toBeVisible()
    // A mark for each thing the conversation marks: your messages, the days, the earlier parts
    // and the summary.
    const marks = timeline.getByRole('button')
    const yours = await log.locator('[data-mark="turn"]').count()
    expect(yours).toBeGreaterThan(5)
    await pw(marks).toHaveCount(await log.locator('[data-mark]').count())
    await pw(timeline.getByRole('button', { name: /^Your message/ })).toHaveCount(yours)
    await pw(timeline.getByRole('button', { name: /^Earlier messages, / })).toHaveCount(2)
    await pw(timeline.getByRole('button', { name: 'Older messages summarized' })).toHaveCount(1)

    // Where a mark of the conversation is among the timeline's, and how far its message is from
    // the top of the view.
    const markOf = (message: Locator) =>
      message.evaluate((element) =>
        Array.from(element.closest('[role="log"]')?.querySelectorAll('[data-mark]') ?? []).indexOf(
          element,
        ),
      )
    const fromTop = async (message: Locator) => {
      const [box, around] = await Promise.all([message.boundingBox(), log.boundingBox()])
      return box && around ? box.y - around.y : Number.NaN
    }
    const left = () => log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
    /** At the top of the view, with the air above it, or as near as the end lets it come. */
    const arrived = async (message: Locator) => {
      const top = await fromTop(message)
      return top >= 0 && (top < 40 || (await left()) < 40)
    }

    // It is the conversation's scroll bar, and the only one: the browser draws none beside it.
    const barOfTheBrowser = () =>
      page.evaluate(`getComputedStyle(document.querySelector('[role="log"]')).scrollbarWidth`)
    expect(await barOfTheBrowser()).toBe('none')
    const way = page.getByRole('button', { name: 'Go to the latest message' })
    const railNow = () => page.evaluate(RAIL) as Promise<Rail>
    const atEnd = await railNow()
    expect(await left()).toBeLessThan(40)
    // At the end the handle is at the end of the rail, as long as the view's share of it all.
    expect(Math.abs(atEnd.handle.bottom - atEnd.bottom)).toBeLessThan(1.5)
    const length = atEnd.handle.bottom - atEnd.handle.top
    expect(
      Math.abs(length / (atEnd.bottom - atEnd.top) - atEnd.view / atEnd.total),
      'the handle is the share of the conversation that is in view',
    ).toBeLessThan(0.01)
    // A press on the rail beside the handle and the marks brings the handle there, by its
    // middle, and the conversation with it.
    const beside = besideTheMarks(atEnd, atEnd.top + length / 2 + 4, atEnd.handle.top - 4)
    await page.getByPlaceholder('Message Almanac').focus()
    const focused = await page.evaluate(FOCUSED_ON)
    // Pointing there says nothing: no mark is under the pointer, and none would be chosen.
    await page.mouse.move(atEnd.x, beside)
    await page.waitForTimeout(150)
    await pw(rail).toHaveText('')
    await page.mouse.click(atEnd.x, beside)
    await pw.poll(async () => Math.abs(middleOf(await railNow()) - beside)).toBeLessThan(2)
    const brought = await railNow()
    expect(
      Math.abs(brought.scrollTop / (brought.total - brought.view) - wayOf(brought)),
      'the conversation has gone as much of its way as the handle of its own',
    ).toBeLessThan(0.01)
    await pw(way).toBeVisible()
    // Away from the end, a press beside the handle takes the conversation there smoothly, as
    // choosing a mark does: it is seen on its way, not only where it went.
    const roomAbove = brought.handle.top - brought.top - length
    const roomBelow = atEnd.handle.top - brought.handle.bottom
    const away =
      roomAbove > roomBelow
        ? besideTheMarks(brought, brought.top + length / 2 + 4, brought.handle.top - 4)
        : besideTheMarks(brought, brought.handle.bottom + 4, atEnd.handle.top - 4)
    await page.evaluate(`(() => {
      const log = document.querySelector('[role="log"]')
      const seen = (window.scrollsSeen = [])
      const done = new AbortController()
      window.seenEnough = () => done.abort()
      log.addEventListener('scroll', () => seen.push(log.scrollTop), { signal: done.signal })
    })()`)
    await page.mouse.click(atEnd.x, away)
    await pw.poll(async () => Math.abs(middleOf(await railNow()) - away)).toBeLessThan(2)
    const onItsWay = (await page.evaluate(
      '(() => { window.seenEnough(); return window.scrollsSeen })()',
    )) as number[]
    expect(new Set(onItsWay).size, 'places the conversation passed on its way').toBeGreaterThan(2)
    // Held, it is dragged: it stays under the pointer, a move at a time. Pressed beside the
    // handle, as it is now, the drag counts from where the press sends the conversation.
    await page.mouse.move(atEnd.x, beside)
    await page.mouse.down()
    for (let step = 1; step <= 6; step++) await page.mouse.move(atEnd.x, beside + step * 4)
    await pw.poll(async () => Math.abs(middleOf(await railNow()) - (beside + 24))).toBeLessThan(2)
    const dragged = await railNow()
    expect(dragged.scrollTop).toBeGreaterThan(brought.scrollTop)
    expect(
      Math.abs(dragged.scrollTop / (dragged.total - dragged.view) - wayOf(dragged)),
    ).toBeLessThan(0.01)
    // Dragged past the end of the rail, it is the end of the conversation, where no way down is
    // offered; let go, it stays.
    await page.mouse.move(atEnd.x, atEnd.bottom + 80, { steps: 4 })
    await pw.poll(left).toBeLessThan(2)
    await pw(way).toHaveCount(0)
    await page.mouse.up()
    expect(await left()).toBeLessThan(2)
    // Neither took the focus from where it was, in the message being written.
    expect(await page.evaluate(FOCUSED_ON)).toBe(focused)
    // The wheel over the bar scrolls the conversation, as over a browser's: over the rail, and
    // over the air the column leaves below it.
    await page.mouse.move(atEnd.x, beside)
    const wheeled = await log.evaluate((el) => el.scrollTop)
    await page.mouse.wheel(0, -150)
    await pw.poll(() => log.evaluate((el) => el.scrollTop)).toBe(wheeled - 150)
    await page.mouse.move(atEnd.x, atEnd.bottom + 6)
    await page.mouse.wheel(0, -50)
    await pw.poll(() => log.evaluate((el) => el.scrollTop)).toBe(wheeled - 200)
    await page.mouse.wheel(0, 400)
    await pw.poll(left).toBeLessThan(2)
    await page.mouse.move(0, 0)
    // A turn elsewhere adds a message of yours and a short answer at the end. Its mark comes
    // no further up than it is: choosing it moves nothing, and the reader has not left the
    // end, so what comes in next is followed.
    const messagesNow = () => log.locator('[data-message]').count()
    const messages = await messagesNow()
    // In a column this narrow a turn's buttons are under the message box, and the view above
    // is that much lower while it runs: the rail is as long as it stays, and each mark where
    // it stays, once the page has heard the turn's end too and Send is back.
    const turnOver = () =>
      pw(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible({ timeout: 10_000 })
    await instance.chat(almanac.id, 'A note for later: the printer wants the files by Friday.')
    await pw.poll(messagesNow, { timeout: 10_000 }).toBe(messages + 2)
    await turnOver()
    await pw.poll(left).toBeLessThan(2)
    await pw(marks).toHaveCount(await log.locator('[data-mark]').count())
    const latest = marks.nth(await markOf(log.locator('[data-mark="turn"]').last()))
    await (await latest.elementHandle())?.waitForElementState('stable')
    const latestAt = await latest.boundingBox()
    if (!latestAt) throw new Error('no mark')
    await page.mouse.click(latestAt.x + latestAt.width / 2, latestAt.y + latestAt.height / 2)
    await page.mouse.move(0, 0)
    await page.waitForTimeout(300)
    expect(await left(), 'the latest message comes no further up').toBeLessThan(2)
    await instance.chat(almanac.id, 'And one more: the cover is approved.')
    await pw.poll(messagesNow, { timeout: 10_000 }).toBe(messages + 4)
    await turnOver()
    await pw.poll(left).toBeLessThan(2)
    await pw(page.getByRole('button', { name: /new messages?$/ })).toHaveCount(0)
    await pw(way).toHaveCount(0)
    // In a window so low that the view's share of the rail is a few pixels, the handle is kept
    // long enough to take hold of, and still goes from one end of the conversation to the other.
    await page.setViewportSize({ width: 1280, height: 420 })
    await pw
      .poll(async () => {
        const low = await railNow()
        return (low.view / low.total) * (low.bottom - low.top)
      })
      .toBeLessThan(12)
    await pw.poll(left).toBeLessThan(2)
    const low = await railNow()
    expect(low.bottom - low.top, 'a rail with room for its handle to move').toBeGreaterThan(60)
    expect(Math.round(low.handle.bottom - low.handle.top)).toBe(24)
    await page.mouse.move(low.x, low.handle.top + 12)
    await page.mouse.down()
    await page.mouse.move(low.x, low.top - 30, { steps: 3 })
    await pw.poll(() => log.evaluate((el) => el.scrollTop)).toBe(0)
    expect(Math.abs((await railNow()).handle.top - low.top)).toBeLessThan(1.5)
    await page.mouse.move(low.x, low.bottom + 30, { steps: 3 })
    await pw.poll(left).toBeLessThan(2)
    expect(Math.abs((await railNow()).handle.bottom - low.bottom)).toBeLessThan(1.5)
    await page.mouse.up()
    await page.mouse.move(0, 0)
    await page.setViewportSize({ width: 1280, height: 700 })
    await pw.poll(left).toBeLessThan(40)

    // Pointing at a mark says which message it is; choosing it goes there, from the end at once.
    const third = log.locator('[data-mark="turn"]').nth(2)
    const words = (await third.locator('[data-mark-text]').innerText()).split('\n')[0] ?? ''
    expect(words.length).toBeGreaterThan(10)
    const thirdMark = marks.nth(await markOf(third))
    const at = await thirdMark.boundingBox()
    if (!at) throw new Error('no mark')
    expect(await left()).toBeLessThan(40)
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await pw(rail).toContainText(words)
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
    await pw.poll(() => arrived(third), { timeout: 5_000 }).toBe(true)
    await page.mouse.move(0, 0)
    await pw(rail).not.toContainText(words)
    // The message is in view now, so its mark is under the handle. A press that leaves the
    // mark has the handle, and chooses nothing when it is let go: the conversation goes down
    // with it, and stays.
    expect((await railNow()).handle.top).toBeLessThan(at.y + at.height / 2)
    const chosen = await log.evaluate((el) => el.scrollTop)
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await page.mouse.down()
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2 + 30, { steps: 5 })
    await pw.poll(() => log.evaluate((el) => el.scrollTop)).toBeGreaterThan(chosen + 20)
    await page.mouse.up()
    const letGo = await log.evaluate((el) => el.scrollTop)
    await page.waitForTimeout(400)
    expect(await log.evaluate((el) => el.scrollTop)).toBe(letGo)
    // Let go on the mark it came down on, it is a choice of it, as before.
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
    await pw.poll(() => arrived(third), { timeout: 5_000 }).toBe(true)
    await page.mouse.move(0, 0)

    // By keyboard: the Tab key stops at the mark last chosen, the arrows go from mark to mark,
    // and a mark that has the focus says what it is.
    await pw(timeline.locator('button[tabindex="0"]')).toHaveCount(1)
    await pw(timeline.locator('button[tabindex="0"]')).toHaveAccessibleName(
      await thirdMark.getAttribute('aria-label').then((name) => name ?? ''),
    )
    await thirdMark.focus()
    await pw(rail).toContainText(words)
    const fifth = log.locator('[data-mark="turn"]').nth(4)
    const fifthMark = marks.nth(await markOf(fifth))
    const steps = (await markOf(fifth)) - (await markOf(third))
    for (let step = 0; step < steps; step++) await page.keyboard.press('ArrowDown')
    expect(await page.evaluate(FOCUSED_ON)).toBe(await fifthMark.getAttribute('aria-label'))
    const focus = (await page.evaluate(FOCUSED)) as { marked: boolean } | null
    expect(focus?.marked, 'the mark with the focus shows it').toBe(true)
    await page.keyboard.press('Enter')
    await pw.poll(() => arrived(fifth), { timeout: 5_000 }).toBe(true)
    await page.keyboard.press('Home')
    expect(await page.evaluate(FOCUSED_ON)).toMatch(/^Earlier messages, /)
    expect(await accessibilityProblems(page, 'a conversation with its timeline')).toEqual([])

    // An earlier part that is shown has its messages on the timeline too.
    await log.evaluate((el) => {
      el.scrollTop = 0
    })
    const part = log.getByRole('region', { name: /^Earlier messages/ }).nth(1)
    await part.getByRole('button', { name: 'Show them' }).click()
    await pw(part.locator('[data-mark="turn"]').first()).toBeVisible()
    await pw(marks).toHaveCount(await log.locator('[data-mark]').count())
    expect(await log.locator('[data-mark="turn"]').count()).toBeGreaterThan(yours)

    // Hidden from the conversation menu, for this browser: a reload does not bring it back.
    const menu = page.getByRole('button', { name: /conversations$/i })
    const item = page.getByRole('menuitemcheckbox', { name: 'Timeline' })
    await menu.click()
    await pw(item).toHaveAttribute('aria-checked', 'true')
    await item.click()
    await pw(rail).toHaveCount(0)
    // Without its timeline the conversation has the browser's bar again.
    expect(await barOfTheBrowser()).toBe('auto')
    const kept = async () =>
      (await session.context.cookies()).find((cookie) => cookie.name === 'bz_timeline')?.value
    expect(await kept()).toBe('off')
    await page.reload()
    await pw(page.getByPlaceholder('Message Almanac')).toBeVisible()
    await pw(rail).toHaveCount(0)
    await menu.click()
    await pw(item).toHaveAttribute('aria-checked', 'false')
    await item.click()
    await pw(timeline).toBeVisible()
    expect(await kept()).toBe('on')

    // A phone has no room for it; a conversation that fits its view has nowhere to go.
    await page.setViewportSize({ width: 390, height: 844 })
    await pw(rail).toBeHidden()
    expect(await barOfTheBrowser(), 'a phone scrolls with the bar of its browser').toBe('auto')
    await page.setViewportSize({ width: 1280, height: 700 })
    await pw(timeline).toBeVisible()
    await instance.api(`/api/agents/${almanac.id}/conversations`, { body: {} })
    await session.go(`/?agent=${almanac.id}`)
    await pw(page.getByText('Say what you need.')).toBeVisible()
    await pw(timeline).toHaveCount(0)
    // The earlier conversation, read: it has its timeline too.
    await session.go(`/?agent=${almanac.id}&conversation=${almanac.conversationId}`)
    await pw(timeline).toBeVisible()
    await pw(timeline.getByRole('button', { name: /^Earlier messages, / })).toHaveCount(2)
    expect(session.problems).toEqual([])
  } finally {
    await removeAgent(almanac.id)
  }
})

test('the bar above a conversation keeps every control whole with long names, at every width', async () => {
  await instance.api('/api/teams', { body: { id: 'planning', name: 'Business Planning Office' } })
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name: 'Business Plan Coordinator', teamId: 'planning' },
  })
  try {
    await instance.api(`/api/agents/${agent.id}/conversations`, {
      body: { title: 'Kickoff: market research and the first investor deck' },
    })
    const session = await open()
    const page = session.page
    // Beside the side panel at laptop and desktop widths, the list at its usual width and as wide
    // as it goes; without the panel; on a tablet and on a phone.
    for (const [width, panel, rail] of [
      [1280, true, 18],
      [1280, true, 32],
      [1366, true, 18],
      [1440, true, 18],
      [1536, true, 26],
      [1920, true, 32],
      [1280, false, 18],
      [1024, false, 18],
      [820, false, 18],
      [390, false, 18],
    ] as const) {
      const at = `width ${width}, list ${rail}rem${panel ? ', panel' : ''}`
      await session.context.addCookies([
        { name: 'bz_rail_width', value: String(rail), domain: '127.0.0.1', path: '/' },
      ])
      await page.setViewportSize({ width, height: width < 600 ? 844 : 900 })
      await session.go(`/?agent=${agent.id}${panel ? '&panel=agent' : ''}`)
      const name = page.getByRole('heading', { name: 'Business Plan Coordinator', level: 1 })
      await pw(name, at).toBeVisible()
      // The bar is the heading's grandparent: the Agent and its Team are one group in it.
      const bar = name.locator('xpath=../..')
      const sizes = await bar.evaluate((element) => {
        const box = element.getBoundingClientRect()
        const controls = [...element.querySelectorAll('a, button')].map((control) => {
          const own = control.getBoundingClientRect()
          const text = control.querySelector('span.truncate') ?? control
          const label = control.getAttribute('aria-label') ?? control.textContent ?? ''
          // Whether the control is what shows at its own middle: nothing covers or clips it.
          const middle = element.ownerDocument.elementFromPoint(
            own.x + own.width / 2,
            own.y + own.height / 2,
          )
          return {
            label,
            hidden: own.width === 0,
            inside: own.left >= box.left - 0.5 && own.right <= box.right + 0.5,
            onTop: !!middle && control.contains(middle),
            textWidth: text.clientWidth,
            whole: text.scrollWidth <= text.clientWidth + 1,
          }
        })
        const heading = element.querySelector('h1')
        return { controls, name: heading?.clientWidth ?? 0 }
      })
      const shown = sizes.controls.filter((control) => !control.hidden)
      for (const control of shown) {
        expect(control.inside, `${control.label} is in the bar at ${at}`).toBe(true)
        expect(control.onTop, `${control.label} is not covered at ${at}`).toBe(true)
      }
      const find = (pattern: RegExp) => shown.find((control) => pattern.test(control.label))
      // The panel button is there whole; the Team, the model and the conversation each show some
      // of their names, never an empty pill; the model shows whole.
      expect(find(/side panel/), `the panel button at ${at}`).toBeTruthy()
      const team = find(/^Business Planning Office$/)
      expect(team?.textWidth ?? 0, `the Team's name at ${at}`).toBeGreaterThanOrEqual(24)
      const menu = find(/conversations$/)
      expect(menu?.textWidth ?? 0, `the conversation's title at ${at}`).toBeGreaterThanOrEqual(48)
      const model = find(/^paper-coder-32b/)
      if (width >= 640) expect(model?.whole, `the model's name at ${at}`).toBe(true)
      expect(sizes.name, `the Agent's name at ${at}`).toBeGreaterThanOrEqual(80)
    }
    expect(session.problems).toEqual([])
  } finally {
    await instance.api(`/api/agents/${agent.id}`, { method: 'DELETE' }).catch(() => {})
    await instance.api('/api/teams/planning', { method: 'DELETE' }).catch(() => {})
  }
})

test('a conversation whose next turn would fill the window is summarized right after a turn: the page says so, and what is sent meanwhile waits for it', async () => {
  // Long enough to be worth a summary: Pi keeps the latest messages as they are, and these
  // are each more than it keeps.
  const ledger = 'The ledger has one more line to add to the count. '.repeat(800)
  await withWriter('Auditor', async ({ session, page, log, say }) => {
    const divider = log.getByText(/Older messages summarized to make room/)
    const summarizing = page.getByText('Auditor is working: summarizing the conversation')
    const stop = page.getByRole('button', { name: 'Stop response' })
    await say(`Take stock of the first half. ${ledger}`)
    await pw(log).toContainText('The first half is counted.', { timeout: 20_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    // A third of the window is used, and the turns are short of the rest: nothing is summarized.
    await page.waitForTimeout(1500)
    await pw(divider).toHaveCount(0)
    await pw(summarizing).toHaveCount(0)
    await pw(stop).toHaveCount(0)

    await say(`Take stock of the second half. ${ledger}`)
    await pw(log).toContainText('The second half is counted.', { timeout: 20_000 })
    // Two thirds are used and a turn took a third: the next one would get to the end. Its
    // summary is made now, and the Agent is at work on it meanwhile: the page says so and
    // offers to stop it, while no reply is being written.
    await pw(summarizing).toBeVisible({ timeout: 20_000 })
    await pw(stop).toBeVisible()
    await pw(log).toHaveAttribute('aria-busy', 'false')
    await pw(divider).toHaveCount(0)
    // What is sent meanwhile waits behind it, as behind a turn.
    await page.getByPlaceholder('Message Auditor').fill('And what does the year come to?')
    await page.getByRole('button', { name: 'Queue follow-up' }).click()
    const waiting = page.getByRole('region', { name: 'Follow-up queue' })
    await pw(waiting).toContainText('And what does the year come to?')

    // The summary joins the conversation, which the page shows without being asked, and what
    // waited is answered from it.
    await pw(divider).toBeVisible({ timeout: 30_000 })
    await pw(divider).toContainText('22k tokens')
    await pw(log).toContainText('The year comes to twelve good months.', { timeout: 30_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    // What was kept is still there, under the line that stands for the summarized part.
    await pw(log).toContainText('The second half is counted.')
    await pw(summarizing).toHaveCount(0)
    await pw(stop).toHaveCount(0)
    await pw(divider).toHaveCount(1)
    // One summary was asked for, and it is in the conversation once.
    const agent = new URL(page.url()).searchParams.get('agent') ?? ''
    const { compactions } = await instance.api<{ compactions: Array<{ tokensBefore: number }> }>(
      `/api/agents/${agent}/sessions/messages`,
    )
    expect(compactions).toHaveLength(1)
    expect(session.problems).toEqual([])
  })
})
