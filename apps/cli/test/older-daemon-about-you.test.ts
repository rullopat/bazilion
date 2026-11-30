// The CLI of 0.70.1 against a daemon from before it, which makes a Team or a template without
// hearing the About you switch: `--no-about-you` must not say "done" for a Team that reads it.
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { makeHome, runCli, type TestHome } from './helpers.ts'

interface Call {
  method: string
  path: string
  body: Record<string, unknown> | null
}

let server: Server
let url: string
let calls: Call[]
let home: TestHome
/** The Teams the stand-in has, by id, with whether each reads About you (as 0.70.0 says it). */
let teams: Map<string, boolean | undefined>
/** How the stand-in answers: as 0.70.0 (About you, no switch at making) or as 0.69.0 (neither). */
let release: '0.70.0' | '0.69.0'

const team = (id: string) => ({
  id,
  name: id,
  path: `/teams/${id}`,
  userMd: '',
  telegramTopicNameFormat: null,
  policyMode: 'open',
  createdAt: 1,
  ...(release === '0.70.0' ? { readsAboutYou: teams.get(id) } : {}),
})

function read(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    let raw = ''
    request.on('data', (chunk) => {
      raw += chunk
    })
    request.on('end', () => resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : null))
  })
}

beforeEach(async () => {
  calls = []
  teams = new Map()
  release = '0.70.0'
  home = makeHome()
  server = createServer(async (request, response) => {
    const path = request.url ?? ''
    const method = request.method ?? 'GET'
    const body = await read(request)
    calls.push({ method, path, body })
    const answer = (status: number, value: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(value))
    }
    const teamId = path.match(/^\/api\/teams\/([^/]+)/)?.[1]
    if (method === 'POST' && path === '/api/teams') {
      // The older daemon does not know `readsAboutYou`: every Team it makes reads About you.
      teams.set(String(body?.id), true)
      return answer(201, team(String(body?.id)))
    }
    if (method === 'GET' && teamId && path === `/api/teams/${teamId}`) {
      return teams.has(teamId)
        ? answer(200, team(teamId))
        : answer(404, { error: `team not found: ${teamId}` })
    }
    if (method === 'PUT' && teamId && path === `/api/teams/${teamId}/about-you`) {
      if (release === '0.69.0') return answer(404, { error: 'Not Found' })
      teams.set(teamId, body?.reads === true)
      return answer(200, team(teamId))
    }
    if (method === 'POST' && path === '/api/team-templates') {
      // No switch in what it stores, nor in what it answers.
      return answer(201, { id: body?.id, name: body?.name, slots: [], edges: [] })
    }
    if (method === 'POST' && /^\/api\/team-templates\/[^/]+\/spawn$/.test(path)) {
      const id = String(body?.teamId)
      if (!teams.has(id)) teams.set(id, true)
      return answer(201, { agents: [], team: { teamId: id, mode: 'open', edges: [], members: [] } })
    }
    return answer(404, { error: 'Not Found' })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve))
  home.cleanup()
})

const cli = (args: string[]) =>
  runCli(args, home.home, { BAZILION_SERVER: url, BAZILION_TOKEN: 'stand-in' })
const puts = () => calls.filter((call) => call.method === 'PUT').map((call) => call.path)

test('team add --no-about-you turns the switch off itself when the daemon did not hear it', async () => {
  const made = await cli(['team', 'add', 'client', '--no-about-you'])
  expect(made.exitCode).toBe(0)
  expect(teams.get('client')).toBe(false)
  expect(puts()).toEqual(['/api/teams/client/about-you'])

  // Without the flag nothing more is asked of the daemon.
  calls = []
  expect((await cli(['team', 'add', 'ours'])).exitCode).toBe(0)
  expect(teams.get('ours')).toBe(true)
  expect(puts()).toEqual([])
})

test('a daemon from before About you has nothing to leave out, and is asked nothing more', async () => {
  release = '0.69.0'
  const made = await cli(['team', 'add', 'client', '--no-about-you'])
  expect(made.exitCode).toBe(0)
  expect(puts()).toEqual([])
})

test('team-template spawn --no-about-you does the same for the Team it makes, and for no other', async () => {
  const made = await cli(['team-template', 'spawn', 'review', 'acme', '--no-about-you'])
  expect(made.exitCode).toBe(0)
  expect(teams.get('acme')).toBe(false)

  // A Team that was there keeps its switch: the flag is for a Team this makes.
  teams.set('ours', true)
  calls = []
  expect((await cli(['team-template', 'spawn', 'review', 'ours', '--no-about-you'])).exitCode).toBe(
    0,
  )
  expect(teams.get('ours')).toBe(true)
  expect(puts()).toEqual([])
})

test('team-template create --no-about-you says when the daemon cannot keep the switch', async () => {
  const made = await cli(['team-template', 'create', 'for-clients', '--no-about-you'])
  expect(made.exitCode).not.toBe(0)
  expect(made.stderr).toContain('runs a release before 0.70.1')
  expect(made.stdout).not.toContain('created Team template')
  // Without the flag the older daemon's answer is taken as it is.
  expect((await cli(['team-template', 'create', 'plain'])).stdout).toContain(
    'created Team template plain',
  )
})
