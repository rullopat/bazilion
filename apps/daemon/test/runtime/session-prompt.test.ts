import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedAgent } from '@bazilion/api-types'
import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { resolvePaths } from '../../src/core/paths.ts'
import { loadRepositoryInstructions } from '../../src/lib/repository-instructions.ts'
import type { MemoryBackend } from '../../src/runtime/memory/types.ts'
import { createBazilionSession, describeTurn } from '../../src/runtime/pi/session.ts'
import { buildSystemPromptSections } from '../../src/runtime/session/prompt.ts'
import { seedConversationTarget } from '../fixtures/conversation.ts'

const cleanup: string[] = []

afterEach(() => {
  for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true })
})

describe('session prompt boundary', () => {
  test('an Agent session loads root repository instructions and never auto-discovers .pi resources', async () => {
    const root = temporaryRoot()
    const paths = resolvePaths(root)
    const agentDir = paths.agentDir('agent-1')
    const teamDir = paths.teamDir('team-1')
    for (const path of [join(agentDir, 'sessions'), join(teamDir, 'memory')])
      mkdirSync(path, { recursive: true })
    writeFileSync(join(agentDir, 'SOUL.md'), 'PRIVATE_AGENT_SENTINEL\n')
    mkdirSync(join(teamDir, '.pi', 'extensions'), { recursive: true })
    mkdirSync(join(teamDir, '.pi', 'skills', 'untrusted'), { recursive: true })
    writeFileSync(
      join(teamDir, '.pi', 'extensions', 'untrusted.ts'),
      "throw new Error('REPOSITORY_EXTENSION_EXECUTED')",
    )
    writeFileSync(
      join(teamDir, '.pi', 'skills', 'untrusted', 'SKILL.md'),
      '---\nname: untrusted\ndescription: Untrusted fixture\n---\nAUTO_DISCOVERY_SKILL_SENTINEL',
    )
    // Pi reads these two names, in a project and in its own folder, when it is given no prompt.
    mkdirSync(join(root, 'pi'), { recursive: true })
    for (const folder of [join(teamDir, '.pi'), join(root, 'pi')]) {
      writeFileSync(join(folder, 'SYSTEM.md'), 'FOUND_SYSTEM_PROMPT_SENTINEL\n')
      writeFileSync(join(folder, 'APPEND_SYSTEM.md'), 'FOUND_APPENDED_PROMPT_SENTINEL\n')
    }
    writeFileSync(join(teamDir, 'AGENTS.md'), 'ROOT_REPOSITORY_SENTINEL\n')
    mkdirSync(join(teamDir, 'application'))
    writeFileSync(join(teamDir, 'application', 'AGENTS.md'), 'NESTED_REPOSITORY_SENTINEL\n')
    const handle = await createBazilionSession({
      repositoryInstructions: loadRepositoryInstructions(teamDir),
      conversation: seedConversationTarget(join(agentDir, 'sessions'), teamDir),
      agent: { ...resolvedAgent(agentDir, teamDir), skills: [] },
      paths,
      env: { BAZILION_BASH_SANDBOX: 'off', BAZILION_BASH_APPROVAL: 'off' },
      memory: memoryBackend(),
      apiKey: 'session-prompt-access-token',
    })
    expect(handle.session.settingsManager.getCacheWarmingMode()).toBe('off')
    // A turn compacts the conversation near the window, with Pi's own margins.
    expect(handle.session.settingsManager.getCompactionEnabled()).toBe(true)
    expect(handle.session.settingsManager.getCompactionReserveTokens()).toBe(16_384)
    expect(handle.session.settingsManager.getCompactionKeepRecentTokens()).toBe(20_000)
    // Pi's own codemode is given in code (BAZ-100); the repository's .pi extension never runs, and
    // with no MCP tools there is nothing for tool_search to find.
    const toolNames = handle.session.getAllTools().map((tool) => tool.name)
    expect(toolNames).toContain('codemode')
    expect(handle.session.getActiveToolNames()).not.toContain('tool_search')
    expect(toolNames.some((name) => name.startsWith('mcp__'))).toBe(false)
    let providerSystemPrompt = ''
    let calls = 0
    handle.session.agent.streamFunction = (model) => {
      calls++
      return completedStream(model)
    }
    try {
      await handle.session.prompt('inspect the prompt')
      providerSystemPrompt = handle.session.systemPrompt
    } finally {
      handle.dispose()
    }

    expect(calls).toBe(1)
    // The root instructions are loaded up front; a nested AGENTS.md is read when work reaches it.
    expect(providerSystemPrompt).toContain('ROOT_REPOSITORY_SENTINEL')
    expect(providerSystemPrompt).toContain(`${teamDir}/AGENTS.md`)
    expect(providerSystemPrompt).not.toContain('NESTED_REPOSITORY_SENTINEL')
    expect(providerSystemPrompt).toContain('govern its own directory and everything below it')
    expect(providerSystemPrompt).not.toContain('AUTO_DISCOVERY_SKILL_SENTINEL')
    expect(providerSystemPrompt).not.toContain('FOUND_SYSTEM_PROMPT_SENTINEL')
    expect(providerSystemPrompt).not.toContain('FOUND_APPENDED_PROMPT_SENTINEL')
    // The prompt is Bazilion's from its first word: none of the coding assistant Pi describes
    // without one, its rules or the paths of its documentation.
    expect(providerSystemPrompt).toMatch(/^You are an Agent in Bazilion\b/)
    expect(providerSystemPrompt).not.toMatch(/coding assistant|inside pi|Pi documentation/i)
    expect(providerSystemPrompt).not.toContain('<addendum>')
    expect(providerSystemPrompt).toContain('# Agent instructions')
    expect(providerSystemPrompt).toContain('PRIVATE_AGENT_SENTINEL')
    // T10: the browser operating guide follows the browser tools; no host, no guide.
    expect(providerSystemPrompt).not.toContain('# Browser')
  })

  test('once the fallback takes a turn over, the prompt it is sent names it, not the model before', async () => {
    const root = temporaryRoot()
    const paths = resolvePaths(root)
    const agentDir = paths.agentDir('agent-1')
    const teamDir = paths.teamDir('team-1')
    mkdirSync(join(agentDir, 'sessions'), { recursive: true })
    const handle = await createBazilionSession({
      repositoryInstructions: loadRepositoryInstructions(teamDir),
      conversation: seedConversationTarget(join(agentDir, 'sessions'), teamDir),
      agent: { ...resolvedAgent(agentDir, teamDir), skills: [] },
      paths,
      env: { BAZILION_BASH_SANDBOX: 'off', BAZILION_BASH_APPROVAL: 'off' },
      memory: memoryBackend(),
      apiKey: 'session-prompt-access-token',
      fallback: { model: 'openai-codex:gpt-6-luna', contextWindowSetting: null },
    })
    // Each request as the model is sent it, with the model Pi's prompt says it is: the prompt Code
    // Mode adds its part to as a turn starts. Pi keeps the prompt as sections in the conversation,
    // so after a switch the latest one says.
    const sent: { model: string; told: string | undefined }[] = []
    handle.session.agent.streamFunction = (model, context) => {
      const told = [
        ...JSON.stringify(context).matchAll(/You are powered by the model [^(]*\(id: ([^,]+)/g),
      ]
      sent.push({ model: model.id, told: told.at(-1)?.[1] })
      return completedStream(model)
    }
    try {
      await handle.session.prompt('first')
      if (!handle.fallback) throw new Error('the turn has its fallback')
      await handle.fallback.takeOver()
      await handle.session.prompt('second')
    } finally {
      handle.dispose()
    }

    expect(sent).toEqual([
      { model: 'gpt-5.6-sol', told: 'gpt-5.6-sol' },
      { model: 'gpt-6-luna', told: 'gpt-6-luna' },
    ])
  })

  // Not on Windows: the Docker sandbox is not offered there.
  test.skipIf(process.platform === 'win32')(
    'a Docker-sandboxed session tells the model container paths, never host paths',
    async () => {
      const root = temporaryRoot()
      const paths = resolvePaths(root)
      const agentDir = paths.agentDir('agent-1')
      const teamDir = paths.teamDir('team-1')
      const skillDir = join(paths.skillsDir, 'audit-skill')
      for (const path of [
        join(agentDir, 'sessions'),
        join(teamDir, 'memory'),
        join(teamDir, 'app'),
      ])
        mkdirSync(path, { recursive: true })
      mkdirSync(skillDir, { recursive: true })
      writeFileSync(
        join(skillDir, 'SKILL.md'),
        '---\nname: audit-skill\ndescription: A test skill.\n---\nUse the mounted helper when needed.',
      )
      writeFileSync(join(teamDir, 'AGENTS.md'), 'ROOT_REPOSITORY_SENTINEL\n')
      writeFileSync(join(teamDir, 'app', 'AGENTS.md'), 'APP_REPOSITORY_SENTINEL\n')
      const handle = await createBazilionSession({
        repositoryInstructions: loadRepositoryInstructions(teamDir, 'app'),
        conversation: seedConversationTarget(join(agentDir, 'sessions'), teamDir),
        agent: resolvedAgent(agentDir, teamDir),
        paths,
        env: { BAZILION_BASH_SANDBOX: 'docker', BAZILION_BASH_APPROVAL: 'off' },
        docker: {
          image: 'test:image',
          cwd: 'app',
          containerPrefix: `bazilion-${'1'.repeat(12)}-${'2'.repeat(12)}-`,
        },
        memory: memoryBackend(),
        apiKey: 'session-prompt-access-token',
      })
      const tools = handle.session.agent.state.tools
      expect(tools.map((tool) => tool.name)).toContain('bash')
      // The file tools are there, but Bazilion's own on container paths, never Pi's host ones.
      for (const name of ['read', 'edit', 'write', 'grep', 'find', 'ls', 'apply_patch']) {
        const tool = tools.find((candidate) => candidate.name === name)
        expect(tool?.description, name).toMatch(/Paths are the container's/)
        expect(tool?.description, name).not.toContain(teamDir)
      }
      let providerSystemPrompt = ''
      handle.session.agent.streamFunction = (model) => completedStream(model)
      try {
        await handle.session.prompt('inspect the prompt')
        providerSystemPrompt = handle.session.systemPrompt
      } finally {
        handle.dispose()
      }

      expect(providerSystemPrompt).toContain('ROOT_REPOSITORY_SENTINEL')
      expect(providerSystemPrompt).toContain('/workspace/AGENTS.md')
      expect(providerSystemPrompt).toContain('APP_REPOSITORY_SENTINEL')
      expect(providerSystemPrompt).toContain('/workspace/app/AGENTS.md')
      expect(providerSystemPrompt).toContain('- team-1 (Team One): /workspace\n')
      // Pi's working directory is the container's: the Team's coding cwd under /workspace.
      expect(providerSystemPrompt).toContain('<cwd>\n/workspace/app\n</cwd>')
      expect(providerSystemPrompt).toContain('Runtime directory: `/skills/0-audit-skill`')
      expect(providerSystemPrompt).not.toContain(root)
    },
  )

  test('the context description matches the tools and prompt a session gets', async () => {
    const root = temporaryRoot()
    const paths = resolvePaths(root)
    const agentDir = paths.agentDir('agent-1')
    const teamDir = paths.teamDir('team-1')
    for (const path of [join(agentDir, 'sessions'), join(teamDir, 'memory')])
      mkdirSync(path, { recursive: true })
    const options = {
      agent: { ...resolvedAgent(agentDir, teamDir), skills: [] },
      paths,
      env: { BAZILION_BASH_SANDBOX: 'off', BAZILION_BASH_APPROVAL: 'off' },
      memory: memoryBackend(),
      webSearchHost: { search: async () => ({}) as never },
    }
    const described = describeTurn(options)
    const handle = await createBazilionSession({
      ...options,
      conversation: seedConversationTarget(join(agentDir, 'sessions'), teamDir),
      apiKey: 'session-prompt-access-token',
    })
    try {
      expect(described.tools.map((tool) => tool.name).sort()).toEqual(
        handle.session.agent.state.tools.map((tool) => tool.name).sort(),
      )
      expect(described.tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining(['read', 'bash', 'memory_write', 'recall', 'web_search']),
      )
      expect(handle.session.systemPrompt).toContain(described.systemPrompt)
      expect(described.promptSections.map((section) => section.id)).toContain('search-guide')
    } finally {
      handle.dispose()
    }
  })

  test('what a turn is told of the first-run ritual is there while BOOTSTRAP.md is, and gone with it', () => {
    const root = temporaryRoot()
    const paths = resolvePaths(root)
    const agentDir = paths.agentDir('agent-1')
    const teamDir = paths.teamDir('team-1')
    for (const path of [agentDir, teamDir]) mkdirSync(path, { recursive: true })
    const ritual = join(agentDir, 'BOOTSTRAP.md')
    writeFileSync(ritual, 'RITUAL_SENTINEL\n')
    const described = (withOperator: boolean) =>
      describeTurn({
        agent: { ...resolvedAgent(agentDir, teamDir), skills: [] },
        paths,
        env: { BAZILION_BASH_SANDBOX: 'off', BAZILION_BASH_APPROVAL: 'off' },
        memory: memoryBackend(),
        withOperator,
      })
    const names = (turn: ReturnType<typeof describeTurn>) => turn.tools.map((tool) => tool.name)
    expect(described(true).systemPrompt).toContain('RITUAL_SENTINEL')
    expect(names(described(true))).toContain('bootstrap_done')
    // The tools are the same whoever starts the turn (#178): the prompt says the ritual waits.
    expect(described(false).systemPrompt).not.toContain('RITUAL_SENTINEL')
    expect(names(described(false))).toEqual(names(described(true)))

    rmSync(ritual)
    const after = described(true)
    expect(names(after)).not.toContain('bootstrap_done')
    expect(JSON.stringify([after.systemPrompt, after.tools])).not.toMatch(/bootstrap/i)
  })

  test("a session's recall reads its own conversation, without the turn's credentials", async () => {
    const root = temporaryRoot()
    const paths = resolvePaths(root)
    const agentDir = paths.agentDir('agent-1')
    const teamDir = paths.teamDir('team-1')
    for (const path of [join(agentDir, 'sessions'), join(teamDir, 'memory')])
      mkdirSync(path, { recursive: true })
    const sessions = join(agentDir, 'sessions')
    const conversation = seedConversationTarget(sessions, teamDir)
    const file = SessionManager.open(join(sessions, `${conversation.id}.jsonl`), sessions, teamDir)
    const say = (text: string) =>
      file.appendMessage({ role: 'user', content: [{ type: 'text', text }], timestamp: 1 })
    say('Use the key recall-session-fixture-key for the launch upload.')
    const kept = say('Now write the post.')
    file.appendCompaction('The user gave a key for the upload.', kept, 9_000)
    const handle = await createBazilionSession({
      agent: { ...resolvedAgent(agentDir, teamDir), skills: [] },
      paths,
      conversation,
      env: {
        BAZILION_BASH_SANDBOX: 'off',
        BAZILION_BASH_APPROVAL: 'off',
        LAUNCH_API_KEY: 'recall-session-fixture-key',
      },
      memory: memoryBackend(),
      apiKey: 'session-prompt-access-token',
    })
    try {
      const recall = handle.session.agent.state.tools.find((tool) => tool.name === 'recall')
      const result = await recall?.execute('call-1', { query: 'launch upload' })
      const text = result?.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
      expect(text).toContain('#1 · user')
      expect(text).toContain('Use the key [REDACTED] for the launch upload.')
    } finally {
      handle.dispose()
    }
  })
})

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'bazilion-session-prompt-test-'))
  cleanup.push(root)
  return root
}

function resolvedAgent(agentDir: string, teamDir: string): ResolvedAgent {
  return {
    agent: {
      id: 'agent-1',
      profileId: 'profile-1',
      name: 'Agent One',
      modelOverride: 'openai-codex:gpt-5.6-sol',
      fallbackModel: null,
      reasoningLevel: 'high',
      status: 'idle',
      dir: agentDir,
      teamId: 'team-1',
      telegramTopicId: null,
      telegramMirrorMode: 'minimal',
      telegramIconEmoji: null,
      createdAt: 0,
      archivedAt: null,
    },
    profile: {
      id: 'profile-1',
      name: 'Profile One',
      dir: join(agentDir, '..', '..', 'profiles', 'profile-1'),
      defaultModel: 'openai-codex:gpt-5.6-sol',
      skillsMode: 'selected',
      reasoningLevel: 'medium',
      fallbackModel: null,
      abilityModels: {},
      createdAt: 0,
      updatedAt: 0,
    },
    model: 'openai-codex:gpt-5.6-sol',
    reasoningLevel: 'high',
    team: {
      id: 'team-1',
      name: 'Team One',
      path: teamDir,
      memoryPath: join(teamDir, '..', 'memory'),
      userMd: '',
      telegramTopicNameFormat: null,
      policyMode: 'open',
      readsAboutYou: false,
      createdAt: 0,
    },
    aboutYou: null,
    abilityModels: {},
    skills: ['audit-skill'],
    contextWindowSetting: null,
  }
}

function memoryBackend(): MemoryBackend {
  return {
    init: async () => {},
    read: async () => {
      throw new Error('unused')
    },
    write: async () => {
      throw new Error('unused')
    },
    search: async () => [],
    folders: async () => [],
    describeFolder: async () => [],
    list: async () => [],
    remove: async () => {},
  }
}

function completedStream(model: Model<Api>) {
  const stream = createAssistantMessageEventStream()
  queueMicrotask(() => {
    stream.push({
      type: 'done',
      reason: 'stop',
      message: assistantMessage(model),
    })
  })
  return stream
}

function assistantMessage(model: Model<Api>): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: 'done' }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  }
}

describe('About the User', () => {
  let root: string
  let agentDir: string
  let teamDir: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'bazilion-prompt-user-'))
    agentDir = join(root, 'agents', 'agent-1')
    teamDir = join(root, 'teams', 'team-1')
    mkdirSync(agentDir, { recursive: true })
    mkdirSync(teamDir, { recursive: true })
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  function userSection(change: { aboutYou: string | null; notes: string }): string {
    const base = resolvedAgent(agentDir, teamDir)
    const sections = buildSystemPromptSections(
      {
        ...base,
        skills: [],
        aboutYou: change.aboutYou,
        team: { ...base.team, userMd: change.notes, readsAboutYou: change.aboutYou !== null },
      },
      {},
    )
    return sections.find((section) => section.id === 'user')?.text ?? ''
  }

  test('a Team that reads About you is told both parts, each under its own heading', () => {
    const text = userSection({ aboutYou: 'I am Lena.', notes: 'Here I am the editor.' })
    expect(text).toContain('## USER.md (shared by every Team)\n\nI am Lena.')
    expect(text).toContain("## This Team's notes\n\nHere I am the editor.")
    expect(text).toContain('`part` ("shared" or "team"')
  })

  test('an empty part is said to be empty, not left out', () => {
    const text = userSection({ aboutYou: '', notes: '' })
    expect(text).toContain('## USER.md (shared by every Team)\n\n(empty')
    expect(text).toContain("## This Team's notes\n\n(empty)")
  })

  test('a Team that does not read About you is told its notes only, and no part to name', () => {
    const text = userSection({ aboutYou: null, notes: 'Here I am the editor.' })
    expect(text).toContain('Here I am the editor.')
    expect(text).not.toMatch(/shared|every Team|`part`/)
    expect(userSection({ aboutYou: null, notes: '' })).toContain(
      "This Team's notes about the human are empty",
    )
  })
})

describe('Skills an Agent writes', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'bazilion-prompt-skills-'))
    mkdirSync(join(root, 'agent'), { recursive: true })
    mkdirSync(join(root, 'team'), { recursive: true })
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const skills = (options: Parameters<typeof buildSystemPromptSections>[1], attached: string[]) =>
    buildSystemPromptSections(
      { ...resolvedAgent(join(root, 'agent'), join(root, 'team')), skills: attached },
      options,
    ).find((section) => section.id === 'skills')?.text

  test('an Agent with no skill is told when to write one, where its turn can', () => {
    expect(skills({ canWriteSkills: true }, [])).toMatch(/^# Skills\n\nYou have no skills yet\./)
    expect(skills({ canWriteSkills: true }, [])).toContain('`skill_write`')
    // A helper's turn has no skill_write, and is told nothing about it.
    expect(skills({}, [])).toBeUndefined()
  })

  test('the list of where things are kept names skills, where the turn can write one', () => {
    const home = (options: Parameters<typeof buildSystemPromptSections>[1]) =>
      buildSystemPromptSections(
        resolvedAgent(join(root, 'agent'), join(root, 'team')),
        options,
      ).find((section) => section.id === 'agent-home')?.text ?? ''
    expect(home({ canWriteSkills: true })).toContain('`skill_write`')
    expect(home({})).not.toContain('skill_write')
  })

  test('an Agent with skills is told so above them', () => {
    const attached = {
      name: 'deploy-the-site',
      description: 'Deploys.',
      body: 'Run `make publish`.',
      hostDir: '/skills/deploy-the-site',
      sandboxDir: '/skills/0-deploy-the-site',
    }
    const text = skills({ canWriteSkills: true, skills: [attached] }, ['deploy-the-site']) ?? ''
    expect(text).toContain('# Available Skills')
    expect(text.indexOf('`skill_write`')).toBeGreaterThan(0)
    expect(text.indexOf('`skill_write`')).toBeLessThan(text.indexOf('## deploy-the-site'))
    expect(skills({ skills: [attached] }, ['deploy-the-site'])).not.toContain('skill_write')
  })
})
