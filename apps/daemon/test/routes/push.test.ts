// Notifications to the owner's devices over the API: a browser subscribes under its session, the
// daemon sends when an Agent starts waiting or ends a turn with the owner, and holds back while
// someone is looking.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type PushDevice,
  type PushState,
  type PushTestResponse,
  publicOriginConfig,
} from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { makeDevice, standInPushService } from '../lib/push-device.ts'

let home: string
let oldHome: string | undefined

beforeEach(() => {
  oldHome = process.env.BAZILION_HOME
  home = mkdtempSync(join(tmpdir(), 'bazilion-push-route-'))
  process.env.BAZILION_HOME = home
  vi.resetModules()
})

afterEach(async () => {
  try {
    ;(await import('../../src/lib/ctx.ts')).getCtx().db.close()
  } catch {}
  if (oldHome === undefined) delete process.env.BAZILION_HOME
  else process.env.BAZILION_HOME = oldHome
  rmSync(home, { recursive: true, force: true })
  vi.resetModules()
})

async function open({ settled = true } = {}) {
  const { createApp } = await import('../../src/app.ts')
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const core = await import('../../src/core/index.ts')
  const { pushTransport } = await import('../../src/lib/push/send.ts')
  const ctx = getCtx()
  const now = Date.now()
  if (settled) {
    ctx.db.raw.run(
      "INSERT INTO provider_state (provider_id, enabled, updated_at) VALUES ('lmstudio', 1, ?)",
      [now],
    )
    ctx.db.raw.run(
      "INSERT INTO provider_models (provider, model, added_at) VALUES ('lmstudio', 'qa', ?)",
      [now],
    )
    ctx.db.raw.run(
      "INSERT INTO config (key, value, updated_at) VALUES ('BAZILION_BASH_SANDBOX', 'off', ?)",
      [now],
    )
  }
  const app = createApp()
  const service = standInPushService()
  pushTransport.fetchImpl = service.fetchImpl
  // The stand-in's host names exist nowhere: they are not looked up.
  pushTransport.allowPrivate = true
  const bearer = { authorization: `Bearer ${ctx.authToken}`, 'content-type': 'application/json' }
  const names = publicOriginConfig(undefined)
  const bootstrap = core.webTokenRepo.findActiveByToken(ctx.db, ctx.authToken)
  if (!bootstrap) throw new Error('no bootstrap token')
  /** A browser that signed in: its requests carry the session cookie and echo the CSRF one. */
  const browser = (tokenId = bootstrap.id) => {
    const made = core.webSessionRepo.create(ctx.db, tokenId)
    const headers = {
      cookie: `${names.sessionCookie}=${made.cookieValue}; ${names.csrfCookie}=${made.csrfToken}`,
      'x-bazilion-csrf': made.csrfToken,
      'content-type': 'application/json',
    }
    return {
      id: made.session.id,
      send: (path: string, method = 'GET', body?: object) =>
        app.request(path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) }),
    }
  }
  const terminal = (path: string, method = 'GET', body?: object) =>
    app.request(path, { method, headers: bearer, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { ctx, core, app, service, browser, terminal, bootstrap, pushTransport }
}

const subscribe = (
  browser: {
    send: (path: string, method?: string, body?: object) => Response | Promise<Response>
  },
  device = makeDevice(),
  label = 'Chrome on Android',
) =>
  browser.send('/api/push/devices', 'POST', { endpoint: device.endpoint, keys: device.keys, label })

test('a browser subscribes under its session and is listed as the one that asks', async () => {
  const { browser, terminal } = await open()
  const state = (await (await terminal('/api/push')).json()) as PushState
  expect(Buffer.from(state.publicKey, 'base64url')).toHaveLength(65)
  expect(state.devices).toEqual([])
  // The key is this home's: asked again, it is the same.
  expect(((await (await terminal('/api/push')).json()) as PushState).publicKey).toBe(
    state.publicKey,
  )

  const phone = browser()
  const saved = await subscribe(phone)
  expect(saved.status).toBe(200)
  const device = (await saved.json()) as PushDevice
  expect(device).toMatchObject({ label: 'Chrome on Android', current: true, lastSentAt: null })

  const fromPhone = (await (await phone.send('/api/push')).json()) as PushState
  expect(fromPhone.devices.map((entry) => entry.current)).toEqual([true])
  const fromElsewhere = (await (await browser().send('/api/push')).json()) as PushState
  expect(fromElsewhere.devices.map((entry) => entry.current)).toEqual([false])
  // Nothing a device is sent with is told: no address, no keys.
  expect(JSON.stringify(fromPhone)).not.toMatch(/push\.example|p256dh|auth"/)
})

test('the signing key is kept with the secrets, encrypted', async () => {
  const { ctx, terminal } = await open()
  await terminal('/api/push')
  const row = ctx.db.raw
    .query<{ envelope: string }, []>(
      "SELECT envelope FROM secrets WHERE key = 'WEB_PUSH_VAPID_KEY'",
    )
    .get()
  expect(row).toBeDefined()
  expect(row?.envelope).not.toMatch(/"d"|"kty"/)
  // And it never reaches what an Agent's tools run with.
  const { toolEnvironment } = await import('../../src/runtime/shell/security.ts')
  const { mergeSecretsIntoEnv } = await import('../../src/core/index.ts')
  const merged = mergeSecretsIntoEnv(ctx.db, ctx.authToken)
  expect(merged.WEB_PUSH_VAPID_KEY).toBeDefined()
  expect(toolEnvironment(merged, ctx.authToken).WEB_PUSH_VAPID_KEY).toBeUndefined()
})

test('what is not a subscription is refused', async () => {
  const { browser, terminal } = await open()
  const device = makeDevice()
  // A terminal has no browser to notify.
  expect((await terminal('/api/push/devices', 'POST', { ...device, label: 'x' })).status).toBe(400)
  const phone = browser()
  const refused = async (body: object) => {
    const response = await phone.send('/api/push/devices', 'POST', body)
    expect(response.status).toBe(400)
    return ((await response.json()) as { error: string }).error
  }
  expect(await refused({ keys: device.keys })).toMatch(/endpoint is required/)
  expect(await refused({ endpoint: 'http://push.example/a', keys: device.keys })).toMatch(/https/)
  expect(await refused({ endpoint: 'https://u:p@push.example/a', keys: device.keys })).toMatch(
    /credentials/,
  )
  expect(
    await refused({ endpoint: `https://push.example/${'a'.repeat(2100)}`, keys: device.keys }),
  ).toMatch(/too long/)
  expect(await refused({ endpoint: device.endpoint })).toMatch(/keys/)
  expect(
    await refused({ endpoint: device.endpoint, keys: { p256dh: 'AAAA', auth: 'AAAA' } }),
  ).toMatch(/P-256/)
})

test('the same browser again keeps one row; a label is one short line', async () => {
  const { browser } = await open()
  const phone = browser()
  const device = makeDevice()
  const first = (await (await subscribe(phone, device, 'Safari on iPhone')).json()) as PushDevice
  const again = (await (
    await subscribe(phone, device, 'Safari\non\u0007 iPhone')
  ).json()) as PushDevice
  expect(again.id).toBe(first.id)
  expect(again.label).toBe('Safari on iPhone')
  // Its push service gave it another address: the old one goes.
  const moved = (await (await subscribe(phone, makeDevice(), '')).json()) as PushDevice
  expect(moved.label).toBe('A browser')
  const state = (await (await phone.send('/api/push')).json()) as PushState
  expect(state.devices.map((entry) => entry.id)).toEqual([moved.id])
})

test('a test notification reaches the device, encrypted for it and signed', async () => {
  const { browser, service, terminal } = await open()
  const device = makeDevice()
  const phone = browser()
  const { id } = (await (await subscribe(phone, device)).json()) as PushDevice
  const outcome = (await (await terminal('/api/push/test', 'POST', {})).json()) as PushTestResponse
  expect(outcome).toEqual({ sent: 1, failed: [] })
  expect(service.pushed).toHaveLength(1)
  const pushed = service.pushed[0]
  if (!pushed) throw new Error('nothing was pushed')
  expect(pushed.url).toBe(device.endpoint)
  expect(pushed.headers.get('content-encoding')).toBe('aes128gcm')
  expect(pushed.headers.get('urgency')).toBe('high')
  expect(Number(pushed.headers.get('ttl'))).toBeGreaterThan(0)
  expect(pushed.headers.get('authorization')).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/)
  expect(device.open(pushed.body)).toMatchObject({ title: 'Bazilion', tag: 'test', url: '/' })
  const state = (await (await phone.send('/api/push')).json()) as PushState
  expect(state.devices[0]?.lastSentAt).toBeGreaterThan(0)
  expect((await terminal('/api/push/test', 'POST', { id: 'nope' })).status).toBe(404)
  expect(
    ((await (await terminal('/api/push/test', 'POST', { id })).json()) as PushTestResponse).sent,
  ).toBe(1)
})

test('a device its push service no longer knows is removed; another failure is kept and shown', async () => {
  const { browser, terminal, pushTransport } = await open()
  const gone = makeDevice('https://push.example/gone')
  const refused = makeDevice('https://push.example/refused')
  const down = makeDevice('https://push.example/down')
  await subscribe(browser(), gone, 'Gone')
  await subscribe(browser(), refused, 'Refused')
  await subscribe(browser(), down, 'Down')
  pushTransport.fetchImpl = standInPushService((url) =>
    url.endsWith('/gone') ? 410 : url.endsWith('/refused') ? 403 : new Error('no route'),
  ).fetchImpl
  const outcome = (await (await terminal('/api/push/test', 'POST', {})).json()) as PushTestResponse
  expect(outcome.sent).toBe(0)
  expect(outcome.failed.map((failure) => failure.label).sort()).toEqual(['Down', 'Gone', 'Refused'])
  const state = (await (await terminal('/api/push')).json()) as PushState
  expect(state.devices.map((device) => device.label).sort()).toEqual(['Down', 'Refused'])
  expect(state.devices.find((device) => device.label === 'Refused')?.lastError).toMatch(/403/)
  expect(state.devices.find((device) => device.label === 'Down')?.lastError).toMatch(/not reached/)
})

test('an address on a private network is never sent to', async () => {
  const { ctx, core, bootstrap, service, terminal, pushTransport } = await open()
  // As the daemon runs: every address is looked up and checked.
  pushTransport.allowPrivate = false
  const { save } = await import('../../src/core/repos/pushSubscriptions.ts')
  const device = makeDevice('https://127.0.0.1/push')
  const session = core.webSessionRepo.create(ctx.db, bootstrap.id)
  save(ctx.db, {
    ...device.keys,
    endpoint: device.endpoint,
    sessionId: session.session.id,
    label: 'Local',
  })
  const outcome = (await (await terminal('/api/push/test', 'POST', {})).json()) as PushTestResponse
  expect(outcome.sent).toBe(0)
  expect(outcome.failed[0]?.error).toMatch(/not reached/)
  expect(service.pushed).toHaveLength(0)
})

test('a browser that is logged out, or whose token is revoked, is sent nothing more', async () => {
  const { ctx, core, browser, service, terminal } = await open()
  const loggedOut = browser()
  await subscribe(loggedOut, makeDevice(), 'Logged out')
  const laptop = core.webTokenRepo.create(ctx.db, 'laptop')
  const revoked = browser(laptop.meta.id)
  await subscribe(revoked, makeDevice(), 'Revoked')
  const kept = browser()
  await subscribe(kept, makeDevice(), 'Kept')

  core.webSessionRepo.revoke(ctx.db, loggedOut.id)
  core.webTokenRepo.revoke(ctx.db, laptop.meta.id)
  const state = (await (await terminal('/api/push')).json()) as PushState
  expect(state.devices.map((device) => device.label)).toEqual(['Kept'])
  const outcome = (await (await terminal('/api/push/test', 'POST', {})).json()) as PushTestResponse
  expect(outcome.sent).toBe(1)
  expect(service.pushed).toHaveLength(1)
})

test('a device is removed by itself or from anywhere', async () => {
  const { browser, terminal } = await open()
  const phone = browser()
  const tablet = browser()
  await subscribe(phone, makeDevice(), 'Phone')
  const { id } = (await (await subscribe(tablet, makeDevice(), 'Tablet')).json()) as PushDevice
  expect(await (await phone.send('/api/push/devices/current', 'DELETE')).json()).toEqual({
    removed: true,
  })
  expect(await (await phone.send('/api/push/devices/current', 'DELETE')).json()).toEqual({
    removed: false,
  })
  expect((await terminal('/api/push/devices/current', 'DELETE')).status).toBe(400)
  expect((await terminal(`/api/push/devices/${id}`, 'DELETE')).status).toBe(200)
  expect((await terminal(`/api/push/devices/${id}`, 'DELETE')).status).toBe(404)
  expect(((await (await terminal('/api/push')).json()) as PushState).devices).toEqual([])
})

test('during first run a browser can subscribe; presence waits for the rest', async () => {
  const { browser } = await open({ settled: false })
  const phone = browser()
  expect((await phone.send('/api/push')).status).toBe(200)
  expect((await subscribe(phone)).status).toBe(200)
  expect((await phone.send('/api/presence', 'POST', { focused: true })).status).toBe(409)
})

test('a page says whether it has the focus; a terminal does not', async () => {
  const { browser, terminal } = await open()
  const { someoneLooking } = await import('../../src/lib/presence.ts')
  const page = browser()
  expect(someoneLooking()).toBe(false)
  expect((await page.send('/api/presence', 'POST', { focused: true })).status).toBe(200)
  expect(someoneLooking()).toBe(true)
  expect((await page.send('/api/presence', 'POST', { focused: false })).status).toBe(200)
  expect(someoneLooking()).toBe(false)
  expect((await page.send('/api/presence', 'POST', {})).status).toBe(400)
  expect((await terminal('/api/presence', 'POST', { focused: true })).status).toBe(400)
})

test('an Agent that starts waiting is announced once, not while someone is looking', async () => {
  const { ctx, browser, service } = await open()
  const { startPushNotifier } = await import('../../src/lib/push/notifier.ts')
  const { questionRegistry } = await import('../../src/lib/questions.ts')
  const { notePresence, resetPresence } = await import('../../src/lib/presence.ts')
  const device = makeDevice()
  const phone = browser()
  await subscribe(phone, device)
  const notifier = startPushNotifier(ctx.db, 0)
  const settle = () => new Promise((resolve) => setTimeout(resolve, 120))
  try {
    const turn = new AbortController()
    const asked = questionRegistry.ask(
      { agentId: 'ada', conversationId: 'c1' },
      { questions: [{ prompt: 'Ship it today?', choices: [{ label: 'Yes' }, { label: 'No' }] }] },
      turn.signal,
    )
    asked.result.catch(() => {})
    await settle()
    expect(service.pushed).toHaveLength(1)
    const pushed = service.pushed[0]
    if (!pushed) throw new Error('nothing was pushed')
    expect(device.open(pushed.body)).toEqual({
      title: 'An Agent is waiting for your answer',
      body: 'Ship it today?',
      tag: `agent_question:${asked.question.id}`,
      url: '/?agent=ada',
    })
    // It is kept for a device that is off no longer than the question waits.
    const ttl = Number(pushed.headers.get('ttl'))
    expect(ttl).toBeGreaterThan(0)
    expect(ttl).toBeLessThanOrEqual(
      Math.ceil(((asked.question.expiresAt ?? 0) - asked.question.createdAt) / 1000),
    )

    // Another change while it still waits says nothing again.
    const { signalLiveChange } = await import('../../src/lib/live-signal.ts')
    signalLiveChange()
    await settle()
    expect(service.pushed).toHaveLength(1)

    // Someone is looking at Bazilion: the page shows it.
    notePresence(phone.id, true)
    const second = questionRegistry.ask(
      { agentId: 'bob', conversationId: 'c2' },
      { questions: [{ prompt: 'And tomorrow?', choices: [{ label: 'Yes' }, { label: 'No' }] }] },
      turn.signal,
    )
    second.result.catch(() => {})
    await settle()
    expect(service.pushed).toHaveLength(1)
    turn.abort()
  } finally {
    notifier.stop()
    resetPresence()
  }
})

test('a turn that ended is announced with what the Agent said, or why it stopped', async () => {
  const { browser, service } = await open()
  const { notifyTurnEnd, turnEndMessage, turnReply } = await import(
    '../../src/lib/push/notifier.ts'
  )
  const device = makeDevice()
  await subscribe(browser(), device)
  notifyTurnEnd({
    agentId: 'ada',
    agentName: 'Ada',
    conversationId: 'c1',
    failure: null,
    reply: 'The report\nis in  results.',
  })
  await vi.waitFor(() => expect(service.pushed).toHaveLength(1))
  const first = service.pushed[0]
  if (!first) throw new Error('nothing was pushed')
  expect(device.open(first.body)).toEqual({
    title: 'Ada has finished',
    body: 'The report is in results.',
    tag: 'turn_end:ada',
    // Not the conversation Ada is in (she has none here): it opens to be read.
    url: '/?agent=ada&conversation=c1',
  })
  // An undelivered one gives way to the Agent's next: the same topic.
  expect(first.headers.get('topic')).toMatch(/^[\w-]{32}$/)
  notifyTurnEnd({
    agentId: 'ada',
    agentName: 'Ada',
    conversationId: 'c1',
    failure: 'The provider refused the key.',
    reply: '',
  })
  await vi.waitFor(() => expect(service.pushed).toHaveLength(2))
  expect(service.pushed[1]?.headers.get('topic')).toBe(first.headers.get('topic'))
  expect(device.open(service.pushed[1]?.body ?? new Uint8Array())).toMatchObject({
    title: 'Ada stopped',
    body: 'The provider refused the key.',
  })

  const end = { agentId: 'a', agentName: 'Ada', conversationId: 'c1', failure: null, reply: '' }
  expect(turnEndMessage(end, 'c1').body).toBe('Its reply is in the conversation.')
  // The conversation the Agent is in opens as it is; another one is named.
  expect(turnEndMessage(end, 'c1').url).toBe('/?agent=a')
  expect(turnEndMessage(end, 'c2').url).toBe('/?agent=a&conversation=c1')
  const long = turnEndMessage({ ...end, reply: 'x'.repeat(900) }, 'c1')
  expect(Array.from(long.body)).toHaveLength(240)
  expect(long.body.endsWith('…')).toBe(true)

  // The last words after the last message the Agent was given, not an earlier turn's.
  const at = { at: 1 }
  expect(
    turnReply([
      { role: 'user', content: 'one', ...at },
      { role: 'assistant', content: 'old answer', ...at },
      { role: 'user', content: 'two', ...at },
      { role: 'assistant', content: '', ...at },
      { role: 'tool', content: 'ran', ...at },
      { role: 'assistant', content: 'new answer', ...at },
    ]),
  ).toBe('new answer')
  expect(
    turnReply([
      { role: 'assistant', content: 'old answer', ...at },
      { role: 'user', content: 'two', ...at },
      { role: 'tool', content: 'ran', ...at },
    ]),
  ).toBe('')
})

test('a finished turn held back while a page had the focus is sent if no page was there for it', async () => {
  const { ctx, browser, service } = await open()
  const { notifyTurnEnd, startPushNotifier } = await import('../../src/lib/push/notifier.ts')
  const { notePresence, resetPresence } = await import('../../src/lib/presence.ts')
  const device = makeDevice()
  const phone = browser()
  await subscribe(phone, device)
  const notifier = startPushNotifier(ctx.db, 0)
  const ada = { agentId: 'ada', agentName: 'Ada', conversationId: 'c1', failure: null }
  try {
    // The phone said it has the focus, was locked without another word, and the turn ended.
    const start = Date.now() - 60_000
    notePresence(phone.id, true, start)
    notifyTurnEnd({ ...ada, reply: 'Done.' }, start + 20_000)
    expect(service.pushed).toHaveLength(0)
    // The page stops being believed: nobody was there for it, so it is sent now.
    await vi.waitFor(() => expect(service.pushed).toHaveLength(1), { timeout: 20_000 })
    expect(device.open(service.pushed[0]?.body ?? new Uint8Array())).toMatchObject({
      title: 'Ada has finished',
      body: 'Done.',
    })
  } finally {
    notifier.stop()
    resetPresence()
  }
}, 30_000)

test('a finished turn that was on a screen is never sent', async () => {
  const { ctx, browser, service } = await open()
  const { notifyTurnEnd, releaseHeld, startPushNotifier } = await import(
    '../../src/lib/push/notifier.ts'
  )
  const { notePresence, resetPresence } = await import('../../src/lib/presence.ts')
  const phone = browser()
  await subscribe(phone, makeDevice())
  const notifier = startPushNotifier(ctx.db, 0)
  const ada = { agentId: 'ada', agentName: 'Ada', conversationId: 'c1', failure: null }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 80))
  try {
    const start = Date.now()
    // The page goes on saying it has the focus after the turn ended: it showed the reply.
    notePresence(phone.id, true, start)
    notifyTurnEnd({ ...ada, reply: 'Seen while watching.' }, start + 1_000)
    notePresence(phone.id, true, start + 2_000)
    notePresence(phone.id, false, start + 3_000)
    await settle()
    expect(service.pushed).toHaveLength(0)

    // The page says it lost the focus after the turn ended: it had it until then.
    notePresence(phone.id, true, start + 4_000)
    notifyTurnEnd({ ...ada, reply: 'Seen, then left.' }, start + 5_000)
    notePresence(phone.id, false, start + 6_000)
    await settle()
    expect(service.pushed).toHaveLength(0)

    // And nothing of them is left to send later.
    releaseHeld(ctx.db, start + 600_000)
    await settle()
    expect(service.pushed).toHaveLength(0)
  } finally {
    notifier.stop()
    resetPresence()
  }
})

test('of two finished turns of one Agent held back, the later one is sent', async () => {
  const { ctx, browser, service } = await open()
  const { notifyTurnEnd, releaseHeld, startPushNotifier } = await import(
    '../../src/lib/push/notifier.ts'
  )
  const { notePresence, resetPresence } = await import('../../src/lib/presence.ts')
  const device = makeDevice()
  const phone = browser()
  await subscribe(phone, device)
  const notifier = startPushNotifier(ctx.db, 0)
  const ada = { agentId: 'ada', agentName: 'Ada', conversationId: 'c1', failure: null }
  try {
    const start = Date.now()
    notePresence(phone.id, true, start)
    notifyTurnEnd({ ...ada, reply: 'First.' }, start + 1_000)
    notifyTurnEnd({ ...ada, reply: 'Second.' }, start + 2_000)
    notifyTurnEnd(
      { agentId: 'bob', agentName: 'Bob', conversationId: 'c2', failure: null, reply: 'Mine.' },
      start + 3_000,
    )
    // Long after: the page was never heard from again.
    releaseHeld(ctx.db, start + 600_000)
    await vi.waitFor(() => expect(service.pushed).toHaveLength(2))
    expect(service.pushed.map((pushed) => device.open(pushed.body).body).sort()).toEqual([
      'Mine.',
      'Second.',
    ])
  } finally {
    notifier.stop()
    resetPresence()
  }
})

test('an Agent that still waits when the owner stops looking is announced then', async () => {
  const { ctx, browser, service } = await open()
  const { startPushNotifier } = await import('../../src/lib/push/notifier.ts')
  const { questionRegistry } = await import('../../src/lib/questions.ts')
  const { notePresence, resetPresence } = await import('../../src/lib/presence.ts')
  const device = makeDevice()
  const phone = browser()
  await subscribe(phone, device)
  const notifier = startPushNotifier(ctx.db, 0)
  const settle = () => new Promise((resolve) => setTimeout(resolve, 120))
  const turn = new AbortController()
  const ask = (agentId: string, prompt: string) => {
    const asked = questionRegistry.ask(
      { agentId, conversationId: `c-${agentId}` },
      { questions: [{ prompt, choices: [{ label: 'Yes' }, { label: 'No' }] }] },
      turn.signal,
    )
    asked.result.catch(() => {})
    return asked.question
  }
  try {
    notePresence(phone.id, true)
    const answered = ask('ada', 'Answered while looking?')
    ask('bob', 'Still open when you left?')
    await settle()
    expect(service.pushed).toHaveLength(0)
    // One is answered on the page; the other still waits when the page loses the focus.
    questionRegistry.answer('ada', answered.id, { kind: 'skip' })
    await settle()
    notePresence(phone.id, false)
    await vi.waitFor(() => expect(service.pushed).toHaveLength(1))
    expect(device.open(service.pushed[0]?.body ?? new Uint8Array())).toMatchObject({
      body: 'Still open when you left?',
      url: '/?agent=bob',
    })
    // Looking again and away again says nothing twice.
    notePresence(phone.id, true)
    notePresence(phone.id, false)
    await settle()
    expect(service.pushed).toHaveLength(1)
  } finally {
    turn.abort()
    notifier.stop()
    resetPresence()
  }
})

test('a page that is loaded again, or left for a moment, does not have what it shows announced', async () => {
  const { ctx, browser, service } = await open()
  const { startPushNotifier } = await import('../../src/lib/push/notifier.ts')
  const { questionRegistry } = await import('../../src/lib/questions.ts')
  const { notePresence, resetPresence } = await import('../../src/lib/presence.ts')
  const device = makeDevice()
  const phone = browser()
  await subscribe(phone, device)
  // What is held back is sent only after nobody has looked for this long.
  const notifier = startPushNotifier(ctx.db, 300)
  const turn = new AbortController()
  try {
    notePresence(phone.id, true)
    const asked = questionRegistry.ask(
      { agentId: 'ada', conversationId: 'c1' },
      { questions: [{ prompt: 'On your screen?', choices: [{ label: 'Yes' }, { label: 'No' }] }] },
      turn.signal,
    )
    asked.result.catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 100))
    // The page is loaded again: its old self says "no longer", its new self "looking".
    notePresence(phone.id, false)
    await new Promise((resolve) => setTimeout(resolve, 100))
    notePresence(phone.id, true)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(service.pushed).toHaveLength(0)
    // Left for good: after the wait, the Agent that still waits is announced, once.
    notePresence(phone.id, false)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(service.pushed).toHaveLength(0)
    await vi.waitFor(() => expect(service.pushed).toHaveLength(1), { timeout: 3_000 })
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(service.pushed).toHaveLength(1)
  } finally {
    turn.abort()
    notifier.stop()
    resetPresence()
  }
})
