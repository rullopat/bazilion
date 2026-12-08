import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TeamPolicy, TeamTemplate } from '@bazilion/api-types'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { extractAgentId } from './helpers.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

let server: TestServer
let scratch: string

beforeAll(async () => {
  server = await startTestServer()
  scratch = mkdtempSync(join(tmpdir(), 'bazilion-team-policy-cli-'))
})
afterAll(async () => {
  await server.stop()
  rmSync(scratch, { recursive: true, force: true })
})
beforeEach(() => server.reset())

async function ok(args: string[]): Promise<string> {
  const result = await server.cli(args)
  expect(result.exitCode, result.stderr).toBe(0)
  return result.stdout
}

function file(name: string, value: unknown): string {
  const path = join(scratch, name)
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
  return path
}

async function policy(team: string): Promise<TeamPolicy> {
  return JSON.parse(await ok(['team', 'policy', 'show', team, '--json'])) as TeamPolicy
}

test('team policy sets the mode and adds or removes edges by member name or outside', async () => {
  await ok(['agent-template', 'create', 'worker', '--model', 'lmstudio:test-model'])
  await ok(['team', 'add', 'ops'])
  const lead = extractAgentId(
    await ok(['agent', 'spawn', '--template', 'worker', '--team', 'ops', '--name', 'lead']),
  )
  const peer = extractAgentId(
    await ok(['agent', 'spawn', '--template', 'worker', '--team', 'ops', '--name', 'peer']),
  )
  expect(await policy('ops')).toMatchObject({ mode: 'open', edges: [] })

  expect(await ok(['team', 'policy', 'mode', 'ops', 'restricted'])).toContain('restricted')
  expect(await ok(['team', 'policy', 'allow', 'ops', 'lead', 'peer'])).toContain(
    'allowed lead -> peer',
  )
  await ok(['team', 'policy', 'allow', 'ops', 'peer', 'outside'])
  expect(await policy('ops')).toMatchObject({
    mode: 'restricted',
    edges: expect.arrayContaining([
      { from: lead, to: peer },
      { from: peer, to: 'outside' },
    ]),
  })
  const shown = await ok(['team', 'policy', 'show', 'ops'])
  expect(shown).toContain('mode:    restricted')
  expect(shown).toMatch(/peer\s+outside/)

  expect(await ok(['team', 'policy', 'allow', 'ops', 'lead', 'peer'])).toContain(
    'lead -> peer is already allowed',
  )
  expect(await ok(['team', 'policy', 'deny', 'ops', 'lead', 'peer'])).toContain(
    'removed lead -> peer',
  )
  expect((await policy('ops')).edges).toEqual([{ from: peer, to: 'outside' }])
  expect(await ok(['team', 'policy', 'deny', 'ops', 'lead', 'peer'])).toContain(
    'no edge lead -> peer; nothing changed',
  )
  expect((await policy('ops')).edges).toEqual([{ from: peer, to: 'outside' }])
  expect(
    (await server.cli(['team', 'policy', 'allow', 'ops', 'lead', 'nobody'])).exitCode,
  ).not.toBe(0)
  expect((await server.cli(['team', 'policy', 'mode', 'ops', 'closed'])).exitCode).not.toBe(0)
})

test('team policy allow --answers-only lets a member only answer, and a template file keeps it', async () => {
  await ok(['agent-template', 'create', 'worker', '--model', 'lmstudio:test-model'])
  await ok(['team', 'add', 'desk'])
  const lead = extractAgentId(
    await ok(['agent', 'spawn', '--template', 'worker', '--team', 'desk', '--name', 'lead']),
  )
  const peer = extractAgentId(
    await ok(['agent', 'spawn', '--template', 'worker', '--team', 'desk', '--name', 'peer']),
  )
  await ok(['team', 'policy', 'mode', 'desk', 'restricted'])
  await ok(['team', 'policy', 'allow', 'desk', 'lead', 'peer'])
  expect(await ok(['team', 'policy', 'allow', 'desk', 'peer', 'lead', '--answers-only'])).toContain(
    'allowed peer -> lead, in answer only',
  )
  expect((await policy('desk')).edges).toEqual(
    expect.arrayContaining([
      { from: lead, to: peer },
      { from: peer, to: lead, answersOnly: true },
    ]),
  )
  const shown = await ok(['team', 'policy', 'show', 'desk'])
  expect(shown).toMatch(/from\s+to\s+may send/)
  expect(shown).toMatch(/lead\s+peer\s+any message/)
  expect(shown).toMatch(/peer\s+lead\s+answers only/)
  expect(await ok(['team', 'policy', 'allow', 'desk', 'peer', 'lead', '--answers-only'])).toContain(
    'peer -> lead is already allowed, in answer only',
  )

  // The peer writes to the lead only in answer.
  const refused = await server.cli(['send', peer, lead, 'May I start?'])
  expect(refused.exitCode).not.toBe(0)
  expect(`${refused.stdout}${refused.stderr}`).toContain('peer can only answer lead')

  // A Team saved as a template, and the template's file, keep what each connection allows.
  await ok(['team-template', 'save', 'desk', 'desk-copy', '--name', 'Desk copy'])
  expect(await ok(['team-template', 'show', 'desk-copy'])).toMatch(/1:peer\s+0:lead\s+answers only/)
  const exported = JSON.parse(await ok(['team-template', 'export', 'desk-copy'])) as {
    edges: unknown[]
  }
  expect(exported.edges).toEqual(
    expect.arrayContaining([
      { from: 0, to: 1 },
      { from: 1, to: 0, answersOnly: true },
    ]),
  )
  await ok(['team-template', 'import', file('desk.json', { ...exported, id: 'desk-again' })])
  const again = JSON.parse(
    await ok(['team-template', 'show', 'desk-again', '--json']),
  ) as TeamTemplate
  expect(again.edges).toEqual(exported.edges)

  // Allowed again without the switch, as a script run twice does, it stays as narrow as it is.
  expect(await ok(['team', 'policy', 'allow', 'desk', 'peer', 'lead'])).toContain(
    'peer -> lead is already allowed, in answer only (--no-answers-only allows any message)',
  )
  expect((await policy('desk')).edges).toContainEqual({ from: peer, to: lead, answersOnly: true })
  expect(
    await ok(['team', 'policy', 'allow', 'desk', 'peer', 'lead', '--no-answers-only']),
  ).toContain('allowed peer -> lead')
  expect((await policy('desk')).edges).toEqual(expect.arrayContaining([{ from: peer, to: lead }]))
  expect(await ok(['team', 'policy', 'allow', 'desk', 'peer', 'lead'])).toContain(
    'peer -> lead is already allowed',
  )
  expect(await ok(['team', 'policy', 'deny', 'desk', 'peer', 'lead'])).toContain(
    'removed peer -> lead',
  )
  expect((await policy('desk')).edges).toEqual([{ from: lead, to: peer }])
})

test('team-template create, import, export, spawn, save and rm cover the template lifecycle', async () => {
  await ok(['agent-template', 'create', 'worker', '--model', 'lmstudio:test-model'])
  expect(await ok(['team-template', 'create', 'empty', '--name', 'Empty'])).toContain(
    'created Team template empty',
  )
  const document = {
    id: 'pair',
    name: 'Pair',
    aboutYou: '# Pair',
    policyMode: 'restricted',
    slots: [
      { agentTemplate: 'worker', agentName: 'Lead' },
      { agentTemplate: 'worker', agentName: 'Peer' },
    ],
    edges: [
      { from: 0, to: 1 },
      { from: 1, to: 'outside' },
    ],
  }
  expect(await ok(['team-template', 'import', file('pair.json', document)])).toContain(
    'created Team template pair (2 slots, 2 edges)',
  )
  expect(
    await ok(['team-template', 'import', file('pair.json', { ...document, name: 'Pair v2' })]),
  ).toContain('replaced Team template pair')
  expect(JSON.parse(await ok(['team-template', 'export', 'pair']))).toMatchObject({
    ...document,
    name: 'Pair v2',
  })
  const listed = JSON.parse(await ok(['team-template', 'list', '--json'])) as TeamTemplate[]
  expect(listed.map((template) => template.id).sort()).toEqual(['empty', 'pair'])

  expect(await ok(['team-template', 'spawn', 'pair', 'duo'])).toContain(
    'spawned 2 agent(s) into Team duo: Lead, Peer',
  )
  const duo = await policy('duo')
  expect(duo.mode).toBe('restricted')
  expect(duo.edges).toHaveLength(2)

  expect(await ok(['team-template', 'save', 'duo', 'duo-copy', '--name', 'Duo copy'])).toContain(
    'saved Team duo as template duo-copy (2 slots)',
  )
  const copy = JSON.parse(await ok(['team-template', 'show', 'duo-copy', '--json'])) as TeamTemplate
  expect(copy).toMatchObject({ userMd: '# Pair', policyMode: 'restricted', edges: document.edges })

  await ok(['team-template', 'rm', 'pair', '--yes'])
  expect((await server.cli(['team-template', 'show', 'pair'])).exitCode).not.toBe(0)
  expect((await policy('duo')).members).toHaveLength(2)
})

test('an invalid template document is refused without creating anything', async () => {
  const result = await server.cli([
    'team-template',
    'import',
    file('bad.json', {
      id: 'bad',
      name: 'Bad',
      slots: [{ agentTemplate: 'missing', agentName: 'x' }],
    }),
  ])
  expect(result.exitCode).not.toBe(0)
  expect(result.stderr + result.stdout).toMatch(/profile not found: missing/)
  expect(JSON.parse(await ok(['team-template', 'list', '--json']))).toEqual([])
})

test('the About you switch is said when a Team or a template is made, and a template keeps it', async () => {
  await ok(['agent-template', 'create', 'worker', '--model', 'lmstudio:test-model'])
  const reads = async (team: string) => ok(['team', 'about-you', 'read', team])

  // A Team reads About you unless it is made with --no-about-you.
  await ok(['team', 'add', 'ours'])
  expect(await reads('ours')).toContain('ours reads About you')
  await ok(['team', 'add', 'client', '--no-about-you'])
  expect(await reads('client')).toContain('client does not read About you')

  // A template made with --no-about-you says so, exports it, and makes Teams that do not.
  await ok(['team-template', 'create', 'for-clients', '--no-about-you'])
  expect(await ok(['team-template', 'show', 'for-clients'])).toContain(
    'a Team made from it does not read About you',
  )
  const exported = JSON.parse(await ok(['team-template', 'export', 'for-clients']))
  expect(exported.readsAboutYou).toBe(false)
  await ok([
    'team-template',
    'import',
    file('for-clients.json', {
      ...exported,
      slots: [{ agentTemplate: 'worker', agentName: 'Lead' }],
    }),
  ])
  await ok(['team-template', 'spawn', 'for-clients', 'acme'])
  expect(await reads('acme')).toContain('acme does not read About you')
  // The spawn can say otherwise for that one Team.
  await ok(['team-template', 'spawn', 'for-clients', 'friends', '--about-you'])
  expect(await reads('friends')).toContain('friends reads About you')

  // A plain template makes Teams that read it; --no-about-you makes this one not.
  await ok(['team-template', 'create', 'plain'])
  expect(await ok(['team-template', 'show', 'plain'])).not.toContain('does not read About you')
  await ok([
    'team-template',
    'import',
    file('plain.json', {
      id: 'plain',
      name: 'Plain',
      slots: [{ agentTemplate: 'worker', agentName: 'Lead' }],
    }),
  ])
  await ok(['team-template', 'spawn', 'plain', 'quiet', '--no-about-you'])
  expect(await reads('quiet')).toContain('quiet does not read About you')
  await ok(['team-template', 'spawn', 'plain', 'open'])
  expect(await reads('open')).toContain('open reads About you')

  // Saved from a Team, the template is as that Team is.
  await ok(['team-template', 'save', 'acme', 'acme-copy'])
  expect(JSON.parse(await ok(['team-template', 'export', 'acme-copy'])).readsAboutYou).toBe(false)
})
