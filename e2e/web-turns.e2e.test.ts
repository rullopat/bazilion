// A turn while it runs, wherever it was started: the reply as far as it is written on every page
// (BAZ-160), a message told to the working Agent (BAZ-159), and what waits for an answer through a
// restart, after which the turn goes on by itself (BAZ-161, BAZ-162).

import { expect as pw } from '@playwright/test'
import { expect, test } from 'vitest'
import { ids, instance, MINUTES, open, startWeb, withWriter } from './web.ts'

startWeb()

/** The numbers of the minutes a page shows, in the order it shows them. */
const MINUTES_SHOWN = `Array.from(
  document.querySelectorAll('[role="log"] p'),
  (line) => /^Minute (\\d+): nothing to report here\\.$/.exec(line.textContent ?? '')?.[1],
).filter(Boolean).map(Number)`
const EVERY_MINUTE = Array.from({ length: MINUTES }, (_, index) => index + 1)

test('a reply being written is on a second page as far as it is written, and to its end on both', async () => {
  await withWriter('Minute taker', async ({ session, page, log, say }) => {
    // Another device, on another Agent meanwhile.
    const other = await open()
    await other.go(`/?agent=${ids.sage}`)
    await say('Read the minutes aloud.')
    await pw(log).toContainText('Minute 12: nothing to report here.', { timeout: 20_000 })

    // It opens the conversation in the middle of the reply: what is written so far is there at
    // once, and the page says the Agent works.
    await other.go(new URL(page.url()).pathname + new URL(page.url()).search)
    const second = other.page.getByRole('log', { name: 'Conversation with Minute taker' })
    await pw(second).toContainText('Minute 12: nothing to report here.', { timeout: 10_000 })
    await pw(second).toHaveAttribute('aria-busy', 'true')
    await pw(other.page.getByRole('button', { name: 'Stop response' })).toBeVisible()
    const joinedAt = ((await other.page.evaluate(MINUTES_SHOWN)) as number[]).length
    expect(joinedAt).toBeGreaterThanOrEqual(12)
    expect(joinedAt).toBeLessThan(MINUTES)
    await pw(second).not.toContainText('That was the last minute.')
    // The reader's own message is there too, once.
    await pw(second.getByText('Read the minutes aloud.', { exact: true })).toHaveCount(1)

    // And it goes on being written there, line by line, as on the page that asked.
    await pw
      .poll(async () => ((await other.page.evaluate(MINUTES_SHOWN)) as number[]).length, {
        timeout: 20_000,
      })
      .toBeGreaterThan(joinedAt + 10)

    // To its end, on both: every line once, in order, and nobody works any more.
    for (const reader of [log, second]) {
      await pw(reader).toContainText('That was the last minute.', { timeout: 60_000 })
      await pw(reader).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    }
    expect(await page.evaluate(MINUTES_SHOWN)).toEqual(EVERY_MINUTE)
    expect(await other.page.evaluate(MINUTES_SHOWN)).toEqual(EVERY_MINUTE)
    await pw(other.page.getByRole('button', { name: 'Stop response' })).toHaveCount(0)

    // Opened again, the conversation is what both pages showed.
    await other.go(new URL(page.url()).pathname + new URL(page.url()).search)
    await pw(second).toContainText('That was the last minute.', { timeout: 10_000 })
    expect(await other.page.evaluate(MINUTES_SHOWN)).toEqual(EVERY_MINUTE)
    expect(session.problems).toEqual([])
    expect(other.problems).toEqual([])
  })
})

test('a turn started elsewhere is written on the open page as it goes, and Stop there ends it', async () => {
  await withWriter('Listener', async ({ session, page, log }) => {
    // As a turn started from the terminal does.
    let ended = false
    const turn = instance
      .chat(new URL(page.url()).searchParams.get('agent') ?? '', 'Read the minutes aloud.')
      .then((frames) => {
        ended = true
        return frames
      })
    await pw(log).toContainText('Minute 8: nothing to report here.', { timeout: 20_000 })
    await pw(log).toHaveAttribute('aria-busy', 'true')
    // The message it answers is there, and the reply is short of its end.
    await pw(log.getByText('Read the minutes aloud.', { exact: true })).toHaveCount(1)
    await pw(log).not.toContainText('That was the last minute.')
    expect(ended).toBe(false)

    await page.getByRole('button', { name: 'Stop response' }).click()
    // The terminal's turn ends, told that it was stopped, and the page keeps what was written
    // until then.
    expect(await turn).toContain('"error":"cancelled"')
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    const kept = (await page.evaluate(MINUTES_SHOWN)) as number[]
    expect(kept.length).toBeGreaterThanOrEqual(8)
    expect(kept.length).toBeLessThan(MINUTES)
    expect(kept).toEqual(EVERY_MINUTE.slice(0, kept.length))
    await pw(log).not.toContainText('That was the last minute.')
    expect(session.problems).toEqual([])
  })
})

test('what is sent while the Agent works is told to it at once: it waits in sight, is read after a step, and is no follow-up', async () => {
  await withWriter('Bookkeeper', async ({ session, page, log, say }) => {
    const other = await open()
    await other.go(new URL(page.url()).pathname + new URL(page.url()).search)
    const second = other.page.getByRole('log', { name: 'Conversation with Bookkeeper' })

    await say('File the receipts one by one.')
    await pw(log).toHaveAttribute('aria-busy', 'true', { timeout: 10_000 })
    // While it works, Send tells it now, and a second button keeps the message for afterwards.
    const tell = page.getByRole('button', { name: 'Tell now' })
    await pw(tell).toBeVisible({ timeout: 10_000 })
    await pw(page.getByRole('button', { name: 'Queue follow-up' })).toBeVisible()
    await pw(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0)

    await page.getByPlaceholder('Message Bookkeeper').fill('Leave the rest for Monday.')
    await tell.click()
    // It is in the conversation at once, on this page and on the other, and nothing is queued.
    const told = (reader: typeof log) =>
      reader.getByText('Leave the rest for Monday.', { exact: true })
    await pw(told(log)).toHaveCount(1, { timeout: 10_000 })
    await pw(told(second)).toHaveCount(1, { timeout: 10_000 })
    await pw(page.getByRole('region', { name: 'Follow-up queue' })).toHaveCount(0)
    await pw(page.getByPlaceholder('Message Bookkeeper')).toHaveValue('')

    // The Agent reads it after the step it was at, and answers it: the other receipts stay.
    for (const reader of [log, second]) {
      await pw(reader).toContainText('Stopped there: the rest waits until Monday.', {
        timeout: 30_000,
      })
      await pw(reader).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
      await pw(reader.locator('[data-told="waiting"]')).toHaveCount(0)
      await pw(reader).not.toContainText('All twelve receipts are filed.')
      await pw(told(reader)).toHaveCount(1)
    }
    await pw(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible()
    await pw(page.getByRole('region', { name: 'Follow-up queue' })).toHaveCount(0)

    // It stands where the Agent read it: after its first message and before the answer to it,
    // live and when the conversation is opened again.
    const ORDER = `(() => {
      const text = document.querySelector('[role="log"]').innerText
      return [
        'File the receipts one by one.',
        'Leave the rest for Monday.',
        'Stopped there: the rest waits until Monday.',
      ].map((words) => text.indexOf(words))
    })()`
    const ordered = (places: number[]) =>
      places.every(
        (place, index) => place >= 0 && (index === 0 || place > (places[index - 1] ?? 0)),
      )
    expect(ordered((await page.evaluate(ORDER)) as number[])).toBe(true)
    expect(ordered((await other.page.evaluate(ORDER)) as number[])).toBe(true)
    await session.go(new URL(page.url()).pathname + new URL(page.url()).search)
    await pw(log).toContainText('Stopped there: the rest waits until Monday.', { timeout: 10_000 })
    expect(ordered((await page.evaluate(ORDER)) as number[])).toBe(true)
    await pw(told(log)).toHaveCount(1)
    // Its mark is on the timeline now, as for any message of the reader's.
    await pw(log.locator('[data-mark="turn"]')).toHaveCount(2)
    expect(session.problems).toEqual([])
    expect(other.problems).toEqual([])
  })
})

/**
 * The message box's height, and the height its text needs at the width the box has now: read on
 * a copy of it, sized as the box is sized and held to the same least and most, so that the box
 * itself is left as it is. Run in the page.
 */
const BOX_AND_ITS_TEXT = `(() => {
  const field = document.querySelector('textarea[data-composer]')
  const copy = field.cloneNode(true)
  copy.removeAttribute('data-composer')
  copy.value = field.value
  Object.assign(copy.style, {
    position: 'absolute',
    visibility: 'hidden',
    height: 'auto',
    width: field.offsetWidth + 'px',
  })
  field.parentElement.append(copy)
  copy.style.height = copy.scrollHeight + 'px'
  const needs = copy.offsetHeight
  copy.remove()
  return { has: field.offsetHeight, needs }
})()`

test('the message box keeps its room beside a running turn’s buttons, and is as tall as its text needs at the width it has', async () => {
  await withWriter(
    'Drafter',
    async ({ session, page, say }) => {
      const agent = new URL(page.url()).searchParams.get('agent')
      await session.go(`/?agent=${agent}&panel=team`)
      const field = page.getByPlaceholder('Message Drafter')
      const box = async (of: typeof field) => {
        const found = await of.boundingBox()
        if (!found) throw new Error('not drawn')
        return found
      }
      const height = async () => Math.round((await box(field)).height)
      const width = async () => Math.round((await box(field)).width)
      /** Whether a button of the row stands under the field, and not beside it. */
      const under = async (name: string) =>
        (await box(page.getByRole('button', { name, exact: true }))).y >=
        (await box(field)).y + (await box(field)).height
      /** How much taller the box is than its text needs at the width it has: 0 when it fits. */
      const spare = async () => {
        const { has, needs } = (await page.evaluate(BOX_AND_ITS_TEXT)) as {
          has: number
          needs: number
        }
        return has - needs
      }
      const draft =
        'And compare the yearly plans too, please: what each costs for a team of five, and what is left out of the cheapest one.'

      // Nobody works, the side panel is open: one row, Send beside the field.
      await pw(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible()
      expect(await under('Send')).toBe(false)
      const beside = await width()
      const oneLine = await height()
      expect(await spare()).toBe(0)

      // A turn brings three buttons. In a column this narrow they would leave the field a few
      // words: they go under it, and the field has the row.
      await say('Find out what our competitors charge.')
      await pw(page.getByRole('button', { name: 'Stop response' })).toBeVisible({ timeout: 10_000 })
      for (const name of ['Tell now', 'Queue follow-up', 'Stop response']) {
        expect(await under(name), `${name} under the field`).toBe(true)
      }
      const alone = await width()
      expect(alone).toBeGreaterThan(beside)
      expect(await height()).toBe(oneLine)

      // What is written meanwhile takes the lines it needs there.
      await field.fill(draft)
      const whileItRuns = await height()
      expect(whileItRuns).toBeGreaterThan(oneLine)
      expect(await spare()).toBe(0)

      // The turn ends with the draft still there: Send is beside a narrower field again, and the
      // field is as tall as that text needs at that width, with no key typed. (How wide goes by
      // the meter beside Send too, whose figures a turn changes.)
      await page.getByRole('button', { name: 'Stop response' }).click()
      await pw(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible({
        timeout: 10_000,
      })
      await pw.poll(width).toBeLessThan(alone)
      expect(await under('Send')).toBe(false)
      await pw.poll(height).toBeGreaterThan(whileItRuns)
      await pw.poll(spare).toBe(0)
      const narrow = await height()

      // The side panel closes: the field has twice the width, and gives back the lines it no
      // longer needs. Open again, it takes them back.
      await page.getByRole('link', { name: 'Hide the side panel' }).click()
      await pw.poll(width).toBeGreaterThan(beside * 2)
      await pw.poll(height).toBeLessThan(narrow)
      await pw.poll(spare).toBe(0)
      const wide = await height()
      await page.getByRole('link', { name: 'Show the side panel' }).click()
      await pw.poll(width).toBeLessThan(alone)
      await pw.poll(height).toBeGreaterThan(wide)
      await pw.poll(spare).toBe(0)

      // With room for everything, a turn's buttons stay beside the field, as Send does.
      await page.getByRole('link', { name: 'Hide the side panel' }).click()
      await pw.poll(height).toBe(wide)
      await field.fill('')
      await say('Find out what our competitors charge.')
      await pw(page.getByRole('button', { name: 'Stop response' })).toBeVisible({ timeout: 10_000 })
      for (const name of ['Tell now', 'Queue follow-up', 'Stop response']) {
        expect(await under(name), `${name} beside the field`).toBe(false)
      }
      expect(await height()).toBe(oneLine)
      expect(await spare()).toBe(0)
      expect(session.problems).toEqual([])
    },
    { width: 1280, height: 800 },
  )
})

test('a command that waits to be allowed is still asked after a restart, and allowed, its turn goes on by itself', async () => {
  await instance.api('/api/config/fields/BAZILION_BASH_APPROVAL', {
    method: 'PUT',
    body: { value: 'ask' },
  })
  try {
    await withWriter('Counter', async ({ session, page, log, say }) => {
      await say("Count the shell's variables.")
      const card = page.getByRole('region', { name: 'Shell command approval' })
      await pw(card).toBeVisible({ timeout: 15_000 })
      await pw(card).toContainText('env | wc -l')
      // It waits as long as it takes: nothing says when it would end.
      await pw(card).not.toContainText(/expire|minutes? left|seconds? left/i)

      // Bazilion is stopped and started again, as for an update, with the page open.
      await instance.restart()
      // Requests failed while it was away, as they should; the page itself did not.
      const away = session.problems.length
      expect(session.problems.filter((problem) => problem.startsWith('page error'))).toEqual([])
      // The question is still there, in the conversation and under Attention, and the Agent
      // is held for its answer: on the page that stayed open, and on one opened now.
      await pw(card).toBeVisible({ timeout: 20_000 })
      await pw(card).toContainText('env | wc -l')
      await pw(card.getByRole('button', { name: 'Allow once' })).toBeEnabled({ timeout: 20_000 })
      // Nothing is written meanwhile, and Stop is there for whoever would rather end it.
      await pw(log).toHaveAttribute('aria-busy', 'false')
      await pw(page.getByRole('button', { name: 'Stop response' })).toBeVisible({ timeout: 20_000 })
      const other = await open()
      await other.go(new URL(page.url()).pathname + new URL(page.url()).search, 1500)
      const there = other.page.getByRole('region', { name: 'Shell command approval' })
      await pw(there).toBeVisible({ timeout: 20_000 })
      await pw(there).toContainText('env | wc -l')
      await pw(other.page.getByRole('button', { name: 'Stop response' })).toBeVisible()
      await pw(log).not.toContainText('Counted the variables.')
      const waiting = await instance.api<{ items: Array<{ kind: string; summary?: string }> }>(
        '/api/attention',
      )
      expect(waiting.items.map((item) => item.kind)).toContain('command_approval')

      await card.getByRole('button', { name: 'Allow once' }).click()
      // The turn goes on from where it was cut: the conversation says that Bazilion started
      // again, and the command, done again, runs without asking a second time.
      await pw(log).toContainText('Counted the variables.', { timeout: 30_000 })
      await pw(log).toContainText('Bazilion started again')
      await pw(card).toHaveCount(0, { timeout: 10_000 })
      await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
      await pw(log.getByText("Count the shell's variables.", { exact: true })).toHaveCount(1)
      // On the other page too: the card goes, and the reply comes.
      await pw(there).toHaveCount(0, { timeout: 10_000 })
      await pw(other.page.getByRole('log', { name: 'Conversation with Counter' })).toContainText(
        'Counted the variables.',
        { timeout: 20_000 },
      )
      const after = await instance.api<{ items: Array<{ kind: string }> }>('/api/attention')
      expect(after.items.map((item) => item.kind)).not.toContain('command_approval')
      // Nothing failed once Bazilion was back.
      expect(session.problems.slice(away)).toEqual([])
      expect(other.problems).toEqual([])
    })
  } finally {
    await instance.api('/api/config/fields/BAZILION_BASH_APPROVAL', { method: 'DELETE' })
  }
})

test('Setup → System says when long conversations are summarized, and the switch is saved at once', async () => {
  const session = await open()
  await session.go('/config/system')
  const line = session.page.getByRole('link', { name: /Long conversations/ })
  await pw(line).toContainText('Ahead of time')
  await pw(line).toContainText('Summarized between turns, before the window fills.')
  await line.click()
  await pw(session.page).toHaveURL(/open=conversations/)
  const card = session.page.getByRole('region', { name: 'Long conversations' })
  const ahead = card.getByRole('switch', { name: 'Summarize ahead of time' })
  await pw(ahead).toBeChecked()
  try {
    await ahead.click()
    await pw(ahead).not.toBeChecked({ timeout: 10_000 })
    await pw(card).toContainText('When full')
    const read = async () =>
      (
        await instance.api<{
          system: Array<{ id: string; fields: Array<{ envVar: string; effective: string }> }>
        }>('/api/config/tools')
      ).system
        .find((entry) => entry.id === 'conversations')
        ?.fields.find((field) => field.envVar === 'BAZILION_SUMMARIES_AHEAD')?.effective
    expect(await read()).toBe('false')
    // The list says so too.
    await session.go('/config/system')
    await pw(line).toContainText('When full')
    await pw(line).toContainText('Summarized when a turn fills the model’s window.')
    await session.go('/config/system?open=conversations')
    await ahead.click()
    await pw(ahead).toBeChecked({ timeout: 10_000 })
    expect(await read()).toBe('true')
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/fields/BAZILION_SUMMARIES_AHEAD', { method: 'DELETE' })
  }
})
