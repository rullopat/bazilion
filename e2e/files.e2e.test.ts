// Files shown as what they are (BAZ-129), in a real browser on the built package: what an Agent
// delivers (a PDF, an SVG, a Markdown file, a video this browser cannot play), a PDF you send, and
// a path an Agent names in its reply. A test fails on any page error, console error or failed
// request, so a picture a Markdown file names by a path, which must not be fetched, would fail it.
// Last, many PDFs in Files: only those in sight are drawn.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect as pw } from '@playwright/test'
import type { Browser } from 'playwright'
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
  await log.getByRole('button', { name: 'Open q3.pdf' }).first().click()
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
  await log.getByRole('button', { name: 'Open notes.md' }).first().click()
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
  await notes.getByRole('button', { name: 'Source' }).click()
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
