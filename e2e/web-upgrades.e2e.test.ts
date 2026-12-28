// Bazilion as it is updated, restarted, backed up and opened from another device.

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect as pw } from '@playwright/test'
import { expect, test } from 'vitest'
import { accessibilityProblems } from './accessibility.ts'
import { type Session, signIn } from './browser.ts'
import { DEMO_MODEL } from './demo.ts'
import { startGateway } from './gateway.ts'
import { anotherWebBuild, BUILT_VERSION, connectStandIn, startInstance } from './instance.ts'
import { ANIMATIONS_OVER, browser, ids, instance, model, open, sessions, startWeb } from './web.ts'

startWeb()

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
