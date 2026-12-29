// The product pictures of bazilion.com, taken from scratch instances with the Paperboat demo
// (e2e/demo.ts) and a stand-in model server: no real provider is asked anything, and every key is
// made up. Needs `pnpm build`, Chrome (or Chromium) and `cwebp`.
//
//   pnpm site-pictures <out-dir> [name...]
//
// <out-dir> is usually bazilion-web/public/screenshots. Pictures in TWICE get a 1440 px file and a
// 2880 px `-2x` file; the others one file at most 1440 px wide. Names limit the run to those.

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Browser, Locator, Page } from 'playwright'
import {
  openDb,
  providerStateRepo,
  readAuthFile,
  replaceCuratedModels,
  resolvePaths,
} from '../apps/daemon/src/core/index.ts'
import { writeProviderCheck } from '../apps/daemon/src/core/provider-checks.ts'
import { saveLoginCredentials } from '../apps/daemon/src/runtime/auth/openai-codex.ts'
import { listCatalogEntries } from '../apps/daemon/src/runtime/providers/catalog.ts'
import { launchBrowser, type Session, type SessionOptions, signIn } from '../e2e/browser.ts'
import {
  createLaunchSite,
  DEMO_MODEL,
  type DemoIds,
  demoScripts,
  seedCompaction,
  seedDemoBase,
  seedDemoHistory,
  seedDemoManage,
  seedDemoUsage,
} from '../e2e/demo.ts'
import { type Instance, startInstance } from '../e2e/instance.ts'
import { startModelServer } from '../e2e/model-server.ts'

const TWICE = new Set([
  'workspace',
  'workspace-dark',
  'handoffs',
  'question',
  'connections',
  'changes',
  'files',
  'connections-dark',
  'changes-dark',
  'files-dark',
])

const [outArg, ...only] = process.argv.slice(2)
if (!outArg) {
  console.error('usage: pnpm site-pictures <out-dir> [name...]')
  process.exit(2)
}
const out = resolve(outArg)
const shots = mkdtempSync(join(tmpdir(), 'site-pictures-'))
mkdirSync(out, { recursive: true })
const wanted = (name: string) => only.length === 0 || only.includes(name)

/** The page's background that a cut picture keeps around what it is cut to. */
const MARGIN = 24

/** A picture of what the window shows, or of a part of the page (`clip`), also below the window. */
async function shoot(
  page: Page,
  name: string,
  clip?: { x: number; y: number; width: number; height: number },
) {
  if (!wanted(name)) return
  await page.mouse.move(2, 2)
  await page.waitForTimeout(250)
  await page.screenshot({
    path: join(shots, `${name}.png`),
    ...(clip ? { clip, fullPage: clip.y + clip.height > (page.viewportSize()?.height ?? 0) } : {}),
  })
  console.log('shot', name)
}

/**
 * Room beside a part of a page, twice the margin a cut picture keeps: what stands above and
 * below it on the page is nearer than that margin, and the cut would hold some of it.
 */
async function makeRoom(part: Locator, side: 'marginBlock' | 'marginBlockEnd'): Promise<void> {
  await part.evaluate(
    (element, [where, room]) => {
      element.style[where] = `${room}px`
    },
    [side, 2 * MARGIN] as const,
  )
}

/** A picture of the page from its top down to the end of one of its parts. */
async function shootDownTo(page: Page, name: string, part: Locator): Promise<void> {
  if (!wanted(name)) return
  await makeRoom(part, 'marginBlockEnd')
  const box = await part.boundingBox()
  if (!box) throw new Error(`${name}: nothing to cut the picture at`)
  const width = page.viewportSize()?.width ?? 0
  await shoot(page, name, { x: 0, y: 0, width, height: Math.ceil(box.y + box.height) + MARGIN })
}

/** A picture of a page of Manage, Setup or Attention, down to the end of what it holds. */
async function shootPage(page: Page, name: string): Promise<void> {
  await shootDownTo(page, name, page.locator('#main-content > *').first())
}

/** A picture cut to one thing on the page, a dialog or a menu, and nothing around it. */
async function shootOnly(page: Page, name: string, thing: Locator): Promise<void> {
  if (!wanted(name)) return
  const box = await thing.boundingBox()
  if (!box) throw new Error(`${name}: nothing to cut the picture to`)
  await shoot(page, name, box)
}

/** The PNG's width, from its header. */
function widthOf(file: string): number {
  return readFileSync(file).readUInt32BE(16)
}

function toWebp(name: string): void {
  const png = join(shots, `${name}.png`)
  const one = ['-quiet', '-q', '86']
  if (TWICE.has(name)) {
    execFileSync('cwebp', [...one, '-resize', '1440', '0', png, '-o', join(out, `${name}.webp`)])
    execFileSync('cwebp', ['-quiet', '-q', '84', png, '-o', join(out, `${name}-2x.webp`)])
  } else {
    const resize = widthOf(png) > 1440 ? ['-resize', '1440', '0'] : []
    execFileSync('cwebp', [...one, ...resize, png, '-o', join(out, `${name}.webp`)])
  }
}

async function cancel(instance: Instance, ids: string[]) {
  for (const id of ids)
    await instance.api(`/api/agents/${id}/cancel`, { method: 'POST' }).catch(() => {})
}

async function session(browser: Browser, instance: Instance, options: SessionOptions = {}) {
  return signIn(browser, instance, { scale: 2, ...options })
}

/** Where a home usually is on the system the pictures are taken on. */
const USUAL_HOME = process.platform === 'darwin' ? '/Users/you/.bazilion' : '/home/you/.bazilion'

/** On the page, what something usually reads in place of what the scratch instance has. */
async function showUsual(page: Page, scratch: string[], usual: string): Promise<void> {
  await page.evaluate(`{
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      for (const text of ${JSON.stringify(scratch)})
        node.textContent = node.textContent.replaceAll(text, ${JSON.stringify(usual)})
  }`)
}

/** Where a home usually is, on the page, instead of the scratch home the pictures use. */
async function showUsualHome(page: Page, home: string): Promise<void> {
  // The longer first: on a Mac the real path is the given one under /private.
  const paths = [...new Set([home, realpathSync(home)])].sort((a, b) => b.length - a.length)
  await showUsual(page, paths, USUAL_HOME)
}

/** Cut a picture to one Setup card, with some of the page around it. */
async function shootCard(page: Page, name: string, labelledBy: string): Promise<void> {
  if (!wanted(name)) return
  const card = page.locator(`section[aria-labelledby=${labelledBy}]`)
  await makeRoom(card, 'marginBlock')
  const box = await card.boundingBox()
  if (!box) throw new Error(`${name}: no ${labelledBy} card`)
  await shoot(page, name, {
    x: box.x - MARGIN,
    y: box.y - MARGIN,
    width: box.width + 2 * MARGIN,
    height: box.height + 2 * MARGIN,
  })
}

/** The workspace and Manage, on the Paperboat demo. */
async function demoPictures(browser: Browser): Promise<void> {
  let known: Partial<DemoIds> = {}
  const model = await startModelServer(
    demoScripts(() => known),
    { model: DEMO_MODEL },
  )
  const instance = await startInstance({ modelUrl: model.url })
  try {
    const ids = await seedDemoBase(instance, await createLaunchSite(browser))
    known = ids
    await seedDemoHistory(instance, ids)
    await seedDemoManage(instance)
    await seedDemoUsage(instance, ids)
    // The Research Team is unfolded, as an operator who uses it would have it.
    const cookies = [
      {
        name: 'bz_sidebar_open_groups',
        value: encodeURIComponent(JSON.stringify({ research: true })),
      },
    ]
    const main = await session(browser, instance, { cookies })
    // The first look at the list is what "new" is measured against.
    await main.go('/', 4500)
    // Then the Team gets busy: Pixel delivers two covers, Quill asks, Scout is at work.
    await instance.chat(
      ids.pixel,
      'I need a cover image for the announcement, 1200×630, warm colours.',
    )
    void instance
      .chat(ids.quill, 'Before you finalise it: ask me which headline to use.', {
        questionMode: 'web',
      })
      .catch(() => {})
    void instance.chat(ids.scout, 'Find out what our competitors charge for sync.').catch(() => {})
    await main.page.waitForTimeout(6000)
    await workspacePictures(main, ids)
    await main.close()

    const dark = await session(browser, instance, { dark: true, cookies })
    await dark.go(`/?agent=${ids.dev}&panel=changes&file=site/styles.css`, 4500)
    await shoot(dark.page, 'workspace-dark')
    // The homepage shows these in its dark theme.
    await tilePictures(dark, ids, '-dark')
    await dark.close()

    const phone = await session(browser, instance, {
      width: 390,
      height: 844,
      touch: true,
      cookies,
    })
    await phone.go('/', 4500)
    // The strip and the top of the list.
    await shoot(phone.page, 'phone-waiting', { x: 0, y: 0, width: 390, height: 600 })
    await phone.go(`/?agent=${ids.dev}`, 1500)
    await shoot(phone.page, 'phone-chat')
    await phone.close()

    // Last, as they change Dev's conversation: older messages summarized, a reply since, and
    // Dev rereading what the summary replaced.
    if (wanted('compacted-conversation') || wanted('recall')) {
      await seedCompaction(
        instance,
        ids.dev,
        'Dev added a dark-mode toggle to the landing page: a small script, a button in the ' +
          'header and the colours moved to variables. Mira asked for the toggle to remember the ' +
          'choice; it is in review.',
      )
      await instance.chat(ids.dev, 'Thanks, that is all for now.')
    }
    if (wanted('compacted-conversation')) {
      const compacted = await session(browser, instance, { cookies })
      await compacted.go(`/?agent=${ids.dev}&panel=none`, 1500)
      const log = compacted.page.getByRole('log', { name: 'Conversation with Dev' })
      await log.getByText('Show the summary').click()
      // The divider near the top of the conversation, with what came before it above.
      await compacted.page.evaluate(`(() => {
        const log = document.querySelector('[role="log"]')
        const line = [...log.querySelectorAll('summary')].find((s) => s.textContent.includes('summarized'))
        if (log && line) log.scrollTop += line.getBoundingClientRect().top - log.getBoundingClientRect().top - 230
      })()`)
      await shoot(compacted.page, 'compacted-conversation')
      await compacted.close()
    }
    if (wanted('recall')) {
      await instance.chat(ids.dev, 'What did I first ask you here?')
      const recalled = await session(browser, instance, { cookies })
      await recalled.go(`/?agent=${ids.dev}&panel=none`, 1500)
      const log = recalled.page.getByRole('log', { name: 'Conversation with Dev' })
      // The step opened: what Dev searched for and the summarized messages it found.
      await log.getByRole('button', { name: /Searched older messages for/ }).click()
      await recalled.page.evaluate(`(() => {
        const log = document.querySelector('[role="log"]')
        if (log) log.scrollTop = log.scrollHeight
      })()`)
      await recalled.page.waitForTimeout(600)
      await shoot(recalled.page, 'recall')
      await recalled.close()
    }

    await cancel(instance, [ids.scout, ids.quill])
  } finally {
    await instance.stop()
    await model.close()
  }
}

/**
 * Developer tools: Dev's requests to the model over five turns, from a stand-in that reports what a
 * prompt cache would read. Before the fourth, Dev's SOUL.md changes, so the fourth starts anew, as
 * every turn did before 0.78.0 (issue #178); it is the one shown in detail.
 */
async function requestsPictures(browser: Browser): Promise<void> {
  let known: Partial<DemoIds> = {}
  const model = await startModelServer(
    demoScripts(() => known),
    { model: DEMO_MODEL, cache: true },
  )
  const instance = await startInstance({ modelUrl: model.url })
  try {
    const ids = await seedDemoBase(instance, await createLaunchSite(browser))
    known = ids
    await instance.api('/api/config/fields', {
      method: 'PUT',
      body: { values: { BAZILION_RECORD_REQUESTS: 'true' } },
    })
    for (const ask of [
      'Does the toggle show in the mobile menu too?',
      'Check the contrast of the dark colours.',
      'Keep the transition under 200 ms.',
    ])
      await instance.chat(ids.dev, ask)
    const soul = join(instance.home, 'agents', ids.dev, 'SOUL.md')
    writeFileSync(soul, `${readFileSync(soul, 'utf8').trimEnd()}\n- Answer in short paragraphs.\n`)
    for (const ask of ['Ship it behind a flag for now.', 'Write the release note line.'])
      await instance.chat(ids.dev, ask)
    const main = await session(browser, instance)
    await main.go(`/?agent=${ids.dev}&section=requests`, 2000)
    const sheet = main.page.getByRole('dialog', { name: /requests to the model$/ })
    await sheet.getByRole('button', { name: /^Request 4:/ }).click()
    await main.page.waitForTimeout(600)
    await shoot(main.page, 'requests')
    await main.close()
  } finally {
    await instance.stop()
    await model.close()
  }
}

/**
 * Connections, Changes and Files, the homepage's three tiles; `suffix` names another theme's
 * (`-dark`). The review's comments are the page's own, so a new session adds them again.
 */
async function tilePictures(main: Session, ids: DemoIds, suffix = ''): Promise<void> {
  if (!['connections', 'changes', 'files'].some((name) => wanted(`${name}${suffix}`))) return
  const page = main.page
  await main.go(`/?agent=${ids.mira}&view=connections`, 2500)
  const pair = `pair:${[ids.mira, ids.dev].sort().join('|')}`
  await page
    .locator(`[data-testid="rf__edge-${pair}"] .react-flow__edge-textwrapper`)
    .click({ force: true })
  await page.waitForTimeout(500)
  await shoot(page, `connections${suffix}`)

  await main.go(`/?agent=${ids.dev}&view=changes&file=site/styles.css`, 1800)
  for (const [line, text] of [
    [14, 'Keep the old colour as a fallback for browsers without custom properties.'],
    [31, 'The button needs a visible focus style in both themes.'],
  ] as const) {
    await page.getByRole('button', { name: `Comment on line ${line}`, exact: true }).click()
    await page.getByPlaceholder(/What should change on line/).fill(text)
    await page.getByRole('button', { name: 'Add to the review' }).click()
  }
  await page.waitForTimeout(400)
  await shoot(page, `changes${suffix}`)

  await main.go(`/?agent=${ids.pixel}&view=files`, 1500)
  await page.getByRole('link', { name: 'Open cover-warm.png' }).click()
  await page.waitForTimeout(1200)
  await shoot(page, `files${suffix}`)
}

async function workspacePictures(main: Session, ids: DemoIds): Promise<void> {
  const page = main.page
  await main.go('/', 2500)
  await shoot(page, 'overview')
  // A Team's day: Today on its overview, scrolled to the top of the middle.
  await main.go('/?team=launch', 2500)
  // Only the middle pane scrolls; the page and its top bar stay where they are.
  await page.evaluate(`(() => {
    const heading = [...document.querySelectorAll('h2')].find((h) => h.textContent === 'Today')
    let pane = heading?.parentElement
    while (pane && !(pane.scrollHeight > pane.clientHeight && getComputedStyle(pane).overflowY !== 'visible'))
      pane = pane.parentElement
    // With the room the heading keeps above itself, so that what is before it is out of view.
    if (heading && pane)
      pane.scrollTop +=
        heading.getBoundingClientRect().top -
        pane.getBoundingClientRect().top -
        parseFloat(getComputedStyle(heading).marginTop)
    window.scrollTo(0, 0)
  })()`)
  await page.waitForTimeout(400)
  await shoot(page, 'team-today')
  await main.go('/attention', 1500)
  await shootPage(page, 'attention')
  await main.go(`/?agent=${ids.mira}`, 1500)
  await page.keyboard.press('Control+k')
  await page.waitForTimeout(1500)
  await shootOnly(page, 'palette', page.getByRole('dialog'))
  // Words typed also find messages in the conversations.
  await page.keyboard.type('dark mode')
  await page.waitForTimeout(1500)
  await shootOnly(page, 'search', page.getByRole('dialog'))
  await page.keyboard.press('Escape')
  await main.go('/usage', 2000)
  await page.locator('body').click({ position: { x: 1, y: 1 } })
  // The totals, the days, and what each Team and each Agent used.
  await shootDownTo(page, 'usage', page.locator('section[aria-labelledby=usage-agents]'))
  await main.go(`/?agent=${ids.mira}&panel=agent&section=schedules`, 1500)
  const sheet = await page.getByRole('dialog').first().boundingBox()
  await shoot(
    page,
    'schedules',
    sheet
      ? { x: sheet.x - 16, y: sheet.y - 16, width: sheet.width + 32, height: sheet.height + 32 }
      : undefined,
  )

  await main.go(`/?agent=${ids.dev}&panel=changes&file=site/styles.css`, 1500)
  await shoot(page, 'workspace')
  await main.go(`/?agent=${ids.mira}&panel=connections`, 1500)
  await shoot(page, 'handoffs')
  await main.go(`/?agent=${ids.quill}&panel=files`, 1500)
  await shoot(page, 'question')

  await tilePictures(main, ids)

  const settle = async () => {
    // Nothing keeps a focus ring: the picture shows the page as it rests.
    await page.locator('body').click({ position: { x: 1, y: 1 } })
    await page.mouse.move(2, 2)
    await page.waitForTimeout(500)
  }
  await main.go('/agents', 1200)
  await settle()
  await shootPage(page, 'manage-agents')
  await main.go('/templates/agents/writer', 1200)
  await settle()
  // Its name, and what its Agents start with: the files and schedules are further down.
  await shootDownTo(
    page,
    'agent-template',
    page.locator('section[aria-labelledby=template-settings]'),
  )
  await main.go('/config/accounts?add=new', 1200)
  await shoot(page, 'common-connections')
}

/**
 * What only a real account makes: a ChatGPT sign-in and two tests that passed. Written into the
 * home while its daemon is stopped; everything is invented.
 */
function seedSignIn(home: string): void {
  const paths = resolvePaths(home)
  const db = openDb(paths.db)
  try {
    const { token } = readAuthFile(paths.authFile)
    const claims = Buffer.from(
      JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'demo-account' } }),
    ).toString('base64url')
    saveLoginCredentials(db, token, {
      access: `demo.${claims}.demo`,
      refresh: 'demo-refresh',
      expires: Date.now() + 30 * 24 * 3_600_000,
    })
    providerStateRepo.setEnabled(db, 'openai-codex', true)
    replaceCuratedModels(db, 'openai-codex', ['gpt-6.2-sol', 'gpt-6-luna'])
    const nameOf = (provider: string, id: string) =>
      listCatalogEntries(provider).find((model) => model.id === id)?.name
    const minute = 60_000
    writeProviderCheck(db, 'openai-codex', {
      ok: true,
      at: Date.now() - 26 * 60 * minute,
      model: 'gpt-6-luna',
      modelName: nameOf('openai-codex', 'gpt-6-luna'),
      ms: 1_240,
    })
    writeProviderCheck(db, 'anthropic', {
      ok: true,
      at: Date.now() - 2 * 24 * 60 * minute,
      model: 'claude-haiku-5-5',
      modelName: nameOf('anthropic', 'claude-haiku-5-5'),
      ms: 870,
    })
  } finally {
    db.close()
  }
}

/**
 * Setup: the first run, the connect form and its end, What Agents can do, an ability, Accounts and
 * apps, the extension's card, the address for other devices and the model menu.
 */
async function setupPictures(browser: Browser): Promise<void> {
  const model = await startModelServer([], {
    model: 'qwen3-coder-30b',
    models: ['qwen3-coder-30b', 'gemma-3-12b', 'llama3.3-70b'],
  })
  const home = mkdtempSync(join(tmpdir(), 'site-pictures-setup-'))
  // LM Studio is found on its usual address only when the stand-in is there; any address works
  // for the pictures, which show the usual one where they show it.
  let instance = await startInstance({ modelUrl: model.url, home })
  try {
    const first = await session(browser, instance)
    await first.go('/welcome', 1200)
    await shoot(first.page, 'first-run')
    // The connect form, with a made-up key typed. Nothing is sent: it is never submitted.
    await first.page.locator('main button', { hasText: 'Anthropic' }).first().click()
    await first.page.locator('main input[type=password]').first().waitFor()
    await first.page.waitForTimeout(1200)
    await first.page
      .locator('main input[type=password]')
      .first()
      .fill('sk-ant-api03-not-a-real-key-000000000000')
    await shoot(first.page, 'connect')
    // The end of first run, through the page: the stand-in as LM Studio, commands on this
    // computer, and Bazilion's extension for Chrome suggested below Start chatting.
    if (wanted('first-run-done')) {
      await first.page.getByRole('button', { name: 'Choose another' }).click()
      await first.page.getByRole('button', { name: /On this computer/ }).click()
      await first.page.getByRole('button', { name: 'Use LM Studio' }).click()
      await first.page.getByRole('button', { name: 'Connect and test' }).click()
      const question = first.page.getByRole('region', { name: 'Where commands run' })
      await question.waitFor({ timeout: 30_000 })
      await question.getByRole('radio', { name: 'On this computer' }).check()
      await question.getByRole('button', { name: 'Continue' }).click()
      await first.page
        .getByRole('region', { name: 'Bazilion’s extension for Chrome' })
        .getByRole('button', { name: 'Copy the folder' })
        .waitFor()
      await showUsualHome(first.page, home)
      await first.page.setViewportSize({ width: 1440, height: 1080 })
      await first.page.waitForTimeout(800)
      await shoot(first.page, 'first-run-done')
    }
    await first.close()

    await instance.api('/api/config/providers/lmstudio/connect', {
      body: { models: ['qwen3-coder-30b', 'llama3.3-70b'] },
    })
    // The other thing first run settles before the first Agent: where commands run.
    await instance.api('/api/config/fields/BAZILION_BASH_SANDBOX', {
      method: 'PUT',
      body: { value: 'off' },
    })
    // A made-up key, saved without a request to the provider.
    await instance.api('/api/config/providers/anthropic/connect', {
      body: {
        fields: { ANTHROPIC_API_KEY: 'sk-ant-api03-not-a-real-key-000000000000' },
        models: ['claude-fable-5-2', 'claude-haiku-5-5'],
        test: false,
      },
    })
    await instance.api('/api/teams', { body: { id: 'launch', name: 'Launch' } })
    await instance.api('/api/teams', { body: { id: 'research', name: 'Research' } })
    const ids: Record<string, string> = {}
    for (const [key, name, teamId] of [
      ['mira', 'Mira', 'launch'],
      ['dev', 'Dev', 'launch'],
      ['pixel', 'Pixel', 'launch'],
      ['quill', 'Quill', 'launch'],
      ['baziu', 'Baziu', 'default'],
      ['scout', 'Scout', 'research'],
      ['sage', 'Sage', 'research'],
    ] as const) {
      const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
        body: { profileId: 'default', name, teamId },
      })
      ids[key] = agent.id
    }
    await instance.stop()
    seedSignIn(home)
    instance = await startInstance({ modelUrl: model.url, home })

    await instance.api('/api/config/fields/BAZILION_IMAGE_MODEL', {
      method: 'PUT',
      body: { value: 'openai-codex:gpt-image-2' },
    })
    await instance.api('/api/profiles/default', {
      method: 'PATCH',
      body: { defaultModel: 'anthropic:claude-fable-5-2' },
    })
    for (const [key, value] of [
      ['dev', 'openai-codex:gpt-6.2-sol'],
      ['pixel', 'openai-codex:gpt-6.2-sol'],
      ['scout', 'anthropic:claude-haiku-5-5'],
      ['sage', 'lmstudio:qwen3-coder-30b'],
    ] as const) {
      await instance.api(`/api/agents/${ids[key]}`, {
        method: 'PATCH',
        body: { modelOverride: value },
      })
    }
    // A fallback on another account than the model it stands in for: Setup's on ChatGPT, and
    // Anthropic's for the two Agents that run on ChatGPT.
    await instance.api('/api/config/fields/BAZILION_FALLBACK_MODEL', {
      method: 'PUT',
      body: { value: 'openai-codex:gpt-6-luna' },
    })
    for (const key of ['dev', 'pixel'] as const) {
      await instance.api(`/api/agents/${ids[key]}`, {
        method: 'PATCH',
        body: { fallbackModel: 'anthropic:claude-haiku-5-5' },
      })
    }
    // So the search card reads "Using Brave"; nothing goes to Brave unless an Agent searches.
    await instance.api('/api/config/fields', {
      method: 'PUT',
      body: {
        values: {
          BRAVE_API_KEY: 'BSA-not-a-real-key-000000',
          BAZILION_BASH_APPROVAL: 'ask',
        },
      },
    })

    const setupPage = async (path: string, name: string) => {
      const page = await session(browser, instance)
      await page.go(path, 1200)
      // LM Studio's usual address, not the stand-in's free port.
      await showUsual(page.page, [new URL(model.url).host], '127.0.0.1:1234')
      await shootPage(page.page, name)
      await page.close()
    }
    await setupPage('/config', 'abilities')
    await setupPage('/config?open=images', 'ability')
    await setupPage('/config/accounts', 'accounts')
    // Bazilion's extension for Chrome, on Browser's page: not connected yet, with its steps.
    if (wanted('chrome-extension')) {
      const tools = await session(browser, instance, { height: 3600 })
      await tools.go('/config?open=browser', 1200)
      await tools.page
        .locator('section[aria-labelledby=chrome-extension]')
        .getByRole('button', { name: 'Copy the folder' })
        .waitFor()
      await showUsualHome(tools.page, home)
      await shootCard(tools.page, 'chrome-extension', 'chrome-extension')
      await tools.close()
    }

    // Setup → You and your devices once a phone reaches this computer, cut to the card with the address
    // Tailscale Serve printed (made up); then, on the phone, the menu that turns notifications on.
    // The card's command is this computer's: the app's path on a Mac with Tailscale's app.
    if (wanted('access') || wanted('phone-notify')) {
      await instance.api('/api/config/fields/BAZILION_PUBLIC_ORIGIN', {
        method: 'PUT',
        body: { value: 'https://studio.tail4f2a9c.ts.net' },
      })
      const access = await session(browser, instance, { height: 2400 })
      await access.go('/config/you?open=other-devices', 1200)
      // The web UI's usual address, not the scratch instance's free port.
      await showUsual(access.page, [new URL(instance.web).host], '127.0.0.1:22945')
      await shootCard(access.page, 'access', 'access-other-devices')
      await access.close()
      // On the phone, the person menu turns them on: cut to the top bar and the open menu.
      const phone = await session(browser, instance, { width: 390, height: 844, touch: true })
      await phone.go('/', 1200)
      await phone.page.getByRole('button', { name: 'Theme, notifications and log out' }).click()
      const menu = await phone.page.getByRole('menu').boundingBox()
      if (!menu) throw new Error('phone-notify: the person menu did not open')
      await phone.page.waitForTimeout(400)
      await shoot(phone.page, 'phone-notify', {
        x: 0,
        y: 0,
        width: 390,
        height: Math.ceil(menu.y + menu.height + 24),
      })
      await phone.close()
    }

    // The model menu, open in the spawn dialog, cut to the dialog and its menu.
    const menu = await session(browser, instance, { height: 1400 })
    await menu.go('/', 1200)
    const page = menu.page
    await page.getByRole('button', { name: 'Create a new Agent or Team' }).click()
    await page.getByRole('menuitem').first().click()
    const dialog = page.locator('[role=dialog]')
    await dialog.getByLabel(/Name/).fill('Nova')
    await dialog.getByRole('combobox', { name: /Model/ }).click()
    await page.getByRole('listbox').waitFor()
    await page.waitForTimeout(500)
    const boxes = [
      await dialog.boundingBox(),
      await page.getByRole('listbox').boundingBox(),
    ].filter((box) => box !== null)
    const pad = 56
    const left = Math.min(...boxes.map((box) => box.x)) - pad
    const top = Math.min(...boxes.map((box) => box.y)) - pad
    const right = Math.max(...boxes.map((box) => box.x + box.width)) + pad
    const bottom = Math.max(...boxes.map((box) => box.y + box.height)) + pad
    await shoot(page, 'model-menu', { x: left, y: top, width: right - left, height: bottom - top })
    await menu.close()
  } finally {
    await instance.stop()
    rmSync(home, { recursive: true, force: true })
    await model.close()
  }
}

const browser = await launchBrowser()
try {
  const demo = [
    'overview',
    'team-today',
    'attention',
    'palette',
    'search',
    'usage',
    'schedules',
    'workspace',
    'handoffs',
    'question',
    'connections',
    'changes',
    'files',
    'manage-agents',
    'agent-template',
    'common-connections',
    'compacted-conversation',
    'recall',
    'workspace-dark',
    'connections-dark',
    'changes-dark',
    'files-dark',
    'phone-waiting',
    'phone-chat',
  ]
  const setup = [
    'first-run',
    'connect',
    'first-run-done',
    'abilities',
    'ability',
    'accounts',
    'chrome-extension',
    'access',
    'phone-notify',
    'model-menu',
  ]
  const developer = ['requests']
  if (demo.some(wanted)) await demoPictures(browser)
  if (setup.some(wanted)) await setupPictures(browser)
  if (developer.some(wanted)) await requestsPictures(browser)
  for (const name of [...demo, ...setup, ...developer].filter(wanted)) toWebp(name)
  console.log(`pictures written to ${out}`)
} finally {
  await browser.close()
  rmSync(shots, { recursive: true, force: true })
}
