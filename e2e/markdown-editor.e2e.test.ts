// The Markdown editor (BAZ-130), in a real browser on the built package: its toolbar and keys,
// Write, Split and Preview, the outline, Escape then Tab out of it, its code loaded only by a page
// that shows it, and each of the five places that write Markdown: About you, a Team's notes, a
// memory note, a skill's SKILL.md and an Agent template's files. Each saves exactly what was
// typed and shows it again after a reload.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect as pw } from '@playwright/test'
import type { Browser, Locator, Page } from 'playwright'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { accessibilityProblems } from './accessibility.ts'
import { closeBrowser, launchBrowser, type Session, signIn } from './browser.ts'
import { connectStandIn, type Instance, startInstance } from './instance.ts'
import { type ModelServer, startModelServer } from './model-server.ts'

const MODEL = 'paper-writer-8b'
const TEAM = 'paper'
const SKILL = 'house-style'

let model: ModelServer
let instance: Instance
let browser: Browser
const sessions: Session[] = []

beforeAll(async () => {
  model = await startModelServer([], { model: MODEL })
  instance = await startInstance({ modelUrl: model.url })
  browser = await launchBrowser()
  await connectStandIn(instance, MODEL)
  await instance.api('/api/teams', { body: { id: TEAM, name: 'Paper' } })
  const folder = mkdtempSync(join(tmpdir(), 'bazilion-skills-'))
  try {
    mkdirSync(join(folder, SKILL))
    writeFileSync(
      join(folder, SKILL, 'SKILL.md'),
      `---\nname: ${SKILL}\ndescription: How the paper is written.\n---\n\n# House style\n\nShort sentences.\n`,
    )
    await instance.api('/api/skills/import', { body: { source: folder, force: true } })
  } finally {
    rmSync(folder, { recursive: true, force: true })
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

async function open(options: { dark?: boolean; width?: number } = {}): Promise<Session> {
  const session = await signIn(browser, instance, options)
  sessions.push(session)
  return session
}

/** What the editor holds, line by line: a short text is drawn whole. */
const editorText = async (editor: Locator) =>
  (await editor.locator('.cm-line').allTextContents()).join('\n')

/** Whether the page's focus is in a Markdown editor's text. */
const focusInText = (page: Page) =>
  page.evaluate(`Boolean(document.activeElement?.closest('.cm-content'))`) as Promise<boolean>

/** Paste `text` where the focus is, as the clipboard would. */
const paste = (page: Page, text: string) =>
  page.evaluate(`(() => {
    const data = new DataTransfer()
    data.setData('text/plain', ${JSON.stringify(text)})
    document.activeElement.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
  })()`)

/** The scripts a page fetched that hold CodeMirror. */
function editorScripts(page: Page): () => Promise<string[]> {
  const scripts: Promise<string | null>[] = []
  page.on('response', (response) => {
    if (!response.url().endsWith('.js')) return
    scripts.push(
      response
        .text()
        .then((body) => (body.includes('cm-scroller') ? response.url() : null))
        .catch(() => null),
    )
  })
  return async () => (await Promise.all(scripts)).filter((url): url is string => url !== null)
}

const shortcut = (key: string) => `ControlOrMeta+${key}`

test('the editor writes Markdown with its toolbar and keys, shows it, and saves what was typed', async () => {
  const session = await open()
  const page = session.page
  // A page without an editor fetches none of its code.
  const workspace = editorScripts(page)
  await session.go('/', 1500)
  expect(await workspace()).toEqual([])

  const fetched = editorScripts(page)
  await session.go('/config/you?open=about-you')
  const about = page.getByRole('region', { name: 'About you' })
  const text = about.getByRole('textbox', { name: 'About you' })
  await pw(text).toBeVisible()
  expect(await fetched()).not.toEqual([])
  await text.click()
  await page.keyboard.press(shortcut('a'))
  await page.keyboard.press('Backspace')

  // The toolbar's heading, then words marked with the keys.
  await page.keyboard.type('Plan')
  await about.getByRole('button', { name: 'Heading', exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Keep it short')
  for (let step = 0; step < 'short'.length; step++) await page.keyboard.press('Shift+ArrowLeft')
  await page.keyboard.press(shortcut('b'))
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  // A link pasted over words links them.
  await page.keyboard.type('Read the docs')
  for (let step = 0; step < 'docs'.length; step++) await page.keyboard.press('Shift+ArrowLeft')
  await paste(page, 'https://example.com/docs')
  await page.keyboard.press(shortcut('End'))
  // Enter goes on with a list, Tab puts an item under the one above.
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('- one')
  await page.keyboard.press('Enter')
  await page.keyboard.type('two')
  await page.keyboard.press('Tab')
  const written = [
    '# Plan',
    '',
    'Keep it **short**',
    'Read the [docs](https://example.com/docs)',
    '',
    '- one',
    '  - two',
  ].join('\n')
  await expect.poll(() => editorText(text)).toBe(written)
  expect(await focusInText(page)).toBe(true)

  // Preview draws it as a chat message is drawn; Split shows both.
  await about.getByRole('button', { name: 'Preview' }).click()
  const preview = about.getByRole('region', { name: 'Preview' })
  await pw(preview.getByRole('heading', { name: 'Plan', level: 1 })).toBeVisible()
  await pw(preview.locator('strong')).toHaveText('short')
  await pw(preview.getByRole('link', { name: 'docs' })).toHaveAttribute(
    'href',
    'https://example.com/docs',
  )
  await pw(preview.getByRole('listitem')).toHaveCount(2)
  await pw(text).toBeHidden()
  await about.getByRole('button', { name: 'Split' }).click()
  await pw(text).toBeVisible()
  await pw(preview).toBeVisible()
  // The find panel, open beside the rest, passes the checks with them.
  await text.click()
  await page.keyboard.press(shortcut('f'))
  await pw(about.getByRole('textbox', { name: 'Find', exact: true })).toBeFocused()
  expect(await accessibilityProblems(page, 'About you, split, finding')).toEqual([])
  await page.keyboard.press('Escape')
  await pw(about.getByRole('textbox', { name: 'Find', exact: true })).toHaveCount(0)

  // The outline goes to a heading.
  await about.getByRole('button', { name: /^Outline/ }).click()
  await page.getByRole('menuitem', { name: 'Plan' }).click()
  await expect.poll(() => focusInText(page)).toBe(true)

  await about.getByRole('button', { name: 'Save' }).click()
  await pw(about).toContainText('Saved.')
  expect((await instance.api<{ text: string }>('/api/about-you')).text).toBe(written)
  await session.go('/config/you?open=about-you')
  await expect.poll(() => editorText(text)).toBe(written)

  // Tab stays in the text, as a list's or an indent; Escape then Tab leaves it, changing nothing.
  await text.click()
  await page.keyboard.press(shortcut('Home'))
  await page.keyboard.press('Escape')
  await page.keyboard.press('Tab')
  expect(await focusInText(page)).toBe(false)
  await pw(about.getByRole('button', { name: 'Save' })).toBeDisabled()
  expect(await editorText(text)).toBe(written)

  // ⌘K in the text makes a link of the word at the cursor, and leaves Jump to closed.
  await text.click()
  await page.keyboard.press(shortcut('End'))
  await page.keyboard.press(shortcut('k'))
  await expect.poll(() => editorText(text)).toBe(written.replace('- two', '- [two]()'))
  await pw(page.getByRole('dialog')).toHaveCount(0)
  expect(session.problems).toEqual([])
})

test('Split shows the text alone on a phone, and the editor passes the checks in the dark', async () => {
  const phone = await open({ width: 390 })
  await phone.go('/config/you?open=about-you')
  const about = phone.page.getByRole('region', { name: 'About you' })
  await about.getByRole('button', { name: 'Split' }).click()
  await pw(about.getByRole('textbox', { name: 'About you' })).toBeVisible()
  await pw(about.getByRole('region', { name: 'Preview' })).toBeHidden()
  expect(phone.problems).toEqual([])

  const dark = await open({ dark: true })
  await dark.go('/config/you?open=about-you')
  const darkAbout = dark.page.getByRole('region', { name: 'About you' })
  await darkAbout.getByRole('button', { name: 'Split' }).click()
  await pw(darkAbout.getByRole('region', { name: 'Preview' })).toBeVisible()
  expect(await accessibilityProblems(dark.page, 'dark About you, split')).toEqual([])
  expect(dark.problems).toEqual([])
})

test('while its code is on its way, the editor passes the checks and its toolbar names no text', async () => {
  const session = await open({ dark: true })
  // The editor's code held back, as a slow computer or network does (0.90.0's Mac runner).
  let release = () => {}
  const held = new Promise<void>((done) => {
    release = done
  })
  await session.page.route('**/assets/editor-*.js', async (route) => {
    await held
    await route.continue()
  })
  await session.go('/config/you?open=about-you')
  const about = session.page.getByRole('region', { name: 'About you' })
  await pw(about.getByRole('status').filter({ hasText: 'Opening the editor…' })).toBeVisible()
  await pw(about.getByRole('toolbar', { name: 'Formatting' })).not.toHaveAttribute('aria-controls')
  expect(await accessibilityProblems(session.page, 'dark About you, opening the editor')).toEqual(
    [],
  )
  release()
  const text = about.getByRole('textbox', { name: 'About you' })
  await pw(text).toBeVisible()
  await pw(about.getByRole('toolbar', { name: 'Formatting' })).toHaveAttribute(
    'aria-controls',
    (await text.getAttribute('id')) ?? 'the text has no id',
  )
  await session.page.unrouteAll()
  expect(session.problems).toEqual([])
})

/** Write `line` at the end of the text with the toolbar's bold, and see it in the preview. */
async function addBoldLine(page: Page, around: Locator, text: Locator, line: string) {
  await text.click()
  await page.keyboard.press(shortcut('End'))
  await page.keyboard.press('Enter')
  await page.keyboard.type(line)
  for (let step = 0; step < line.length; step++) await page.keyboard.press('Shift+ArrowLeft')
  await around.getByRole('button', { name: /^Bold/ }).click()
  await around.getByRole('button', { name: 'Preview' }).click()
  const preview = around.getByRole('region', { name: 'Preview' })
  await pw(preview.locator('strong').filter({ hasText: line })).toBeVisible()
  await around.getByRole('button', { name: 'Write' }).click()
}

test("a Team's notes, a memory note, a skill and a template's files are written in the editor", async () => {
  const session = await open()
  const page = session.page

  // The Team's notes about you.
  await session.go(`/?team=${TEAM}&panel=team&section=user-md`)
  const card = page.getByRole('region', { name: 'About you in this Team' })
  const notes = card.getByRole('textbox', { name: 'This Team’s notes' })
  await pw(notes).toBeVisible()
  await addBoldLine(page, card, notes, 'Here I edit.')
  const noted = await editorText(notes)
  expect(noted).toContain('**Here I edit.**')
  await card.getByRole('button', { name: 'Save' }).click()
  await pw(card).toContainText('Saved.')
  await session.go(`/?team=${TEAM}&panel=team&section=user-md`)
  await expect.poll(() => editorText(notes)).toBe(noted)

  // A new memory note.
  await session.go(`/?team=${TEAM}&panel=team&section=memory`)
  await page.getByRole('button', { name: 'New note' }).click()
  await page.getByLabel('Name', { exact: true }).fill('decisions/launch')
  const note = page.getByRole('textbox', { name: 'Text' })
  await note.click()
  await page.keyboard.type('# Launch')
  await addBoldLine(page, page.getByRole('region', { name: 'A new note' }), note, 'On Monday.')
  await page.getByRole('button', { name: 'Save' }).click()
  // Saved, the note is read: its title, and its text drawn.
  await pw(page.getByRole('heading', { name: 'Launch', level: 3 })).toBeVisible()
  const kept = await instance.api<{ content: string }>(
    `/api/teams/${TEAM}/memory/decisions/launch.md`,
  )
  expect(kept.content).toBe('# Launch\n**On Monday.**')
  expect(await accessibilityProblems(page, 'a memory note')).toEqual([])

  // A skill's SKILL.md, in its dialog: Escape there is the editor's first, then the dialog's.
  await session.go('/skills')
  const row = page.getByRole('listitem').filter({ hasText: SKILL })
  await row.getByRole('button', { name: `More for ${SKILL}` }).click()
  await page.getByRole('menuitem', { name: 'Read and edit…' }).click()
  const dialog = page.getByRole('dialog', { name: SKILL })
  const skill = dialog.getByRole('textbox', { name: 'SKILL.md' })
  await pw(skill).toBeVisible()
  await addBoldLine(page, dialog, skill, 'Never shout.')
  const rewritten = await editorText(skill)
  // Find closes on Escape at the text, in the dialog as on a page, which stays open.
  await skill.click()
  await page.keyboard.press(shortcut('f'))
  const find = dialog.getByRole('textbox', { name: 'Find', exact: true })
  await pw(find).toBeFocused()
  await skill.click()
  await page.keyboard.press('Escape')
  await pw(find).toHaveCount(0)
  await pw(dialog).toBeVisible()
  await skill.click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Tab')
  expect(await focusInText(page)).toBe(false)
  await pw(dialog).toBeVisible()
  expect(await accessibilityProblems(page, 'a skill in the editor')).toEqual([])
  await dialog.getByRole('button', { name: 'Save' }).click()
  await pw(dialog).toHaveCount(0)
  const saved = await instance.api<{ content: string }>(`/api/skills/${SKILL}`)
  expect(saved.content).toBe(rewritten)
  expect(saved.content).toContain('**Never shout.**')

  // An Agent template's SOUL.md.
  await session.go('/templates/agents/default')
  const files = page.locator('section[aria-labelledby="template-files"]')
  const soul = files.getByRole('textbox', { name: 'SOUL.md contents' })
  await pw(soul).toBeVisible()
  await addBoldLine(page, files, soul, 'Be brief.')
  const souled = await editorText(soul)
  await files.getByRole('button', { name: 'Save' }).click()
  await pw(files).toContainText('Saved.')
  const stored = await instance.api<{ content: string }>('/api/profiles/default/files/SOUL.md')
  expect(stored.content).toBe(souled)
  // A long text is drawn where it is in view: its end, after a reload, holds the line written.
  await session.go('/templates/agents/default')
  await soul.click()
  await page.keyboard.press(shortcut('End'))
  await pw(soul.locator('.cm-line').last()).toHaveText('**Be brief.**')
  expect(await accessibilityProblems(page, "a template's SOUL.md")).toEqual([])
  expect(session.problems).toEqual([])
})
