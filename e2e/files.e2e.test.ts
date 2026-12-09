// Files shown as what they are (BAZ-129), in a real browser on the built package: what an Agent
// delivers (a PDF, an SVG, a Markdown file, a video this browser cannot play), a PDF you send, and
// a path an Agent names in its reply. A test fails on any page error, console error or failed
// request, so a picture a Markdown file names by a path, which must not be fetched, would fail it.
// Last, many PDFs in Files: only those in sight are drawn.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect as pw } from '@playwright/test'
import type { Browser, Locator } from 'playwright'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { accessibilityProblems } from './accessibility.ts'
import { closeBrowser, launchBrowser, type Session, signIn } from './browser.ts'
import { connectStandIn, type Instance, startInstance } from './instance.ts'
import { type ModelServer, startModelServer } from './model-server.ts'
import { pdfOf } from './pdf.ts'

const MODEL = 'paper-reader-8b'
const TEAM = 'paper'
const MANY = 40
const many = Array.from(
  { length: MANY },
  (_, n) => `stack/report-${String(n + 1).padStart(2, '0')}.pdf`,
)

let model: ModelServer
let instance: Instance
let browser: Browser
let reader: string
let shelf: string
const sessions: Session[] = []

beforeAll(async () => {
  model = await startModelServer(
    [
      {
        match: /deliver the files/,
        steps: () => [
          {
            tools: ['files/q3.pdf', 'files/logo.svg', 'files/notes.md', 'files/talk.avi'].map(
              (path) => ({ name: 'deliver_file', args: { path } }),
            ),
          },
          { text: 'Delivered the report, the logo, the notes and the talk.' },
        ],
      },
      {
        match: /where is the report/,
        steps: () => [
          {
            text: 'It is at `files/q3.pdf`, and the summary is in [the notes](files/notes.md). I could not find files/missing.txt, nor files/q3.pdf.bak.',
          },
        ],
      },
      { match: /read what I sent/, steps: () => [{ text: 'I read it.' }] },
      {
        match: /deliver the stack/,
        steps: () => [
          { tools: many.map((path) => ({ name: 'deliver_file', args: { path } })) },
          { text: 'Delivered the stack.' },
        ],
      },
    ],
    { model: MODEL },
  )
  instance = await startInstance({ modelUrl: model.url })
  browser = await launchBrowser()
  await connectStandIn(instance, MODEL)
  await instance.api('/api/teams', { body: { id: TEAM, name: 'Paper' } })
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name: 'Reader', teamId: TEAM },
  })
  reader = agent.id
  const files = join(instance.home, 'teams', TEAM, 'files')
  mkdirSync(files, { recursive: true })
  writeFileSync(join(files, 'q3.pdf'), pdfOf(['Quarterly report', 'Revenue', 'Outlook']))
  writeFileSync(
    join(files, 'logo.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" onload="alert(1)"><rect width="120" height="60" fill="#3a6"/></svg>',
  )
  writeFileSync(
    join(files, 'notes.md'),
    [
      '# Launch notes',
      'The **launch** is on track.',
      '![The revenue chart](chart.png)',
      // Every other way a text can name a picture to load, or restyle the page: none of them is
      // fetched (a request for one would fail the test with its 404), nor kept.
      '![](figures/no-words.png)',
      '<img srcset="/never-fetched-1.png 1x" alt="A picture by its sizes">',
      '<video poster="/never-fetched-2.png"></video>',
      '<table><tr><td background="/never-fetched-3.png">A cell</td></tr></table>',
      '<p style="background: url(/never-fetched-4.png)">A styled line</p>',
      '<style>body { background: url(/never-fetched-5.png); display: none }</style>',
      '- Ship\n- Tell',
    ].join('\n\n'),
  )
  // Bytes no browser plays as a video: an AVI file is not a format Chrome knows.
  writeFileSync(join(files, 'talk.avi'), Buffer.alloc(4096, 1))
  const stack = join(instance.home, 'teams', TEAM, 'stack')
  mkdirSync(stack)
  for (const [n, path] of many.entries())
    writeFileSync(join(instance.home, 'teams', TEAM, path), pdfOf([`Report ${n + 1}`]))
  shelf = mkdtempSync(join(tmpdir(), 'bazilion-sent-'))
})

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()))
})

afterAll(async () => {
  await instance?.stop()
  await model?.close()
  await closeBrowser(browser)
  if (shelf) rmSync(shelf, { recursive: true, force: true })
})

/** Wait for what fades or moves to end: a check of colours reads them where they end. */
const settled = (session: Session) =>
  session.page.evaluate(
    // A cancelled animation rejects its `finished`: it is over all the same.
    `Promise.allSettled(document.getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map((animation) => animation.finished))`,
  )

async function open(): Promise<Session> {
  const session = await signIn(browser, instance, { width: 1440, height: 900 })
  sessions.push(session)
  return session
}

test('what an Agent delivers shows as what it is in the chat, and opens in the viewer', async () => {
  await instance.chat(reader, 'deliver the files')
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${reader}&panel=none`)
  const log = page.getByRole('log', { name: 'Conversation with Reader' })
  await pw(log).toContainText('Delivered the report')

  // A PDF by its first page, drawn by pdf.js; the viewer pages and zooms.
  await pw(log.locator('img[data-pdf-page="1"]')).toHaveCount(1, {
    timeout: 15_000,
  })
  await log.getByRole('link', { name: 'Open q3.pdf' }).first().click()
  const viewer = page.getByRole('dialog', { name: 'q3.pdf' })
  await pw(viewer.getByText('Page 1 of 3')).toBeVisible({ timeout: 15_000 })
  await pw(viewer.getByRole('img', { name: 'Page 1' })).toBeVisible()
  await viewer.getByRole('button', { name: 'Zoom in' }).click()
  await pw(viewer.getByRole('button', { name: /^125%/ })).toBeVisible()
  await viewer.getByRole('button', { name: 'Next page' }).click()
  await pw(viewer.getByText('Page 2 of 3')).toBeVisible()
  await pw(viewer.getByRole('link', { name: 'Download' })).toHaveAttribute('href', /\/download$/)
  await settled(session)
  expect(await accessibilityProblems(page, 'the viewer of a PDF')).toEqual([])
  await page.keyboard.press('Escape')
  await pw(viewer).toHaveCount(0)

  // An SVG as an image: drawn, and its script never runs (an alert would fail the test).
  const logo = log.getByRole('img', { name: 'logo.svg' })
  await pw(logo).toBeVisible()
  await pw
    .poll(() => logo.evaluate((image) => (image as { naturalWidth: number }).naturalWidth))
    .toBe(120)

  // Markdown rendered, a picture it names by a path shown by its words, with a Source switch.
  await log.getByRole('link', { name: 'Open notes.md' }).first().click()
  const notes = page.getByRole('dialog', { name: 'notes.md' })
  await pw(notes.getByRole('heading', { name: 'Launch notes' })).toBeVisible()
  await pw(notes.locator('.md-picture-words')).toHaveText([
    'The revenue chart',
    'no-words.png',
    'A picture by its sizes',
  ])
  await pw(
    notes.locator('img, video, style, [style], [srcset], [poster], [background]'),
  ).toHaveCount(0)
  await pw(notes.getByText('A styled line')).toBeVisible()
  // It says how it is shown: the preview first, then its source (the switch said Source either way).
  const preview = notes.getByRole('button', { name: 'Preview' })
  const source = notes.getByRole('button', { name: 'Source' })
  await pw(preview).toHaveAttribute('aria-pressed', 'true')
  await pw(source).toHaveAttribute('aria-pressed', 'false')
  await source.click()
  await pw(source).toHaveAttribute('aria-pressed', 'true')
  await pw(preview).toHaveAttribute('aria-pressed', 'false')
  await pw(notes.locator('pre')).toContainText('![The revenue chart](chart.png)')
  await settled(session)
  expect(await accessibilityProblems(page, 'the viewer of a Markdown file')).toEqual([])
  await page.keyboard.press('Escape')

  // A video this browser cannot play says so and offers the file.
  const cannot = log.getByText('This browser cannot play this Video file.')
  await pw(cannot).toBeVisible()
  await pw(cannot.getByRole('link', { name: 'Download it' })).toHaveAttribute(
    'href',
    /\/api\/results\/[^/]+\/download$/,
  )
  expect(session.problems).toEqual([])
})

test('a PDF you send is a tile in your message that opens in the viewer and downloads again', async () => {
  const sent = join(shelf, 'brief.pdf')
  writeFileSync(sent, pdfOf(['A brief for Reader']))
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${reader}&panel=none`)
  const log = page.getByRole('log', { name: 'Conversation with Reader' })
  await page.locator('form input[type=file]').setInputFiles(sent)
  const composer = page.getByPlaceholder('Message Reader')
  await composer.fill('read what I sent')
  await composer.press('Enter')
  await pw(log).toContainText('I read it.')

  const tile = log.locator('figure').filter({ hasText: 'brief.pdf' })
  await pw(tile).toContainText(/\d+(\.\d)? KB|\d+ B/)
  await pw(tile.locator('img[data-pdf-page="1"]')).toHaveCount(1, {
    timeout: 15_000,
  })
  await pw(tile.getByRole('link', { name: 'Download brief.pdf' })).toHaveAttribute(
    'href',
    /\/files\/download\?path=/,
  )
  await tile.getByRole('link', { name: 'Open brief.pdf' }).click()
  await pw(page).toHaveURL(/[?&]path=/)
  const viewer = page.getByRole('dialog', { name: 'brief.pdf' })
  await pw(viewer.getByText('Page 1 of 1')).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press('Escape')
  await pw(page).not.toHaveURL(/[?&]path=/)

  // Opened again, the conversation still has it as a file, not as a note to the Agent.
  await session.go(`/?agent=${reader}&panel=none`)
  await pw(log.locator('figure').filter({ hasText: 'brief.pdf' })).toBeVisible()
  await pw(log).not.toContainText('open it with your tools')

  // Edited, the message keeps its file: the line that told the Agent of it comes back with it.
  await log.getByText('read what I sent').hover()
  await log.getByRole('button', { name: 'Edit' }).click()
  await pw(composer).toHaveValue(/^read what I sent\n\n\[file saved to .*brief\.pdf .*\]$/)
  await composer.fill(
    (await composer.inputValue()).replace('read what I sent', 'read what I sent, again'),
  )
  await composer.press('Enter')
  await pw(log.getByText('read what I sent, again')).toBeVisible()
  // The edited message's own answer, and the turn over: the answer before it said the same, and a
  // turn still running refuses the next test's message.
  await pw(log.locator('[data-message]').last()).toContainText('I read it.', { timeout: 60_000 })
  await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 })
  await pw(log.locator('figure').filter({ hasText: 'brief.pdf' })).toHaveCount(1)
  expect(session.problems).toEqual([])
})

test('a path an Agent names opens the file in the viewer; a path to nothing stays words', async () => {
  await instance.chat(reader, 'where is the report')
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${reader}&panel=none`)
  const log = page.getByRole('log', { name: 'Conversation with Reader' })
  const reply = log.locator('.md-content').filter({ hasText: 'I could not find' })
  await pw(reply).toBeVisible()

  await reply.getByRole('link', { name: 'files/q3.pdf' }).click()
  const pdf = page.getByRole('dialog', { name: 'q3.pdf' })
  await pw(pdf.getByText('Page 1 of 3')).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press('Escape')

  await reply.getByRole('link', { name: 'the notes' }).click()
  const notes = page.getByRole('dialog', { name: 'notes.md' })
  await pw(notes.getByRole('heading', { name: 'Launch notes' })).toBeVisible()
  await page.keyboard.press('Escape')

  // Not a file of the Agent's: no link; nor the start of a longer name.
  await pw(reply.getByRole('link', { name: 'files/missing.txt' })).toHaveCount(0)
  await pw(reply).toContainText('files/missing.txt')
  await pw(reply.getByRole('link', { name: /^files\/q3\.pdf/ })).toHaveCount(1)
  await pw(reply).toContainText('files/q3.pdf.bak')

  // A link to a file opens in another tab where the viewer opens on it.
  const link = reply.getByRole('link', { name: 'files/q3.pdf' })
  await link.hover()
  const href = await link.getAttribute('href')
  expect(href).toContain(`agent=${reader}`)
  expect(href).toContain(`path=${encodeURIComponent('files/q3.pdf')}`)
  expect(session.problems).toEqual([])
})

/** Where the viewer is among the files around it: "3 of 7" read as numbers. */
async function placeOf(viewer: Locator): Promise<{ at: number; of: number }> {
  const text = (await viewer.getByText(/^\d+ of \d+$/).textContent()) ?? ''
  const [at, of] = text.split(' of ').map(Number)
  return { at: at ?? 0, of: of ?? 0 }
}

test('the viewer fills the window and steps through the files of the conversation', async () => {
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${reader}&panel=none`)
  const log = page.getByRole('log', { name: 'Conversation with Reader' })
  await pw(log).toContainText('Delivered the report')
  const at = () => page.evaluate('history.state?.__TSR_index')
  const before = await at()
  // The files the conversation shows, in order: four delivered, the PDF sent, two a reply names.
  await log.getByRole('link', { name: 'Open q3.pdf' }).first().click()
  const viewer = page.getByRole('dialog')
  await pw(viewer).toHaveAccessibleName('q3.pdf')
  await pw(page).toHaveURL(/[?&]shown=/)
  const first = await placeOf(viewer)
  expect(first).toEqual({ at: 1, of: 7 })
  await pw(viewer.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled()
  // As large as the window, but for a margin.
  const box = await viewer.boundingBox()
  expect(box?.width).toBeGreaterThan(1440 * 0.95)
  expect(box?.height).toBeGreaterThan(900 * 0.95)
  await pw(viewer.getByText('Page 1 of 3')).toBeVisible({ timeout: 15_000 })
  await settled(session)
  expect(await accessibilityProblems(page, 'the viewer, a PDF among files')).toEqual([])

  // Next: a picture, which zooms from its own size.
  await viewer.getByRole('button', { name: 'Next', exact: true }).click()
  await pw(viewer).toHaveAccessibleName('logo.svg')
  const logo = viewer.getByRole('img', { name: 'logo.svg' })
  await pw.poll(() => logo.evaluate((image) => (image as { width: number }).width)).toBe(120)
  await viewer.getByRole('button', { name: 'Zoom in' }).click()
  await pw.poll(() => logo.evaluate((image) => (image as { width: number }).width)).toBe(150)
  await viewer.getByRole('button', { name: /^125%/ }).click()
  await pw.poll(() => logo.evaluate((image) => (image as { width: number }).width)).toBe(120)

  // The arrow keys step too: Markdown, which zooms as text.
  await page.keyboard.press('ArrowRight')
  await pw(viewer).toHaveAccessibleName('notes.md')
  await pw(viewer.getByRole('heading', { name: 'Launch notes' })).toBeVisible()
  await viewer.getByRole('button', { name: 'Zoom in' }).click()
  await pw(viewer.locator('[style*="zoom"]')).toHaveCount(1)
  await page.keyboard.press('ArrowRight')
  await pw(viewer).toHaveAccessibleName('talk.avi')
  // A file you sent is one of them, by its path.
  await page.keyboard.press('ArrowRight')
  // Named as it was kept in the uploads, as before.
  await pw(viewer).toHaveAccessibleName(/brief\.pdf$/)
  await pw(page).toHaveURL(/[?&]path=/)
  await pw(page).not.toHaveURL(/[?&]shown=/)
  await page.keyboard.press('ArrowLeft')
  await pw(viewer).toHaveAccessibleName('talk.avi')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await pw(viewer).toHaveAccessibleName('q3.pdf')
  await page.keyboard.press('ArrowRight')
  await pw(viewer).toHaveAccessibleName('notes.md')
  expect(await placeOf(viewer)).toEqual({ at: 7, of: 7 })
  await pw(viewer.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()

  // Full screen is the browser's, asked for the viewer: a browser without a screen (this one)
  // refuses it, and the viewer stays as it was.
  await page.evaluate(`HTMLElement.prototype.requestFullscreen = function () {
    window.filledBy = this.getAttribute('role')
    return Promise.reject(new TypeError('no screen here'))
  }`)
  await viewer.getByRole('button', { name: 'Full screen' }).click()
  await pw.poll(() => page.evaluate('window.filledBy')).toBe('dialog')
  await pw(viewer).toHaveAccessibleName('notes.md')

  // Close goes back to the page as it was, so that Back then leaves it, and focus is on the file
  // shown last: here the link a reply names it by.
  await page.keyboard.press('Escape')
  await pw(viewer).toHaveCount(0)
  await pw(page).not.toHaveURL(/[?&](shown|path)=/)
  expect(await at()).toBe(before)
  await pw(log.getByRole('link', { name: 'the notes' })).toBeFocused()

  // Back closes it too, as it opened by the address; a step back to a file you sent and Close
  // leave focus on that file's tile.
  await log.getByRole('link', { name: 'Open logo.svg' }).first().click()
  await pw(viewer).toHaveAccessibleName('logo.svg')
  await page.goBack()
  await pw(viewer).toHaveCount(0)
  await pw(page).not.toHaveURL(/[?&](shown|path)=/)
  await log.getByRole('link', { name: 'Open talk.avi' }).first().click()
  await pw(viewer).toHaveAccessibleName('talk.avi')
  await viewer.getByRole('button', { name: 'Next', exact: true }).click()
  await pw(viewer).toHaveAccessibleName(/brief\.pdf$/)
  await viewer.getByRole('button', { name: 'Close' }).click()
  await pw(viewer).toHaveCount(0)
  expect(await at()).toBe(before)
  await pw(log.getByRole('link', { name: 'Open brief.pdf' })).toBeFocused()
  expect(session.problems).toEqual([])
})

test('in Files, View opens the viewer, which steps through the gallery as it is filtered', async () => {
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${reader}&view=files`)
  await page.getByRole('link', { name: 'Open q3.pdf' }).first().click()
  const details = page.getByRole('complementary', { name: 'Details of q3.pdf' })
  await details.getByRole('link', { name: /^View/ }).click()
  const viewer = page.getByRole('dialog')
  await pw(viewer).toHaveAccessibleName('q3.pdf')
  const all = await placeOf(viewer)
  expect(all.of).toBe(4)
  // The step moves the gallery's choice along, so that closing leaves it on the last file.
  await page.keyboard.press(all.at < all.of ? 'ArrowRight' : 'ArrowLeft')
  await pw.poll(async () => (await placeOf(viewer)).at).not.toBe(all.at)
  await pw(viewer).not.toHaveAccessibleName('q3.pdf')
  // Named at once, from the gallery, while the file is found.
  await pw(viewer).not.toHaveAccessibleName('This saved file')
  const name = await viewer.locator('h2').first().textContent()
  await page.keyboard.press('Escape')
  await pw(viewer).toHaveCount(0)
  await pw(page.getByRole('complementary', { name: `Details of ${name}` })).toBeVisible()
  // Focus is on the file last shown, not on what opened the viewer.
  await pw(page.getByRole('link', { name: `Open ${name}`, exact: true })).toBeFocused()

  // Back undoes the steps with the opening: the choice is the file it opened on.
  await page
    .getByRole('complementary', { name: `Details of ${name}` })
    .getByRole('link', { name: /^View/ })
    .click()
  await pw(viewer).toHaveAccessibleName(name ?? '')
  await page.keyboard.press(all.at < all.of ? 'ArrowLeft' : 'ArrowRight')
  await pw(viewer).not.toHaveAccessibleName(name ?? '')
  await page.goBack()
  await pw(viewer).toHaveCount(0)
  await pw(page.getByRole('complementary', { name: `Details of ${name}` })).toBeVisible()

  // Documents alone: the PDF and the notes.
  await page
    .getByRole('group', { name: 'Kind of file' })
    .getByRole('button', { name: 'Documents' })
    .click()
  await page.getByRole('link', { name: 'Open q3.pdf' }).first().click()
  await page
    .getByRole('complementary', { name: 'Details of q3.pdf' })
    .getByRole('link', { name: /^View/ })
    .click()
  await pw(viewer).toHaveAccessibleName('q3.pdf')
  expect((await placeOf(viewer)).of).toBe(2)
  await page.keyboard.press((await placeOf(viewer)).at === 1 ? 'ArrowRight' : 'ArrowLeft')
  await pw(viewer).toHaveAccessibleName('notes.md')
  await settled(session)
  expect(await accessibilityProblems(page, 'the viewer over Files')).toEqual([])
  expect(session.problems).toEqual([])
})

test('on a phone in the dark the viewer keeps the screen for the file, and Tab reaches it all', async () => {
  const session = await signIn(browser, instance, { width: 390, height: 844, dark: true })
  sessions.push(session)
  const page = session.page
  await session.go(`/?agent=${reader}&panel=none`)
  const log = page.getByRole('log', { name: 'Conversation with Reader' })
  await log.getByRole('link', { name: 'Open notes.md' }).first().click()
  const viewer = page.getByRole('dialog')
  await pw(viewer.getByRole('heading', { name: 'Launch notes' })).toBeVisible()
  // The bar wraps; the file has the rest of the screen.
  const box = await viewer.boundingBox()
  const text = await viewer.getByRole('region', { name: 'notes.md' }).boundingBox()
  // Edge to edge, but for the room the page keeps for its scroll bar.
  expect(box?.width).toBeGreaterThan(390 - 24)
  expect(text?.height).toBeGreaterThan(844 / 2)
  await settled(session)
  expect(await accessibilityProblems(page, 'the viewer on a phone, dark')).toEqual([])

  // Tab goes round the viewer's controls and the file, and never behind it.
  const reached = new Set<string>()
  for (let step = 0; step < 16; step++) {
    await page.keyboard.press('Tab')
    const inside = await page.evaluate(
      `document.activeElement?.closest('[role="dialog"]') ? (document.activeElement.getAttribute('aria-label') || document.activeElement.textContent?.trim()) : null`,
    )
    expect(inside).not.toBeNull()
    reached.add(String(inside))
  }
  for (const control of ['Previous', 'Next', 'Download', 'Close', 'Preview', 'Source', 'Zoom in'])
    expect([...reached].some((name) => name.includes(control))).toBe(true)
  expect(session.problems).toEqual([])
})

test('many PDFs in Files draw only the pages in sight', async () => {
  await instance.chat(reader, 'deliver the stack')
  // A laptop's screen: a few rows of the grid in sight.
  const session = await signIn(browser, instance, { width: 1024, height: 640 })
  sessions.push(session)
  const page = session.page
  await session.go(`/?agent=${reader}&view=files`)
  const drawn = page.locator('img[data-pdf-page="1"]')
  await pw(drawn.first()).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(1_000)
  const read = () =>
    page.evaluate(
      () =>
        new Set(
          performance
            .getEntriesByType('resource')
            .map((entry) => entry.name)
            .filter((name) => /\/api\/results\/[^/]+\/file$/.test(name)),
        ).size,
    )
  // Fewer drawn and read than there are, of the many in the grid.
  const first = await drawn.count()
  expect(first).toBeGreaterThan(0)
  expect(first).toBeLessThan(MANY / 2)
  expect(await read()).toBeLessThan(MANY / 2)
  // Those further down are drawn as they come into sight.
  await page.getByRole('figure').last().scrollIntoViewIfNeeded()
  await pw.poll(() => drawn.count(), { timeout: 15_000 }).toBeGreaterThan(first)
  expect(session.problems).toEqual([])
})
