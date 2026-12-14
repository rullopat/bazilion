import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { extractAgentId } from './helpers.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

let server: TestServer
beforeAll(async () => {
  server = await startTestServer()
})
afterAll(() => server.stop())

test('an Agent added from the CLI is given no role, and a Team has each name once', async () => {
  await server.cli(['agent-template', 'create', 'p', '--model', 'm'])
  const added = await server.cli(['agent', 'spawn', '--template', 'p', '--name', 'Researcher'])
  expect(added.exitCode, added.stderr).toBe(0)
  const dir = join(server.home, 'agents', extractAgentId(added.stdout))
  // It starts with the first-run questions of its template.
  expect(existsSync(join(dir, 'BOOTSTRAP.md'))).toBe(true)
  expect(readFileSync(join(dir, 'SOUL.md'), 'utf8')).not.toMatch(/^# Your role/)
  // A role is no longer given when an Agent is added.
  const withRole = await server.cli([
    'agent',
    'spawn',
    '--template',
    'p',
    '--name',
    'Writer',
    '--role',
    'Write the newsletter.',
  ])
  expect(withRole.exitCode).not.toBe(0)
  expect(withRole.stderr).toContain('has no --role flag')
  // A name the Team already has is refused.
  const again = await server.cli(['agent', 'spawn', '--template', 'p', '--name', 'researcher'])
  expect(again.exitCode).not.toBe(0)
  expect(again.stderr).toContain('already has an Agent named')
})

test('team today lists the hand-offs of the day', async () => {
  const from = extractAgentId(
    (await server.cli(['agent', 'spawn', '--template', 'p', '--name', 'Iris'])).stdout,
  )
  const to = extractAgentId(
    (await server.cli(['agent', 'spawn', '--template', 'p', '--name', 'Ben'])).stdout,
  )
  expect((await server.cli(['send', from, to, 'Find three recipes for dinner.'])).exitCode).toBe(0)
  const today = await server.cli(['team', 'today', 'default'])
  expect(today.exitCode, today.stderr).toBe(0)
  expect(today.stdout).toMatch(/Iris -> Ben\s+handed off\s+Find three recipes for dinner\./)
})
