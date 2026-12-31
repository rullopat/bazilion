// Updating Bazilion (BAZ-113), the daemon's part: which release is out, the wait for running
// turns, the request it leaves for whoever started it, and the outcome it reads back.

import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  compareReleases,
  isReleaseVersion,
  isUpdateFile,
  isVersion,
  nodeSatisfies,
  parseUpdater,
  type UpdateFile,
  type UpdateStatus,
} from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createProfile, openConfig, spawnAgent } from '../../src/core/index.ts'
import { registerAgent, unregisterAgent } from '../../src/lib/agent-cancel.ts'
import { commandApprovalRegistry } from '../../src/lib/bash-approval.ts'
import { signalLiveChange } from '../../src/lib/live-signal.ts'
import { makeInBackground } from '../../src/lib/media/background.ts'
import { questionRegistry } from '../../src/lib/questions.ts'
import { _resetSchedulerForTest, startScheduler } from '../../src/lib/scheduler.ts'
import { _resetUpdatesForTest, startUpdates } from '../../src/lib/update.ts'
import { BAZILION_VERSION } from '../../src/lib/version.ts'
import { _resetWakesForTest, queueWake, takeWakes } from '../../src/lib/wakes.ts'
import { configRouter } from '../../src/routes/config.ts'
import { updateRouter } from '../../src/routes/update.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: 'test-only' }),
}))

const [major = 0, minor = 0, patch = 0] = BAZILION_VERSION.split('.').map(Number)
const NEWER = `${major}.${minor}.${patch + 1}`
const IN_PLACE = JSON.stringify({ inPlace: true, command: 'the installer line' })

/** What the registry answers; a function may throw, as a network that is down does. */
let registry: () => Response
const asked: string[] = []
const restart = vi.fn()

beforeEach(() => {
  env = makeTestEnv()
  asked.length = 0
  restart.mockReset()
  registry = () => Response.json({ version: NEWER, engines: { node: '^26.12.1' } })
  vi.stubEnv('npm_config_registry', 'http://registry.test/')
  vi.stubEnv('BAZILION_UPDATE_CHECK', undefined)
  vi.stubEnv('BAZILION_UPDATER', undefined)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      asked.push(url)
      return registry()
    }),
  )
})
afterEach(() => {
  _resetUpdatesForTest()
  _resetSchedulerForTest()
  _resetWakesForTest()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  env.cleanup()
})

const status = async () => (await (await updateRouter.request('/')).json()) as UpdateStatus
const check = async () =>
  (await (await updateRouter.request('/check', { method: 'POST' })).json()) as UpdateStatus
const start = (version: string) =>
  updateRouter.request('/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ version }),
  })
const file = () => join(env.home, 'update.json')
const written = () => JSON.parse(readFileSync(file(), 'utf8')) as UpdateFile
/** The daemon goes on with an update once its answer has left: one turn of the loop here. */
const answered = () => new Promise((resolve) => setImmediate(resolve))

test('release versions compare by their numbers, and a Node.js range is a caret range', () => {
  expect(isReleaseVersion('0.68.0')).toBe(true)
  for (const not of ['0.68', '0.68.0-rc.1', 'v0.68.0', '01.2.3', '', 68]) {
    expect(isReleaseVersion(not)).toBe(false)
  }
  expect(compareReleases('0.68.0', '0.67.9')).toBeGreaterThan(0)
  expect(compareReleases('0.9.0', '0.10.0')).toBeLessThan(0)
  expect(compareReleases('1.0.0', '1.0.0')).toBe(0)
  expect(() => compareReleases('1.0', '1.0.0')).toThrow('not a release version: 1.0')
  // A Bazilion that is a prerelease compares too: it is older than its release, and nothing
  // but a release is ever offered.
  expect(isVersion('1.0.0-rc.1')).toBe(true)
  expect(isVersion('1.0.0-')).toBe(false)
  expect(compareReleases('1.0.0', '1.0.0-rc.1')).toBeGreaterThan(0)
  expect(compareReleases('1.0.0-rc.1', '0.71.0')).toBeGreaterThan(0)
  expect(compareReleases('1.0.0-rc.2', '1.0.0-rc.10')).toBeLessThan(0)
  expect(compareReleases('1.0.0-rc.1', '1.0.0-rc.1')).toBe(0)
  expect(compareReleases('1.0.0-rc', '1.0.0-rc.1')).toBeLessThan(0)
  expect(compareReleases('1.0.0-beta', '1.0.0-rc')).toBeLessThan(0)

  const file = { from: '1.0.0-rc.1', to: '1.0.0', requestedAt: 1, state: 'starting' }
  expect(isUpdateFile(file)).toBe(true)
  expect(isUpdateFile({ ...file, by: 4711, copies: ['bazilion-schema-5-x.db'] })).toBe(true)
  // What is installed is a release, and what the file carries is what it says it is.
  expect(isUpdateFile({ ...file, to: '1.0.1-rc.1' })).toBe(false)
  expect(isUpdateFile({ ...file, to: '1.0.0; rm -rf /' })).toBe(false)
  expect(isUpdateFile({ ...file, copies: 'all of them' })).toBe(false)
  expect(isUpdateFile({ ...file, by: '4711' })).toBe(false)

  expect(nodeSatisfies('26.12.1', '^26.12.1')).toBe(true)
  expect(nodeSatisfies('26.13.0', '^26.12.1')).toBe(true)
  expect(nodeSatisfies('26.12.0', '^26.12.1')).toBe(false)
  expect(nodeSatisfies('28.0.0', '^26.12.1')).toBe(false)
  // A range written another way is not understood: the installer decides.
  expect(nodeSatisfies('26.12.1', '>=26')).toBe(false)

  expect(parseUpdater(undefined)).toBeNull()
  expect(parseUpdater('not json')).toBeNull()
  expect(parseUpdater('{"why":"no word on inPlace"}')).toBeNull()
  expect(parseUpdater('{"inPlace":false,"why":"a checkout","command":7}')).toEqual({
    inPlace: false,
    why: 'a checkout',
  })
  expect(parseUpdater('{"inPlace":true,"command":"the installer line","bringsNode":true}')).toEqual(
    { inPlace: true, command: 'the installer line', bringsNode: true },
  )
})

test('the registry is asked for the latest release, and a failure is said, not thrown', async () => {
  const before = await status()
  expect(before).toMatchObject({
    current: BAZILION_VERSION,
    latest: null,
    available: false,
    checks: true,
    checksFromEnvironment: false,
    checkedAt: null,
    phase: 'idle',
    last: null,
  })
  expect(asked).toEqual([])

  const found = await check()
  expect(asked).toEqual(['http://registry.test/bazilion/latest'])
  expect(found).toMatchObject({ latest: NEWER, available: true, checkError: null, needsNode: null })
  expect(found.checkedAt).toBeGreaterThan(0)
  expect(found.revision).toBeGreaterThan(before.revision)

  // The release that runs is the latest: nothing to update to.
  registry = () => Response.json({ version: BAZILION_VERSION })
  expect(await check()).toMatchObject({ latest: BAZILION_VERSION, available: false })

  // What was found stays when the registry cannot be asked.
  registry = () => new Response('down', { status: 503 })
  expect(await check()).toMatchObject({
    latest: BAZILION_VERSION,
    checkError: 'the registry answered 503',
  })
  registry = () => {
    throw new TypeError('fetch failed')
  }
  expect((await check()).checkError).toBe('fetch failed')
  registry = () => Response.json({ version: '1.0.0-rc.1' })
  expect((await check()).checkError).toBe('the registry named no release')
})

test('a release that needs another Node.js is said, and not installed from here', async () => {
  vi.stubEnv('BAZILION_UPDATER', IN_PLACE)
  registry = () => Response.json({ version: NEWER, engines: { node: '^99.0.0' } })
  startUpdates(restart)
  expect(await check()).toMatchObject({ available: true, needsNode: '^99.0.0' })
  const refused = await start(NEWER)
  expect(refused.status).toBe(409)
  expect(await refused.json()).toMatchObject({ code: 'update_needs_node' })
})

test('the setting stops the look by itself; the environment wins over what is stored', async () => {
  startUpdates(restart)
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  _resetUpdatesForTest()
  asked.length = 0

  await configRouter.request('/fields/BAZILION_UPDATE_CHECK', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ value: 'false' }),
  })
  expect(openConfig(env.db).get('BAZILION_UPDATE_CHECK')).toBe('false')
  startUpdates(restart)
  await answered()
  expect(asked).toEqual([])
  expect(await status()).toMatchObject({ checks: false, checksFromEnvironment: false })
  // Asked for by hand, the registry is asked all the same.
  expect((await check()).latest).toBe(NEWER)

  vi.stubEnv('BAZILION_UPDATE_CHECK', 'on')
  expect(await status()).toMatchObject({ checks: true, checksFromEnvironment: true })
})

test('an update is refused where Bazilion cannot install it, or when it is not the release shown', async () => {
  startUpdates(restart)
  await check()
  // Nobody said how this daemon is updated: it was not started by `bazilion dashboard`.
  expect((await status()).updater).toMatchObject({ inPlace: false })
  const byHand = await start(NEWER)
  expect(byHand.status).toBe(409)
  expect(await byHand.json()).toMatchObject({ code: 'update_by_hand' })

  vi.stubEnv('BAZILION_UPDATER', IN_PLACE)
  expect((await start('99.0.0')).status).toBe(409)
  expect(await (await start('99.0.0')).json()).toMatchObject({ code: 'update_changed' })
  expect((await updateRouter.request('/', { method: 'POST', body: '{}' })).status).toBe(400)

  registry = () => Response.json({ version: BAZILION_VERSION })
  await check()
  expect((await start(NEWER)).status).toBe(409)
  expect(restart).not.toHaveBeenCalled()
  expect(existsSync(file())).toBe(false)
})

test('an update waits for the running turns, then leaves its request and ends the daemon', async () => {
  vi.stubEnv('BAZILION_UPDATER', IN_PLACE)
  startUpdates(restart)
  await check()
  registerAgent('busy-agent', new AbortController())

  const accepted = await start(NEWER)
  expect(accepted.status).toBe(202)
  expect(await accepted.json()).toMatchObject({
    phase: 'waiting',
    target: NEWER,
    running: { turns: 1, media: 0, jobs: 0 },
  })
  await answered()
  expect(restart).not.toHaveBeenCalled()
  expect(existsSync(file())).toBe(false)
  // Asked again for the same release, it is the same update.
  expect((await start(NEWER)).status).toBe(202)

  unregisterAgent('busy-agent')
  expect(restart).toHaveBeenCalledTimes(1)
  expect(written()).toMatchObject({ from: BAZILION_VERSION, to: NEWER, state: 'requested' })
  expect(await status()).toMatchObject({ phase: 'restarting', target: NEWER })
  // It cannot be given up any more.
  expect((await updateRouter.request('/', { method: 'DELETE' })).status).toBe(409)
})

test('an update does not wait for a turn that only waits for the owner, and waits for it again once they have answered', async () => {
  vi.stubEnv('BAZILION_UPDATER', IN_PLACE)
  createProfile(env.db, env.paths, { id: 'base', defaultModel: 'anthropic:claude-opus-4-6' })
  const agent = () => spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId }).id
  const [allowing, answering, working] = [agent(), agent(), agent()]
  // Each decision about a command is logged: not this test's subject.
  const logged = vi.spyOn(console, 'info').mockImplementation(() => {})
  startUpdates(restart)
  await check()
  try {
    for (const id of [allowing, answering, working]) registerAgent(id, new AbortController())
    // One turn asked the owner to allow a command, another put a card to them: both wait, and
    // what they asked is kept through a restart (lib/cut-turns.ts).
    const { approval } = commandApprovalRegistry.begin({
      id: 'approval-1',
      turnId: 'turn-1',
      toolCallId: 'call-1',
      agentId: allowing,
      teamId: env.teamId,
      command: 'git push origin main',
      risks: [],
      mode: 'interactive',
    })
    questionRegistry.ask(
      { agentId: answering, conversationId: 'conversation-2', turnId: 'turn-2' },
      { questions: [{ prompt: 'Which colour?', choices: [{ label: 'Red' }, { label: 'Blue' }] }] },
    )
    // The third asked for something to be done, which holds no turn: it works on.
    questionRegistry.ask(
      { agentId: working, conversationId: 'conversation-3' },
      { action: { reason: 'Sign in to the calendar', instructions: 'Open the page and sign in.' } },
    )

    expect(await (await start(NEWER)).json()).toMatchObject({
      phase: 'waiting',
      running: { turns: 1 },
    })
    await answered()
    expect(restart).not.toHaveBeenCalled()

    // The owner allows the command: its turn works again, and the update waits for it too.
    commandApprovalRegistry.respond(approval.id, 'allow')
    expect((await status()).running.turns).toBe(2)
    unregisterAgent(working)
    expect(restart).not.toHaveBeenCalled()
    expect((await status()).running.turns).toBe(1)

    // It ends. The card is still open, and its turn still waits: the update goes on without it.
    unregisterAgent(allowing)
    expect(restart).toHaveBeenCalledTimes(1)
    expect(written()).toMatchObject({ from: BAZILION_VERSION, to: NEWER, state: 'requested' })
    expect(questionRegistry.list(answering)).toHaveLength(1)
    expect(await status()).toMatchObject({ phase: 'restarting', running: { turns: 0 } })
  } finally {
    for (const id of [allowing, answering, working]) unregisterAgent(id)
    for (const waiting of commandApprovalRegistry.list()) commandApprovalRegistry.drop(waiting.id)
    for (const waiting of questionRegistry.list()) questionRegistry.drop(waiting.id)
    logged.mockRestore()
  }
})

test('with only turns that wait for the owner, an update goes on at once', async () => {
  vi.stubEnv('BAZILION_UPDATER', IN_PLACE)
  createProfile(env.db, env.paths, { id: 'base', defaultModel: 'anthropic:claude-opus-4-6' })
  const agent = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId }).id
  startUpdates(restart)
  await check()
  try {
    registerAgent(agent, new AbortController())
    commandApprovalRegistry.begin({
      id: 'approval-1',
      turnId: 'turn-1',
      toolCallId: 'call-1',
      agentId: agent,
      teamId: env.teamId,
      command: 'git push origin main',
      risks: [],
      mode: 'interactive',
    })

    expect(await (await start(NEWER)).json()).toMatchObject({
      phase: 'waiting',
      running: { turns: 0 },
    })
    await answered()
    // The owner need not answer first: the command waits for them after the update too.
    expect(restart).toHaveBeenCalledTimes(1)
    expect(written().state).toBe('requested')
    expect(commandApprovalRegistry.list(agent)).toHaveLength(1)
  } finally {
    unregisterAgent(agent)
    for (const waiting of commandApprovalRegistry.list()) commandApprovalRegistry.drop(waiting.id)
  }
})

test('an update does not wait for a summary made ahead of time, which nobody asked for', async () => {
  vi.stubEnv('BAZILION_UPDATER', IN_PLACE)
  startUpdates(restart)
  await check()
  // A summary holds its Agent as a turn does, and gives way; another Agent's turn does not.
  const summary = new AbortController()
  registerAgent('summarized-agent', summary, { hold: { busy: 'summarizing its conversation' } })
  registerAgent('busy-agent', new AbortController())
  try {
    expect(await (await start(NEWER)).json()).toMatchObject({
      phase: 'waiting',
      running: { turns: 1 },
    })
    await answered()
    expect(restart).not.toHaveBeenCalled()

    // The turn ends: the update goes on while the summary is still being made. The stop that
    // follows ends it, and it is made again when its conversation next asks.
    unregisterAgent('busy-agent')
    expect(restart).toHaveBeenCalledTimes(1)
    expect(written()).toMatchObject({ to: NEWER, state: 'requested' })
    expect(summary.signal.aborted).toBe(false)
    expect(await status()).toMatchObject({ phase: 'restarting', running: { turns: 0 } })
  } finally {
    unregisterAgent('busy-agent')
    unregisterAgent('summarized-agent')
  }
})

test('an update waits for a video being made, which the provider bills whether or not it is saved', async () => {
  vi.stubEnv('BAZILION_UPDATER', IN_PLACE)
  startUpdates(restart)
  await check()
  let finish = () => {}
  makeInBackground({
    paths: env.paths,
    wake: 'video:call_1',
    agentId: 'maker',
    conversationId: 'main',
    forOwner: false,
    what: 'video',
    model: 'Grok Imagine Video 1.5',
    make: () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    done: () => ({ summary: 'The video you asked for is ready', text: 'Saved.' }),
    failed: () => ({ summary: 'failed', text: 'failed' }),
  })

  expect(await (await start(NEWER)).json()).toMatchObject({
    phase: 'waiting',
    running: { turns: 0, media: 1, jobs: 0 },
  })
  await answered()
  expect(restart).not.toHaveBeenCalled()

  // Made and saved: what it has to tell its Agent is a wake, which the update waits for in turn
  // while a scheduler would make a turn of it (none runs here).
  finish()
  await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1))
  expect((await status()).running.media).toBe(0)
})

test('an update waits for what a helper has to tell its Agent, which would not outlive the daemon', async () => {
  vi.stubEnv('BAZILION_UPDATER', IN_PLACE)
  createProfile(env.db, env.paths, { id: 'base', defaultModel: 'anthropic:claude-opus-4-6' })
  const agent = spawnAgent(env.db, env.paths, { profileId: 'base', teamId: env.teamId })
  startScheduler()
  startUpdates(restart)
  await check()
  // A helper has just ended: its answer waits for the scheduler to make a turn of it.
  queueWake({
    id: 'helper:1',
    agentId: agent.id,
    conversationId: 'main',
    summary: 'Your helper finished',
    text: 'Its answer',
    at: Date.now(),
  })

  expect(await (await start(NEWER)).json()).toMatchObject({
    phase: 'waiting',
    running: { turns: 1 },
  })
  await answered()
  expect(restart).not.toHaveBeenCalled()

  // The wake has become a turn and that turn has ended (or the wake was no longer wanted).
  takeWakes(agent.id)
  signalLiveChange()
  expect(restart).toHaveBeenCalledTimes(1)
  expect(written().state).toBe('requested')
})

test('wakes nothing will make a turn of do not hold an update', async () => {
  vi.stubEnv('BAZILION_UPDATER', IN_PLACE)
  startUpdates(restart)
  await check()
  // No scheduler runs (BAZILION_SCHEDULER=off), and the Agent is not there either.
  queueWake({
    id: 'helper:1',
    agentId: 'gone',
    conversationId: 'main',
    summary: 'Your helper finished',
    text: 'Its answer',
    at: Date.now(),
  })
  await start(NEWER)
  await answered()
  expect(restart).toHaveBeenCalledTimes(1)

  // The same with a scheduler: the Agent of that wake is gone.
  _resetUpdatesForTest()
  rmSync(file())
  restart.mockReset()
  startScheduler()
  startUpdates(restart)
  await check()
  await start(NEWER)
  await answered()
  expect(restart).toHaveBeenCalledTimes(1)
})

// Windows keeps no modes to take a folder's rights away with.
test.skipIf(process.getuid?.() === 0 || process.platform === 'win32')(
  'a request that cannot be written updates nothing, and the update can be asked for again',
  async () => {
    vi.stubEnv('BAZILION_UPDATER', IN_PLACE)
    startUpdates(restart)
    await check()
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    chmodSync(env.home, 0o555)
    try {
      await start(NEWER)
      await answered()
    } finally {
      chmodSync(env.home, 0o755)
    }
    expect(restart).not.toHaveBeenCalled()
    expect(said.mock.calls[0]?.[0]).toContain('could not be written, so nothing is updated')
    said.mockRestore()
    expect(await status()).toMatchObject({ phase: 'idle', target: null, available: true })

    await start(NEWER)
    await answered()
    expect(restart).toHaveBeenCalledTimes(1)
  },
)

test('the registry named in capitals is asked too, as npm reads it', async () => {
  vi.stubEnv('npm_config_registry', undefined)
  vi.stubEnv('NPM_CONFIG_REGISTRY', 'http://capitals.test')
  await check()
  expect(asked).toEqual(['http://capitals.test/bazilion/latest'])
})

test('with nothing running the daemon ends once its answer has left', async () => {
  vi.stubEnv('BAZILION_UPDATER', IN_PLACE)
  startUpdates(restart)
  await check()
  expect(await (await start(NEWER)).json()).toMatchObject({ phase: 'waiting' })
  expect(restart).not.toHaveBeenCalled()
  await answered()
  expect(restart).toHaveBeenCalledTimes(1)
  expect(written().state).toBe('requested')
})

test('an update that waits can be given up', async () => {
  vi.stubEnv('BAZILION_UPDATER', IN_PLACE)
  startUpdates(restart)
  await check()
  registerAgent('busy-agent', new AbortController())
  await start(NEWER)
  await answered()
  const given = await updateRouter.request('/', { method: 'DELETE' })
  expect(await given.json()).toMatchObject({ phase: 'idle', target: null, available: true })
  unregisterAgent('busy-agent')
  expect(restart).not.toHaveBeenCalled()
  expect(existsSync(file())).toBe(false)
})

test('the daemon that starts after an update says how it went, until that is dismissed', async () => {
  const request = { from: '0.1.0', to: BAZILION_VERSION, requestedAt: 1_000 }
  // Still being looked at by whoever started this daemon: the update is on its way.
  writeFileSync(file(), JSON.stringify({ ...request, state: 'starting' }))
  expect(await status()).toMatchObject({ phase: 'idle', last: null })
  vi.stubEnv('BAZILION_UPDATER', IN_PLACE)
  expect(await status()).toMatchObject({ phase: 'restarting', target: BAZILION_VERSION })
  expect((await start(NEWER)).status).toBe(409)

  writeFileSync(
    file(),
    JSON.stringify({ ...request, state: 'done', finishedAt: 2_000, message: 'It went well.' }),
  )
  expect(await status()).toMatchObject({
    phase: 'idle',
    last: { from: '0.1.0', to: BAZILION_VERSION, at: 2_000, ok: true, message: 'It went well.' },
  })

  writeFileSync(
    file(),
    JSON.stringify({ ...request, state: 'failed', message: 'It did not.', detail: 'why' }),
  )
  expect((await status()).last).toEqual({
    from: '0.1.0',
    to: BAZILION_VERSION,
    at: 1_000,
    ok: false,
    message: 'It did not.',
    detail: 'why',
  })

  const seen = await updateRouter.request('/seen', { method: 'POST' })
  expect(((await seen.json()) as UpdateStatus).last).toBeNull()
  expect(existsSync(file())).toBe(false)

  // A file that is not an update's is no outcome.
  writeFileSync(file(), '{"state":"done"}')
  expect((await status()).last).toBeNull()
})
