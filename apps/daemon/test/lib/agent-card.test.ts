// An Agent's card (BAZ-152): its teammates read its name and look and its ROLE.md, an Agent of
// another Team reads its role alone, and one with no connection to it reads nothing.

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { roleForOtherTeams, withoutWhoAdded, withRole } from '../../src/core/agent/role.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as teamPolicyRepo from '../../src/core/repos/teamPolicies.ts'
import { registerTeam } from '../../src/core/team/register.ts'
import { cardOf } from '../../src/lib/agent-card.ts'
import { createDbMessagingHost } from '../../src/lib/messaging-host.ts'
import { messagingTools } from '../../src/runtime/tools/messaging.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { createToolRegistry } from '../fixtures/tool-registry.ts'

let env: TestEnv
beforeEach(() => {
  env = makeTestEnv()
  createProfile(env.db, env.paths, { id: 'p', defaultModel: 'mock:m' })
})
afterEach(() => env.cleanup())

const RULES = '## How you work\n\n- Quotes in euros.'

function spawn(name: string, teamId = env.teamId, role?: string) {
  const agent = spawnAgent(env.db, env.paths, { profileId: 'p', name, teamId, role })
  writeFileSync(
    join(agent.dir, 'IDENTITY.md'),
    `- **Name:** ${name}\n- **Creature:** owl\n- **Vibe:** calm\n- **Emoji:** 🦉\n`,
  )
  writeFileSync(join(agent.dir, 'SOUL.md'), 'SOUL_SENTINEL\n')
  return agent
}

function cardTool(asker: string) {
  return createToolRegistry(messagingTools(createDbMessagingHost(env.db, { agentId: asker })))
}

test('a teammate reads the whole ROLE.md and the identity lines, never SOUL.md', async () => {
  const asker = spawn('Planner')
  const seller = spawn('Seller', env.teamId, 'Sells the boats.')
  writeFileSync(join(seller.dir, 'ROLE.md'), `${readRole(seller.dir)}\n${RULES}\n`)
  const text = await cardTool(asker.id).invoke('agent_card', JSON.stringify({ agent: 'Seller' }))
  expect(text).toContain(`Seller (id ${seller.id})`)
  expect(text).toContain('Creature: owl')
  expect(text).toContain('Emoji: 🦉')
  expect(text).toContain('Sells the boats.')
  expect(text).toContain('Quotes in euros.')
  expect(text).not.toContain('SOUL_SENTINEL')
})

test('an Agent of another Team reads the role alone, and only with a connection', async () => {
  const other = registerTeam(env.db, { id: 'harbour' }, env.paths)
  const asker = spawn('Planner')
  const seller = spawn('Seller', other.id, 'Sells the boats.')
  writeFileSync(join(seller.dir, 'ROLE.md'), `${readRole(seller.dir)}\n${RULES}\n`)
  const ask = () =>
    cardTool(asker.id)
      .invoke('agent_card', JSON.stringify({ agent: seller.id }))
      .catch((error: Error) => `refused: ${error.message}`)

  expect(await ask()).toMatch(/^refused: .*agent_card: .*no edge/)
  teamPolicyRepo.update(env.db, env.teamId, { edges: [{ from: asker.id, to: 'outside' }] })
  teamPolicyRepo.update(env.db, other.id, { edges: [{ from: 'outside', to: seller.id }] })
  const text = await ask()
  expect(text).toContain('Sells the boats.')
  expect(text).not.toContain('Quotes in euros.')
  expect(text).not.toContain('added you')
  expect(text).not.toContain('SOUL_SENTINEL')
})

test('in a restricted Team, a teammate with no connection is refused', async () => {
  const asker = spawn('Planner')
  spawn('Seller', env.teamId, 'Sells the boats.')
  teamPolicyRepo.update(env.db, env.teamId, { mode: 'restricted' })
  await expect(
    cardTool(asker.id).invoke('agent_card', JSON.stringify({ agent: 'Seller' })),
  ).rejects.toThrow(/restricted/)
})

test('the owner sees what teammates and other Teams read', () => {
  const seller = spawn('Seller', env.teamId, 'Sells the boats.')
  writeFileSync(join(seller.dir, 'ROLE.md'), `${readRole(seller.dir)}\n${RULES}\n`)
  const card = cardOf(env.db, seller)
  expect(card.identity).toEqual({ name: 'Seller', creature: 'owl', vibe: 'calm', emoji: '🦉' })
  expect(card.role).toContain('Quotes in euros.')
  expect(card.roleForOtherTeams).toBe('Sells the boats.')
})

test('a role is replaced whole, keeps its rules, and loses who added it in a template', () => {
  const who = 'The operator added you to the Team Desk on 2026-12-23.'
  const once = withRole(`${RULES}\n`, 'Sells the boats.', who)
  expect(once).toBe(`# Your role\n\nSells the boats.\n\n${who}\n\n${RULES}\n`)
  const again = withRole(once, 'Repairs the boats.', who)
  expect(again).toBe(`# Your role\n\nRepairs the boats.\n\n${who}\n\n${RULES}\n`)
  expect(withoutWhoAdded(again)).toBe(`# Your role\n\nRepairs the boats.\n\n${RULES}\n`)
  // A role with headings of its own ends at who added it.
  const long = withRole('', 'Sells the boats.\n\n## Steps\n\n1. Quote.', who)
  expect(roleForOtherTeams(`${long}\n${RULES}\n`)).toBe('Sells the boats.\n\n## Steps\n\n1. Quote.')
  expect(roleForOtherTeams(`${RULES}\n`)).toBe('')
})

function readRole(dir: string): string {
  return readFileSync(join(dir, 'ROLE.md'), 'utf8')
}
