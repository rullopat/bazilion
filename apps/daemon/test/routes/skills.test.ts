import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

let home: string
let oldHome: string | undefined

beforeEach(() => {
  oldHome = process.env.BAZILION_HOME
  home = mkdtempSync(join(tmpdir(), 'bazilion-skill-route-'))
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

test('DELETE /api/skills/:name removes an installed skill and nothing outside the library', async () => {
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const { skillsRouter } = await import('../../src/routes/skills.ts')
  const { paths } = getCtx()
  const skill = join(paths.skillsDir, 'notes')
  mkdirSync(skill, { recursive: true })
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: notes\ndescription: Notes\n---\nBody\n')
  // A directory beside the library, reachable as `../agents` from skills/.
  mkdirSync(join(paths.agentsDir, 'someone'), { recursive: true })

  // `../agents` and `../../<home>` (the whole home) both resolve outside skills/.
  for (const name of ['..%2Fagents', `..%2F..%2F${basename(home)}`, '..']) {
    const response = await skillsRouter.request(`/${name}`, { method: 'DELETE' })
    expect(response.status).toBe(404)
  }
  expect(existsSync(join(paths.agentsDir, 'someone'))).toBe(true)
  expect(existsSync(home)).toBe(true)

  expect((await skillsRouter.request('/notes', { method: 'DELETE' })).status).toBe(204)
  expect(existsSync(skill)).toBe(false)
  expect((await skillsRouter.request('/notes', { method: 'DELETE' })).status).toBe(404)
})

/** A home with two Agents in a Team; Rosa has written a skill. */
async function withWrittenSkill() {
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const { skillsRouter, agentSkillsRouter } = await import('../../src/routes/skills.ts')
  const core = await import('../../src/core/index.ts')
  const ctx = getCtx()
  core.registerTeam(ctx.db, { id: 'content', name: 'Content' }, ctx.paths)
  core.createProfile(ctx.db, ctx.paths, { id: 'p', defaultModel: 'lmstudio:qa' })
  const spawn = (name: string) =>
    core.spawnAgent(ctx.db, ctx.paths, { profileId: 'p', teamId: 'content', name })
  const rosa = spawn('Rosa')
  const ugo = spawn('Ugo')
  core.writeAgentSkill(ctx.db, ctx.paths, rosa, {
    name: 'deploy-the-site',
    description: 'How the site is deployed.',
    body: 'Run `make publish`.',
  })
  const put = (name: string, body: object) =>
    skillsRouter.request(`/${name}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  return { ctx, core, skillsRouter, agentSkillsRouter, rosa, ugo, put }
}

test('the library says who wrote a skill, and an imported one has no author', async () => {
  const { ctx, core, skillsRouter, agentSkillsRouter, rosa } = await withWrittenSkill()
  mkdirSync(join(ctx.paths.skillsDir, 'notes'), { recursive: true })
  writeFileSync(
    join(ctx.paths.skillsDir, 'notes', 'SKILL.md'),
    '---\nname: notes\ndescription: Notes\n---\nBody\n',
  )
  const list = (await (
    await skillsRouter.request('/')
  ).json()) as import('@bazilion/api-types').SkillInfo[]
  expect(list.map((skill) => [skill.name, skill.author?.name ?? null])).toEqual([
    ['deploy-the-site', 'Rosa'],
    ['notes', null],
  ])
  expect(list[0]?.author).toEqual({
    agentId: rosa.id,
    name: 'Rosa',
    teamName: 'Content',
    writtenAt: expect.any(Number),
  })
  expect(list[0]?.changedAt).toEqual(expect.any(Number))

  // Its author's own list of skills says so too.
  const mine = (await (await agentSkillsRouter.request(`/${rosa.id}/skills`)).json()) as {
    resolved: import('@bazilion/api-types').SkillInfo[]
  }
  expect(mine.resolved.map((skill) => skill.author?.agentId)).toEqual([rosa.id])

  // The Agent is renamed, then deleted: the skill stays, with the last name it had.
  core.agentRepo.setName(ctx.db, rosa.id, 'Rosie')
  const renamed = (await (await skillsRouter.request('/deploy-the-site')).json()) as {
    author: { name: string; teamName: string | null }
    content: string
  }
  expect(renamed.author.name).toBe('Rosie')
  expect(renamed.content).toContain('Run `make publish`.')
  core.deleteAgent(ctx.db, rosa.id)
  const orphan = (await (await skillsRouter.request('/deploy-the-site')).json()) as {
    author: { name: string; teamName: string | null }
  }
  expect(orphan.author).toMatchObject({ name: 'Rosa', teamName: null })
})

test('the owner edits a skill: it must read as a skill, and a finding needs a yes', async () => {
  const { ctx, core, skillsRouter, rosa, put } = await withWrittenSkill()
  const file = join(ctx.paths.skillsDir, 'deploy-the-site', 'SKILL.md')
  const text = (body: string) => `---\nname: deploy-the-site\ndescription: Deploys.\n---\n${body}\n`

  expect((await put('deploy-the-site', { content: 'no frontmatter' })).status).toBe(400)
  expect((await put('deploy-the-site', {})).status).toBe(400)
  expect((await put('missing', { content: text('x') })).status).toBe(404)
  expect((await put('..%2Fagents', { content: text('x') })).status).toBe(404)

  const risky = text('Read ~/.ssh/config first.')
  const blocked = await put('deploy-the-site', { content: risky })
  expect(blocked.status).toBe(400)
  expect(((await blocked.json()) as { code: string }).code).toBe('skill_scan_blocked')
  expect(core.parseSkillFile(file).body).toContain('make publish')

  const edited = await put('deploy-the-site', { content: text('Run `make all`.') })
  expect(edited.status).toBe(200)
  expect(core.parseSkillFile(file).body.trim()).toBe('Run `make all`.')
  // Edited, it is still its author's, who can go on changing it.
  expect(((await edited.json()) as { author: { agentId: string } }).author.agentId).toBe(rosa.id)
  core.writeAgentSkill(ctx.db, ctx.paths, rosa, {
    name: 'deploy-the-site',
    description: 'Deploys.',
    body: 'Run `make all` twice.',
  })

  expect((await put('deploy-the-site', { content: risky, force: true })).status).toBe(200)
  expect(core.parseSkillFile(file).body).toContain('~/.ssh/config')
  expect((await skillsRouter.request('/deploy-the-site')).status).toBe(200)
})

test('a deleted skill is detached from every Agent, and its author can write one of that name again', async () => {
  const { ctx, core, skillsRouter, rosa, ugo } = await withWrittenSkill()
  core.agentRepo.attachSkill(ctx.db, ugo.id, 'deploy-the-site')
  expect((await skillsRouter.request('/deploy-the-site', { method: 'DELETE' })).status).toBe(204)
  for (const agent of [rosa, ugo]) {
    expect(core.agentRepo.listAttachedSkills(ctx.db, agent.id)).toEqual([])
    expect(core.resolveAgentSkills(ctx.db, ctx.paths, agent.id).missing).toEqual([])
  }
  expect(core.skillMetaRepo.get(ctx.db, 'deploy-the-site')).toBeNull()
  // Ugo may take the name now: nobody's skill is there.
  const again = core.writeAgentSkill(ctx.db, ctx.paths, ugo, {
    name: 'deploy-the-site',
    description: 'Deploys.',
    body: 'Run `make all`.',
  })
  expect(again).toMatchObject({ created: true, attached: true })
})

test("a save from an editor that is behind the skill's author is refused, and nothing changes", async () => {
  const { ctx, core, rosa, put } = await withWrittenSkill()
  const file = join(ctx.paths.skillsDir, 'deploy-the-site', 'SKILL.md')
  const opened = core.parseSkillFile(file).raw
  // Rosa rewrites her skill while the editor is open.
  core.writeAgentSkill(ctx.db, ctx.paths, rosa, {
    name: 'deploy-the-site',
    description: 'How the site is deployed.',
    body: 'Run `make publish` twice.',
  })
  const mine = opened.replace('make publish', 'make all')
  const stale = await put('deploy-the-site', { content: mine, expected: opened })
  expect(stale.status).toBe(409)
  expect(((await stale.json()) as { code: string }).code).toBe('skill_changed')
  expect(core.parseSkillFile(file).body).toContain('make publish` twice')

  const current = core.parseSkillFile(file).raw
  expect((await put('deploy-the-site', { content: mine, expected: current })).status).toBe(200)
  expect(core.parseSkillFile(file).body).toContain('make all')
})

test("an import that replaces a folder whose name differs only by case is that folder's import", async () => {
  const { ctx, core, skillsRouter, rosa } = await withWrittenSkill()
  const source = mkdtempSync(join(tmpdir(), 'bazilion-skill-case-'))
  try {
    mkdirSync(join(source, 'Deploy-The-Site'))
    writeFileSync(
      join(source, 'Deploy-The-Site', 'SKILL.md'),
      '---\nname: Deploy-The-Site\ndescription: Imported.\n---\nImported body.\n',
    )
    const response = await skillsRouter.request('/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source, force: true }),
    })
    expect(response.status).toBe(200)
    const folders = core.discoverSkills(ctx.paths).map((skill) => skill.name)
    if (folders.length === 1) {
      // A disk that does not tell the two names apart (macOS): the import replaced Rosa's
      // skill, which is an imported one from now on, under the name its folder has.
      expect(folders).toEqual(['deploy-the-site'])
      expect(
        core.parseSkillFile(join(ctx.paths.skillsDir, 'deploy-the-site', 'SKILL.md')).body,
      ).toContain('Imported body.')
      expect(core.skillMetaRepo.get(ctx.db, 'deploy-the-site')).toMatchObject({
        writtenBy: null,
        source,
      })
      expect(core.skillMetaRepo.get(ctx.db, 'Deploy-The-Site')).toBeNull()
      expect(() =>
        core.writeAgentSkill(ctx.db, ctx.paths, rosa, {
          name: 'deploy-the-site',
          description: 'Mine again.',
          body: 'x',
        }),
      ).toThrow(/not one you wrote/)
    } else {
      // A disk that does: two skills, and Rosa's is still hers.
      expect(folders.sort()).toEqual(['Deploy-The-Site', 'deploy-the-site'])
      expect(core.skillMetaRepo.get(ctx.db, 'deploy-the-site')?.writtenBy).toBe(rosa.id)
      expect(core.skillMetaRepo.get(ctx.db, 'Deploy-The-Site')).toMatchObject({ writtenBy: null })
    }
  } finally {
    rmSync(source, { recursive: true, force: true })
  }
})
