import { expect, test } from 'vitest'
import { skillTools } from '../../src/runtime/tools/skills.ts'
import type { SkillHost, SkillWriteArgs } from '../../src/runtime/worker/ipc-protocol.ts'
import { createToolRegistry } from '../fixtures/tool-registry.ts'

function tools(answer: { created: boolean; attached: boolean }) {
  const asked: SkillWriteArgs[] = []
  const host: SkillHost = {
    write(args) {
      asked.push(args)
      return { name: args.name, bytes: 120, ...answer }
    },
  }
  return { registry: createToolRegistry(skillTools(host)), asked }
}

const DEPLOY = { name: 'deploy-the-site', description: 'Deploys.', body: 'Run `make publish`.' }

test('skill_write passes the three parts on and says when the Agent will have the skill', async () => {
  const { registry, asked } = tools({ created: true, attached: true })
  const said = await registry.invoke('skill_write', JSON.stringify(DEPLOY))
  expect(asked).toEqual([DEPLOY])
  expect(said).toContain('Saved the skill "deploy-the-site"')
  expect(said).toContain('from your next turn')
})

test('a rewrite says so, and says when the human had detached the skill', async () => {
  const rewritten = tools({ created: false, attached: true })
  expect(await rewritten.registry.invoke('skill_write', JSON.stringify(DEPLOY))).toContain(
    'Rewrote your skill "deploy-the-site"',
  )
  const detached = tools({ created: false, attached: false })
  expect(await detached.registry.invoke('skill_write', JSON.stringify(DEPLOY))).toContain(
    'The human detached it from you',
  )
})

test("the daemon's refusal reaches the Agent as it is", async () => {
  const host: SkillHost = {
    write() {
      throw new Error('There is already a skill named "notes", and it is not one you wrote.')
    },
  }
  const registry = createToolRegistry(skillTools(host))
  await expect(
    registry.invoke('skill_write', JSON.stringify({ ...DEPLOY, name: 'notes' })),
  ).rejects.toThrow(/not one you wrote/)
})
