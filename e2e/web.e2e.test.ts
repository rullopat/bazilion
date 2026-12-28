// The web UI in a real browser, on the built package: every page renders without a page error,
// a console error or a failed request (in another language and time zone too, where the server's
// clock and the browser's differ), and the parts unit tests cannot reach work: the live feed, a
// question answered in the conversation, dropdowns, shortcuts, the phone layout and the
// notifications switch. Run with `pnpm build && pnpm test:e2e`.

import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect as pw } from '@playwright/test'
import type { Browser, Locator } from 'playwright'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { startGufo } from '../apps/daemon/test/lib/multi-gufo-server.ts'
import { accessibilityProblems } from './accessibility.ts'
import { closeBrowser, launchBrowser, type Session, signIn } from './browser.ts'
import {
  createLaunchSite,
  DEMO_ABOUT_YOU,
  DEMO_ABOUT_YOU_LEARNED,
  DEMO_MODEL,
  DEMO_WRITTEN_SKILL,
  type DemoIds,
  demoScripts,
  seedCompaction,
  seedDemoBase,
  seedDemoHistory,
  seedLongConversation,
} from './demo.ts'
import { startGateway } from './gateway.ts'
import {
  anotherWebBuild,
  BUILT_VERSION,
  connectStandIn,
  type Instance,
  startInstance,
} from './instance.ts'
import { type ModelServer, startModelServer } from './model-server.ts'

let model: ModelServer
let instance: Instance
let browser: Browser
let ids: DemoIds
// How often the stand-in has been asked to mend the kite: it refuses the first two times.
let kiteTries = 0
const sessions: Session[] = []

/** A reply of several views, with what makes a text tall at once: code, a table, a list. */
const LINE = 'Each track of the launch has an owner, a date and a check before it ships. '
const WRITTEN_OUT = [
  '## The plan',
  LINE.repeat(4),
  `\`\`\`js\n${'console.log("a line of the script that sets the theme")\n'.repeat(14)}\`\`\``,
  `| Track | Owner | Due |\n| --- | --- | --- |\n${Array.from({ length: 12 }, (_, i) => `| Track ${i} | Dev | Wed |`).join('\n')}`,
  LINE.repeat(5),
  Array.from({ length: 14 }, (_, i) => `- Point ${i}: ${LINE}`).join('\n'),
  `### And then\n${LINE.repeat(6)}`,
  'That is the whole plan.',
].join('\n\n')

beforeAll(async () => {
  let known: Partial<DemoIds> = {}
  model = await startModelServer(
    [
      // Written a few lines at a time, as a model's words reach a page: it draws them as they
      // come, and each piece makes the conversation taller by more than counts as its end.
      {
        match: /write the plan out at length/i,
        steps: () => [{ text: WRITTEN_OUT, every: 40, words: 40 }],
      },
      // Longer, and a few words in every frame: time for a reader to do something while it is
      // written, with the page drawn again all the while.
      {
        match: /write the plan out three times/i,
        steps: () => [
          { text: [WRITTEN_OUT, WRITTEN_OUT, WRITTEN_OUT].join('\n\n'), every: 15, words: 8 },
        ],
      },
      // Written for most of a minute, a few lines a second: time for a reader to do several
      // things while it is written, on a slow machine too. The tests that ask for it do not
      // wait for its end.
      {
        match: /write the plan out for a while/i,
        steps: () => [
          { text: Array.from({ length: 8 }, () => WRITTEN_OUT).join('\n\n'), every: 60, words: 8 },
        ],
      },
      // A provider that refuses, as one whose usage limit was reached does. Not a passing
      // failure, so the Agent does not ask again.
      {
        match: /ask a provider that refuses/i,
        steps: () => [
          { refuse: { status: 402, message: 'You have reached your usage limit for this week.' } },
        ],
      },
      // Another Agent's request whose first two turns the provider refuses, and whose third, once
      // it is tried again, goes through.
      {
        match: /\) ---\nMend the kite\./,
        wakes: true,
        steps: () =>
          kiteTries++ < 2
            ? [{ refuse: { status: 400, message: 'The model is not loaded.' } }]
            : [{ text: 'The kite is mended.' }],
      },
      // The same refusal, answered by the fallback model (BAZ-128), which Bazilion tells to
      // answer in the refused model's place.
      {
        match: /ask a refusing provider with a fallback/i,
        steps: () => [
          { refuse: { status: 402, message: 'You have reached your usage limit for this week.' } },
        ],
      },
      {
        match: /answer in its place/i,
        steps: () => [{ text: 'The fallback wrote this reply.' }],
      },
      // A step with thirty lines to show when it is opened.
      {
        match: /count to thirty/i,
        steps: () => [
          { tools: [{ name: 'bash', args: { command: 'seq 1 30' } }] },
          { text: 'Counted to thirty.' },
        ],
      },
      // More steps than a group shows open once it is done, each a while after the one before:
      // between two of them none runs, as while a model decides the next.
      {
        // The Agent gives itself another emoji, in its own IDENTITY.md, as Agents do.
        match: /take another emoji/i,
        steps: () => [
          {
            tools: [
              {
                name: 'home_write',
                args: {
                  file: 'IDENTITY.md',
                  content: '# IDENTITY.md\n\n- **Name:** Chameleon\n- **Emoji:** 🐙\n',
                },
              },
            ],
          },
          { text: 'I am an octopus from now on.' },
        ],
      },
      {
        match: /go through the notes one by one/i,
        steps: () => [
          ...Array.from({ length: 8 }, (_, index) => ({
            tools: [{ name: 'bash', args: { command: `echo note ${index + 1}` } }],
            delay: 400,
          })),
          { text: 'All the notes are done.', delay: 400 },
        ],
      },
      // A turn that takes a while, so the next message is queued as a follow-up.
      {
        match: /think the week over first/i,
        steps: () => [{ text: 'Thought it over: the week looks calm.', delay: 4_000 }],
      },
      // A command the classifier flags (an environment dump): it waits to be allowed.
      {
        match: /count the shell's variables/i,
        steps: () => [
          { tools: [{ name: 'bash', args: { command: 'env | wc -l' } }] },
          { text: 'Counted the variables.' },
        ],
      },
      ...demoScripts(() => known),
    ],
    { model: DEMO_MODEL },
  )
  instance = await startInstance({ modelUrl: model.url })
  browser = await launchBrowser()
  ids = await seedDemoBase(instance, await createLaunchSite())
  known = ids
  await seedDemoHistory(instance, ids)
})

afterEach(async () => {
  // No question or turn outlives its test.
  for (const id of Object.values(ids ?? {}))
    await instance.api(`/api/agents/${id}/cancel`, { method: 'POST' }).catch(() => {})
  await Promise.all(sessions.splice(0).map((session) => session.close()))
})

afterAll(async () => {
  // The servers first: a browser that hangs on closing must not leave them running.
  await instance?.stop()
  await model?.close()
  await closeBrowser(browser)
})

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

async function open(options: Parameters<typeof signIn>[2] = {}): Promise<Session> {
  const session = await signIn(browser, instance, options)
  sessions.push(session)
  return session
}

// The focused element, and whether something shows it: an outline, a ring (a box shadow) or a
// change of border or background against the same element without the focus. Run in the page.
const FOCUSED = `(() => {
  const el = document.activeElement
  if (!el || el === document.body) return null
  // A field may show the focus on the box around it (focus-within), so two levels up count too.
  const boxes = [el, el.parentElement, el.parentElement?.parentElement].filter(Boolean)
  // A ring that fades in is read where it ends: a slow computer reads it before it shows.
  const settle = () => {
    for (const animation of document.getAnimations())
      if (animation instanceof CSSTransition) animation.finish()
  }
  const look = () =>
    (settle(),
    boxes.map((box) => {
      const style = getComputedStyle(box)
      return [
        style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0,
        style.boxShadow,
        style.borderColor,
        style.backgroundColor,
      ].join('|')
    }))
  const focused = look()
  el.blur()
  const unfocused = look()
  el.focus()
  const ownOutline = focused[0].startsWith('true')
  const marked = ownOutline || focused.some((value, index) => value !== unfocused[index])
  const path = []
  for (let node = el; node && node !== document.body; node = node.parentElement)
    path.unshift(node.tagName + ':' + Array.prototype.indexOf.call(node.parentElement?.children ?? [], node))
  const name = (el.getAttribute('aria-label') || el.textContent || el.tagName).replace(/\\s+/g, ' ').trim().slice(0, 60)
  // A Markdown editor's text keeps Tab for itself until Escape (BAZ-130).
  const editor = Boolean(el.closest('.cm-content'))
  return { key: path.join('/'), name: el.tagName.toLowerCase() + ' "' + name + '"', marked, editor }
})()`

/** What a Markdown editor holds, line by line: a short text is drawn whole (BAZ-130). */
const editorText = async (editor: Locator) =>
  (await editor.locator('.cm-line').allTextContents()).join('\n')

// What has the page's focus, by name. (toBeFocused also wants the window to have the computer's,
// which a Mac in use takes away; if the element does not have it, this says what does.)
const FOCUSED_ON = `(() => {
  const el = document.activeElement
  return el?.getAttribute('aria-label') || el?.getAttribute('name') || el?.tagName || 'nothing'
})()`

// Holds the page's timers that are due at once, as a busy page runs them: after what comes next.
// `releaseTimers()` runs them in order and says how many there were. Run in the page.
const HOLD_TIMERS = `(() => {
  const setTimer = window.setTimeout
  const clearTimer = window.clearTimeout
  const held = new Map()
  let next = -1
  window.setTimeout = (run, delay, ...args) => {
    if (delay) return setTimer(run, delay, ...args)
    const id = next--
    held.set(id, () => run(...args))
    return id
  }
  window.clearTimeout = (id) => (held.delete(id) ? undefined : clearTimer(id))
  window.releaseTimers = () => {
    window.setTimeout = setTimer
    window.clearTimeout = clearTimer
    const due = [...held.values()]
    held.clear()
    for (const run of due) run()
    return due.length
  }
})()`

function pages(): string[] {
  return [
    '/',
    `/?agent=${ids.mira}`,
    `/?agent=${ids.dev}&panel=changes`,
    `/?agent=${ids.mira}&panel=connections`,
    `/?agent=${ids.quill}&panel=files`,
    `/?agent=${ids.mira}&panel=agent&section=schedules`,
    `/?agent=${ids.mira}&panel=agent&section=jobs`,
    // With Developer tools off and nothing recorded: where to turn them on.
    `/?agent=${ids.mira}&section=requests`,
    `/?agent=${ids.dev}&view=changes`,
    `/?agent=${ids.mira}&view=connections`,
    '/?team=launch',
    '/attention',
    '/agents',
    '/teams',
    '/skills',
    '/templates/agents',
    '/templates/agents/default',
    `/templates/agents/from/${ids.mira}`,
    '/templates/teams',
    '/templates/teams/from/launch',
    ...SETUP_PAGES,
    '/usage',
    `/usage?days=7&agent=${ids.mira}`,
  ]
}

/** Setup: its four pages, and what opens on each. */
const SETUP_PAGES = [
  '/config',
  ...[
    'chat',
    'web-search',
    'web-pages',
    'browser',
    'commands',
    'memory-search',
    'images',
    'video',
    'audio',
    'transcription',
    'speech',
  ].map((open) => `/config?open=${open}`),
  '/config/accounts',
  '/config/accounts?open=lmstudio',
  '/config/accounts?add=new',
  '/config/accounts?add=app',
  '/config/accounts?add=microsoft365',
  '/config/accounts?add=brave',
  '/config/accounts?pick=true',
  '/config/you',
  ...['about-you', 'telegram', 'notifications', 'other-devices', 'signed-in'].map(
    (open) => `/config/you?open=${open}`,
  ),
  '/config/system',
  ...['version', 'health', 'backup', 'developer'].map((open) => `/config/system?open=${open}`),
]

test('every page renders without errors', async () => {
  const session = await open()
  for (const path of pages()) {
    await session.go(path)
    await pw(session.page.locator('main')).toBeVisible()
  }
  expect(session.problems).toEqual([])
})

test('`bazilion open` signs a browser in without a token, once per link', async () => {
  const cli = join(import.meta.dirname, '..', 'apps', 'cli', 'dist', 'cli.js')
  const link = () => {
    const printed = spawnSync(
      process.execPath,
      [
        cli,
        'open',
        '--print',
        '--port',
        new URL(instance.web).port,
        '--daemon-port',
        new URL(instance.daemon).port,
      ],
      { env: { ...process.env, BAZILION_HOME: instance.home }, encoding: 'utf8' },
    )
    expect(printed.status, printed.stderr).toBe(0)
    return printed.stdout.trim()
  }
  const url = link()
  expect(url.startsWith(`${instance.web}/api/login/link?code=`)).toBe(true)
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(String(error)))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    // The link answers with a page that goes on to the workspace by itself.
    await page.goto(url)
    await page.waitForURL(`${instance.web}/`)
    await pw(page.locator('main')).toBeVisible()

    // The same link again, in a browser that is not signed in, leads to the login page, which
    // says what happened and how to sign in without a token.
    const other = await browser.newContext()
    try {
      const again = await other.newPage()
      await again.goto(url)
      expect(new URL(again.url()).pathname).toBe('/login')
      await pw(again.getByRole('alert')).toContainText('already used or has expired')
      await pw(again.getByText('it signs this browser in')).toBeVisible()
    } finally {
      await other.close()
    }

    // A link clicked in a page of another site (a message it was sent in): that browser is
    // signed in too, and is shown the workspace, not the login page.
    const elsewhere = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' })
      response.end(
        `<!doctype html><link rel="icon" href="data:,"><title>elsewhere</title><a href="${link()}">Sign in</a>`,
      )
    })
    await new Promise<void>((done) => elsewhere.listen(0, 'localhost', done))
    const reader = await browser.newContext()
    try {
      expect(new URL(instance.web).hostname).not.toBe('localhost')
      const clicked = await reader.newPage()
      await clicked.goto(`http://localhost:${(elsewhere.address() as AddressInfo).port}/`)
      await clicked.getByRole('link', { name: 'Sign in' }).click()
      await clicked.waitForURL(`${instance.web}/`)
      await pw(clicked.locator('main')).toBeVisible()
    } finally {
      await reader.close()
      elsewhere.close()
    }
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

// On a Mac `bazilion open` tells the system to open the link, which would open the browser of
// whoever runs the tests: there the hand-off is tested apart (apps/cli/test/sign-in.test.ts).
const onLinux = process.platform === 'linux'

/** `bazilion <args>` of the built package, with `browserCommand` as the browser; beside the instance unless `env` names another home. */
function withBrowser(args: string[], browserCommand: string, env: Record<string, string> = {}) {
  const cli = join(import.meta.dirname, '..', 'apps', 'cli', 'dist', 'cli.js')
  const child = spawn(process.execPath, [cli, ...args], {
    env: { ...process.env, BAZILION_HOME: instance.home, BROWSER: browserCommand, ...env },
    // A group of its own, so that all it started can be ended with it.
    detached: true,
  })
  const heard = { said: '' }
  child.stdout.on('data', (text) => {
    heard.said += text
  })
  child.stderr.on('data', (text) => {
    heard.said += text
  })
  // Once all it said has been read.
  const ended = new Promise<number | null>((done) => child.once('close', done))
  return { child, heard, ended }
}

/** The ports of the instance, as the CLI is told them. */
function besideTheInstance(): string[] {
  return ['--port', new URL(instance.web).port, '--daemon-port', new URL(instance.daemon).port]
}

/** A browser command that writes down what it was started with, then ends with `exit`. */
function browserCommandIn(folder: string, exit = 0): { command: string; started: string } {
  const started = join(folder, 'started')
  const command = join(folder, `browser-${exit}.sh`)
  writeFileSync(
    command,
    `#!/bin/sh\nprintf '%s' "$1" > ${started}.part && mv ${started}.part ${started}\nexit ${exit}\n`,
  )
  chmodSync(command, 0o755)
  return { command, started }
}

// `bazilion dashboard` beside a Bazilion that runs starts nothing and ends, like `open`.
test.skipIf(!onLinux).each(['open', 'dashboard'])(
  '`bazilion %s` starts the browser with an address that holds no code, and that signs it in',
  async (command) => {
    const folder = mkdtempSync(join(tmpdir(), 'baz-open-'))
    const context = await browser.newContext()
    try {
      const { command: browserCommand, started } = browserCommandIn(folder)
      const { child, heard, ended } = withBrowser([command, ...besideTheInstance()], browserCommand)
      await pw.poll(() => existsSync(started), { timeout: 15_000 }).toBe(true)
      const address = readFileSync(started, 'utf8')
      expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
      expect(new URL(address).port).not.toBe(new URL(instance.web).port)
      // It waits for the browser it started: it has not ended, and the address answers.
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      expect(child.exitCode, heard.said).toBeNull()

      // The browser that was started opens it, and is signed in.
      const page = await context.newPage()
      await page.goto(address)
      await page.waitForURL(`${instance.web}/`)
      await pw(page.locator('main')).toBeVisible()
      expect(await ended, heard.said).toBe(0)
      expect(heard.said).toContain('signed in')
      // Once: the address answers nobody after that.
      await expect(fetch(address)).rejects.toThrow()
    } finally {
      await context.close()
      rmSync(folder, { recursive: true, force: true })
    }
  },
)

test.skipIf(!onLinux)(
  '`bazilion open` says when no browser opened, and a stopped `bazilion dashboard` stops waiting for one',
  async () => {
    const folder = mkdtempSync(join(tmpdir(), 'baz-open-'))
    try {
      // A browser command that fails, as `xdg-open` does on a computer without a browser.
      const failing = withBrowser(
        ['open', ...besideTheInstance()],
        browserCommandIn(folder, 3).command,
      )
      expect(await failing.ended, failing.heard.said).not.toBe(0)
      expect(failing.heard.said).toContain('No browser opened')
      expect(failing.heard.said).toContain('bazilion open --print')
      expect(failing.heard.said).not.toContain('signed in')
      // And one that is not there.
      const missing = withBrowser(['open', ...besideTheInstance()], join(folder, 'no-such-browser'))
      expect(await missing.ended, missing.heard.said).not.toBe(0)
      expect(missing.heard.said).toContain('No browser could be started')
      expect(missing.heard.said).toContain('bazilion open --print')
      // A dashboard goes on without one, and says how to sign in.
      const without = withBrowser(
        ['dashboard', ...besideTheInstance()],
        browserCommandIn(folder, 3).command,
      )
      expect(await without.ended, without.heard.said).toBe(0)
      expect(without.heard.said).toContain('sign in:   bazilion open --print')
      expect(without.heard.said).not.toContain('signed in')

      // A browser that never asks: the dashboard waits for it, until it is stopped.
      rmSync(join(folder, 'started'), { force: true })
      const { command, started } = browserCommandIn(folder)
      const waiting = withBrowser(['dashboard', ...besideTheInstance()], command)
      await pw.poll(() => existsSync(started), { timeout: 15_000 }).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(waiting.child.exitCode, waiting.heard.said).toBeNull()
      waiting.child.kill('SIGTERM')
      expect(await waiting.ended, waiting.heard.said).toBe(0)
      expect(waiting.heard.said).not.toContain('signed in')
      // The address it started the browser with answers nobody any more.
      await expect(fetch(readFileSync(started, 'utf8'))).rejects.toThrow()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  },
  60_000,
)

/** A port nothing listens on. */
async function freePort(): Promise<string> {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  await new Promise((done) => server.close(done))
  return String(port)
}

// A dashboard that starts Bazilion goes on running, and does not wait for the browser: it
// says how opening went once the command that opens it has ended.
test.skipIf(!onLinux).each([
  [3, 'sign in:   bazilion open --print', 'signed in'],
  [0, 'sign in:   opened in your browser, signed in', 'bazilion open --print'],
])(
  'a `bazilion dashboard` that starts Bazilion says how opening the browser went (its command ends with %i)',
  async (exit, says, not) => {
    const folder = mkdtempSync(join(tmpdir(), 'baz-dashboard-'))
    const web = await freePort()
    const { command, started } = browserCommandIn(folder, exit)
    const running = withBrowser(
      ['dashboard', '--port', web, '--daemon-port', await freePort()],
      command,
      {
        BAZILION_HOME: join(folder, 'home'),
        BAZILION_SCHEDULER: 'off',
        // As the instance's own daemon: it asks nothing of the world outside.
        BAZILION_UPDATE_CHECK: 'false',
        PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
      },
    )
    let stopped: number | null | undefined
    try {
      // A new home's first start, on whatever CI has left of its machine.
      await pw.poll(() => running.heard.said, { timeout: 150_000 }).toContain(says)
      expect(running.heard.said).not.toContain(not)
      expect(readFileSync(started, 'utf8')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
      // It goes on running, with or without a browser.
      expect(running.child.exitCode, running.heard.said).toBeNull()
      expect((await fetch(`http://127.0.0.1:${web}/login`)).status).toBe(200)
      // Until it is told to stop.
      running.child.kill('SIGTERM')
      stopped = await Promise.race([
        running.ended,
        new Promise<undefined>((late) => setTimeout(() => late(undefined), 30_000)),
      ])
      expect(stopped, running.heard.said).toBe(0)
    } finally {
      // Whatever went wrong above, nothing of it is left running.
      if (stopped === undefined && running.child.pid) {
        try {
          process.kill(-running.child.pid, 'SIGKILL')
        } catch {}
      }
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  },
  240_000,
)

test('every page renders without errors in another language and time zone', async () => {
  // Times written on the server in its zone and again in the browser in another: React #418.
  const session = await open({ locale: 'de-DE', timezoneId: 'Pacific/Auckland' })
  for (const path of pages()) await session.go(path)
  expect(session.problems).toEqual([])
})

test('every page passes the automatic accessibility checks, light and dark', async () => {
  const problems: string[] = []
  for (const dark of [false, true]) {
    const session = await open({ dark })
    for (const path of pages()) {
      await session.go(path)
      problems.push(...(await accessibilityProblems(session.page, `${dark ? 'dark ' : ''}${path}`)))
    }
    expect(session.problems).toEqual([])
  }
  expect(problems).toEqual([])
})

test('the keyboard reaches the controls of the main pages, and each shows it has the focus', async () => {
  const session = await open()
  const unmarked: string[] = []
  const left: string[] = []
  const paths = ['/', `/?agent=${ids.mira}`, '/usage', '/attention', '/agents', '/config']
  for (const path of [...paths, '/config/you?open=about-you']) {
    await session.go(path)
    await session.page.locator('body').click({ position: { x: 1, y: 1 } })
    const seen = new Set<string>()
    let inEditor: string | null = null
    for (let step = 0; step < 80; step++) {
      // Out of a Markdown editor's text: Escape, then Tab.
      if (inEditor) await session.page.keyboard.press('Escape')
      await session.page.keyboard.press('Tab')
      const focused = (await session.page.evaluate(FOCUSED)) as {
        key: string
        name: string
        marked: boolean
        editor: boolean
      } | null
      if (inEditor && focused && !focused.editor) left.push(`${path}: ${inEditor}`)
      inEditor = focused?.editor ? focused.name : null
      if (!focused || seen.has(focused.key)) break
      seen.add(focused.key)
      if (!focused.marked) unmarked.push(`${path}: ${focused.name}`)
    }
    expect(seen.size, path).toBeGreaterThan(3)
  }
  expect(unmarked).toEqual([])
  // About you's text was reached, and left.
  expect(left.filter((entry) => entry.startsWith('/config/you?open=about-you: '))).toHaveLength(1)
  expect(session.problems).toEqual([])
})

test('a question asked elsewhere reaches the open page at once, without polling', async () => {
  const session = await open()
  await session.go('/', 1500)
  const polled: string[] = []
  session.page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path === '/api/activity' || path === '/api/attention/summary') polled.push(path)
  })
  const waiting = session.page.getByRole('region', { name: 'Overview' }).getByRole('link', {
    name: /Quill.*Waiting for you/,
  })
  await pw(waiting).toHaveCount(0)

  void instance
    .chat(ids.quill, 'Before you finalise it: ask me which headline to use.', {
      questionMode: 'web',
    })
    .catch(() => {})
  // The first turn of the run starts a worker on a cold machine, so it may take a while to ask; that
  // the page learns of it without polling is what `polled` holds.
  await pw(waiting).toContainText('Waiting for you: a question', { timeout: 15_000 })
  await pw(session.page.getByRole('link', { name: /Attention.*1 open item/ })).toBeVisible()
  await pw(session.page).toHaveTitle(/^\(1\) /)
  await session.page.waitForTimeout(4_000)
  expect(polled).toEqual([])
  expect(session.problems).toEqual([])
})

test('a question is answered in the conversation and the turn goes on', async () => {
  const session = await open()
  await session.go(`/?agent=${ids.dev}`)
  const composer = session.page.getByPlaceholder('Message Dev')
  await composer.fill('The diff looks good. Which one should we deploy to?')
  await composer.press('Enter')
  const questions = session.page.getByRole('region', { name: 'Agent questions' })
  await pw(questions).toContainText('Where should the dark-mode build go first?', {
    timeout: 15_000,
  })
  await questions.getByRole('button', { name: /Staging/ }).click()
  await pw(session.page.getByText('Understood. I will go with that.')).toBeVisible({
    timeout: 15_000,
  })
  await pw(questions).toHaveCount(0)
  expect(session.problems).toEqual([])
})

test('dropdowns pick, and shortcuts open only outside fields and lists', async () => {
  const session = await open()
  await session.go('/attention')
  const page = session.page
  await page.getByRole('combobox', { name: 'Severity' }).click()
  // `?` inside an open list does not open the shortcuts.
  await page.keyboard.press('?')
  await pw(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toHaveCount(0)
  // A busy page runs its timers late, after keys pressed since: the list and the shortcuts give
  // the focus back with one, due once they close. Here those run only after ⌘K.
  await page.evaluate(HOLD_TIMERS)
  await page.getByRole('option', { name: 'Errors', exact: true }).click()
  await pw(page.getByRole('combobox', { name: 'Severity' })).toContainText('Errors')

  // A closed dropdown keeps the focus after a pick; the shortcuts work from there.
  await page.getByRole('combobox', { name: 'Severity' }).focus()
  await page.keyboard.press('?')
  await pw(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible()
  await page.keyboard.press('Escape')
  await pw(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toHaveCount(0)

  await page.keyboard.press('Control+k')
  expect(await page.evaluate<number>('window.releaseTimers()')).toBeGreaterThan(0)
  await pw.poll(() => page.evaluate<string>(FOCUSED_ON)).toBe('Jump to or do anything')
  await page.keyboard.type('Dev')
  // Typed and entered at once, before the palette's lists have arrived.
  await page.keyboard.press('Enter')
  await pw(page).toHaveURL(new RegExp(`agent=${ids.dev}`))
  await pw(page.getByPlaceholder('Message Dev')).toBeVisible()
  expect(session.problems).toEqual([])
})

test('a menu gives the focus back to its button, unless a dialog opened meanwhile has it', async () => {
  const session = await open()
  await session.go('/attention')
  const page = session.page
  const menu = page.getByRole('button', { name: 'Theme, notifications and log out' })
  const pick = page.getByRole('menuitemradio', { name: 'Same as this computer' })
  await menu.click()
  await pick.click()
  await pw.poll(() => page.evaluate<string>(FOCUSED_ON)).toBe('Theme, notifications and log out')
  // A busy page runs the menu's timer late: here after ⌘K, whose field keeps the focus.
  await menu.click()
  await page.evaluate(HOLD_TIMERS)
  await pick.click()
  await page.keyboard.press('Control+k')
  expect(await page.evaluate<number>('window.releaseTimers()')).toBeGreaterThan(0)
  await pw.poll(() => page.evaluate<string>(FOCUSED_ON)).toBe('Jump to or do anything')
  expect(session.problems).toEqual([])
})

test('on a phone, the Agents waiting for you are above the list', async () => {
  const session = await open({ width: 390, height: 844 })
  await session.go('/')
  const strip = session.page.getByRole('region', { name: 'Waiting for you' })
  await pw(strip).toHaveCount(0)
  void instance
    .chat(ids.quill, 'Before you finalise it: ask me which headline to use.', {
      questionMode: 'web',
    })
    .catch(() => {})
  await pw(strip).toContainText('Quill', { timeout: 5_000 })
  await strip.getByRole('link', { name: /Quill/ }).click()
  await pw(session.page.getByRole('region', { name: 'Agent questions' })).toContainText(
    'Which headline should the announcement use?',
  )
  expect(session.problems).toEqual([])
})

// Run in the page: a push service that gives a subscription whose address nothing answers at
// (`.invalid` never resolves), with keys a browser would give (those of RFC 8291's example).
const STAND_IN_PUSH_SERVICE = `(() => {
  const keys = {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }
  const made = (key) => ({
    endpoint: 'https://push.invalid/e2e',
    options: { applicationServerKey: key },
    toJSON: () => ({ endpoint: 'https://push.invalid/e2e', keys }),
    unsubscribe: async () => {
      localStorage.removeItem('e2e-push')
      return true
    },
  })
  PushManager.prototype.subscribe = async (options) => {
    const key = new Uint8Array(options.applicationServerKey)
    localStorage.setItem('e2e-push', JSON.stringify(Array.from(key)))
    return made(key.buffer)
  }
  PushManager.prototype.getSubscription = async () => {
    const stored = localStorage.getItem('e2e-push')
    return stored ? made(new Uint8Array(JSON.parse(stored)).buffer) : null
  }
})()`

// Run in the service worker: keep what it asks the browser to show, in `self.shown`.
const RECORD_SHOWN = `(() => {
  self.shown = []
  const show = self.registration.showNotification.bind(self.registration)
  self.registration.showNotification = (title, options) => {
    self.shown.push({
      title,
      body: options && options.body,
      tag: options && options.tag,
      renotify: options && options.renotify,
      url: options && options.data && options.data.url,
    })
    return show(title, options)
  }
})()`

test('notifications are turned on and off from the session menu; without a push service an open page notifies', async () => {
  const session = await open()
  await session.context.grantPermissions(['notifications'], { origin: instance.web })
  // A browser without a push service, as many are: nothing leaves this computer.
  await session.context.addInitScript(
    "PushManager.prototype.subscribe = () => Promise.reject(new DOMException('no push service', 'AbortError'))",
  )
  await session.go('/')
  const page = session.page
  const menu = page.getByRole('button', { name: 'Theme, notifications and log out' })
  await menu.click()
  await page.getByRole('menuitem', { name: /Notify me on this device/ }).click()
  const off = page.getByRole('menuitem', { name: /Turn off notifications/ })
  await pw(off).toBeVisible()
  await pw(off).toContainText('Bazilion is in the background')
  await page.keyboard.press('Escape')

  // The card says how this device is notified, and that the rest was asked for in vain.
  await session.go('/config/you?open=notifications')
  const card = page.getByRole('region', { name: 'Notifications on your devices' })
  await pw(card).toContainText('while a Bazilion tab is open')
  await card.getByRole('button', { name: 'Also while Bazilion is closed' }).click()
  await pw(card.getByRole('alert')).toContainText('no push service')
  await pw(card).toContainText('No device is notified while Bazilion is closed')

  await menu.click()
  await page.getByRole('menuitem', { name: /Turn off notifications/ }).click()
  await menu.click()
  await pw(page.getByRole('menuitem', { name: /Notify me on this device/ })).toBeVisible()
  const state = (await instance.api('/api/push')) as { devices: unknown[] }
  expect(state.devices).toEqual([])
  expect(session.problems).toEqual([])
})

test('Bazilion can be put on a home screen: the page names its manifest and icons', async () => {
  const session = await open()
  await session.go('/')
  const href = await session.page.locator('link[rel=manifest]').getAttribute('href')
  expect(href).toBe('/manifest.webmanifest')
  const response = await session.page.request.get(`${instance.web}${href}`)
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toMatch(/json/)
  const manifest = (await response.json()) as {
    name: string
    display: string
    start_url: string
    icons: Array<{ src: string; sizes: string; purpose: string }>
  }
  expect(manifest).toMatchObject({ name: 'Bazilion', display: 'standalone', start_url: '/' })
  // Each icon is there, at the size it says; one is cut to the system's own shape.
  expect(manifest.icons.map((icon) => icon.purpose).sort()).toEqual(['any', 'any', 'maskable'])
  const touch = await session.page.locator('link[rel=apple-touch-icon]').getAttribute('href')
  for (const src of [...manifest.icons.map((icon) => icon.src), touch]) {
    const icon = await session.page.request.get(`${instance.web}${src}`)
    expect(icon.status()).toBe(200)
    expect(icon.headers()['content-type']).toBe('image/png')
  }
  // The manifest and the icons are read before anyone signs in, as the logo is.
  const anonymous = await browser.newContext()
  try {
    expect((await anonymous.request.get(`${instance.web}${href}`)).status()).toBe(200)
    expect((await anonymous.request.get(`${instance.web}/sw.js`)).status()).toBe(200)
  } finally {
    await anonymous.close()
  }
  expect(session.problems).toEqual([])
})

test('a device is notified while Bazilion is closed: it subscribes, is listed and tested, and shows what it is sent', async () => {
  const session = await open()
  await session.context.grantPermissions(['notifications'], { origin: instance.web })
  // A push service that hands out an address nothing answers at (`.invalid` never resolves), so
  // that the page and the daemon do all of their part and nothing leaves this computer.
  await session.context.addInitScript(STAND_IN_PUSH_SERVICE)
  const page = session.page
  // A page that has the focus says so, which is what holds notifications back: once, and never
  // "no longer" while it still has it (that would send what the page itself is showing).
  let said: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/api/presence')) said.push(request.postData() ?? '')
  })
  // The page that was there before says "no longer" as it goes: only the new one is counted.
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) said = []
  })
  const present = page.waitForResponse(
    (response) => response.url().endsWith('/api/presence') && response.status() === 200,
  )
  await session.go('/config/you?open=notifications', 2_000)
  await present
  expect(said).toEqual(['{"focused":true}'])
  const card = page.getByRole('region', { name: 'Notifications on your devices' })
  await pw(card).toContainText('Off for this device')
  await pw(card).toContainText('No device is notified while Bazilion is closed')
  await card.getByRole('button', { name: 'Notify this device' }).click()
  await pw(card).toContainText('On for this device')
  await pw(card).toContainText('also while Bazilion is closed')
  await pw(card.getByRole('listitem')).toContainText('Chrome on Linux')
  await pw(card.getByRole('listitem')).toContainText('This device')
  await pw(card.getByRole('listitem')).toContainText('not notified yet')
  // The buttons are back from the pale they have while the card works.
  await pw(card.getByRole('button', { name: 'Turn off for this device' })).toBeEnabled()
  await page.waitForTimeout(400)
  expect(await accessibilityProblems(page, 'a device that is notified')).toEqual([])

  // Loaded again, the browser is still the device it was: one row, not two.
  await session.go('/config/you?open=notifications')
  await pw(card.getByRole('listitem')).toHaveCount(1)

  // What the service worker does with a push: the notification, with where a tap leads. Read
  // from the worker itself: Chrome forgets a notification that is asked about before it is up.
  const worker =
    session.context.serviceWorkers()[0] ?? (await session.context.waitForEvent('serviceworker'))
  await worker.evaluate(RECORD_SHOWN)
  const shown = () => worker.evaluate('self.shown') as Promise<unknown[]>
  const cdp = await session.context.newCDPSession(page)
  const registered = new Promise<string>((resolve) => {
    cdp.on('ServiceWorker.workerRegistrationUpdated', (event) => {
      const registration = event.registrations.find((entry) => !entry.isDeleted)
      if (registration) resolve(registration.registrationId)
    })
  })
  await cdp.send('ServiceWorker.enable')
  const push = async (data: string) =>
    cdp.send('ServiceWorker.deliverPushMessage', {
      origin: instance.web,
      registrationId: await registered,
      data,
    })
  const question = {
    title: 'Mira is waiting for your answer',
    body: 'Which headline?',
    tag: 'agent_question:e2e',
    url: `/?agent=${ids.mira}`,
  }
  await push(JSON.stringify(question))
  // One with a tag takes the place of an earlier one of that tag, and is announced again.
  await pw.poll(shown).toEqual([{ ...question, renotify: true }])
  // What is not what the daemon sends still shows something, and leads nowhere else: not by a
  // full address, nor by the two ways a path can name another site.
  await push(JSON.stringify({ title: 7, url: 'https://elsewhere.example/' }))
  await push('not a message')
  await push(JSON.stringify({ title: 'Slashes', url: '//elsewhere.example/x' }))
  await push(JSON.stringify({ title: 'Backslash', url: '/\\elsewhere.example/x' }))
  await push(JSON.stringify({ title: 'Path', url: '/config/you?x=1#top' }))
  await pw.poll(shown).toEqual([
    { ...question, renotify: true },
    { title: 'Bazilion', body: '', url: '/' },
    { title: 'Bazilion', body: '', url: '/' },
    { title: 'Slashes', body: '', url: '/' },
    { title: 'Backslash', body: '', url: '/' },
    { title: 'Path', body: '', url: '/config/you?x=1#top' },
  ])
  await cdp.detach()

  // A test from the card: the daemon encrypts, signs and sends, and says what its push service
  // answered. This one's address does not exist.
  await card.getByRole('button', { name: 'Send a test notification to Chrome on Linux' }).click()
  await pw(card.getByRole('alert')).toContainText('Chrome on Linux was not reached')
  await pw(card.getByRole('listitem')).toContainText('Not reached')
  await pw(card.getByRole('button', { name: 'Turn off for this device' })).toBeEnabled()
  await page.waitForTimeout(400)
  expect(await accessibilityProblems(page, 'a device that was not reached')).toEqual([])

  await card.getByRole('button', { name: 'Remove Chrome on Linux' }).click()
  await pw(card).toContainText('Off for this device')
  await pw(card).toContainText('No device is notified while Bazilion is closed')
  const state = (await instance.api('/api/push')) as { devices: unknown[] }
  expect(state.devices).toEqual([])
  expect(session.problems).toEqual([])
})

test('Usage counts the model calls, per Agent and per day, and the chart is read by keyboard', async () => {
  const session = await open()
  await session.go('/usage')
  const page = session.page
  const totals = page.getByRole('region', { name: 'Spent' })
  await pw(totals).toContainText('$0.00')
  // The stand-in model is a local server: tokens, no money.
  await pw(totals.getByRole('definition').nth(2)).not.toHaveText('0')
  await page.getByRole('region', { name: 'By Agent' }).getByRole('link', { name: 'Dev' }).click()
  await pw(page).toHaveURL(new RegExp(`agent=${ids.dev}`))
  await pw(page.getByText('Only Dev')).toBeVisible()
  await page.getByRole('button', { name: '7 days' }).click()
  await pw(page).toHaveURL(/days=7(&|$)/)
  await pw(page.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true')
  const chart = page.getByRole('slider')
  await chart.focus()
  const today = await chart.getAttribute('aria-valuetext')
  await page.keyboard.press('ArrowLeft')
  await pw(chart).not.toHaveAttribute('aria-valuetext', today ?? '')
  await page.getByRole('button', { name: 'Show every Agent' }).click()
  await pw(page.getByText('Only Dev')).toHaveCount(0)
  expect(session.problems).toEqual([])
})

test('words typed in Jump to find a message and open its conversation on it', async () => {
  const session = await open()
  await session.go('/')
  const page = session.page
  await page.keyboard.press('Control+k')
  await page.keyboard.type('warmer headline')
  const found = page.getByRole('option', { name: /headline is plain/ })
  await pw(found).toBeVisible({ timeout: 5_000 })
  await found.click()
  await pw(page).toHaveURL(new RegExp(`agent=${ids.quill}`))
  await pw(page.locator('.found-message')).toContainText('I can make it warmer')
  // Found: the words leave the address.
  await pw(page).not.toHaveURL(/find=/)
  expect(session.problems).toEqual([])
})

test('what Jump to found in a conversation shows the word it found, whatever the width', async () => {
  for (const width of [1280, 390]) {
    const session = await open({ width, height: 844 })
    await session.go('/')
    const page = session.page
    await page.keyboard.press('Control+k')
    await page.keyboard.type('dark mode')
    await pw(page.getByRole('option', { name: /dark/i }).first()).toBeVisible({ timeout: 5_000 })
    // The first word found in each result is whole inside its lines, not cut off at their end.
    const cut = await page.evaluate(`[...document.querySelectorAll('#jump-results [role=option]')]
      .map((option) => option.querySelector('strong'))
      .filter((mark) => {
        if (!mark) return false
        const lines = mark.parentElement.getBoundingClientRect()
        const word = mark.getBoundingClientRect()
        return word.right > lines.right + 1 || word.bottom > lines.bottom + 1
      }).length`)
    expect(cut, `width ${width}`).toBe(0)
    expect(session.problems).toEqual([])
  }
})

test('a link to an Agent or a template that no longer exists says so, and the address drops it', async () => {
  const session = await open()
  const page = session.page
  await session.go('/?agent=0b9d6c1e-2f43-4c55-9d1a-6f2c1f3e8a70&panel=agent&section=schedules')
  const gone = page.getByRole('status').filter({ hasText: 'That Agent no longer exists.' })
  await pw(gone).toBeVisible()
  // Said by a screen reader: it came into a live region that was on the page before it.
  await pw(gone).toHaveAttribute('aria-live', 'polite')
  await pw(page).not.toHaveURL(/agent=|section=/)
  expect(await accessibilityProblems(page, 'a link to an Agent that is gone')).toEqual([])
  await gone.getByRole('button', { name: 'Dismiss' }).click()
  await pw(gone).toHaveCount(0)

  for (const [path, list, what] of [
    [
      '/templates/agents/gone-template',
      '/templates/agents',
      'That Agent template no longer exists.',
    ],
    ['/templates/teams/gone-crew', '/templates/teams', 'That Team template no longer exists.'],
  ] as const) {
    await session.go(path)
    const notice = page.getByRole('status').filter({ hasText: what })
    await pw(notice).toContainText(path.split('/')[3] ?? '')
    await pw(notice).toHaveAttribute('aria-live', 'polite')
    await pw(page).toHaveURL(new RegExp(`${list}$`))
    expect(await accessibilityProblems(page, `a link to a gone ${list}`)).toEqual([])
  }
  expect(session.problems).toEqual([])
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
  // A window as people have it, where a view is tall: Mira's conversation is longer than it.
  const roomy = await open({ width: 1440, height: 900 })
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

/**
 * An Agent of the Launch Team that has said nothing yet, its conversation open (in a tall window
 * unless said), for `run`. It is gone afterwards, whatever `run` did: a turn still running is
 * stopped first, since an Agent at work is not removed.
 */
async function withWriter(
  name: string,
  run: (writer: {
    session: Session
    page: Session['page']
    log: ReturnType<Session['page']['getByRole']>
    way: ReturnType<Session['page']['getByRole']>
    say: (words: string) => Promise<void>
  }) => Promise<void>,
  window = { width: 1440, height: 900 },
) {
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name, teamId: 'launch' },
  })
  try {
    const session = await open(window)
    await session.go(`/?agent=${agent.id}`)
    const page = session.page
    await run({
      session,
      page,
      log: page.getByRole('log', { name: `Conversation with ${name}` }),
      way: page.getByRole('button', { name: 'Go to the latest message' }),
      say: async (words: string) => {
        await page.getByPlaceholder(`Message ${name}`).fill(words)
        await page.keyboard.press('Enter')
      },
    })
  } finally {
    await instance.api(`/api/agents/${agent.id}/cancel`, { method: 'POST' }).catch(() => {})
    await removeAgent(agent.id)
  }
}

/** How far the end of the conversation is below its view. */
const LEFT = `(() => {
  const log = document.querySelector('[role="log"]')
  return log.scrollHeight - log.scrollTop - log.clientHeight
})()`

/** The timeline's rail as it stands in the window: its handle, its marks, and the conversation. */
interface Rail {
  /** The middle of the rail, across. */
  x: number
  top: number
  bottom: number
  handle: { top: number; bottom: number }
  marks: { top: number; bottom: number }[]
  scrollTop: number
  total: number
  view: number
}
const RAIL = `(() => {
  const handle = document.querySelector('[data-timeline-handle]')
  const rail = handle.parentElement
  const log = document.querySelector('[role="log"]')
  const box = rail.getBoundingClientRect()
  const at = handle.getBoundingClientRect()
  return {
    x: box.left + box.width / 2,
    top: box.top,
    bottom: box.bottom,
    handle: { top: at.top, bottom: at.bottom },
    marks: Array.from(rail.querySelectorAll('button')).map((mark) => {
      const around = mark.getBoundingClientRect()
      return { top: around.top, bottom: around.bottom }
    }),
    scrollTop: log.scrollTop,
    total: log.scrollHeight,
    view: log.clientHeight,
  }
})()`
const middleOf = (rail: Rail) => (rail.handle.top + rail.handle.bottom) / 2
/** How far of its way along the rail the handle has gone, from 0 to 1. */
const wayOf = (rail: Rail) =>
  (rail.handle.top - rail.top) / (rail.bottom - rail.top - (rail.handle.bottom - rail.handle.top))
/**
 * A height of the rail between two others that is on no mark, with room around it: the middle
 * of the widest stretch the marks leave free there.
 */
function besideTheMarks(rail: Rail, from: number, to: number): number {
  let best = { from: 0, to: 0 }
  let start: number | null = null
  for (let y = Math.ceil(from); y <= Math.floor(to) + 1; y++) {
    const free =
      y <= Math.floor(to) && !rail.marks.some((mark) => y >= mark.top - 2 && y <= mark.bottom + 2)
    if (free && start === null) start = y
    if (!free && start !== null) {
      if (y - 1 - start > best.to - best.from) best = { from: start, to: y - 1 }
      start = null
    }
  }
  if (best.to - best.from < 2) throw new Error('the marks leave no place free on the rail there')
  return Math.round((best.from + best.to) / 2)
}

test('a reader at the end stays there while a long reply is written, and is offered no way down', async () => {
  await withWriter('Scribe', async ({ session, page, log, way, say }) => {
    // Looked at while the reply is written. In every frame: is the way down offered? The reader
    // never scrolls, so it never should be. And each time the conversation changes its size,
    // once the page has answered that (an observer made after the page's own hears of it after
    // them): how far is the end? It is what the next frame shows.
    await page.evaluate(`(() => {
      const seen = (window.__written = { frames: 0, offered: 0, sizes: 0, farthest: 0 })
      const look = () => {
        seen.frames++
        if (document.querySelector('button[aria-label="Go to the latest message"]')) seen.offered++
        requestAnimationFrame(look)
      }
      look()
      const log = document.querySelector('[role="log"]')
      new ResizeObserver(() => {
        seen.sizes++
        seen.farthest = Math.max(seen.farthest, log.scrollHeight - log.scrollTop - log.clientHeight)
      }).observe(log.firstElementChild)
    })()`)
    await say('Write the plan out at length.')
    await pw(log).toContainText('That is the whole plan.', { timeout: 60_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    await page.waitForTimeout(500)
    const seen = (await page.evaluate(`(() => {
      const log = document.querySelector('[role="log"]')
      return { ...window.__written, views: log.scrollHeight / log.clientHeight, left: ${LEFT} }
    })()`)) as {
      frames: number
      offered: number
      sizes: number
      farthest: number
      views: number
      left: number
    }
    // Several views were written, and not in one piece (a slow computer draws several at once).
    expect(seen.views).toBeGreaterThan(2)
    expect(seen.sizes).toBeGreaterThan(3)
    // No frame showed the reader anywhere but at the end of what was written by then, they are
    // at the end of it all, and were never offered a way there.
    expect(seen.farthest).toBeLessThan(2)
    expect(seen.left).toBeLessThan(2)
    expect(seen.offered).toBe(0)
    await pw(way).toHaveCount(0)

    // Their own step up is another matter: the way down is there, and brings them back to follow.
    await log.hover()
    await page.mouse.wheel(0, -300)
    await pw(way).toBeVisible()
    await way.click()
    await pw(way).toHaveCount(0)
    await pw.poll(() => page.evaluate(LEFT), { timeout: 5_000 }).toBeLessThan(40)
    expect(session.problems).toEqual([])
  })
})

test('typing lines in the chat box moves the conversation only to keep its end in sight', async () => {
  await withWriter('Typist', async ({ session, page, log, way, say }) => {
    await say('Write the plan out at length.')
    await pw(log).toContainText('That is the whole plan.', { timeout: 60_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    await pw.poll(() => page.evaluate(LEFT), { timeout: 5_000 }).toBeLessThan(2)
    // Every move of the conversation from here, in every frame and at every scroll event: the box
    // growing a line may take it down to keep the end in sight, and nothing may take it up (the
    // box was measured folded to one line, which made the conversation taller for a moment and
    // pulled it up from the end, at every key).
    await page.evaluate(`(() => {
      const log = document.querySelector('[role="log"]')
      const seen = (window.__typed = { moves: 0, ups: 0, last: log.scrollTop })
      const look = () => {
        if (log.scrollTop < seen.last - 1) seen.ups++
        if (log.scrollTop > seen.last + 1) seen.moves++
        seen.last = log.scrollTop
      }
      log.addEventListener('scroll', look)
      const frame = () => {
        look()
        requestAnimationFrame(frame)
      }
      frame()
    })()`)
    const box = page.getByPlaceholder('Message Typist')
    await box.click()
    for (const [n, line] of ['One line', 'and a second', 'a third', 'and a fourth one'].entries()) {
      if (n > 0) await box.press('Shift+Enter')
      await box.pressSequentially(line, { delay: 20 })
    }
    // The box grew to four lines, and the page has drawn what that did.
    expect(await box.evaluate((field) => field.clientHeight)).toBeGreaterThan(80)
    await page.waitForTimeout(300)
    const seen = (await page.evaluate('window.__typed')) as { moves: number; ups: number }
    // Taken down as the box grew, and never up.
    expect(seen.moves).toBeGreaterThan(0)
    expect(seen.ups).toBe(0)
    expect(await page.evaluate(LEFT)).toBeLessThan(2)
    await pw(way).toHaveCount(0)
    expect(session.problems).toEqual([])
  })
})

test('a reader who goes up while a reply is written is not taken back down, and is offered the way', async () => {
  await withWriter('Copyist', async ({ session, page, log, way, say }) => {
    await say('Write the plan out three times.')
    // Well into the reply, and following it.
    await pw
      .poll(() => log.evaluate((el) => el.scrollHeight / el.clientHeight), { timeout: 60_000 })
      .toBeGreaterThan(2.5)
    await pw(way).toHaveCount(0)
    // A hand going up at an easy pace, a few pixels in each frame, while the reply is drawn
    // again in each: between two drawings it covers far less than what counts as the end. Were
    // each drawing to take the reader back there, they would never leave it.
    const box = await log.boundingBox()
    if (!box) throw new Error('the conversation is not on the page')
    // Looked at in every frame, from their first move up to their last: was the view higher
    // than in the frame before, and was it ever put back down? (By more than the browser moves
    // it to keep a reader's place.)
    await page.evaluate(`(() => {
      const seen = (window.__hand = { up: 0, back: 0, frames: 0 })
      const log = document.querySelector('[role="log"]')
      let last = log.scrollTop
      let since = 0
      const look = () => {
        const top = log.scrollTop
        if (seen.up > 0) since++
        if (top < last - 1) {
          seen.up++
          seen.frames = since + 1
        } else if (seen.up > 0 && top > last + 4) seen.back++
        last = top
        requestAnimationFrame(look)
      }
      look()
    })()`)
    const hand = await session.context.newCDPSession(page)
    await hand.send('Input.synthesizeScrollGesture', {
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 2),
      yDistance: 240,
      speed: 300,
      gestureSourceType: 'mouse',
    })
    // What is written from then on is below them: the way down is offered, and they stay.
    await pw(way).toBeVisible()
    // The hand's way up shows in the frames, most of them a step higher (a move that is undone
    // before its frame shows in none), and no frame shows the view put back.
    const hands = (await page.evaluate('window.__hand')) as {
      up: number
      back: number
      frames: number
    }
    expect(hands.up).toBeGreaterThan(3)
    expect(hands.up / hands.frames).toBeGreaterThan(0.5)
    expect(hands.back).toBe(0)
    const top = await log.evaluate((el) => el.scrollTop)
    await pw(log.getByText('That is the whole plan.')).toHaveCount(3, { timeout: 60_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    await page.waitForTimeout(300)
    // Not taken down by any of it: where they were, give or take what the browser does to keep
    // their place, with more than a view of the reply below them.
    expect(Math.abs((await log.evaluate((el) => el.scrollTop)) - top)).toBeLessThan(40)
    expect(await page.evaluate(LEFT)).toBeGreaterThan(await log.evaluate((el) => el.clientHeight))
    // Pressed, it takes them to the end, which they follow again.
    await way.click()
    await pw(way).toHaveCount(0)
    await pw.poll(() => page.evaluate(LEFT), { timeout: 5_000 }).toBeLessThan(40)
    expect(session.problems).toEqual([])
  })
})

test('the handle of the timeline while a reply is written: held at the end the reader follows on, dragged up they are not taken back down, and taken on the way to the end they stay where they took it', async () => {
  await withWriter('Scrivener', async ({ session, page, log, way, say }) => {
    await say('Write the plan out for a while.')
    // Well into the reply, and following it.
    await pw
      .poll(() => log.evaluate((el) => el.scrollHeight / el.clientHeight), { timeout: 60_000 })
      .toBeGreaterThan(2)
    await pw(way).toHaveCount(0)
    const railNow = () => page.evaluate(RAIL) as Promise<Rail>
    const frame = () =>
      page.evaluate('new Promise((done) => requestAnimationFrame(() => done(null)))')
    const sizes = () => log.evaluate((el) => ({ top: el.scrollTop, total: el.scrollHeight }))
    const left = () => page.evaluate(LEFT) as Promise<number>
    const view = await log.evaluate((el) => el.clientHeight)
    /**
     * Until more was written since `then` than counts as the end, with what `meanwhile` does in
     * between. The reply lasts long enough for all of it; a test that outlives it says so.
     */
    const written = async (then: { total: number }, meanwhile?: () => Promise<void>) => {
      const until = Date.now() + 15_000
      while ((await sizes()).total < then.total + 80) {
        if (Date.now() > until) throw new Error('nothing more is written: the reply is over')
        await (meanwhile ? meanwhile() : page.waitForTimeout(50))
      }
    }
    /** A hand that is never quite still: a pixel up and back, around a height of the rail. */
    const tremble = (x: number, y: number) => {
      let up = false
      return async () => {
        up = !up
        await page.mouse.move(x, up ? y - 1 : y)
        await page.waitForTimeout(40)
      }
    }

    // The handle is at the end of the rail. Taken there and held by a hand that trembles, while
    // more is written: the reader is at the end all along, and is offered no way down.
    const rail = await railNow()
    const grip = rail.handle.bottom - 6
    /** How far the conversation goes for a pixel of the handle, as the rail stood when taken. */
    const each =
      (rail.total - rail.view) / (rail.bottom - rail.top - (rail.handle.bottom - rail.handle.top))
    await page.mouse.move(rail.x, grip)
    await page.mouse.down()
    await written(await sizes(), tremble(rail.x, grip))
    await page.mouse.move(rail.x, grip)
    await pw.poll(left).toBeLessThan(2)
    await pw(way).toHaveCount(0)

    // Dragged up, a few pixels in each frame, while the reply is drawn again in each.
    for (let step = 1; step <= 24; step++) {
      await page.mouse.move(rail.x, grip - step * 5)
      await frame()
    }
    // They have left the end: the way down is offered. Held still, the handle keeps the
    // conversation where it is, while what is written goes on below.
    await pw(way).toBeVisible()
    const held = await sizes()
    await written(held)
    expect(Math.abs((await sizes()).top - held.top)).toBeLessThan(2)
    // And held by a hand that trembles: the conversation moves by that pixel's worth, not by
    // what is written meanwhile.
    const trembling = await sizes()
    await written(trembling, tremble(rail.x, grip - 120))
    await page.mouse.move(rail.x, grip - 120)
    await frame()
    expect(Math.abs((await sizes()).top - trembling.top)).toBeLessThan(each + 2)
    // Dragged to the top of the rail and let go: the start of the conversation.
    await page.mouse.move(rail.x, 2, { steps: 4 })
    await pw.poll(() => log.evaluate((el) => el.scrollTop)).toBe(0)
    await page.mouse.up()

    // The round button takes them to the end, which the conversation follows from the press
    // on. Two presses sent together, so that the second finds the conversation on its way.
    const hand = await session.context.newCDPSession(page)
    const mouse = (type: string, x: number, y: number) =>
      hand.send('Input.dispatchMouseEvent', {
        type: type as 'mousePressed',
        x,
        y,
        button: type === 'mouseMoved' ? 'none' : 'left',
        buttons: type === 'mousePressed' ? 1 : 0,
        clickCount: type === 'mouseMoved' ? 0 : 1,
      })
    const theButtonThen = async (x: number, y: number) => {
      const button = await way.boundingBox()
      if (!button) throw new Error('no way down is offered')
      const onButton = [button.x + button.width / 2, button.y + button.height / 2] as const
      await Promise.all([
        mouse('mouseMoved', ...onButton),
        mouse('mousePressed', ...onButton),
        mouse('mouseReleased', ...onButton),
        mouse('mouseMoved', x, y),
        mouse('mousePressed', x, y),
        mouse('mouseReleased', x, y),
      ])
      await page.mouse.move(0, 0)
    }
    /**
     * Until the conversation has come to rest: a press beside the handle takes it there smoothly,
     * and it is on its way for a moment.
     */
    const atRest = async () => {
      const until = Date.now() + 5_000
      let top = (await sizes()).top
      for (let still = 0; still < 5; ) {
        if (Date.now() > until) throw new Error('the conversation does not come to rest')
        await frame()
        const now = (await sizes()).top
        still = now === top ? still + 1 : 0
        top = now
      }
    }
    /** Where the reader is stays where it is while more is written, far from the end. */
    const theyStay = async () => {
      await atRest()
      const put = await sizes()
      await written(put)
      expect(Math.abs((await sizes()).top - put.top)).toBeLessThan(2)
      expect(await left()).toBeGreaterThan(view)
      await pw(way).toBeVisible()
    }

    // On its way, the handle is pressed where it is, on no mark, and let go: the conversation
    // stops there, near its start, and that is where they are.
    const atTop = await railNow()
    await theButtonThen(
      atTop.x,
      besideTheMarks(atTop, atTop.handle.top + 8, atTop.handle.bottom - 2),
    )
    await theyStay()
    expect((await sizes()).top, 'stopped near the start').toBeLessThan(view)

    // On its way again, the rail is pressed below the handle: the handle comes to the pointer,
    // short of the end, and that is where they are.
    const again = await railNow()
    const below = Math.round(again.handle.bottom + 60)
    expect(below, 'room on the rail below the handle').toBeLessThan(again.bottom - 60)
    await theButtonThen(again.x, below)
    await pw
      .poll(async () => {
        const now = await railNow()
        return now.handle.top <= below && below <= now.handle.bottom
      })
      .toBe(true)
    await theyStay()

    // Pressed and left alone, the button takes them to the end, which they follow again.
    await way.click()
    await page.mouse.move(0, 0)
    await pw.poll(left, { timeout: 10_000 }).toBeLessThan(2)
    await written(await sizes())
    await pw.poll(left).toBeLessThan(2)
    await pw(way).toHaveCount(0)
    expect(session.problems).toEqual([])
  })
})

test('the handle of the timeline taken at the end keeps the reader there when words come in before the hand moves', async () => {
  await withWriter('Clerk', async ({ session, page, log, way, say }) => {
    await say('Write the plan out at length.')
    await pw(log).toContainText('That is the whole plan.', { timeout: 60_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    await pw.poll(() => page.evaluate(LEFT), { timeout: 5_000 }).toBeLessThan(2)
    const rail = (await page.evaluate(RAIL)) as Rail
    const grip = rail.handle.bottom - 6
    await page.mouse.move(rail.x, grip)
    await page.mouse.down()
    // More of a reply, laid out below the view in the very moment of the hand's first move: the
    // page hears of the move first. Counted from the view, one pixel of it left them above what
    // had come in, and they no longer followed.
    await page.evaluate(`window.addEventListener('pointermove', () => {
      const more = document.createElement('div')
      more.style.height = '60px'
      document.querySelector('[role="log"]').firstElementChild.append(more)
    }, { capture: true, once: true })`)
    await page.mouse.move(rail.x, grip - 1)
    await page.mouse.move(rail.x, grip)
    await pw.poll(() => page.evaluate(LEFT), { timeout: 5_000 }).toBeLessThan(2)
    const { total } = (await page.evaluate(RAIL)) as Rail
    expect(total - rail.total, 'what came in is there').toBeGreaterThan(50)
    await page.mouse.up()
    await pw(way).toHaveCount(0)
    expect(session.problems).toEqual([])
  })
})

test('a long group of steps stays open while the Agent works through it, and folds when it is done', async () => {
  await withWriter('Noter', async ({ session, page, log, say }) => {
    await pw(log).toBeVisible()
    // Every state the group was drawn in, and whether the reply had come by then.
    await page.evaluate(`(() => {
      const seen = (window.groupStates = [])
      const log = document.querySelector('[role="log"]')
      new MutationObserver(() => {
        for (const button of log.querySelectorAll('button[aria-expanded]')) {
          const steps = /^(\\d+) steps?/.exec(button.textContent ?? '')
          if (!steps) continue
          const state = steps[1] + ' ' + button.getAttribute('aria-expanded') + ' ' +
            log.textContent.includes('All the notes are done.')
          if (seen[seen.length - 1] !== state) seen.push(state)
        }
      }).observe(log, { subtree: true, childList: true, attributes: true, characterData: true })
    })()`)
    await say('Go through the notes one by one.')
    await pw(log).toContainText('All the notes are done.', { timeout: 60_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    const group = log.locator('button[aria-expanded]').filter({ hasText: /^8 steps/ })
    // Done, and longer than a group shown open: it is folded to its line.
    await pw(group).toHaveAttribute('aria-expanded', 'false')
    const states = (await page.evaluate('window.groupStates')) as string[]
    // It grew to all eight steps, and stayed open until the Agent wrote its reply.
    expect(states).toContain('8 true false')
    expect(states.filter((state) => state.endsWith(' false false'))).toEqual([])
    expect(session.problems).toEqual([])
  })
})

test('what a reader opens at the end of a conversation stays where it is, and they are offered the way down', async () => {
  await withWriter(
    'Teller',
    async ({ session, page, log, way, say }) => {
      await say('Count to thirty.')
      await pw(log).toContainText('Counted to thirty.', { timeout: 60_000 })
      await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
      await page.waitForTimeout(500)
      expect(await page.evaluate(LEFT)).toBeLessThan(2)
      // The step, closed: its thirty lines show when it is opened.
      const step = log.locator('li > button[aria-expanded="false"]')
      const opened = log.locator('li > button[aria-expanded="true"]')
      await pw(step).toHaveCount(1)
      const place = async () => ({
        y: (await step.or(opened).boundingBox())?.y,
        height: await log.evaluate(
          (el) => el.firstElementChild?.getBoundingClientRect().height ?? 0,
        ),
      })
      const closed = await place()
      await step.click()
      await pw(opened).toHaveCount(1)
      await page.waitForTimeout(300)
      const shown = await place()
      // It made the conversation longer by more than counts as its end, below where they read:
      // the step has not moved, and the way to the end is offered.
      expect(shown.height - closed.height).toBeGreaterThan(40)
      expect(Math.abs((shown.y ?? 0) - (closed.y ?? -100))).toBeLessThan(2)
      await pw(way).toBeVisible()
      // Closed again, they are at the end as before, with nothing offered.
      await opened.click()
      await pw(step).toHaveCount(1)
      await pw(way).toHaveCount(0)
      expect(await page.evaluate(LEFT)).toBeLessThan(2)

      // Opened again, and something sent before the page has drawn anything in between, as a
      // busy computer has it: what they sent is at the end, and they with it. The step they
      // opened a moment before is no reason to leave their own message below them.
      await page.getByPlaceholder('Message Teller').fill('Thanks, that is all.')
      await page.evaluate(`(() => {
        document.querySelector('[role="log"] li > button[aria-expanded="false"]').click()
        document
          .querySelector('textarea[placeholder="Message Teller"]')
          .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })()`)
      await pw(log).toContainText('Noted. Tell me what you would like me to do next.', {
        timeout: 20_000,
      })
      await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
      await pw(opened).toHaveCount(1)
      await page.waitForTimeout(300)
      await pw(page.getByRole('button', { name: /new message/ })).toHaveCount(0)
      await pw(way).toHaveCount(0)
      expect(await page.evaluate(LEFT)).toBeLessThan(2)
      expect(session.problems).toEqual([])
    },
    // A window in which thirty lines are more than a view.
    { width: 1280, height: 520 },
  )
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

test('what a turn elsewhere adds shows at once, marked, with its progress card and drawing', async () => {
  const session = await open()
  await session.go(`/?agent=${ids.sage}`, 1500)
  const log = session.page.getByRole('log', { name: /Conversation with/ })
  // As a turn started from the terminal does: nothing to click to see it.
  void instance.chat(ids.sage, 'Please track the launch checklist for me.').catch(() => {})
  await pw(log).toContainText('The checklist is two-thirds done.', { timeout: 10_000 })
  await pw(session.page.locator('.arrived-message').first()).toBeAttached({ timeout: 5_000 })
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

test('a tab open across an upgrade says so, and its reload keeps what was typed', async () => {
  const session = await open()
  await session.go(`/?agent=${ids.sage}`, 1500)
  const field = session.page.getByRole('textbox', { name: 'Message Sage' })
  const notice = session.page.getByRole('status').filter({ hasText: 'Bazilion was updated' })
  // The page and the web server are one build (the client and the server bundles share its id):
  // the requests the chat made as it opened say nothing.
  await pw(notice).toHaveCount(0)
  await field.fill('A note I have not sent yet')
  // As after an upgrade: the server now answers from another build.
  await session.page.route('**/api/**', async (route) => {
    // The event stream passes as it is (it has no headers a page can read).
    if (route.request().url().includes('/api/events')) return route.continue()
    try {
      const response = await route.fetch()
      await route.fulfill({
        response,
        headers: { ...response.headers(), 'x-bazilion-build': 'a-newer-build' },
      })
    } catch {
      // The server is restarting: the request fails, as it would.
      await route.abort().catch(() => {})
    }
  })
  // The daemon restarts for the upgrade; the page's live feed comes back and asks which build
  // answers now.
  await instance.restart()
  await pw(notice).toBeVisible({ timeout: 30_000 })
  await session.page.unroute('**/api/**')
  await Promise.all([
    session.page.waitForEvent('framenavigated'),
    notice.getByRole('button', { name: 'Reload' }).click(),
  ])
  await session.page.waitForLoadState('load')
  await pw(session.page.getByRole('textbox', { name: 'Message Sage' })).toHaveValue(
    'A note I have not sent yet',
    { timeout: 10_000 },
  )
  await pw(notice).toHaveCount(0)
  await session.page.getByRole('textbox', { name: 'Message Sage' }).fill('')
  // Requests failed while the daemon was down, as they should; the page itself did not.
  expect(session.problems.filter((problem) => problem.startsWith('page error'))).toEqual([])
})

test('a page loaded after an upgrade is not told to reload by a file preview the browser kept', async () => {
  // The start of a saved text file is kept by the browser for an hour, with the build of the web
  // server that sent it. After an upgrade the page of the new build reads it again.
  const preview = (page: Session['page']) =>
    page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .filter((entry) => /\/api\/results\/[^/]+\/file/.test(entry.name))
        .map((entry) => (entry as PerformanceResourceTiming).transferSize),
    )
  const session = await open()
  const page = session.page
  await session.go(`/?agent=${ids.quill}&view=files`)
  const tile = page.locator('figure pre').first()
  await pw(tile).toContainText('# Paperboat 2.0 is here')
  const notice = page.getByRole('status').filter({ hasText: 'Bazilion was updated' })
  await pw(notice).toHaveCount(0)

  const newer = anotherWebBuild()
  try {
    // The upgrade: Bazilion starts again, and its web server is another build.
    await instance.restart({ webDist: newer })
    await pw(notice).toBeVisible({ timeout: 30_000 })
    await Promise.all([
      page.waitForEvent('framenavigated'),
      notice.getByRole('button', { name: 'Reload' }).click(),
    ])
    await page.waitForLoadState('load')
    // The page of the new build shows the same file: its preview is the one the browser kept,
    // which names the build before. That is no news of another upgrade.
    await pw(tile).toContainText('# Paperboat 2.0 is here')
    expect(await preview(page)).toContain(0)
    await page.waitForTimeout(1_000)
    await pw(notice).toHaveCount(0)
    expect(session.problems.filter((problem) => problem.startsWith('page error'))).toEqual([])
  } finally {
    await instance.restart()
    rmSync(newer, { recursive: true, force: true })
  }
})

test('Bazilion is opened from another device at the address saved in Setup, and this computer keeps its own', async () => {
  const gateway = await startGateway(instance.web)
  const device = await browser.newContext({ ignoreHTTPSErrors: true })
  const before = (await instance.api<{ text: string }>('/api/about-you')).text
  try {
    // Before Bazilion knows the address, the device is told why it gets nothing.
    const lost = await device.newPage()
    const refused = await lost.goto(`${gateway.origin}/`)
    expect(refused?.status()).toBe(403)
    await pw(lost.locator('body')).toContainText('not set to answer at this address')
    await pw(lost.locator('body')).toContainText('Setup → You and your devices')

    // On the computer: the card says what to run and takes the address.
    const session = await open()
    const page = session.page
    await session.go('/config/you?open=other-devices')
    const card = page.getByRole('region', { name: 'From other devices' })
    await pw(card).toContainText('This computer only')
    // A Mac with Tailscale's app is told the command inside it, which a shell has no name for.
    const app = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
    const tailscale = process.platform === 'darwin' && existsSync(app) ? app : 'tailscale'
    await pw(card).toContainText(`${tailscale} serve --bg --https=443 ${instance.web}`)
    const field = card.getByLabel('Address for other devices')
    // What is not an address of that kind is refused in words, under the field.
    await field.fill(instance.web)
    await card.getByRole('button', { name: 'Save' }).click()
    await pw(card.getByRole('alert')).toContainText('exact HTTPS address')
    await field.fill(`${gateway.origin}/`)
    await card.getByRole('button', { name: 'Save' }).click()
    await pw(card.getByText('On', { exact: true })).toBeVisible()
    await pw(card.getByLabel('Address for other devices')).toHaveValue(gateway.origin)
    // The refusal was an answer of the daemon (400), and the browser's own word about it.
    expect(session.problems.filter((problem) => !/\b400\b/.test(problem))).toEqual([])

    // The device opens it at once, with nothing restarted, and signs in with a token.
    const phone = await signIn(browser, instance, { at: gateway.origin, width: 390, height: 800 })
    sessions.push(phone)
    expect(new URL(phone.page.url()).origin).toBe(gateway.origin)
    const cookies = await phone.context.cookies()
    expect(cookies.map((cookie) => cookie.name).sort()).toEqual([
      '__Host-bz_csrf',
      '__Host-bz_session',
    ])
    for (const cookie of cookies) expect(cookie.secure, cookie.name).toBe(true)
    // It works there: a page that reads, and a change that is written (a request that carries
    // the session and its CSRF token, from that origin).
    await phone.go('/config/you?open=other-devices')
    const there = phone.page.getByRole('region', { name: 'From other devices' })
    await pw(there.getByText('On', { exact: true })).toBeVisible()
    await phone.go('/config/you?open=about-you')
    const about = phone.page.getByRole('region', { name: 'About you' })
    await about.getByLabel('About you').fill('Written from the phone.')
    await about.getByRole('button', { name: 'Save' }).click()
    await pw(about).toContainText('Saved.')
    expect((await instance.api<{ text: string }>('/api/about-you')).text.trim()).toBe(
      'Written from the phone.',
    )
    expect(phone.problems).toEqual([])

    // This computer goes on at its own address, in its own session.
    await session.go(`/?agent=${ids.sage}`)
    await pw(page.getByRole('textbox', { name: 'Message Sage' })).toBeVisible()
    expect((await session.context.cookies()).map((cookie) => cookie.name)).toContain(
      'bz_session_dev',
    )
  } finally {
    await instance.api('/api/config/fields/BAZILION_PUBLIC_ORIGIN', {
      method: 'PUT',
      body: { value: '' },
    })
    await instance.api('/api/about-you', { method: 'PUT', body: { text: before } })
    await device.close()
    await gateway.close()
  }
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

test('a common connection asks only for what it needs and keeps its secret', async () => {
  const session = await open()
  await session.go('/config/accounts')
  await session.page.getByRole('button', { name: 'Add', exact: true }).click()
  const all = session.page.getByRole('dialog', { name: 'Add an account or app' })
  await all.getByRole('searchbox', { name: 'Search accounts and apps' }).fill('notion')
  await all.getByRole('button', { name: /^Notion/ }).click()
  const dialog = session.page.getByRole('dialog', { name: 'Connect Notion' })
  const add = dialog.getByRole('button', { name: 'Connect Notion' })
  await pw(add).toBeDisabled()
  // Checked once it has faded in: halfway, its colours are blended with the page behind it.
  await session.page.evaluate(
    // A cancelled animation rejects its `finished`: it is over all the same.
    `Promise.allSettled(document.getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map((animation) => animation.finished))`,
  )
  expect(await accessibilityProblems(session.page, 'the Connect Notion dialog')).toEqual([])
  await dialog.getByLabel('Integration secret').fill('ntn_PRIVATE_E2E_VALUE')
  // What the app would download and run is never started here.
  await session.page.route('**/api/mcp-servers/*/check', (route) => route.abort())
  await add.click()
  await pw(dialog).toBeHidden()
  try {
    // Its own page, with the secret by its name alone.
    await pw(session.page.getByRole('heading', { level: 1, name: 'notion' })).toBeVisible()
    await pw(session.page.getByRole('region', { name: 'Keys and variables' })).toContainText(
      'NOTION_TOKEN',
    )
    expect(await session.page.content()).not.toContain('ntn_PRIVATE_E2E_VALUE')
    // The refused look was this test's own.
    expect(session.problems.filter((problem) => !/check|ERR_FAILED/.test(problem))).toEqual([])
  } finally {
    // No later turn may start it: it would download the server.
    const { servers } = await instance.api<{ servers: Array<{ id: string }> }>('/api/mcp-servers')
    for (const server of servers)
      await instance.api(`/api/mcp-servers/${server.id}`, { method: 'DELETE' })
  }
})

test('a model whose server does not say its window gets one set by hand, and its row says so', async () => {
  const { providers } = await instance.api<{ providers: Array<{ id: string; models: string[] }> }>(
    '/api/config/providers',
  )
  const before = providers.find((provider) => provider.id === 'lmstudio')?.models ?? []
  // A model the stand-in has not loaded: LM Studio says no window for it.
  await instance.api('/api/config/providers/lmstudio/models', {
    method: 'PUT',
    body: { models: [...before, 'unloaded-model'] },
  })
  try {
    const session = await open()
    await session.go('/config/accounts?open=lmstudio')
    const chat = session.page.getByRole('region', { name: 'Chat models' })
    await pw(chat).toContainText('Context window not known')
    await chat.getByRole('button', { name: 'Set the context window of unloaded-model' }).click()
    const dialog = session.page.getByRole('dialog', { name: 'Context window of unloaded-model' })
    await session.page.evaluate(
      `Promise.allSettled(document.getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished))`,
    )
    expect(await accessibilityProblems(session.page, 'the context window dialog')).toEqual([])
    const save = dialog.getByRole('button', { name: 'Save' })
    await dialog.getByLabel('Tokens').fill('a lot')
    await pw(save).toBeDisabled()
    await dialog.getByLabel('Tokens').fill('24,576')
    await save.click()
    await pw(dialog).toBeHidden()
    await pw(chat).toContainText('25k context, set by you')
    // The stand-in's own model keeps the window its server says.
    await pw(chat).toContainText('33k context, from the server')
    expect(session.problems).toEqual([])
  } finally {
    // Taking the model out of Chat forgets its window too.
    await instance.api('/api/config/providers/lmstudio/models', {
      method: 'PUT',
      body: { models: before },
    })
  }
})

test("a local server's list is read again on its page and in Chat models, and what it no longer lists is said", async () => {
  const { providers } = await instance.api<{ providers: Array<{ id: string; models: string[] }> }>(
    '/api/config/providers',
  )
  const before = providers.find((provider) => provider.id === 'lmstudio')?.models ?? []
  // In Chat, a model the server has since unloaded; the server has loaded another.
  await instance.api('/api/config/providers/lmstudio/models', {
    method: 'PUT',
    body: { models: [...before, 'unloaded-model'] },
  })
  model.setModels([model.model, 'paper-writer-8b'])
  try {
    const session = await open()
    const { page } = session
    await session.go('/config/accounts?open=lmstudio')
    const sheet = page.getByRole('region', { name: 'Chat models' })
    await sheet.getByRole('button', { name: 'Refresh' }).click()
    await pw(sheet).toContainText(
      'The server also lists 1 model that is not in Chat: paper-writer-8b. Choose models to add it.',
    )
    const gone = sheet.getByText('No longer listed by the server')
    await pw(gone).toHaveCount(1)
    expect(await accessibilityProblems(page, 'a provider read again on its page')).toEqual([])

    // Loaded again: nothing is said about it.
    model.setModels([model.model, 'paper-writer-8b', 'unloaded-model'])
    await sheet.getByRole('button', { name: 'Refresh' }).click()
    await pw(gone).toHaveCount(0)

    await sheet.getByRole('button', { name: 'Choose models' }).click()
    const picker = page.getByRole('dialog', { name: 'Chat models' })
    const part = picker.getByRole('region', { name: 'LM Studio' })
    await part.getByRole('checkbox', { name: /paper-writer-8b/ }).check()
    // The server unloads what was just ticked and loads another: the tick stays, and says so.
    model.setModels([model.model, 'unloaded-model', 'paper-writer-14b'])
    await part.getByRole('button', { name: "Refresh LM Studio's list" }).click()
    await pw(part.getByRole('checkbox', { name: /paper-writer-14b/ })).not.toBeChecked()
    const ticked = part.getByRole('checkbox', { name: /paper-writer-8b/ })
    await pw(ticked).toBeChecked()
    await pw(part.locator('label').filter({ hasText: 'paper-writer-8b' })).toContainText(
      'No longer listed by the server',
    )
    expect(await accessibilityProblems(page, 'Chat models read again')).toEqual([])
    await picker.getByRole('button', { name: 'Cancel' }).click()
    await pw(picker).toBeHidden()
    expect(session.problems).toEqual([])
  } finally {
    model.setModels([model.model])
    await instance.api('/api/config/providers/lmstudio/models', {
      method: 'PUT',
      body: { models: before },
    })
  }
})

test('multi-gufo’s models are offered on the page of what they make, and its own page says where the others go', async () => {
  const gufo = await startGufo()
  try {
    await instance.api('/api/config/providers/multi-gufo/connect', {
      method: 'POST',
      body: { fields: { MULTI_GUFO_URL: gufo.url }, models: ['chat'], test: false },
    })
    const session = await open()
    const { page } = session
    await session.go('/config?open=images')
    const card = page.getByRole('region', { name: 'For every Agent' })
    await card.getByRole('combobox', { name: 'Default model' }).click()
    await page.getByRole('option', { name: /qwen-image-2\.1-turbo.*multi-gufo/ }).click()
    await pw(card).toContainText('Not saved yet')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'Images with a multi-gufo model')).toEqual([])
    await card.getByRole('button', { name: 'Save' }).click()
    await pw(card.getByRole('button', { name: 'Save' })).toBeDisabled()
    await pw(page.getByRole('list', { name: 'Models you can choose from' })).toContainText(
      'Runs on your multi-gufo server',
    )
    const { images } = await instance.api<{ images: { selected: string } }>('/api/config/models')
    expect(images.selected).toBe('multi-gufo:qwen-image-2.1-turbo')

    await session.go('/config/accounts?open=multi-gufo')
    const sheet = page.getByRole('region', { name: 'Chat models' })
    await sheet.getByRole('button', { name: 'Refresh' }).click()
    await pw(sheet).toContainText(
      'The server also lists 1 model that is not in Chat: qwen4-35b-1m. Choose models to add it.',
    )
    await pw(sheet).toContainText(
      'Its other models are chosen elsewhere: qwen-image-2.1-turbo under Images; qwen3-tts-customvoice under Speech; qwen3-asr under Transcription; minimax-h3 under Video; yue2-3b under Music and sound; embeddinggemma-2 under Memory search. Bazilion does not use qwen3-tts-voicedesign, qwen3-reranker-0.6b.',
    )
    expect(session.problems).toEqual([])
  } finally {
    // Removing it takes its models out of the settings that chose them.
    await instance.api('/api/config/providers/multi-gufo', { method: 'DELETE' })
    await gufo.stop()
  }
})

test('an ability’s page connects the account a model needs and comes back with it chosen', async () => {
  const session = await open()
  const { page } = session
  try {
    await session.go('/config?open=audio')
    await pw(page.getByText('None of your accounts can do this yet.')).toBeVisible()
    await page.getByRole('link', { name: 'Connect ElevenLabs' }).click()
    // ElevenLabs has no chat model to ask: connecting saves its key and sends nothing.
    const connect = page.getByRole('dialog', { name: 'Connect ElevenLabs' })
    await connect.getByLabel(/API key/).fill('sk_not_a_real_elevenlabs_key_0000')
    await connect.getByRole('button', { name: 'Connect', exact: true }).click()
    // Back on the page, with the model chosen and not yet saved.
    await pw(connect).toBeHidden()
    const card = page.getByRole('region', { name: 'For every Agent' })
    const chosen = card.getByRole('combobox', { name: 'Default model' })
    await pw(chosen).toContainText('ElevenLabs')
    await pw(card.getByRole('button', { name: 'Save' })).toBeEnabled()
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'an ability after connecting its account')).toEqual([])
    // Leaving keeps the old choice: nothing was saved.
    const { audio } = await instance.api<{ audio: { selected: string } }>('/api/config/models')
    expect(audio.selected).toBe('off')
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/providers/elevenlabs', { method: 'DELETE' })
  }
})

test('an ability has a default and a fallback, and a template and an Agent choose their own', async () => {
  type Models = {
    images: {
      selected: string
      fallback: string
      chosenBy: { kind: string; id: string; model: string | null; fallback: string | null }[]
    }
  }
  const images = async () => (await instance.api<Models>('/api/config/models')).images
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name: 'Easel', teamId: 'launch' },
  })
  const session = await open()
  const { page } = session
  const pick = async (from: Locator, name: string, option: RegExp) => {
    await from.getByRole('combobox', { name: new RegExp(`^${name}`) }).click()
    await page.getByRole('option', { name: option }).click()
  }
  try {
    for (const [id, field] of [
      ['openai', 'OPENAI_API_KEY'],
      ['openrouter', 'OPENROUTER_API_KEY'],
    ] as const)
      await instance.api(`/api/config/providers/${id}/connect`, {
        body: { fields: { [field]: 'sk-not-a-real-key-000000000000' }, models: [], test: false },
      })
    await session.go('/config?open=images')
    const card = page.getByRole('region', { name: 'For every Agent' })
    await pick(card, 'Default model', /^GPT Image 2 \(OpenAI\)/)
    await pick(card, 'Fallback, when the provider refuses', /^Gemini.*OpenRouter$/)
    await card.getByRole('button', { name: 'Save' }).click()
    await pw(card.getByRole('button', { name: 'Save' })).toBeDisabled()
    await pw.poll(async () => (await images()).selected).toBe('openai:gpt-image-2')
    const behind = (await images()).fallback
    expect(behind).toMatch(/^openrouter:/)

    // The Agent, from the ability's page: another model. The row says so and comes first.
    const who = page.getByRole('region', { name: 'Templates and Agents' })
    await who.getByRole('searchbox').fill('Easel')
    await who.getByRole('button', { name: 'Change the models of Easel' }).click()
    const dialog = page.getByRole('dialog', { name: 'Images: Easel' })
    await pw(dialog.getByRole('combobox', { name: /^Model/ })).toContainText('GPT Image 2')
    await pick(dialog, 'Model', /^None/)
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'an Agent’s image model')).toEqual([])
    await dialog.getByRole('button', { name: 'Save' }).click()
    await pw(dialog).toBeHidden()
    await pw(who.getByRole('list', { name: 'Agents' })).toContainText('None')
    expect((await images()).chosenBy).toEqual([
      expect.objectContaining({ kind: 'agent', id: agent.id, model: 'off', fallback: null }),
    ])

    // The same choice in the Agent's own tab, saved as it is made and undone.
    await session.go(`/?agent=${agent.id}&panel=agent`)
    const line = page.getByRole('button', { name: /^Images/ })
    await pw(line).toContainText('None')
    await line.click()
    await page.getByRole('combobox', { name: 'Images: model' }).click()
    await page.getByRole('option', { name: /^Gemini/ }).click()
    await pw(page.getByText('Images changed. It applies from the next turn.')).toBeVisible()
    await pw(line).toContainText('Gemini')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'an Agent’s abilities')).toEqual([])
    await page.getByRole('button', { name: 'Undo' }).click()
    await pw(line).toContainText('None')
    await pw
      .poll(async () => (await images()).chosenBy.map((choice) => choice.model))
      .toEqual(['off'])

    // A template: its Agents follow it, unless they chose.
    await session.go('/templates/agents/default')
    const settings = page.getByRole('region', { name: 'Settings' })
    await settings.getByRole('button', { name: /^Images/ }).click()
    await settings.getByRole('combobox', { name: 'Images: fallback' }).click()
    await page.getByRole('option', { name: /^None/ }).click()
    await settings.getByRole('button', { name: 'Save' }).click()
    await pw
      .poll(async () => (await images()).chosenBy.find((choice) => choice.kind === 'template'))
      .toMatchObject({ id: 'default', model: null, fallback: 'off' })
    expect(session.problems).toEqual([])
  } finally {
    await instance.api(`/api/agents/${agent.id}`, { method: 'DELETE' })
    await instance.api('/api/profiles/default', {
      method: 'PATCH',
      body: { abilityModels: { images: { model: null, fallback: null } } },
    })
    for (const id of ['openai', 'openrouter'])
      await instance.api(`/api/config/providers/${id}`, { method: 'DELETE' })
    await instance.api('/api/config/fields', {
      method: 'PUT',
      body: { values: { BAZILION_IMAGE_MODEL: 'off', BAZILION_IMAGE_FALLBACK_MODEL: 'off' } },
    })
  }
})

test('an app that is signed out says so, is signed in from its page, renamed and deleted', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'bazilion-e2e-sign-in-'))
  const signedIn = join(folder, 'signed-in')
  const { server } = await instance.api<{ server: { id: string } }>('/api/mcp-servers', {
    body: {
      // Long enough that one of its tools goes past what models take.
      name: 'calendar_and_mail',
      transport: 'stdio',
      command: process.execPath,
      args: [
        join(import.meta.dirname, '../apps/daemon/test/fixtures/mcp-sign-in.mjs'),
        'code',
        signedIn,
      ],
    },
  })
  const session = await open()
  const { page } = session
  try {
    await instance.api(`/api/mcp-servers/${server.id}/check`, { body: {} })
    // Said on every page of Setup, and at the top of the list.
    await session.go('/config/accounts')
    await pw(page.getByText('calendar_and_mail is signed out.')).toBeVisible()
    await pw(page.getByRole('link', { name: /^Accounts and apps/ })).toContainText('signed out')
    expect(await accessibilityProblems(page, 'accounts with an app signed out')).toEqual([])
    await page.getByRole('link', { name: 'Sign in to calendar_and_mail' }).click()
    const card = page.getByRole('region', { name: 'It is signed out' })
    await card.getByRole('button', { name: 'Sign in' }).click()
    await pw(card.getByRole('link', { name: 'Open the sign-in page' })).toHaveAttribute(
      'href',
      'https://login.example.com/device',
    )
    await pw(card).toContainText('K7PQ4RTM')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'an app being signed in')).toEqual([])
    // The owner signs in there: the page finds out by itself.
    writeFileSync(signedIn, '')
    await pw(page.getByText('Signed in as you@example.com.')).toBeVisible({ timeout: 30_000 })
    await pw(card).toHaveCount(0)

    // The list says so too.
    await page.getByRole('link', { name: 'Accounts and apps', exact: true }).first().click()
    await pw(page.getByText('calendar_and_mail is signed out.')).toHaveCount(0)
    await page.getByRole('link', { name: /^calendar_and_mail/ }).click()

    // A shorter name gives back the tool the long one lost.
    await pw(page.getByText('Agents do not get 1 tool of it.')).toBeVisible()
    const settings = page.getByRole('region', { name: 'Settings' })
    await settings.getByLabel('Name').fill('cal')
    await settings.getByRole('button', { name: 'Save' }).click()
    await pw(page.getByRole('heading', { level: 1, name: 'cal', exact: true })).toBeVisible()
    await pw(page.getByText('Agents do not get 1 tool of it.')).toHaveCount(0)
    await pw(page.getByText('Agents have 4 tools of it.')).toBeVisible()

    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await page
      .getByRole('dialog', { name: 'Delete cal?' })
      .getByRole('button', { name: 'Delete cal' })
      .click()
    await pw(page).toHaveURL(/\/config\/accounts$/)
    await pw(page.getByRole('heading', { name: 'Apps your Agents work in' })).toHaveCount(0)
    expect((await instance.api<{ servers: unknown[] }>('/api/mcp-servers')).servers).toEqual([])
    expect(session.problems).toEqual([])
  } finally {
    await instance.api(`/api/mcp-servers/${server.id}`, { method: 'DELETE' }).catch(() => {})
    rmSync(folder, { recursive: true, force: true })
  }
})

test('a web service is added with its key, and deleted from its own page', async () => {
  const session = await open()
  const { page } = session
  try {
    await session.go('/config/accounts?add=brave')
    const dialog = page.getByRole('dialog', { name: 'Connect Brave Search' })
    await dialog.getByLabel(/API key/).fill('BSA-not-a-real-key-000000')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await pw(page.getByRole('heading', { level: 1, name: 'Brave Search' })).toBeVisible()
    await page.getByRole('link', { name: 'Open Web search' }).click()
    await pw(page.getByRole('region', { name: 'Settings' })).toContainText('Now: Brave.')
    await session.go('/config/accounts?open=brave')
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await page
      .getByRole('dialog', { name: 'Delete Brave Search?' })
      .getByRole('button', { name: 'Delete Brave Search' })
      .click()
    await pw(page).toHaveURL(/\/config\/accounts$/)
    await pw(page.getByRole('heading', { name: 'Web services' })).toHaveCount(0)
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/fields', {
      method: 'PUT',
      body: { values: { BRAVE_API_KEY: '' } },
    })
  }
})

test('first run connects a model, asks where commands run, and only then makes the first Agent', async () => {
  // A new installation of its own.
  const own = await startInstance({ modelUrl: model.url })
  try {
    const session = await signIn(browser, own)
    sessions.push(session)
    const { page } = session
    await pw(page).toHaveURL(/\/welcome$/)
    const steps = page.getByRole('list', { name: 'Steps' })
    await pw(steps.getByRole('listitem')).toHaveCount(4)
    await pw(steps.locator('[aria-current=step]')).toContainText('Choose a provider')

    // A model server on this computer: the stand-in answers as LM Studio.
    await page.getByRole('button', { name: /On this computer/ }).click()
    await page.getByRole('button', { name: 'Use LM Studio' }).click()
    await page.getByRole('button', { name: 'Connect and test' }).click()

    // The model works, and the page asks its one question instead of going on.
    const question = page.getByRole('region', { name: 'Where commands run' })
    await pw(question).toBeVisible({ timeout: 30_000 })
    await pw(steps.locator('[aria-current=step]')).toContainText('Where commands run')
    await pw(question.getByRole('status')).toContainText('LM Studio is connected.')
    const here = question.getByRole('radio', { name: 'On this computer' })
    const docker = question.getByRole('radio', { name: 'In a Docker container' })
    // Nothing is chosen for the person, and nothing goes on without a choice.
    await pw(here).not.toBeChecked()
    await pw(docker).not.toBeChecked()
    await pw(question.getByRole('button', { name: 'Continue' })).toBeDisabled()
    await pw(question).toContainText('can read, change and delete what you can')
    await pw(question.getByRole('link', { name: /What Bazilion protects/ })).toHaveAttribute(
      'href',
      'https://bazilion.com/docs/security/',
    )
    expect(await accessibilityProblems(page, 'the first-run question')).toEqual([])

    // Until it is answered the rest stays closed: for the API, and for every other page.
    expect(
      await own.api('/api/agents', { body: { profileId: 'default' } }).then(
        () => 'made',
        (error: Error) => error.message,
      ),
    ).toContain('say where Agents run commands first')
    await session.go('/')
    await pw(page).toHaveURL(/\/welcome$/)
    // Setup stays open, About you included: it can be written before the first Agent is made.
    // Its pages ask the daemon for nothing it refuses before first run is settled: not the
    // Attention count, not the live feed.
    const setup = await signIn(browser, own)
    try {
      for (const path of [
        '/config',
        '/config?open=chat',
        '/config?open=images',
        '/config?open=commands',
        '/config/accounts',
        '/config/you',
        '/config/you?open=telegram',
        '/config/you?open=notifications',
        '/config/you?open=signed-in',
        '/config/system',
      ]) {
        await setup.go(path)
        // No card says it could not load what it shows.
        await pw(setup.page.getByText('That did not work.')).toHaveCount(0)
      }
      // The header's Jump to opens on the pages there are, and asks for no list.
      await setup.page.getByRole('button', { name: /Jump to or do anything/ }).click()
      await pw(setup.page.getByRole('option', { name: /Setup/ }).first()).toBeVisible()
      await setup.page.keyboard.press('Escape')
      await setup.go('/config/you?open=about-you')
      const about = setup.page.getByRole('region', { name: 'About you' })
      await about.getByLabel('About you').fill('I am Lena.')
      await about.getByRole('button', { name: 'Save' }).click()
      await pw(about).toContainText('Saved. Agents read it from their next turn.')
      await pw(setup.page.getByRole('region', { name: 'Teams' })).toHaveCount(0)
      expect(setup.problems).toEqual([])
    } finally {
      await setup.close()
    }
    // Opened again, the page is at the question: the provider is there already.
    await pw(question).toBeVisible()
    await pw(steps.locator('[aria-current=step]')).toContainText('Where commands run')

    // Docker says what it would meet on this computer, whatever that is here.
    await docker.check()
    await pw(question).toContainText(/Docker (is|could not)/)
    await here.check()
    await question.getByRole('button', { name: 'Continue' }).click()

    await pw(steps.locator('[aria-current=step]')).toContainText('Start chatting')
    await pw(page.getByText('Commands run on this computer.')).toBeVisible()
    // Working in the owner's Chrome is suggested, never asked: the extension's steps and folder,
    // and that no Chrome is connected yet, as on Browser in Setup.
    const extension = page.getByRole('region', { name: 'Bazilion’s extension for Chrome' })
    await pw(extension).toContainText('Not connected')
    await pw(extension).toContainText('chrome://extensions')
    await pw(extension).toContainText(join(own.home, 'chrome-extension'))
    await pw(extension.getByRole('button', { name: 'Copy the folder' })).toBeVisible()
    await pw(page.getByText(/^Optional:/)).toBeVisible()
    expect(await accessibilityProblems(page, 'first run, done')).toEqual([])
    // Making the first Agent fails once: the page says why, where it happened, and tries again.
    await page.route(
      '**/api/agents',
      (route) =>
        route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'The Default template is gone.' }),
        }),
      { times: 1 },
    )
    await page.getByRole('button', { name: 'Start chatting' }).click()
    const refused = page.getByRole('alert').filter({ hasText: 'could not make your first Agent' })
    await pw(refused).toContainText('The Default template is gone.')
    await pw(page).toHaveURL(/\/welcome$/)
    await page.getByRole('button', { name: 'Try again' }).click()
    await pw(page).toHaveURL(/\/\?agent=/, { timeout: 30_000 })
    const tools = await own.api<{
      tools: { id: string; fields: { envVar: string; set: boolean; value?: string }[] }[]
    }>('/api/config/tools')
    expect(
      tools.tools
        .find((tool) => tool.id === 'commands')
        ?.fields.find((field) => field.envVar === 'BAZILION_BASH_SANDBOX'),
    ).toMatchObject({ set: true, value: 'off' })
    // The refused requests above were this test's own.
    expect(session.problems.filter((problem) => !/\b409\b/.test(problem))).toEqual([])
  } finally {
    await own.stop()
  }
})

test('Setup → System says which release the installation runs', async () => {
  const { version } = JSON.parse(
    readFileSync(join(import.meta.dirname, '../apps/cli/package.json'), 'utf8'),
  ) as { version: string }
  const session = await open()
  await session.go('/config/system')
  // On its line, the first of the page, and once opened.
  const line = session.page.getByRole('main').getByRole('listitem').first()
  await pw(line).toContainText(`Bazilion ${version}`)
  await line.getByRole('link').click()
  await pw(session.page.getByRole('region', { name: 'Version' })).toContainText(
    `Bazilion${version}`,
  )
  expect(session.problems).toEqual([])
})

test('a newer release is said at the top of every page and on Setup → System', async () => {
  const session = await open()
  await session.go('/config/system?open=version')
  const card = session.page.getByRole('region', { name: 'Version' })
  const chip = session.page.getByRole('link', { name: 'Update: Bazilion 99.0.0 is out' })
  await pw(card).toContainText('Up to date')
  await pw(card).toContainText(`${BUILT_VERSION}, the one that runs`)
  await pw(chip).toHaveCount(0)
  await instance.release('99.0.0')
  try {
    // The live feed says so: nothing was reloaded.
    await pw(chip).toBeVisible()
    await pw(card).toContainText('Update available')
    await pw(card).toContainText('Bazilion 99.0.0 is out.')
    await pw(card.getByRole('link', { name: 'What’s new' })).toHaveAttribute(
      'href',
      'https://bazilion.com/docs/whats-new/',
    )
    // This Bazilion was started with `bazilion serve` from the repository: it says why it
    // cannot update itself, and offers no button.
    await pw(card).toContainText('This install cannot update itself.')
    await pw(card.getByRole('button', { name: 'Update now' })).toHaveCount(0)
    expect(await accessibilityProblems(session.page, 'a newer release on System')).toEqual([])

    // Not looking for releases takes the notice from the top of the page; looking again brings
    // it back.
    const look = card.getByRole('switch', { name: 'Look for new releases' })
    await look.click()
    await pw(look).toHaveAttribute('aria-checked', 'false')
    await pw(chip).toHaveCount(0)
    await look.click()
    await pw(look).toHaveAttribute('aria-checked', 'true')
    await pw(chip).toBeVisible()

    // From any page, the notice leads to the card.
    await session.go('/agents')
    await chip.click()
    await pw(session.page).toHaveURL(/\/config\/system\?open=version$/)
    await pw(card).toBeVisible()
  } finally {
    await instance.release(BUILT_VERSION)
  }
  await pw(chip).toHaveCount(0)
  expect(session.problems).toEqual([])
})

test('a backup schedule saved on Setup → System makes the first backup at once', async () => {
  // Outside the home of the instance, as the folder of a schedule must be.
  const folder = mkdtempSync(join(tmpdir(), 'bazilion-e2e-backups-'))
  const archives = join(folder, 'archives')
  const session = await open()
  try {
    await session.go('/config/system?open=backup')
    const card = session.page.getByRole('region', { name: 'Backup' })
    await pw(card).toContainText('On a schedule')
    // Off: nothing was made and nothing is due, and no folder is asked for yet.
    await pw(card.getByRole('radio', { name: /^Off/ })).toBeChecked()
    await pw(card.getByLabel('Folder')).toHaveCount(0)
    await pw(card).not.toContainText('Last backup')

    await card.getByRole('radio', { name: /^Every day/ }).check()
    await card.getByLabel('Folder').fill(archives)
    await card.getByLabel('Keep').fill('3')
    // Save fades in as it becomes possible.
    await session.page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(session.page, 'System, choosing a schedule')).toEqual([])
    await card.getByRole('button', { name: 'Save' }).click()

    // Nobody reloads: the folder was empty, so the backup is made now, and the card follows it.
    await pw(card).toContainText('Saved.')
    await pw(card).toContainText('Last backup')
    await pw(card).toContainText(/Today, .* · [\d.]+ (KB|MB)/)
    await pw(card).toContainText('Next backup')
    const written = readdirSync(archives)
    expect(written).toHaveLength(1)
    expect(written[0]).toMatch(/^bazilion-scheduled-\d{4}-\d{2}-\d{2}T\d{6}Z\.tar\.gz$/)
    await pw(card).toContainText(written[0] ?? '')
    await pw(card.getByLabel('Keep')).toHaveValue('3')
    await session.page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(session.page, 'System, with a schedule')).toEqual([])
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/fields', {
      method: 'PUT',
      body: {
        values: {
          BAZILION_BACKUP_SCHEDULE: 'off',
          BAZILION_BACKUP_DIR: '',
          BAZILION_BACKUP_KEEP: '',
        },
      },
    })
    rmSync(folder, { recursive: true, force: true })
  }
})

// Run in the page: a dialog fades in, and is only as it will stay once that has ended.
const ANIMATIONS_OVER = `Promise.allSettled(document.getAnimations()
  .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
  .map((animation) => animation.finished))`

test('Update now asks first, says that Bazilion is updating, and then how it went', async () => {
  // A Bazilion of its own, told that whoever started it installs releases; the test plays that
  // part.
  const own = await startInstance({
    modelUrl: model.url,
    updater: { inPlace: true, command: 'curl -fsSL https://bazilion.com/install.sh | bash' },
  })
  try {
    await connectStandIn(own, DEMO_MODEL)
    await own.release('99.0.0')
    const session = await signIn(browser, own)
    sessions.push(session)
    await session.go('/config/system?open=version')
    const card = session.page.getByRole('region', { name: 'Version' })
    await card.getByRole('button', { name: 'Update now' }).click()
    const question = session.page.getByRole('dialog', { name: 'Update Bazilion to 99.0.0?' })
    await pw(question).toContainText(`Bazilion ${BUILT_VERSION} restarts as 99.0.0`)
    await pw(question).toContainText(`${BUILT_VERSION} comes back by itself`)
    await session.page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(session.page, 'the update question')).toEqual([])

    const ended = own.daemonEnded()
    await question.getByRole('button', { name: 'Update now' }).click()
    // No turn runs: the daemon ends at once, with the status that asks for the install.
    expect(await ended).toBe(75)
    const updating = session.page.getByRole('dialog', { name: 'Updating Bazilion to 99.0.0' })
    await pw(updating).toBeVisible({ timeout: 10_000 })
    await pw(updating).toContainText('this page comes back by itself')
    await session.page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(session.page, 'Bazilion updating')).toEqual([])

    // Whoever started the daemon found that the release does not start, and put this one back.
    const file = join(own.home, 'update.json')
    const request = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    expect(request).toMatchObject({ from: BUILT_VERSION, to: '99.0.0', state: 'requested' })
    const message = `Bazilion 99.0.0 did not start, so ${BUILT_VERSION} is back.`
    writeFileSync(
      file,
      JSON.stringify({
        ...request,
        state: 'failed',
        finishedAt: Date.now(),
        message,
        detail: 'bazilion daemon failed to start: the release said why',
      }),
    )
    await own.restart()

    await pw(updating).toBeHidden({ timeout: 30_000 })
    // Every page says how it went, until it is dismissed; the card keeps what the release said.
    const outcome = session.page.getByRole('status').filter({ hasText: message })
    await pw(outcome.first()).toBeVisible({ timeout: 15_000 })
    await pw(card.getByRole('alert')).toContainText(message)
    await card.getByText('What it said').click()
    await pw(card).toContainText('the release said why')
    expect(await accessibilityProblems(session.page, 'a failed update')).toEqual([])
    await card.getByRole('button', { name: 'Dismiss' }).click()
    await pw(card.getByRole('alert')).toHaveCount(0)
    await pw(session.page.getByText(message)).toHaveCount(0)
    // The release is still out, and can be tried again.
    await pw(card.getByRole('button', { name: 'Update now' })).toBeVisible()
    // Requests failed while the daemon was down, as they should; the page itself did not.
    expect(session.problems.filter((problem) => problem.startsWith('page error'))).toEqual([])
  } finally {
    await own.stop()
  }
})

test('an exchange between Agents going on shows in Connections, with what it used, and stops', async () => {
  // The scheduler is off: the message waits to be read, and its exchange goes on.
  await instance.api(`/api/agents/${ids.quill}/messages`, {
    body: { from: ids.mira, payload: { text: 'Draft the launch FAQ, please.' } },
  })
  const session = await open()
  await session.go(`/?agent=${ids.mira}&panel=connections`)
  const now = session.page.getByRole('region', { name: 'Going on now' })
  await pw(now).toContainText('Mira and Quill')
  await pw(now).toContainText('1 message since')
  // Nothing has used anything yet: no tokens to count.
  await pw(now).not.toContainText('tokens')
  // Each message still open, and whose turn it is.
  await pw(now.getByRole('list', { name: 'Open messages' })).toHaveText([
    "Mira's request waits for Quill",
  ])
  expect(await accessibilityProblems(session.page, 'the exchanges going on')).toEqual([])
  await now.getByRole('button', { name: 'Stop the exchange of Mira and Quill' }).click()
  await pw(now).toBeHidden()
  // It was stopped by you: Attention has nothing to say about it.
  const { items } = await instance.api<{ items: Array<{ kind: string }> }>(
    '/api/attention?state=open&limit=100',
  )
  expect(items.filter((item) => item.kind === 'exchange_stopped')).toEqual([])
  expect(session.problems).toEqual([])
})

test('a request opens a conversation of its own on the Agent that gets it, and says where it is', async () => {
  // A Bazilion of its own whose scheduler runs, so that the request is worked on.
  const own = await startInstance({ modelUrl: model.url, env: { BAZILION_SCHEDULER: 'on' } })
  try {
    await connectStandIn(own, DEMO_MODEL)
    const make = async (name: string) =>
      (
        await own.api<{ agent: { id: string } }>('/api/agents', {
          body: { profileId: 'default', name },
        })
      ).agent.id
    const ada = await make('Ada')
    const bo = await make('Bo')
    type Listed = {
      selectedId: string | null
      conversations: Array<{ id: string; title: string; fromAgentId: string | null }>
    }
    const before = (await own.api<Listed>(`/api/agents/${bo}/conversations`)).selectedId
    const sent = await own.api<{ id: string }>(`/api/agents/${bo}/messages`, {
      body: { from: ada, payload: { text: 'Plan the picnic.\nSaturday, eight people.' } },
    })
    // Bo's wake answers (the stand-in says it is on it), and the turn ends.
    await pw
      .poll(async () => (await own.api<{ state: string }>(`/api/messages/${sent.id}`)).state, {
        timeout: 60_000,
      })
      .toBe('ended')
    const listed = await own.api<Listed>(`/api/agents/${bo}/conversations`)
    const opened = listed.conversations.find((conversation) => conversation.fromAgentId === ada)
    expect(opened?.title).toBe('From Ada: Plan the picnic.')
    // What the owner had open stays the active conversation.
    expect(listed.selectedId).toBe(before)

    const session = await signIn(browser, own)
    sessions.push(session)
    const { page } = session
    await session.go(`/?agent=${bo}`)
    await page.getByRole('button', { name: /: conversations$|^Conversations$/ }).click()
    const item = page.getByRole('menuitem', { name: /From Ada: Plan the picnic\./ })
    await pw(item).toContainText('Opened by a request from an Agent')
    await item.click()
    // Read in the conversation, as Ada's words.
    await pw(page.getByRole('region', { name: 'Message from Ada' })).toContainText(
      'Saturday, eight people.',
    )
    await session.go(`/?agent=${bo}&section=mailbox`)
    const mail = page.locator('section[aria-labelledby="agent-mailbox"]')
    await pw(mail).toContainText('From Ada')
    await pw(mail).toContainText('Read')
    expect(await accessibilityProblems(page, 'a request read in its own conversation')).toEqual([])
    expect(session.problems).toEqual([])
  } finally {
    await own.stop()
  }
})

test('a request whose turn failed is tried again from its conversation and from Attention', async () => {
  const own = await startInstance({ modelUrl: model.url, env: { BAZILION_SCHEDULER: 'on' } })
  try {
    await connectStandIn(own, DEMO_MODEL)
    const make = async (name: string) =>
      (
        await own.api<{ agent: { id: string } }>('/api/agents', {
          body: { profileId: 'default', name },
        })
      ).agent.id
    const ada = await make('Ada')
    const bo = await make('Bo')
    const sent = await own.api<{ id: string }>(`/api/agents/${bo}/messages`, {
      body: { from: ada, payload: { text: 'Mend the kite.\nThe blue one.' } },
    })
    const state = async () => (await own.api<{ state: string }>(`/api/messages/${sent.id}`)).state
    await pw.poll(state, { timeout: 60_000 }).toBe('failed')

    const session = await signIn(browser, own)
    sessions.push(session)
    const { page } = session
    await session.go(`/?agent=${bo}`)
    await page.getByRole('button', { name: /: conversations$|^Conversations$/ }).click()
    await page.getByRole('menuitem', { name: /From Ada: Mend the kite\./ }).click()
    // Nobody here sent it, so the failure offers to try it again, not to send it again.
    const failure = page.getByRole('note').filter({ hasText: 'did not reply' })
    await pw(failure).toContainText('The model is not loaded.')
    await pw(failure).toContainText("Try again gives Ada's request to this Agent once more")
    await pw(failure).not.toContainText('Send your message again')
    expect(await accessibilityProblems(page, 'a failed request offered again')).toEqual([])
    await failure.getByRole('button', { name: 'Try again' }).click()
    await pw(failure).toContainText('Tried again: this Agent takes it in this conversation.')
    // It fails again; Attention lists the failed turn and gives it once more from there.
    await pw.poll(state, { timeout: 60_000 }).toBe('failed')
    await session.go('/attention')
    const row = page.getByRole('listitem').filter({ hasText: 'Turn for new mail failed' })
    await pw(row).toContainText('The model is not loaded.')
    expect(await accessibilityProblems(page, 'a failed turn to try again in Attention')).toEqual([])
    await row.getByRole('button', { name: 'Try again' }).click()
    await pw(
      page.getByRole('status').filter({ hasText: 'Tried again: Bo takes it next.' }),
    ).toBeVisible()
    await pw.poll(state, { timeout: 60_000 }).toBe('ended')
    await pw(page.getByText('Turn for new mail failed')).toHaveCount(0)
    expect(session.problems).toEqual([])
  } finally {
    await own.stop()
  }
})

test('a page opened before an upgrade reloads for the new build instead of failing', async () => {
  const session = await open()
  await session.go(`/?agent=${ids.mira}&panel=connections`)
  // As after an upgrade: the old build's map is gone from the server, once.
  let refused = 0
  await session.page.route(/\/assets\/ConnectionsView-[^/]+\.js$/, async (route) => {
    if (refused++ === 0) await route.fulfill({ status: 404, body: '' })
    else await route.continue()
  })
  await session.page.getByRole('link', { name: 'Open the map' }).click()
  await pw(session.page.getByRole('region', { name: /^Connections of/ })).toBeVisible({
    timeout: 15_000,
  })
  // After the reload the page asks for the map's file again, and gets it.
  await expect.poll(() => refused, { timeout: 10_000 }).toBe(2)
  // The refused file is the only problem, and the page recovered from it.
  const refusal = /ConnectionsView|dynamically imported|status of 404/
  expect(session.problems.filter((problem) => !refusal.test(problem))).toEqual([])
})

test('the live feed comes back after the daemon restarts', async () => {
  const session = await open()
  await session.go('/', 1500)
  await instance.restart()
  void instance
    .chat(ids.quill, 'Before you finalise it: ask me which headline to use.', {
      questionMode: 'web',
    })
    .catch(() => {})
  await pw(
    session.page
      .getByRole('region', { name: 'Overview' })
      .getByRole('link', { name: /Quill.*Waiting for you/ }),
  ).toBeVisible({ timeout: 20_000 })
  // Requests failed while the daemon was down, as they should; the page itself did not.
  expect(session.problems.filter((problem) => problem.startsWith('page error'))).toEqual([])
})

test('a compacted conversation keeps its earlier messages under a divider, the Agent can reread them, and a meter says how full it is', async () => {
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

  // At laptop widths beside the side panel, on a wide screen and on a phone, the meter under the
  // composer shows its figures whole, and the bar keeps its panel button.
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

const removeAgent = (id: string) =>
  instance.api(`/api/agents/${id}`, { method: 'DELETE' }).catch(() => {})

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
    await instance.chat(almanac.id, 'A note for later: the printer wants the files by Friday.')
    await pw.poll(messagesNow, { timeout: 10_000 }).toBe(messages + 2)
    await pw.poll(left).toBeLessThan(2)
    await pw(marks).toHaveCount(await log.locator('[data-mark]').count())
    const latest = marks.nth(await markOf(log.locator('[data-mark="turn"]').last()))
    const latestAt = await latest.boundingBox()
    if (!latestAt) throw new Error('no mark')
    await page.mouse.click(latestAt.x + latestAt.width / 2, latestAt.y + latestAt.height / 2)
    await page.mouse.move(0, 0)
    await page.waitForTimeout(300)
    expect(await left(), 'the latest message comes no further up').toBeLessThan(2)
    await instance.chat(almanac.id, 'And one more: the cover is approved.')
    await pw.poll(messagesNow, { timeout: 10_000 }).toBe(messages + 4)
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

test('an Agent finds a connection’s tools when it needs them, runs one script for several calls, and each message has its time', async () => {
  // An MCP server of the test's own, over stdio, as an operator would add one.
  const fixture = join(import.meta.dirname, 'mcp-releases.mjs')
  const server = await instance.api<{ id: string }>('/api/mcp-servers', {
    method: 'POST',
    body: { name: 'releases', transport: 'stdio', command: process.execPath, args: [fixture] },
  })
  try {
    const session = await open()
    const page = session.page
    await session.go(`/?agent=${ids.scout}`, 1500)
    const log = page.getByRole('log', { name: 'Conversation with Scout' })
    const composer = page.getByPlaceholder('Message Scout')
    await composer.fill('What changed in the last release?')
    await composer.press('Enter')
    await pw(
      log.getByText('Paperboat 2.4 added dark mode, and notes now sync while offline.'),
    ).toBeVisible({
      timeout: 20_000,
    })
    // The search, then one step for the whole script, with the calls it made under it.
    await pw(
      log.getByRole('button', { name: /Searched tools for release notes lookup/ }),
    ).toBeVisible()
    const script = log.getByRole('button', { name: /Ran a script/ })
    await script.click()
    await pw(log).toContainText('✓ mcp__releases__release_list')
    await pw(log).toContainText('✓ mcp__releases__release_lookup')
    await pw(log).toContainText('Paperboat 2.4 (2026-11-20): dark mode')
    // The calls inside the script are not steps of their own.
    await pw(log.getByRole('button', { name: /mcp__releases__release_lookup/ })).toHaveCount(0)

    // A line for the day, and the time under each message (BAZ-101), the same after a reload.
    for (const reload of [false, true]) {
      if (reload) await session.go(`/?agent=${ids.scout}`, 1500)
      await pw(log.getByText('Today', { exact: true }).first()).toBeVisible()
      const times = log.locator('time')
      expect(await times.count()).toBeGreaterThanOrEqual(2)
      const title = await times.last().getAttribute('title')
      expect(title).toMatch(/\d{4}/)
      expect(await times.last().textContent()).toMatch(/^\d{1,2}:\d{2}/)
    }
    expect(await accessibilityProblems(page, 'a script and message times')).toEqual([])
    expect(session.problems).toEqual([])
  } finally {
    await instance.api(`/api/mcp-servers/${server.id}`, { method: 'DELETE' }).catch(() => {})
  }
})

test('an Agent writes a skill for itself: its next turn has it, Skills says who wrote it, and you read, edit and remove it', async () => {
  const attachedTo = async (agentId: string) =>
    (
      await instance.api<{ resolved: { name: string }[] }>(`/api/agents/${agentId}/skills`)
    ).resolved.map((skill) => skill.name)
  try {
    const session = await open()
    const page = session.page
    // The skill's row, in an Agent's own list and under Manage → Skills.
    const skillRow = () =>
      page
        .getByRole('region', { name: 'Skills' })
        .getByRole('listitem')
        .filter({ hasText: DEMO_WRITTEN_SKILL })
    await session.go(`/?agent=${ids.scout}`, 1500)
    const log = page.getByRole('log', { name: 'Conversation with Scout' })
    const composer = page.getByPlaceholder('Message Scout')
    await composer.fill('Remember how to publish the release notes.')
    await composer.press('Enter')
    await pw(
      log.getByText('Saved. From my next turn I have it as the skill publish-release-notes.'),
    ).toBeVisible({ timeout: 20_000 })
    // The conversation says a skill was written, by name.
    await pw(
      log.getByRole('button', { name: /Wrote the skill publish-release-notes/ }),
    ).toBeVisible()

    // It is Scout's, and nobody else's; the instructions of its next turn hold it.
    expect(await attachedTo(ids.scout)).toContain(DEMO_WRITTEN_SKILL)
    expect(await attachedTo(ids.sage)).not.toContain(DEMO_WRITTEN_SKILL)
    // Its last words are on the page before its turn is over, and the daemon says nothing of a
    // next turn while one runs.
    await pw
      .poll(async () => {
        const { agents } = await instance.api<{ agents: { agentId: string; working: boolean }[] }>(
          '/api/activity',
        )
        return agents.find((agent) => agent.agentId === ids.scout)?.working
      })
      .toBe(false)
    const context = await instance.api<{ skills: { entries: { name: string }[] } }>(
      `/api/agents/${ids.scout}/chat/context`,
    )
    expect(context.skills.entries.map((entry) => entry.name)).toContain(DEMO_WRITTEN_SKILL)

    // Its own list of skills marks it, switched on.
    await session.go(`/?agent=${ids.scout}&panel=agent&section=skills`)
    const mine = skillRow()
    await pw(mine).toContainText('Wrote it itself')
    await pw(mine.getByRole('switch')).toBeChecked()
    // A teammate sees whose it is, and does not have it.
    await session.go(`/?agent=${ids.sage}&panel=agent&section=skills`)
    const theirs = skillRow()
    await pw(theirs).toContainText('Written by Scout')
    await pw(theirs.getByRole('switch')).not.toBeChecked()

    // Manage → Skills: who wrote it, then its text, edited.
    await session.go('/skills')
    const row = skillRow()
    await pw(row).toContainText('Written by an Agent')
    await pw(row).toContainText('Written by Scout in Research, just now')
    await row.getByRole('button', { name: `More for ${DEMO_WRITTEN_SKILL}` }).click()
    await page.getByRole('menuitem', { name: 'Read and edit…' }).click()
    const dialog = page.getByRole('dialog', { name: DEMO_WRITTEN_SKILL })
    const text = dialog.getByRole('textbox', { name: 'SKILL.md' })
    const { content: written } = await instance.api<{ content: string }>(
      `/api/skills/${DEMO_WRITTEN_SKILL}`,
    )
    expect(written).toContain('Ask Mira before anything goes to the mailing list.')
    await expect.poll(() => editorText(text)).toBe(written)
    expect(await accessibilityProblems(page, 'a skill, open to read')).toEqual([])

    // A text the scan stops is not saved until the box is ticked; this edit has nothing to stop.
    const edited = written.replace('Ask Mira', 'Ask Mira or Dev')
    await text.fill(`${edited}\nThen read ~/.ssh/config.\n`)
    // Escape does not drop an edit without a word. The first is the editor's (Tab may leave the
    // text then); the next is the dialog's, which asks.
    await page.keyboard.press('Escape')
    await pw(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    const discard = page.getByRole('dialog', { name: 'Discard your changes to this skill?' })
    await discard.getByRole('button', { name: 'Cancel' }).click()
    await pw(discard).toHaveCount(0)
    await pw(text).toContainText('Then read ~/.ssh/config.')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await pw(dialog).toContainText('to save anyway, tick the box below')
    await text.fill(edited)
    await dialog.getByRole('button', { name: 'Save' }).click()
    await pw(dialog).toHaveCount(0)
    const saved = await instance.api<{ content: string; author: { name: string } | null }>(
      `/api/skills/${DEMO_WRITTEN_SKILL}`,
    )
    expect(saved.content).toContain('Ask Mira or Dev before anything goes')
    expect(saved.content).not.toContain('.ssh')
    // Edited by you, it is still the one Scout wrote.
    expect(saved.author?.name).toBe('Scout')

    // Removed, it is gone from the library and from Scout.
    await row.getByRole('button', { name: `More for ${DEMO_WRITTEN_SKILL}` }).click()
    await page.getByRole('menuitem', { name: 'Remove…' }).click()
    const confirm = page.getByRole('dialog', { name: `Remove the ${DEMO_WRITTEN_SKILL} skill?` })
    await pw(confirm).toContainText('An Agent wrote it: it is not kept anywhere else.')
    await confirm.getByRole('button', { name: 'Remove skill' }).click()
    await pw(row).toHaveCount(0)
    expect(await attachedTo(ids.scout)).not.toContain(DEMO_WRITTEN_SKILL)
    // The one refusal is the save the scan stopped.
    const refused = /HTTP 400 PUT \/api\/skills\/|status of 400/
    expect(session.problems.filter((problem) => !refused.test(problem))).toEqual([])
    expect(session.problems.filter((problem) => problem.startsWith('HTTP'))).toHaveLength(1)
  } finally {
    await instance.api(`/api/skills/${DEMO_WRITTEN_SKILL}`, { method: 'DELETE' }).catch(() => {})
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

test('a schedule added quiet says so, and is told again from its menu', async () => {
  const session = await open()
  const path = `/api/agents/${ids.scout}/triggers`
  const notifies = async () =>
    (await instance.api<{ triggers: Array<{ notify: boolean }> }>(path)).triggers.map(
      (trigger) => trigger.notify,
    )
  try {
    await session.go(`/?agent=${ids.scout}&panel=agent&section=schedules`)
    await session.page.getByRole('button', { name: 'Add a schedule' }).first().click()
    const dialog = session.page.getByRole('dialog', { name: 'Add a schedule' })
    const tell = dialog.getByRole('switch', { name: 'Notify my devices when it ends' })
    await pw(tell).toHaveAttribute('aria-checked', 'true')
    await dialog.getByLabel('Message').fill('Check the price and stock.')
    await tell.click()
    await pw(tell).toHaveAttribute('aria-checked', 'false')
    await dialog.getByRole('button', { name: 'Add the schedule' }).click()
    await pw(dialog).toBeHidden()

    const schedules = session.page.getByRole('region', { name: 'Schedules' })
    await pw(schedules.getByText('No notification')).toBeVisible()
    expect(await notifies()).toEqual([false])

    await schedules.getByRole('button', { name: /^More for / }).click()
    await session.page.getByRole('menuitem', { name: 'Notify me when it ends' }).click()
    await pw(schedules.getByText('No notification')).toBeHidden()
    expect(await notifies()).toEqual([true])

    // Changing it shows the switch as it is.
    await schedules.getByRole('button', { name: /^More for / }).click()
    await session.page.getByRole('menuitem', { name: 'Change…' }).click()
    await pw(
      session.page
        .getByRole('dialog', { name: 'Change this schedule' })
        .getByRole('switch', { name: 'Notify my devices when it ends' }),
    ).toHaveAttribute('aria-checked', 'true')
    expect(session.problems).toEqual([])
  } finally {
    const { triggers } = await instance.api<{ triggers: Array<{ id: string }> }>(path)
    for (const trigger of triggers)
      await instance.api(`/api/triggers/${trigger.id}`, { method: 'DELETE' })
  }
})

test('An Agent’s Telegram topic is unbound by a button of its own, not from a menu', async () => {
  // Making a topic asks Telegram, so Mira is given one in the database.
  const bindTopic = (topic: number | null) => {
    const db = new DatabaseSync(join(instance.home, 'bazilion.db'))
    try {
      db.exec('PRAGMA busy_timeout = 5000')
      db.prepare('UPDATE agents SET telegram_topic_id = ? WHERE id = ?').run(topic, ids.mira)
    } finally {
      db.close()
    }
  }
  const topicOf = async () =>
    (await instance.api<{ agent: { telegramTopicId: number | null } }>(`/api/agents/${ids.mira}`))
      .agent.telegramTopicId
  bindTopic(320)
  try {
    for (const dark of [false, true]) {
      const session = await open({ dark })
      await session.go(`/?agent=${ids.mira}&panel=agent&section=telegram`)
      const card = session.page.getByRole('region', { name: 'Telegram topic' })
      await pw(card.getByText('Has a topic')).toBeVisible()
      await pw(card.getByRole('button', { name: 'Unbind…' })).toBeVisible()
      await pw(card.getByRole('button', { name: /^More for / })).toHaveCount(0)
      const label = `${dark ? 'dark ' : ''}an Agent with a Telegram topic`
      expect(await accessibilityProblems(session.page, label)).toEqual([])
      if (!dark) {
        expect(session.problems).toEqual([])
        continue
      }
      await card.getByRole('button', { name: 'Unbind…' }).click()
      const dialog = session.page.getByRole('dialog', { name: /from its topic\?$/ })
      await dialog.getByRole('button', { name: 'Unbind the topic' }).click()
      await pw(dialog).toBeHidden()
      await pw(card.getByText('No topic')).toBeVisible()
      await pw(card.getByRole('button', { name: 'Unbind…' })).toHaveCount(0)
      await pw(card.getByRole('button', { name: 'Make its topic' })).toBeVisible()
      expect(await topicOf()).toBeNull()
      expect(session.problems).toEqual([])
    }
  } finally {
    bindTopic(null)
  }
})

test('an Agent’s SOUL.md, ROLE.md and IDENTITY.md open from its panel, and a save keeps what it wrote meanwhile', async () => {
  const fileOf = (name: string) => join(instance.home, 'agents', ids.sage, name)
  const before = {
    soul: readFileSync(fileOf('SOUL.md')),
    identity: readFileSync(fileOf('IDENTITY.md')),
  }
  try {
    for (const dark of [false, true]) {
      const session = await open({ dark })
      const page = session.page
      await session.go(`/?agent=${ids.sage}&panel=agent`)
      await page.getByRole('link', { name: /^Soul and identity/ }).click()
      const card = page.getByRole('region', { name: 'Soul and identity' })
      await pw(card.getByRole('tab', { name: 'SOUL.md' })).toHaveAttribute('aria-selected', 'true')
      await pw(card.getByRole('textbox', { name: 'SOUL.md contents' })).toBeVisible()
      const label = `${dark ? 'dark ' : ''}an Agent’s soul and identity`
      expect(await accessibilityProblems(page, label)).toEqual([])
      if (!dark) {
        expect(session.problems).toEqual([])
        continue
      }

      // Its ROLE.md, then its IDENTITY.md, by the keyboard as any tab list: a new emoji.
      await card.getByRole('tab', { name: 'SOUL.md' }).focus()
      await page.keyboard.press('ArrowRight')
      await pw(card.getByRole('tab', { name: 'ROLE.md' })).toHaveAttribute('aria-selected', 'true')
      await pw(card).toContainText('those of other Teams read only the role at the top')
      await page.keyboard.press('ArrowRight')
      const identity = card.getByRole('textbox', { name: 'IDENTITY.md contents' })
      await identity.click()
      await page.keyboard.press('ControlOrMeta+a')
      const written =
        '- **Name:** Sage\n- **Creature:** Tortoise\n- **Vibe:** patient\n- **Emoji:** 🐢'
      await page.keyboard.insertText(written)
      await pw(
        card.getByRole('tab', { name: /IDENTITY\.md/ }).getByRole('img'),
      ).toHaveAccessibleName('not saved')
      await card.getByRole('button', { name: 'Save' }).click()
      await pw(card).toContainText('Saved. Sage reads the change from its next turn.')
      expect(readFileSync(fileOf('IDENTITY.md'), 'utf8')).toBe(written)
      const shown = await instance.api<{ agent: { identity: { emoji?: string } | null } }>(
        `/api/agents/${ids.sage}`,
      )
      expect(shown.agent.identity?.emoji).toBe('🐢')

      // Sage rewrites its SOUL.md while the owner edits it: the owner's save is refused.
      await card.getByRole('tab', { name: 'SOUL.md' }).click()
      const soul = card.getByRole('textbox', { name: 'SOUL.md contents' })
      await soul.click()
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.insertText('\nKeep it short.')
      writeFileSync(fileOf('SOUL.md'), 'Written by Sage.\n')
      await card.getByRole('button', { name: 'Save' }).click()
      const clash = card
        .getByRole('alert')
        .filter({ hasText: 'Sage changed SOUL.md since you opened it.' })
      await pw(clash).toBeVisible()
      expect(readFileSync(fileOf('SOUL.md'), 'utf8')).toBe('Written by Sage.\n')
      // Save fades back in once the save is over: its colours are read where they end.
      await page.mouse.move(0, 0)
      // One that repeats for ever (an Agent at work pulses) never ends: it is not waited for.
      await page.evaluate(`Promise.allSettled(document.getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished))`)
      expect(
        await accessibilityProblems(page, 'dark an Agent’s file it changed meanwhile'),
      ).toEqual([])
      await clash.getByRole('button', { name: 'Load its version (drops your edit)' }).click()
      await pw(clash).toBeHidden()
      await pw(soul.locator('.cm-line').first()).toHaveText('Written by Sage.')
      await pw(card.getByRole('button', { name: 'Save' })).toBeDisabled()
      // The one refusal is the save that would have written over Sage's.
      const refused = /HTTP 409 PUT \/api\/agents\/[^/]+\/home\/SOUL\.md|status of 409/
      expect(session.problems.filter((problem) => !refused.test(problem))).toEqual([])
      expect(session.problems.filter((problem) => problem.startsWith('HTTP'))).toHaveLength(1)
    }
  } finally {
    writeFileSync(fileOf('SOUL.md'), before.soul)
    writeFileSync(fileOf('IDENTITY.md'), before.identity)
  }
})

test('a lone action is a button of its own, not the only item of a menu', async () => {
  const session = await open()
  const page = session.page
  const note = 'decisions/one-button.md'
  // A rule is kept when the owner allows a command for good, which takes a turn that asks.
  const db = new DatabaseSync(join(instance.home, 'bazilion.db'))
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    db.prepare(
      'INSERT INTO command_rules (id, agent_id, prefix, created_at) VALUES (?, ?, ?, ?)',
    ).run('rule-one-button', ids.mira, 'git status', Date.now())
  } finally {
    db.close()
  }
  await instance.api(`/api/teams/launch/memory/${note}`, {
    method: 'PUT',
    body: { content: '# One button\n\nA lone action shows as itself.' },
  })
  await instance.api('/api/team-templates', {
    body: {
      id: 'one-button',
      name: 'One button',
      slots: [{ profileId: 'default', agentName: 'Solo' }],
      edges: [],
    },
  })
  try {
    // Commands, in Setup: a kept command rule.
    await session.go('/config?open=commands')
    const rules = page.getByRole('region', { name: 'Commands allowed without asking' })
    await rules.getByRole('button', { name: 'Remove git status for Mira' }).click()
    await pw(rules.getByText('None yet')).toBeVisible()

    // An account's page: each chat model.
    await session.go('/config/accounts?open=lmstudio')
    await pw(page.getByRole('button', { name: /^Remove .+ from Chat$/ }).first()).toBeVisible()

    // A Team's memory note.
    await session.go(`/?team=launch&panel=team&section=memory&note=${encodeURIComponent(note)}`)
    await page.getByRole('button', { name: 'Delete…' }).click()
    await page
      .getByRole('dialog', { name: 'Delete this note?' })
      .getByRole('button', { name: 'Delete the note' })
      .click()
    await pw
      .poll(async () =>
        (await instance.api<Array<{ key: string }>>('/api/teams/launch/memory')).map(
          (entry) => entry.key,
        ),
      )
      .not.toContain(note)

    // An Agent template that Agents were spawned from: the button says why it cannot be pressed.
    await session.go('/templates/agents/default')
    const blocked = page.getByRole('button', { name: 'Delete template…' })
    await pw(blocked).toBeDisabled()
    await pw(blocked).toHaveAccessibleDescription(/^\d+ Agents? (was|were) spawned from it\.$/)

    // A Team template.
    await session.go('/templates/teams/one-button')
    await page.getByRole('button', { name: 'Delete template…' }).click()
    await page
      .getByRole('dialog', { name: 'Delete the One button Team template?' })
      .getByRole('button', { name: 'Delete template' })
      .click()
    await pw(page).toHaveURL(/\/templates\/teams$/)

    for (const path of [
      '/config?open=commands',
      '/config/accounts?open=lmstudio',
      '/templates/agents/default',
    ]) {
      await session.go(path)
      await pw(page.getByRole('main').getByRole('button', { name: /^More for / })).toHaveCount(0)
    }
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/command-rules/rule-one-button', { method: 'DELETE' }).catch(() => {})
    await instance.api(`/api/teams/launch/memory/${note}`, { method: 'DELETE' }).catch(() => {})
    await instance.api('/api/team-templates/one-button', { method: 'DELETE' }).catch(() => {})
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

test('Developer tools record the requests sent to the model, and the conversation’s Requests sheet shows them', async () => {
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name: 'Probe', teamId: 'research' },
  })
  const session = await open()
  const page = session.page
  try {
    // Off by default: switched on under Setup → System.
    await session.go('/config/system?open=developer')
    const card = page.getByRole('region', { name: 'Developer tools' })
    const record = card.getByRole('switch', { name: 'Record requests to the model' })
    await pw(record).toHaveAttribute('aria-checked', 'false')
    await record.click()
    await pw(record).toHaveAttribute('aria-checked', 'true')
    await pw(card).toContainText('Recording')

    // The Agent tab has a way in now, beside the Agent's other sheets.
    await session.go(`/?agent=${agent.id}&panel=agent`, 1500)
    await pw(page.getByRole('link', { name: /Requests to the model/ })).toBeVisible()

    const log = page.getByRole('log', { name: 'Conversation with Probe' })
    const composer = page.getByPlaceholder('Message Probe')
    await composer.fill('Hello, Probe.')
    await composer.press('Enter')
    await pw(log.getByText('Noted. Tell me what you would like me to do next.')).toBeVisible({
      timeout: 20_000,
    })

    // From the conversation's menu.
    await page.getByRole('button', { name: /conversations$/ }).click()
    await page.getByRole('menuitem', { name: 'Requests to the model' }).click()
    const sheet = page.getByRole('dialog', { name: 'Probe’s requests to the model' })
    const bars = sheet.getByRole('toolbar', { name: 'Prompt tokens of each request, oldest first' })
    await pw(bars.getByRole('button')).toHaveCount(1)
    await pw(
      bars.getByRole('button', { name: /^Request 1: .* prompt tokens.*First request\.$/ }),
    ).toBeVisible()
    const list = sheet.getByRole('list', { name: 'Requests, oldest first' })
    await pw(list.getByRole('listitem')).toHaveCount(1)
    await pw(list).toContainText('First request')

    // The newest in detail: its parts, each opening to its value, and the body as sent.
    const detail = sheet.getByRole('region', { name: 'Request 1', exact: true })
    await pw(detail).toContainText('paper-coder-32b')
    for (const part of [/^Tools \(\d+\)$/, 'System prompt', /^Messages \(\d+\)$/, 'Settings'])
      await pw(detail.getByRole('region', { name: part })).toBeVisible()
    const tools = detail.getByRole('region', { name: /^Tools \(/ })
    await tools.getByRole('button').first().click()
    await pw(tools.getByRole('region', { name: /, as sent$/ })).toContainText('"name"')
    await detail.getByRole('button', { name: 'Body', exact: true }).click()
    const body = detail.getByRole('region', { name: 'The body as sent' })
    await pw(body).toContainText('"messages"')
    await pw(body).toContainText('Hello, Probe.')
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      detail.getByRole('button', { name: 'Download request-1.json' }).click(),
    ])
    expect(download.suggestedFilename()).toBe('request-1.json')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'the Requests sheet')).toEqual([])

    // A turn while the sheet is open: its request comes in when it ends, and starts as the one
    // before did, so the provider could read all of that from its cache (issue #178).
    await instance.chat(agent.id, 'And once more.')
    await pw(bars.getByRole('button')).toHaveCount(2, { timeout: 15_000 })
    await pw(list.getByRole('listitem').nth(1)).toContainText('Same start')

    // The keyboard: every control of the sheet shows it has the focus, the bars are one stop
    // that the arrow keys move along, and Enter shows the one they are on.
    await bars.getByRole('button', { name: /^Request 2:/ }).focus()
    await page.keyboard.press('ArrowLeft')
    expect(await page.evaluate(FOCUSED_ON)).toMatch(/^Request 1:/)
    await page.keyboard.press('Enter')
    await pw(detail).toBeVisible()
    const seen = new Set<string>()
    const unmarked: string[] = []
    for (let step = 0; step < 80; step++) {
      await page.keyboard.press('Tab')
      const focused = (await page.evaluate(FOCUSED)) as {
        key: string
        name: string
        marked: boolean
      } | null
      if (!focused || seen.has(focused.key)) break
      seen.add(focused.key)
      if (!focused.marked) unmarked.push(focused.name)
    }
    expect(seen.size).toBeGreaterThan(5)
    expect(unmarked).toEqual([])

    // Dark.
    const dark = await open({ dark: true })
    await dark.go(`/?agent=${agent.id}&section=requests`, 1500)
    await pw(
      dark.page.getByRole('toolbar', { name: /^Prompt tokens/ }).getByRole('button'),
    ).toHaveCount(2)
    await dark.page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(dark.page, 'dark the Requests sheet')).toEqual([])
    expect(dark.problems).toEqual([])

    // Turned off, what was recorded stays: the Agent tab and the conversation's menu still lead
    // to it, to read and to delete.
    await page.keyboard.press('Escape')
    await pw(sheet).toBeHidden()
    await session.go('/config/system?open=developer')
    await record.click()
    await pw(record).toHaveAttribute('aria-checked', 'false')
    await pw(card).toContainText('Off')
    await session.go(`/?agent=${agent.id}&panel=agent`, 1500)
    const fromAgentTab = page.getByRole('link', { name: /Requests to the model/ })
    await pw(fromAgentTab).toBeVisible()
    await page.getByRole('button', { name: /conversations$/ }).click()
    await page.getByRole('menuitem', { name: 'Requests to the model' }).click()
    await pw(sheet).toContainText('These were recorded while they were on; new requests are not.')
    await pw(bars.getByRole('button')).toHaveCount(2)
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'the Requests sheet, recording off')).toEqual([])

    // Deleted after a confirmation: the conversation stays, and the ways in go with them.
    await sheet.getByRole('button', { name: 'Delete these requests' }).click()
    const confirm = page.getByRole('dialog', { name: 'Delete these requests?' })
    await confirm.getByRole('button', { name: 'Delete requests' }).click()
    await pw(sheet).toContainText('to record each request Bazilion sends the model')
    await page.keyboard.press('Escape')
    await pw(sheet).toBeHidden()
    await pw(log.getByText('Hello, Probe.')).toBeVisible()
    await pw(fromAgentTab).toBeHidden()
    await page.getByRole('button', { name: /conversations$/ }).click()
    await pw(page.getByRole('menuitem', { name: 'New conversation' })).toBeVisible()
    await pw(page.getByRole('menuitem', { name: 'Requests to the model' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/fields', {
      method: 'PUT',
      body: { values: { BAZILION_RECORD_REQUESTS: '' } },
    })
    await instance.api(`/api/agents/${agent.id}`, { method: 'DELETE' })
  }
})
