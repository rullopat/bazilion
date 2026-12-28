// What is around every page: menus and shortcuts, Jump to, the phone layout, notifications, Usage.

import { expect as pw } from '@playwright/test'
import { expect, test } from 'vitest'
import { accessibilityProblems } from './accessibility.ts'
import { browser, FOCUSED_ON, ids, instance, open, startWeb } from './web.ts'

startWeb()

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
