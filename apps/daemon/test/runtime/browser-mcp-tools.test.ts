import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import type { ResolvedAgent } from '@bazilion/api-types'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { resolvePaths } from '../../src/core/paths.ts'
import type { MemoryBackend } from '../../src/runtime/memory/types.ts'
import {
  extractToolResultImages,
  extractToolResultText,
  piMessagesToProviderView,
} from '../../src/runtime/pi/events.ts'
import { createBazilionSession } from '../../src/runtime/pi/session.ts'
import { copyFromRoots } from '../../src/runtime/safe-files.ts'
import { browserGuideSection } from '../../src/runtime/session/browser-guide.ts'
import { browserTools } from '../../src/runtime/tools/browser.ts'
import { mcpProxyTools } from '../../src/runtime/tools/mcp.ts'
import type { ToolResultPart } from '../../src/runtime/tools/types.ts'
import type { BrowserHost, McpHost } from '../../src/runtime/worker/ipc-protocol.ts'
import { expectMode } from '../expect-mode.ts'
import { seedConversationTarget } from '../fixtures/conversation.ts'
import { createToolRegistry } from '../fixtures/tool-registry.ts'

test('browserTools proxy every action to the host with the agentId', async () => {
  const calls: Array<{ agentId: string; action: string; args: Record<string, unknown> }> = []
  const host: BrowserHost = {
    async invoke(agentId, action, args) {
      calls.push({ agentId, action, args })
      return [{ type: 'text', text: 'ok' }]
    },
  }
  const reg = createToolRegistry(browserTools(host, 'agent-1'))
  expect(reg.list().map((d) => d.name)).toEqual(
    [
      'navigate',
      'snapshot',
      'click',
      'type',
      'hover',
      'select',
      'fill_form',
      'press_key',
      'go_back',
      'tabs',
      'take_screenshot',
      'console',
      'errors',
      'network',
      'text',
      'wait',
      'pdf',
      'emulate',
    ].map((action) => `browser_${action}`),
  )

  const out = await reg.invoke('browser_navigate', JSON.stringify({ url: 'https://example.com' }))
  expect(out).toEqual([{ type: 'text', text: 'ok' }])
  expect(calls).toEqual([
    { agentId: 'agent-1', action: 'navigate', args: { url: 'https://example.com' } },
  ])
})

test('browser_snapshot takes an optional element ref and a page of the latest snapshot', async () => {
  const calls: unknown[] = []
  const tools = browserTools(
    {
      invoke: async (_id, action, args) => {
        calls.push({ action, args })
        return []
      },
    },
    'a',
  )
  const snapshot = tools.find((tool) => tool.def.name === 'browser_snapshot')
  expect(snapshot?.def.parameters).toMatchObject({
    additionalProperties: false,
    required: [],
    properties: { ref: { type: 'string' }, page: { type: 'integer', minimum: 1 } },
  })
  await snapshot?.invoke({ page: 2 })
  expect(calls).toEqual([{ action: 'snapshot', args: { page: 2 } }])
})

test('browser_click maps to the click action', async () => {
  const calls: string[] = []
  const host: BrowserHost = {
    async invoke(_agentId, action) {
      calls.push(action)
      return [{ type: 'text', text: '' }]
    },
  }
  const reg = createToolRegistry(browserTools(host, 'a'))
  await reg.invoke('browser_click', JSON.stringify({ ref: 'e5' }))
  expect(calls).toEqual(['click'])
})

test('mcpProxyTools route to (serverId, rawName) and expose the namespaced name', async () => {
  const calls: Array<{ serverId: string; toolName: string; args: Record<string, unknown> }> = []
  const host: McpHost = {
    async invoke(serverId, toolName, args) {
      calls.push({ serverId, toolName, args })
      return [{ type: 'text', text: 'done' }]
    },
  }
  const reg = createToolRegistry(
    mcpProxyTools(host, [
      {
        toolName: 'mcp__gh__search',
        serverId: 'srv-1',
        rawName: 'search',
        description: 'Search GitHub',
        inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
      },
    ]),
  )
  expect(reg.has('mcp__gh__search')).toBe(true)
  const out = await reg.invoke('mcp__gh__search', JSON.stringify({ q: 'bug' }))
  expect(out).toEqual([{ type: 'text', text: 'done' }])
  expect(calls).toEqual([{ serverId: 'srv-1', toolName: 'search', args: { q: 'bug' } }])
})

test('extractToolResultImages pulls image blocks, text helper keeps text', () => {
  const content: ToolResultPart[] = [
    { type: 'text', text: 'before' },
    { type: 'image', data: 'AAAA', mimeType: 'image/png' },
    { type: 'text', text: 'after' },
  ]
  const result = { content, details: {} }
  expect(extractToolResultText(result)).toBe('beforeafter')
  expect(extractToolResultImages(result)).toEqual([{ data: 'AAAA', mimeType: 'image/png' }])
})

test('extractToolResultImages returns [] when there are no images', () => {
  expect(extractToolResultImages({ content: [{ type: 'text', text: 'x' }], details: {} })).toEqual(
    [],
  )
})

test('piMessagesToProviderView carries tool-result images into the persisted view', () => {
  // biome-ignore lint/suspicious/noExplicitAny: minimal pi AgentMessage shape for the test
  const messages: any[] = [
    {
      role: 'toolResult',
      toolCallId: 't1',
      toolName: 'browser_take_screenshot',
      content: [
        { type: 'text', text: 'Screenshot of https://example.com' },
        { type: 'image', data: 'PNGDATA', mimeType: 'image/png' },
      ],
    },
  ]
  const out = piMessagesToProviderView(messages)
  expect(out).toHaveLength(1)
  expect(out[0]?.role).toBe('tool')
  expect(out[0]?.content).toBe('Screenshot of https://example.com')
  expect(out[0]?.images).toEqual([{ data: 'PNGDATA', mimeType: 'image/png' }])
})

test('piMessagesToProviderView carries USER-attached images into the persisted view', () => {
  // biome-ignore lint/suspicious/noExplicitAny: minimal pi AgentMessage shape for the test
  const messages: any[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'what is this?' },
        { type: 'image', data: 'USERIMG', mimeType: 'image/png' },
      ],
    },
  ]
  const out = piMessagesToProviderView(messages)
  expect(out[0]?.role).toBe('user')
  expect(out[0]?.content).toBe('what is this?')
  expect(out[0]?.images).toEqual([{ data: 'USERIMG', mimeType: 'image/png' }])
})

test('piMessagesToProviderView omits images when a tool returns none', () => {
  // biome-ignore lint/suspicious/noExplicitAny: minimal pi AgentMessage shape for the test
  const messages: any[] = [
    {
      role: 'toolResult',
      toolCallId: 't1',
      toolName: 'web_fetch',
      content: [{ type: 'text', text: 'hi' }],
    },
  ]
  const out = piMessagesToProviderView(messages)
  expect(out[0]?.images).toBeUndefined()
})

test('browser_tabs addresses tabs by id, not by position', () => {
  const tabs = browserTools({ invoke: async () => [] }, 'a').find(
    (tool) => tool.def.name === 'browser_tabs',
  )
  const props = (tabs?.def.parameters as { properties: Record<string, unknown> } | undefined)
    ?.properties
  expect(props).toBeDefined()
  expect(props?.index).toBeUndefined()
  expect(props?.tabId).toBeDefined()
})

describe('the browser guide comes with the browser tools', () => {
  const sessionRoots: string[] = []
  afterEach(() => {
    for (const path of sessionRoots.splice(0)) rmSync(path, { recursive: true, force: true })
  })

  const fakeMemory = (): MemoryBackend => ({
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
  })

  const sessionAgent = (dir: string, teamDir: string): ResolvedAgent =>
    ({
      agent: {
        id: 'agent-1',
        profileId: 'profile-1',
        name: 'Agent One',
        modelOverride: null,
        fallbackModel: null,
        reasoningLevel: 'medium',
        status: 'idle',
        dir,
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
        dir: join(dir, '..', 'profile-1'),
        defaultModel: 'openai-codex:gpt-5.6-sol',
        skillsMode: 'selected',
        reasoningLevel: 'medium',
        fallbackModel: null,
        abilityModels: {},
        createdAt: 0,
        updatedAt: 0,
      },
      model: 'openai-codex:gpt-5.6-sol',
      reasoningLevel: 'medium',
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
      skills: [],
      contextWindowSetting: null,
    }) as ResolvedAgent

  const stubBrowserHost: BrowserHost = {
    invoke: async () => [{ type: 'text', text: '' }],
  }

  test('a session with a browser host carries the guide; without one it does not', async () => {
    const mk = async (browserHost?: BrowserHost) => {
      const home = mkdtempSync(join(tmpdir(), 'bazilion-guide-session-'))
      sessionRoots.push(home)
      const paths = resolvePaths(home)
      const agentDir = paths.agentDir('agent-1')
      const teamDir = paths.teamDir('team-1')
      mkdirSync(agentDir, { recursive: true })
      mkdirSync(teamDir, { recursive: true })
      return createBazilionSession({
        conversation: seedConversationTarget(join(agentDir, 'sessions'), teamDir),
        agent: sessionAgent(agentDir, teamDir),
        paths,
        env: { BAZILION_BASH_SANDBOX: 'off', BAZILION_BASH_APPROVAL: 'off' },
        memory: fakeMemory(),
        apiKey: 'fixture-token',
        ...(browserHost ? { browserHost } : {}),
      })
    }

    const admitted = await mk(stubBrowserHost)
    try {
      expect(admitted.session.systemPrompt).toContain(browserGuideSection())
    } finally {
      admitted.dispose()
    }

    const denied = await mk()
    try {
      expect(denied.session.systemPrompt).not.toContain(browserGuideSection())
    } finally {
      denied.dispose()
    }
  })

  test("a turn's browser_upload hands the daemon copies of the Team's files, made in the home", async () => {
    const home = mkdtempSync(join(tmpdir(), 'bazilion-upload-session-'))
    sessionRoots.push(home)
    const paths = resolvePaths(home)
    const agentDir = paths.agentDir('agent-1')
    const teamDir = paths.teamDir('team-1')
    mkdirSync(agentDir, { recursive: true })
    mkdirSync(teamDir, { recursive: true })
    writeFileSync(join(teamDir, 'report.txt'), 'for the page')
    const calls: Array<{ action: string; args: Record<string, unknown> }> = []
    const handle = await createBazilionSession({
      conversation: seedConversationTarget(join(agentDir, 'sessions'), teamDir),
      agent: sessionAgent(agentDir, teamDir),
      paths,
      env: { BAZILION_BASH_SANDBOX: 'off', BAZILION_BASH_APPROVAL: 'off' },
      memory: fakeMemory(),
      apiKey: 'fixture-token',
      browserHost: {
        invoke: async (_agentId, action, args) => {
          calls.push({ action, args })
          return [{ type: 'text', text: 'given' }]
        },
      },
    })
    try {
      // It comes with the conversation's first browser call (BAZ-144).
      handle.session.setActiveToolsByName([
        ...handle.session.getActiveToolNames(),
        'browser_upload',
      ])
      const upload = handle.session.agent.state.tools.find((tool) => tool.name === 'browser_upload')
      const result = await upload?.execute('call-1', { ref: 'e3', files: ['report.txt'] })
      expect(result?.content).toEqual([{ type: 'text', text: 'given' }])
      const [call] = calls
      expect(call?.action).toBe('upload')
      const { ref, files, folder } = (call?.args ?? {}) as {
        ref: string
        files: string[]
        folder: string
      }
      expect(ref).toBe('e3')
      expect(dirname(folder)).toBe(paths.browserUploadsDir)
      expect(files.map((file) => basename(file))).toEqual(['report.txt'])
      expect(readFileSync(files[0] ?? '', 'utf8')).toBe('for the page')
    } finally {
      handle.dispose()
    }
  })
})

describe('browser_upload', () => {
  let root: string
  let workspace: string
  let dir: string
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'baz-upload-tool-')))
    workspace = join(root, 'workspace')
    dir = join(root, 'home', 'browsers', 'uploads')
    mkdirSync(join(workspace, 'other'), { recursive: true })
    writeFileSync(join(workspace, 'photo.png'), 'first')
    writeFileSync(join(workspace, 'other', 'photo.png'), 'second')
    writeFileSync(join(root, 'secret.txt'), 'host secret')
    symlinkSync(join(root, 'secret.txt'), join(workspace, 'link.txt'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const toolOf = (host: BrowserHost) => {
    const tool = browserTools(host, 'agent-1', {
      copy: (path, to, signal) => copyFromRoots(path, [workspace], workspace, to, signal),
      dir,
    }).find((handler) => handler.def.name === 'browser_upload')
    if (!tool) throw new Error('no browser_upload')
    return tool
  }

  test("a turn has it only when it can copy the Agent's files", () => {
    const names = (tools: ReturnType<typeof browserTools>) => tools.map((tool) => tool.def.name)
    expect(names(browserTools({ invoke: async () => [] }, 'a'))).not.toContain('browser_upload')
    expect(
      names(browserTools({ invoke: async () => [] }, 'a', { copy: async () => 0, dir })).at(-1),
    ).toBe('browser_upload')
  })

  test('the host is handed copies, each under its own name in a folder of the upload', async () => {
    const calls: Array<{ agentId: string; action: string; args: Record<string, unknown> }> = []
    const tool = toolOf({
      async invoke(agentId, action, args) {
        calls.push({ agentId, action, args })
        return [{ type: 'text', text: 'snapshot' }]
      },
    })
    const out = await tool.invoke({ ref: 'e7', files: ['photo.png', 'other/photo.png'] })
    expect(out).toEqual([{ type: 'text', text: 'snapshot' }])
    const [call] = calls
    expect(call?.agentId).toBe('agent-1')
    expect(call?.action).toBe('upload')
    const { ref, files, folder } = (call?.args ?? {}) as {
      ref: string
      files: string[]
      folder: string
    }
    expect(ref).toBe('e7')
    expect(dirname(folder)).toBe(dir)
    // Named after the process that made it: the daemon finds what an ended worker left by it.
    expect(basename(folder).startsWith(`${process.pid}-`)).toBe(true)
    expect(files.map((file) => basename(file))).toEqual(['photo.png', 'photo.png'])
    expect(files.map((file) => readFileSync(file, 'utf8'))).toEqual(['first', 'second'])
    expect(new Set(files.map((file) => dirname(file))).size).toBe(2)
    // For their owner alone, like the folder they are in.
    for (const file of files) {
      expect(file.startsWith(`${folder}${sep}`)).toBe(true)
      expectMode(file, 0o600)
    }
    expectMode(folder, 0o700)
    // Handed on, the folder is the daemon's: it removes it when the page has no more use of it.
    expect(readdirSync(dir)).toEqual([basename(folder)])
    // Set on a field or handed to a dialog unless a drop is asked for.
    expect(call?.args).not.toHaveProperty('drop')
    await tool.invoke({ ref: 'e9', files: ['photo.png'], drop: true })
    expect(calls[1]?.args).toMatchObject({ ref: 'e9', drop: true })
    await tool.invoke({ ref: 'e9', files: ['photo.png'], drop: 'yes' })
    expect(calls[2]?.args).not.toHaveProperty('drop')
  })

  test('what the host refuses, or could not be copied, leaves nothing behind', async () => {
    const refusing = toolOf({
      invoke: async () => {
        throw new Error('the browser did not start')
      },
    })
    await expect(refusing.invoke({ ref: 'e7', files: ['photo.png'] })).rejects.toThrow(
      'the browser did not start',
    )
    expect(readdirSync(dir)).toEqual([])

    const invoke = vi.fn(async () => [])
    const tool = toolOf({ invoke })
    await expect(tool.invoke({ ref: 'e7', files: ['photo.png', 'link.txt'] })).rejects.toThrow(
      'browser_upload: link.txt must stay within your workspace or uploads',
    )
    await expect(tool.invoke({ ref: 'e7', files: ['../secret.txt'] })).rejects.toThrow(
      'browser_upload: ../secret.txt is not in your workspace or uploads',
    )
    await expect(tool.invoke({ ref: 'e7', files: ['other'] })).rejects.toThrow(
      'browser_upload: other is not a regular file',
    )
    await expect(tool.invoke({ ref: 'e7', files: ['none.pdf'] })).rejects.toThrow(
      'browser_upload: no such file: none.pdf',
    )
    for (const files of [[], 'photo.png', [''], [7]]) {
      await expect(tool.invoke({ ref: 'e7', files })).rejects.toThrow(
        'browser_upload: "files" must be a list of one or more paths',
      )
    }
    expect(invoke).not.toHaveBeenCalled()
    expect(readdirSync(dir)).toEqual([])
  })

  test('a turn stopped while a file is copied hands nothing on, and leaves nothing behind', async () => {
    writeFileSync(join(workspace, 'film.mp4'), Buffer.alloc(48 * 1024 * 1024, 'film '))
    const invoke = vi.fn(async () => [])
    const tool = toolOf({ invoke })
    const stopping = new AbortController()
    const uploading = tool.invoke(
      { ref: 'e7', files: ['photo.png', 'film.mp4'] },
      { toolCallId: 'call-1', signal: stopping.signal },
    )
    // Stopped once the film is on its way: the first file is copied, and part of the second.
    let filmWhenStopped = 0
    const watching = setInterval(() => {
      if (stopping.signal.aborted) return
      const film = join(dir, readdirSync(dir)[0] ?? '', '1', 'film.mp4')
      filmWhenStopped = existsSync(film) ? statSync(film).size : 0
      if (filmWhenStopped > 0) stopping.abort()
    }, 0)
    try {
      await expect(uploading).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      clearInterval(watching)
    }
    expect(filmWhenStopped).toBeGreaterThan(0)
    expect(invoke).not.toHaveBeenCalled()
    expect(readdirSync(dir)).toEqual([])
  })
})
