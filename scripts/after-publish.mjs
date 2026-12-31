#!/usr/bin/env node
// After a release is on npm, the packages npm serves are tried: the new one passes the pack smoke
// test, and the previous one, a terminal dashboard on spare ports with a scratch home and a
// stand-in model, updates itself to it the way **Update now** does. The new release then answers
// a turn, stays quiet about readers that leave and about a daemon that stops, and the previous
// release is put back on the home.
//
//   node scripts/after-publish.mjs <from> <to> [checks.mjs]
//
// Run it from a checkout of the new release (`main`, once its version is merged): `to` must be the
// release npm calls the latest, since that is the one an update takes, and the smoke test expects
// this checkout's version. `checks.mjs` is what this one release says it does, written for it and
// kept out of the repository: its default export is called with the running release, and its
// `before` export, if it has one, with the previous release before it updates, for what the update
// is to carry over (see `checks` below). Its `prepare` export, if it has one, is called with the
// scratch home before the previous release first starts: 0.94.0 to 0.100.0 download an embedding
// model from Hugging Face at a home's first start, and `prepare` can put the model in the home's
// `models/` first. Without it a run from one of those releases searches memory by words, so that
// the registry stays all this reaches outside this computer.
//
// Nothing here uses your Bazilion's ports or home: every call names its server and its home.

import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { notAsShrinkwrapped } from './installed-tree.mjs'

const execFileAsync = promisify(execFile)
const [from, to, ownChecks] = process.argv.slice(2)
if (!from || !to || (ownChecks && !existsSync(ownChecks))) {
  console.error('usage: node scripts/after-publish.mjs <from> <to> [checks.mjs]')
  process.exit(2)
}
const checks = ownChecks ? await import(pathToFileURL(resolve(ownChecks)).href) : undefined

const REPLY = 'after-publish reply'
const scratch = mkdtempSync(join(tmpdir(), 'bazilion-after-publish-'))
const home = join(scratch, 'home')
/** The install that updates itself, and one of the previous release to put back. */
const prefix = join(scratch, 'prefix')
const previous = join(scratch, 'previous')
const packageOf = (root) => join(root, 'lib', 'node_modules', 'bazilion')
const binOf = (root) => join(root, 'bin', 'bazilion')

/** What every child gets: nothing of this shell that names a Bazilion or a registry. */
const baseEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR ?? tmpdir(),
  LANG: process.env.LANG ?? 'en_US.UTF-8',
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
let passed = 0
const failures = []
function check(name, ok, detail = '') {
  if (ok) {
    passed++
    console.log(`  ok    ${name}`)
    return
  }
  failures.push(name)
  console.log(`  FAIL  ${name}`)
  for (const line of String(detail).split('\n')) if (line) console.log(`        ${line}`)
}
const note = (text) => console.log(`  note  ${text}`)
const step = (name) => console.log(`\n==> ${name}`)

async function until(what, test, seconds) {
  const end = Date.now() + seconds * 1000
  for (;;) {
    try {
      const value = await test()
      if (value) return value
    } catch {
      // Not yet.
    }
    if (Date.now() > end) throw new Error(`timed out after ${seconds} s: ${what}`)
    await sleep(500)
  }
}

async function freePort() {
  const probe = createServer()
  await new Promise((done) => probe.listen(0, '127.0.0.1', done))
  const { port } = probe.address()
  await new Promise((done) => probe.close(done))
  return port
}

function portOpen(port) {
  return new Promise((done) => {
    const socket = connect({ host: '127.0.0.1', port })
    const answer = (open) => {
      socket.destroy()
      done(open)
    }
    socket.setTimeout(500)
    socket.once('connect', () => answer(true))
    socket.once('timeout', () => answer(false))
    socket.once('error', () => answer(false))
  })
}

/**
 * Several views of text, for a prompt that says "at length": sent a few lines at a time, as a
 * model's words reach a page, so that a release's own checks can watch a page while it is written.
 */
const AT_LENGTH = [
  ...Array.from(
    { length: 40 },
    (_, i) => `Paragraph ${i}. ${'A line of the long answer the stand-in writes out. '.repeat(6)}`,
  ),
  'The long answer ends here.',
]
  .join('\n\n')
  .split(/(?<=\s)/)
/** How many of its words reach the page together. */
const AT_LENGTH_WORDS = 60

// The stand-in model: LM Studio's listing and one streamed reply. A prompt that says "slowly"
// is answered a piece at a time, so that a reader can leave in the middle; one that says "at
// length", with AT_LENGTH. One that names "a provider that refuses" is refused, as a provider
// whose usage is spent refuses; "a provider that is busy once" is refused as a busy one is the
// first time it is asked, and answered after. One that says `search your memory for "…"` is
// answered by a call of `memory_search` with those words, and what a tool gave is the reply
// after it, so that a release's own checks read from a turn what an Agent's tool finds.
let busyOnce = true
/** What the stand-in was sent: each request's messages, the oldest first. */
const sent = []
/** A message's text, whether it is given as text or in parts. */
const textOf = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n')
      : ''
const model = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/api/v1/models') {
    request.resume()
    const loaded = [{ id: 'stand-in', config: { context_length: 32768 } }]
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ models: [{ key: 'stand-in', loaded_instances: loaded }] }))
    return
  }
  if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) {
    request.resume()
    response.writeHead(404).end()
    return
  }
  let body = ''
  request.setEncoding('utf8')
  request.on('data', (text) => {
    body += text
  })
  request.on('end', () => {
    const chunk = (delta, finishReason = null) => {
      const choices = [{ index: 0, delta, finish_reason: finishReason }]
      return `data: ${JSON.stringify({ id: 'stand-in', object: 'chat.completion.chunk', choices })}\n\n`
    }
    const end = `${chunk({}, 'stop')}data: [DONE]\n\n`
    const { messages } = JSON.parse(body)
    sent.push(messages ?? [])
    const last = messages?.at(-1)
    const asked = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content)
    const refuse = (status, message) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message } }))
    }
    if (asked?.includes('a provider that refuses'))
      return refuse(402, 'You have reached your usage limit for this week.')
    if (asked?.includes('a provider that is busy once') && busyOnce) {
      busyOnce = false
      return refuse(503, 'The service is temporarily unavailable.')
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    if (last?.role === 'tool') {
      const gave = `${REPLY}\n${textOf(last.content)}`
      response.end(`${chunk({ role: 'assistant', content: gave })}${end}`)
      return
    }
    const search = /search your memory for "([^"]+)"/.exec(textOf(last?.content))?.[1]
    if (search) {
      const call = {
        index: 0,
        id: `call_${sent.length}`,
        type: 'function',
        function: { name: 'memory_search', arguments: JSON.stringify({ query: search }) },
      }
      const calls = chunk({ role: 'assistant', content: null, tool_calls: [call] })
      response.end(`${calls}${chunk({}, 'tool_calls')}data: [DONE]\n\n`)
      return
    }
    if (asked?.includes('at length')) {
      let next = 0
      response.write(chunk({ role: 'assistant', content: '' }))
      const timer = setInterval(() => {
        if (next < AT_LENGTH.length) {
          response.write(chunk({ content: AT_LENGTH.slice(next, next + AT_LENGTH_WORDS).join('') }))
          next += AT_LENGTH_WORDS
        } else {
          clearInterval(timer)
          response.end(end)
        }
      }, 40)
      response.on('close', () => clearInterval(timer))
      return
    }
    if (!asked?.includes('slowly')) {
      response.end(`${chunk({ role: 'assistant', content: REPLY })}${end}`)
      return
    }
    let pieces = 0
    response.write(chunk({ role: 'assistant', content: 'one ' }))
    const timer = setInterval(() => {
      if (++pieces < 16) response.write(chunk({ content: `more ${pieces} ` }))
      else {
        clearInterval(timer)
        response.end(end)
      }
    }, 500)
    response.on('close', () => clearInterval(timer))
  })
})

const daemonPort = await freePort()
const webPort = await freePort()
const daemonUrl = `http://127.0.0.1:${daemonPort}`
const webUrl = `http://127.0.0.1:${webPort}`

/** Every dashboard started here, each the leader of its own process group. */
const dashboards = []

/** 0.94.0 to 0.100.0 download a model for memory search at a home's first start. */
function downloadsAModel(version) {
  const [major, minor] = version.split('.').map(Number)
  return major === 0 && minor >= 94 && minor <= 100
}

/**
 * A dashboard of the release installed under `root`, and everything it has printed. `byWords`
 * has it search memory by words, whatever the home's setting: for a release that would download
 * a model otherwise.
 */
function startDashboard(root, { byWords = false } = {}) {
  const child = spawn(
    binOf(root),
    ['dashboard', '--no-open', '--port', String(webPort), '--daemon-port', String(daemonPort)],
    {
      env: {
        ...baseEnv,
        BAZILION_HOME: home,
        LMSTUDIO_URL: `http://127.0.0.1:${model.address().port}/v1`,
        BAZILION_SCHEDULER: 'off',
        ...(byWords ? { BAZILION_MEMORY_SEARCH: 'keywords' } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    },
  )
  const dashboard = { child, lines: [], closed: new Promise((done) => child.once('close', done)) }
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8')
    let rest = ''
    stream.on('data', (text) => {
      const parts = (rest + text).split('\n')
      rest = parts.pop() ?? ''
      dashboard.lines.push(...parts)
    })
  }
  dashboards.push(dashboard)
  return dashboard
}

function signalGroup(dashboard, signal) {
  try {
    process.kill(-dashboard.child.pid, signal)
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
  }
}

const portsLetGo = () =>
  until(
    'the ports are let go',
    async () => !(await portOpen(daemonPort)) && !(await portOpen(webPort)),
    30,
  )

async function stopDashboard(dashboard) {
  if (dashboard.child.exitCode === null && dashboard.child.signalCode === null) {
    signalGroup(dashboard, 'SIGTERM')
    const timer = setTimeout(() => signalGroup(dashboard, 'SIGKILL'), 20_000)
    await dashboard.closed
    clearTimeout(timer)
  }
  await portsLetGo()
}

// The dashboards are outside this process group, so an interrupted run stops them itself.
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    for (const dashboard of dashboards) signalGroup(dashboard, 'SIGKILL')
    rmSync(scratch, { recursive: true, force: true })
    process.exit(1)
  })

const answers = async () =>
  (await (await fetch(`${daemonUrl}/api/health`)).json()).ok === true &&
  (await fetch(`${webUrl}/login`)).status === 200

async function cli(root, ...args) {
  const { stdout } = await execFileAsync(binOf(root), args, {
    env: { ...baseEnv, BAZILION_HOME: home, BAZILION_SERVER: daemonUrl },
    maxBuffer: 64 * 1024 * 1024,
  })
  return stdout
}

/** The scratch home's own token, read when it is needed. */
const bearer = () => ({
  authorization: `Bearer ${JSON.parse(readFileSync(join(home, 'auth.json'), 'utf8')).token}`,
})

async function api(path) {
  const response = await fetch(`${daemonUrl}${path}`, { headers: bearer() })
  return { status: response.status, body: await response.json().catch(() => null) }
}

function schemaVersion() {
  const db = new DatabaseSync(join(home, 'bazilion.db'), { readOnly: true })
  try {
    return db.prepare('PRAGMA user_version').get().user_version
  } finally {
    db.close()
  }
}

/**
 * A request through the web server, as a browser makes it: resolves at the first bytes of the
 * answer (or at its end, when it has none) and stays open until `close`. `leave` closes it there.
 */
function open(path, { method = 'GET', body, leave = false } = {}) {
  return new Promise((done, failed) => {
    const headers = { ...bearer(), ...(body ? { 'content-type': 'application/json' } : {}) }
    let answered = false
    const request = httpRequest(
      { host: '127.0.0.1', port: webPort, path, method, headers },
      (response) => {
        answered = true
        const begun = () => {
          if (leave) request.destroy()
          done({ status: response.statusCode, close: () => request.destroy() })
        }
        // Once it has begun, how it ends is the reader's own doing or what a check looks at.
        response.on('error', () => {})
        response.once('data', begun)
        response.once('end', begun)
        response.resume()
      },
    )
    request.on('error', (error) => {
      if (!answered) failed(error)
    })
    request.end(body)
  })
}

/** What a dashboard printed from line `since` on that reads as a failure. */
const failureLines = (dashboard, since) =>
  dashboard.lines
    .slice(since)
    .filter((line) => /error|aborted|prematurely closed|terminated|^\s+at /i.test(line))

let running
try {
  await new Promise((done) => model.listen(0, '127.0.0.1', done))

  step(`${to}, as npm serves it`)
  const packument = await (
    await fetch(`https://registry.npmjs.org/bazilion?t=${Date.now()}`, {
      headers: { accept: 'application/json' },
    })
  ).json()
  const latest = packument['dist-tags']?.latest
  check(`npm's latest is ${to}`, latest === to, `it is ${latest}`)
  const published = packument.versions?.[to]
  check(
    `${to} was published by npm's trusted publisher, with provenance`,
    Boolean(published?._npmUser?.trustedPublisher) &&
      Boolean(published?.dist?.attestations?.provenance),
    JSON.stringify({ user: published?._npmUser, attestations: published?.dist?.attestations }),
  )
  // npm installs a package from its shrinkwrap only when the registry says it has one (0.90.0 on).
  check(
    `npm says ${to} carries its shrinkwrap`,
    published?._hasShrinkwrap === true,
    `_hasShrinkwrap: ${published?._hasShrinkwrap}`,
  )
  const packed = join(scratch, 'packed')
  mkdirSync(packed)
  await execFileAsync(
    'npm',
    ['pack', `bazilion@${to}`, '--prefer-online', '--pack-destination', packed],
    { env: baseEnv },
  )
  const [tarball] = readdirSync(packed)
  // The smoke test expects the version of this checkout, which after a release is `to`.
  const smoke = await execFileAsync(
    process.execPath,
    [join(import.meta.dirname, 'pack-smoke.mjs'), join(packed, tarball)],
    { env: baseEnv, maxBuffer: 64 * 1024 * 1024 },
  ).then(
    () => null,
    (error) => `${error.stdout ?? ''}${error.stderr ?? error}`,
  )
  check('the package npm serves passes the pack smoke test', smoke === null, smoke ?? '')

  step(`npm install bazilion@${from}, twice (one to update, one to put back)`)
  for (const root of [prefix, previous]) {
    await execFileAsync(
      'npm',
      [
        'install',
        '-g',
        '--no-audit',
        '--no-fund',
        '--prefer-online',
        '--prefix',
        root,
        `bazilion@${from}`,
      ],
      { env: baseEnv, maxBuffer: 64 * 1024 * 1024 },
    )
  }
  check(`the installed release is ${from}`, (await cli(prefix, '--version')).trim() === from)

  if (checks?.prepare) {
    step(`what the scratch home holds before ${from} first starts (${ownChecks})`)
    mkdirSync(home, { mode: 0o700 })
    await checks.prepare({ from, to, check, note, home, scratch })
  }

  step(`${from} as a dashboard on ports ${daemonPort} and ${webPort}, with a scratch home`)
  // No model to download unless the checks put one in the home (see the top).
  running = startDashboard(prefix, { byWords: downloadsAModel(from) && !checks?.prepare })
  await until(`${from} answers`, answers, 90)
  await cli(prefix, 'provider', 'enable', 'lmstudio')
  await cli(prefix, 'provider', 'models', 'lmstudio', 'stand-in')
  await cli(prefix, 'config', 'set', 'BAZILION_BASH_SANDBOX', 'off')
  const spawned = await cli(prefix, 'agent', 'spawn', '--template', 'default')
  const agentId = /spawned agent (\S+)/.exec(spawned)?.[1]
  if (!agentId) throw new Error(`agent spawn printed no id:\n${spawned}`)
  const turn = (root, message) => cli(root, 'agent', 'chat', agentId, '--message', message)
  const replies = []
  for (const message of ['first', 'second', 'third']) replies.push(await turn(prefix, message))
  check(
    `an Agent answers three turns on ${from}`,
    replies.every((reply) => reply.includes(REPLY)),
    replies.join('\n'),
  )
  const schemaBefore = schemaVersion()

  if (checks?.before) {
    step(`what ${from} leaves for ${to} to carry over (${ownChecks})`)
    await checks.before({
      from,
      to,
      check,
      note,
      agentId,
      home,
      /** A folder of this run's own, removed with it, for what the checks make outside the home. */
      scratch,
      /** `bazilion …` against the running release; resolves with what it printed. */
      cli: (...args) => cli(prefix, ...args),
      /** A GET of the daemon's API with the home's token: `{ status, body }`. */
      api,
      /** What the stand-in model was sent: each request's messages, the oldest first. */
      sent,
    })
  }

  step(`Update now: ${from} updates itself to ${to} from npm, with three live feeds held open`)
  // The daemon asks the registry by itself, a while after it starts.
  const saysWhatIsOut = () =>
    cli(prefix, 'update', '--check').catch((error) => String(error.stdout))
  await until(
    `${from} knows that ${to} is out`,
    async () => (await saysWhatIsOut()).includes(to),
    120,
  )
  check(`${from} says that ${to} is out`, true)
  const held = [await open('/api/events'), await open('/api/events'), await open('/api/events')]
  const updateFrom = running.lines.length
  const updated = await cli(prefix, 'update', '--yes').catch(
    (error) => `failed: ${error.stdout ?? ''}${error.stderr ?? error}`,
  )
  check(
    `bazilion update says it went from ${from} to ${to}`,
    updated.includes(`updated from ${from} to ${to}`),
    updated,
  )
  await until(`${to} answers`, answers, 180)
  for (const feed of held) feed.close()
  check(`the installed release is ${to}`, (await cli(prefix, '--version')).trim() === to)
  const differing = notAsShrinkwrapped(packageOf(prefix))
  check(
    `the update installed the tree that ${to}'s shrinkwrap names`,
    differing.length === 0,
    differing.slice(0, 20).join('\n'),
  )
  const newest = (await cli(prefix, 'update', '--check')).trim()
  check(
    `${to} says it is the newest release`,
    newest === `Bazilion ${to} is the newest release.`,
    newest,
  )
  const schemaAfter = schemaVersion()
  note(
    schemaAfter === schemaBefore
      ? `the schema stays ${schemaBefore}`
      : `the schema went from ${schemaBefore} to ${schemaAfter}`,
  )
  const after = await turn(prefix, 'after the update')
  check(`the Agent answers a turn on ${to}`, after.includes(REPLY), after)
  await sleep(1500)
  // The release that is left prints these, so they say what `from` does, not `to`.
  // A stack is one failure: its first line is the one that is not indented.
  const whileUpdating = failureLines(running, updateFrom).filter((line) => !/^\s/.test(line))
  note(`while updating, ${from} printed ${whileUpdating.length} failure(s)`)
  for (const line of whileUpdating.slice(0, 6)) console.log(`        ${line}`)

  step(`${to} says nothing about a reader that leaves`)
  let mark = running.lines.length
  for (let i = 0; i < 3; i++) await open('/api/events', { leave: true })
  await sleep(1500)
  const leftTheFeed = failureLines(running, mark)
  check(
    'three readers leave the live feed, and nothing is printed',
    leftTheFeed.length === 0,
    leftTheFeed.join('\n'),
  )
  mark = running.lines.length
  const slow = JSON.stringify({ message: 'answer slowly' })
  const answer = await open(`/api/agents/${agentId}/chat`, {
    method: 'POST',
    body: slow,
    leave: true,
  })
  await sleep(1500)
  const leftATurn = failureLines(running, mark)
  check(
    "a reader leaves a turn's answer, and nothing is printed",
    answer.status === 200 && leftATurn.length === 0,
    [`HTTP ${answer.status}`, ...leftATurn].join('\n'),
  )
  // The turn it left goes on to its end, and the next one waits for it.
  await until(
    'the Agent is free again',
    async () => (await turn(prefix, 'again')).includes(REPLY),
    60,
  )

  if (checks) {
    step(`what ${to} says it does (${ownChecks})`)
    await checks.default({
      from,
      to,
      check,
      note,
      agentId,
      home,
      scratch,
      /** The installed package, for what it holds. */
      packageDir: packageOf(prefix),
      /** `bazilion …` against the running release; resolves with what it printed. */
      cli: (...args) => cli(prefix, ...args),
      /** A GET of the daemon's API with the home's token: `{ status, body }`. */
      api,
      /** What the stand-in model was sent: each request's messages, the oldest first. */
      sent,
      /** A request through the web server: `{ status, close }` at its first bytes. */
      open,
      /** What the dashboard has printed, a line each. */
      printed: running.lines,
    })
  }

  step(`${to} says nothing about a daemon that stops with three live feeds open`)
  const feeds = [await open('/api/events'), await open('/api/events'), await open('/api/events')]
  mark = running.lines.length
  // The scratch home's daemon, by the PID it wrote there. Its connections close as they do when
  // it stops for an update, and a dashboard in a terminal ends with it.
  const daemonPid = Number(readFileSync(join(home, 'daemon.pid'), 'utf8').trim())
  // Zero or less would signal a process group, this one included.
  if (!Number.isInteger(daemonPid) || daemonPid <= 1) throw new Error('daemon.pid names no process')
  process.kill(daemonPid, 'SIGTERM')
  const ended = () => running.child.exitCode !== null || running.child.signalCode !== null
  await until('the dashboard ends with its daemon', ended, 60)
  await running.closed
  for (const feed of feeds) feed.close()
  const daemonGone = failureLines(running, mark)
  check(
    'the dashboard ends, and prints no failure',
    daemonGone.length === 0,
    daemonGone.slice(0, 12).join('\n'),
  )
  await portsLetGo()

  step(`${from}, put back on the home ${to} has run`)
  if (schemaAfter !== schemaBefore) {
    note(`not tried: ${from} refuses a home whose schema is ${schemaAfter}, as it should`)
  } else {
    // A model the checks put in the home is gone by now: the releases after 0.100.0 remove
    // the model files of the ones before them, and the previous one would download it again.
    running = startDashboard(previous, { byWords: downloadsAModel(from) })
    await until(`${from} answers again`, answers, 90)
    const back = await turn(previous, 'back on the previous release')
    check(`${from} opens the home and the Agent answers a turn`, back.includes(REPLY), back)
  }
} catch (error) {
  failures.push(String(error.message ?? error))
  console.log(`\nSTOPPED: ${error.stack ?? error}`)
  if (running)
    console.log(`\n--- the dashboard's last lines ---\n${running.lines.slice(-40).join('\n')}`)
} finally {
  for (const dashboard of dashboards) await stopDashboard(dashboard).catch(() => {})
  model.closeAllConnections()
  model.close()
  rmSync(scratch, { recursive: true, force: true })
}

const failed = failures.length ? `:\n  - ${failures.join('\n  - ')}` : ''
console.log(`\n${passed} passed, ${failures.length} failed${failed}`)
process.exit(failures.length ? 1 : 0)
