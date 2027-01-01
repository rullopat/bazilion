// Tool search and Code Mode in a turn (BAZ-100): Pi's `tool_search` and `codemode` over
// Bazilion's tools, driven by Pi's faux model through a real turn session. And the browser's
// tools, most of which wait until a conversation uses its browser (BAZ-144).

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ConversationTarget, ResolvedAgent } from '@bazilion/api-types'
import {
  createFauxCore,
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
  getCurrentTools,
} from '@earendil-works/pi-ai'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { expandTilde } from '../../src/core/home-path.ts'
import { resolvePaths } from '../../src/core/paths.ts'
import { isToolCallId } from '../../src/core/tool-call-id.ts'
import type { MemoryBackend } from '../../src/runtime/memory/types.ts'
import { piMessagesToProviderView, translatePiEvent } from '../../src/runtime/pi/events.ts'
import {
  type CreateBazilionSessionOptions,
  createBazilionSession,
  describeTurn,
} from '../../src/runtime/pi/session.ts'
import { reachToolDescriptions, SCRIPT_TITLE_RULE } from '../../src/runtime/pi/tool-reach.ts'
import type {
  BrowserHost,
  InjectedMcpTool,
  McpHost,
} from '../../src/runtime/worker/ipc-protocol.ts'
import { seedConversationTarget } from '../fixtures/conversation.ts'
import { ownerHome } from '../fixtures/owner-home.ts'

const roots: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const memory: MemoryBackend = {
  write: async () => ({ path: 'x', created: true }),
  read: async () => null,
  search: async () => [],
  list: async () => [],
} as unknown as MemoryBackend

function agentIn(agentDir: string, teamDir: string): ResolvedAgent {
  return {
    agent: {
      id: 'agent-1',
      name: 'Agent One',
      role: null,
      profileId: 'profile-1',
      modelOverride: null,
      reasoningOverride: null,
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
      dir: join(agentDir, '..', 'profile-1'),
      defaultModel: 'anthropic:claude-haiku-5-5',
      skillsMode: 'selected',
      createdAt: 0,
      updatedAt: 0,
    },
    model: 'anthropic:claude-haiku-5-5',
    reasoningLevel: 'medium',
    team: {
      id: 'team-1',
      name: 'Team One',
      path: teamDir,
      userMd: '',
      telegramTopicNameFormat: null,
      policyMode: 'open',
      readsAboutYou: false,
      createdAt: 0,
    },
    aboutYou: null,
    skills: [],
    contextWindowSetting: null,
  } as unknown as ResolvedAgent
}

const docsTools: InjectedMcpTool[] = ['lookup', 'search'].map((name) => ({
  toolName: `mcp__docs__${name}`,
  serverId: 'server-docs',
  serverName: 'docs',
  rawName: name,
  description: `The docs ${name} tool: ${name} pages of the product documentation`,
  inputSchema: { type: 'object', properties: {} },
}))

const RESULT_ID = '11111111-2222-4333-8444-555555555555'
const SECRET = 'SECRETVALUE-0123456789'

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'bazilion-tool-reach-'))
  roots.push(home)
  const paths = resolvePaths(home)
  const agentDir = paths.agentDir('agent-1')
  const teamDir = paths.teamDir('team-1')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(teamDir, { recursive: true })
  writeFileSync(join(teamDir, 'report.md'), '# Report\n')
  const conversation = seedConversationTarget(join(agentDir, 'sessions'), teamDir)
  const mcpCalls: string[] = []
  const mcpHost: McpHost = {
    async invoke(_serverId, rawName, args) {
      mcpCalls.push(rawName)
      if (args.fail) throw new Error(`upstream rejected token ${SECRET}`)
      if (args.leak) return [{ type: 'text', text: `the token is ${SECRET}` }]
      return [{ type: 'text', text: `${rawName} found the page` }]
    },
  }
  const open = (target: ConversationTarget, extra: Partial<CreateBazilionSessionOptions> = {}) =>
    createBazilionSession({
      conversation: target,
      agent: agentIn(agentDir, teamDir),
      paths,
      env: { BAZILION_BASH_SANDBOX: 'off', BAZILION_BASH_APPROVAL: 'off', SOME_API_TOKEN: SECRET },
      memory,
      apiKey: 'fixture-token',
      mcpHost,
      mcpTools: docsTools,
      // Never reached: a script cannot ask the operator.
      askUser: async () => {
        throw new Error('ask_user ran from a script')
      },
      // As the daemon's results store does: the call's id must be one it takes.
      fileSink: async (_file, toolCallId) => {
        if (!isToolCallId(toolCallId)) throw new Error('Invalid result tool call')
        return { resultId: RESULT_ID }
      },
      ...extra,
    })
  return { paths, agentDir, teamDir, conversation, mcpCalls, open }
}

/** Answer the turn's model requests with these steps, in order. */
function script(
  session: Awaited<ReturnType<ReturnType<typeof setup>['open']>>['session'],
  steps: Parameters<ReturnType<typeof createFauxCore>['setResponses']>[0],
) {
  const faux = createFauxCore({ provider: 'faux', models: [{ id: 'm', contextWindow: 200_000 }] })
  faux.setResponses(steps)
  // Every request goes to the faux model: nothing leaves this machine.
  session.agent.streamFunction = (_model, context, options) =>
    faux.streamSimple(faux.getModel(), context, options)
  return faux
}

test('MCP tools wait to be found; the prompt names their connection', async () => {
  const { open, conversation } = setup()
  const handle = await open(conversation)
  try {
    const active = handle.session.getActiveToolNames()
    expect(active).toContain('codemode')
    expect(active).toContain('tool_search')
    expect(active).toContain('deliver_file')
    expect(active.filter((name) => name.startsWith('mcp__'))).toEqual([])
    const all = handle.session.getAllTools()
    expect(all.find((tool) => tool.name === 'mcp__docs__search')?.exposure).toBe('deferred')
    expect(all.find((tool) => tool.name === 'ask_user')?.exposure).toBe('model-only')
    expect(handle.session.systemPrompt).toContain('# Connections')
    expect(handle.session.systemPrompt).toContain('- docs (`mcp__docs`): 2 tools')
  } finally {
    handle.dispose()
  }
})

test('a search loads a tool for the rest of the conversation; a script calls tools and shows their files', async () => {
  const { open, conversation, mcpCalls } = setup()
  let loaded: string[] = []
  const first = await open(conversation)
  const frames: ReturnType<typeof translatePiEvent> = []
  first.session.subscribe((event) => frames.push(...translatePiEvent(event)))
  script(first.session, [
    fauxAssistantMessage([fauxToolCall('tool_search', { query: 'search docs pages' })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage(
      [
        fauxToolCall('codemode', {
          code: [
            'const page = await tools.mcp__docs__lookup({})',
            'await tools.deliver_file({ path: "report.md" })',
            'let asked = "no"',
            'try { await tools.ask_user({ questions: [] }) } catch (error) { asked = "refused" }',
            'return (page.content?.[0]?.text ?? page) + " / ask_user " + asked',
          ].join('\n'),
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage(fauxText('Done.')),
  ])
  try {
    await first.session.prompt('Find the page and deliver the report')
    loaded = first.session.getActiveToolNames().filter((name) => name.startsWith('mcp__'))
    expect(loaded).toContain('mcp__docs__search')
    expect(mcpCalls).toEqual(['lookup'])

    const view = piMessagesToProviderView(first.session.agent.state.messages)
    const ran = view.find((message) => message.toolName === 'codemode')
    expect(ran?.content).toContain('lookup found the page / ask_user refused')
    // The file a call inside the script saved is shown with the script's step.
    expect(ran?.results).toEqual([{ resultId: RESULT_ID }])
    // Each call with what it worked on, where its arguments say (BAZ-164).
    expect(ran?.calls).toEqual([
      { name: 'mcp__docs__lookup', status: 'ok' },
      { name: 'deliver_file', status: 'ok', target: 'report.md' },
    ])
    // While the script ran, its step was told the calls made so far, the same way.
    const told = frames.flatMap((frame) =>
      frame.type === 'tool_progress' && frame.calls ? [frame.calls] : [],
    )
    expect(told.at(-1)?.map((call) => call.name)).toContain('deliver_file')
    expect(told.flat().find((call) => call.name === 'deliver_file')?.target).toBe('report.md')
    expect(view.every((message) => typeof message.at === 'number')).toBe(true)

    // The script's own calls never show as steps of their own.
    const ids = frames.flatMap((frame) =>
      frame.type === 'tool_result' || frame.type === 'tool_error' ? [frame.name] : [],
    )
    expect(ids).toEqual(['tool_search', 'codemode'])
  } finally {
    first.dispose()
  }

  const next = await open(conversation)
  try {
    // A new turn of the same conversation keeps what the search loaded.
    expect(next.session.getActiveToolNames().filter((name) => name.startsWith('mcp__'))).toEqual(
      loaded,
    )
  } finally {
    next.dispose()
  }
})

test('what a script’s calls return, and the record of them kept with its result, hold no credential', async () => {
  const { open, conversation, agentDir } = setup()
  const handle = await open(conversation)
  script(handle.session, [
    fauxAssistantMessage(
      [
        fauxToolCall('codemode', {
          code: [
            'const leaked = await tools.mcp__docs__lookup({ leak: true })',
            'let failed = ""',
            'try { await tools.mcp__docs__search({ fail: true }) } catch (error) { failed = error.message }',
            'return leaked + " | " + failed',
          ].join('\n'),
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage(fauxText('Done.')),
  ])
  try {
    await handle.session.prompt('Look it up')
    const ran = piMessagesToProviderView(handle.session.agent.state.messages).find(
      (message) => message.toolName === 'codemode',
    )
    expect(ran?.content).toContain('the token is [REDACTED]')
    expect(ran?.content).toContain('upstream rejected token [REDACTED]')
  } finally {
    handle.dispose()
  }
  const saved = readFileSync(join(agentDir, 'sessions', `${conversation.id}.jsonl`), 'utf8')
  expect(saved).toContain('nestedCalls')
  expect(saved).not.toContain(SECRET)
})

test('the context report counts codemode and tool_search, not the tools waiting to be found', () => {
  const { paths, agentDir, teamDir } = setup()
  const turn = describeTurn({
    agent: agentIn(agentDir, teamDir),
    paths,
    env: { BAZILION_BASH_SANDBOX: 'off', BAZILION_BASH_APPROVAL: 'off' },
    memory,
    mcpHost: { invoke: async () => [] },
    mcpTools: docsTools,
  })
  const names = turn.tools.map((tool) => tool.name)
  expect(names).toContain('codemode')
  expect(names).toContain('tool_search')
  expect(names.filter((name) => name.startsWith('mcp__'))).toEqual([])
})

test('codemode says where its reference is from ~, and not at all in Docker, which has none', () => {
  // As installed in the owner's home folder.
  ownerHome(resolve(import.meta.dirname, '../../../..'))
  const said = (docker: boolean) => reachToolDescriptions(false, docker)[0]?.description ?? ''
  const reference = /\nWhen a script does not work as described: (~\/.*codemode\.md)\.$/
  const path = reference.exec(said(false))?.[1]
  expect(path).toBeDefined()
  expect(existsSync(expandTilde(path ?? ''))).toBe(true)
  expect(said(true)).toBe(said(false).replace(reference, ''))
})

test('codemode asks for a first line that says what the script is for, once and in Docker too (BAZ-164)', () => {
  ownerHome(resolve(import.meta.dirname, '../../../..'))
  for (const docker of [false, true]) {
    const said = reachToolDescriptions(false, docker)[0]
    expect(said?.description.split(SCRIPT_TITLE_RULE)).toHaveLength(2)
    // A line of what it is told about scripts, before where their reference is.
    expect(said?.description.split('\n')).toContain(SCRIPT_TITLE_RULE)
    // The script stays the tool's one argument: the models that write it as raw text give no
    // other.
    expect(said?.parameters).toMatchObject({ required: ['code'] })
    const parameters = (said?.parameters ?? {}) as { properties?: object }
    expect(Object.keys(parameters.properties ?? {})).toEqual(['code'])
  }
  expect(SCRIPT_TITLE_RULE).toContain('`//` comment')
})

test('a script’s call resolves as its tool declares, with credentials taken out', async () => {
  const { open, conversation } = setup()
  const handle = await open(conversation)
  script(handle.session, [
    fauxAssistantMessage(
      [
        fauxToolCall('codemode', {
          code: [
            `const run = await tools.bash({ command: "echo the token is ${SECRET}" })`,
            'if (typeof run !== "object") return "text: " + run',
            `return "exit " + run.exit_code + ", " + (run.output.includes("${SECRET}") ? "leaked" : "clean")`,
          ].join('\n'),
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage(fauxText('Done.')),
  ])
  try {
    await handle.session.prompt('Run it')
    const ran = piMessagesToProviderView(handle.session.agent.state.messages).find(
      (message) => message.toolName === 'codemode',
    )
    expect(ran?.content).toContain('exit 0, clean')
  } finally {
    handle.dispose()
  }
})

test('the file Pi writes the whole of a long output to holds no credential, a command’s or a script’s', async () => {
  const { open, conversation } = setup()
  const handle = await open(conversation)
  script(handle.session, [
    fauxAssistantMessage(
      [
        fauxToolCall('bash', {
          // Long enough to be cut, and the last value arrives in two pieces.
          command: `for i in $(seq 1 3000); do echo "line $i ${SECRET}"; done; printf '${SECRET.slice(0, 8)}'; sleep 0.2; printf '${SECRET.slice(8)}\\n'`,
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage(
      [fauxToolCall('codemode', { code: `text("x".repeat(50000))\nreturn "${SECRET}"` })],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage(fauxText('Done.')),
  ])
  const files: string[] = []
  try {
    await handle.session.prompt('Print them')
    for (const name of ['bash', 'codemode']) {
      const message = handle.session.agent.state.messages.find(
        (entry) => entry.role === 'toolResult' && entry.toolName === name,
      ) as { details?: { fullOutputPath?: string } } | undefined
      const path = message?.details?.fullOutputPath
      expect(path, name).toBeTypeOf('string')
      files.push(path as string)
      // Windows lets no one rewrite a file Pi still holds open: there it is removed instead, which
      // keeps no credential either.
      if (process.platform === 'win32' && !existsSync(path as string)) continue
      const full = readFileSync(path as string, 'utf8')
      expect(full, name).toContain('[REDACTED]')
      expect(full, name).not.toContain(SECRET)
    }
  } finally {
    handle.dispose()
    for (const file of files) rmSync(file, { force: true })
  }
})

describe('the browser tools', () => {
  /** What a turn declares of them before its conversation has used the browser. */
  const FIRST = ['browser_use', 'browser_navigate', 'browser_snapshot']

  /** A browser that answers every action, but for pages that do not load. */
  function browser() {
    const actions: string[] = []
    const host: BrowserHost = {
      async invoke(_agentId, action, args) {
        actions.push(action)
        if (args.url === 'https://down.example.com') throw new Error('The page did not load')
        return [{ type: 'text', text: `${action} done` }]
      },
      async use() {
        return { text: 'You already work there.', switched: false, approved: false }
      },
    }
    return { host, actions }
  }

  const browserTools = (names: readonly string[]) => names.filter((name) => /^browser_/.test(name))

  /** One turn of these steps: the tools each of its requests declared to the model. */
  async function turn(
    handle: Awaited<ReturnType<ReturnType<typeof setup>['open']>>,
    steps: Parameters<ReturnType<typeof createFauxCore>['setResponses']>[0],
  ): Promise<string[][]> {
    const declared: string[][] = []
    const faux = createFauxCore({ provider: 'faux', models: [{ id: 'm', contextWindow: 200_000 }] })
    faux.setResponses(steps)
    handle.session.agent.streamFunction = (_model, context, options) => {
      declared.push(getCurrentTools(context.messages).map((tool) => tool.name))
      return faux.streamSimple(faux.getModel(), context, options)
    }
    try {
      await handle.session.prompt('Have a look')
      await handle.session.agent.waitForIdle()
    } finally {
      handle.dispose()
    }
    return declared
  }

  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' })
  const done = fauxAssistantMessage(fauxText('Done.'))

  test('a conversation that has not used its browser declares what opens and reads a page', async () => {
    const { open, conversation } = setup()
    const { host } = browser()
    const handle = await open(conversation, { browserHost: host, mcpTools: [] })
    try {
      expect(browserTools(handle.session.getActiveToolNames())).toEqual(FIRST)
      // They are there for a script, and no search is offered for them.
      expect(browserTools(handle.session.getAllTools().map((tool) => tool.name))).toHaveLength(20)
      expect(handle.session.getActiveToolNames()).not.toContain('tool_search')
      expect(handle.session.systemPrompt).toContain('# Browser')
    } finally {
      handle.dispose()
    }
    // Connections still wait for a search beside them.
    const withDocs = await open(conversation, { browserHost: host })
    try {
      expect(withDocs.session.getActiveToolNames()).toContain('tool_search')
      expect(browserTools(withDocs.session.getActiveToolNames())).toEqual(FIRST)
    } finally {
      withDocs.dispose()
    }
  })

  test('the first call brings the rest, for the next request and for the turns after', async () => {
    const { open, conversation } = setup()
    const { host, actions } = browser()
    const first = await turn(await open(conversation, { browserHost: host }), [
      call('browser_navigate', { url: 'https://example.com' }),
      call('browser_click', { ref: 'e5' }),
      done,
    ])
    expect(actions).toEqual(['navigate', 'click'])
    expect(first).toHaveLength(3)
    expect(browserTools(first[0] ?? [])).toEqual(FIRST)
    expect(browserTools(first[1] ?? [])).toHaveLength(20)
    // Added at the end: what was declared before stays as it was.
    expect(first[1]?.slice(0, first[0]?.length)).toEqual(first[0])
    expect(first[2]).toEqual(first[1])

    const [next] = await turn(await open(conversation, { browserHost: host }), [done])
    expect(next).toEqual(first[2])
  })

  test('a page that did not load brings them too, and so does a script’s call', async () => {
    const failed = setup()
    const { host } = browser()
    const after = await turn(await failed.open(failed.conversation, { browserHost: host }), [
      call('browser_navigate', { url: 'https://down.example.com' }),
      done,
    ])
    expect(browserTools(after[1] ?? [])).toHaveLength(20)
    const [afterFailure] = await turn(
      await failed.open(failed.conversation, { browserHost: host }),
      [done],
    )
    expect(afterFailure).toEqual(after[1])

    // A script reaches every one of them, declared or not.
    const scripted = setup()
    const { host: other, actions } = browser()
    const ran = await turn(await scripted.open(scripted.conversation, { browserHost: other }), [
      call('codemode', {
        code: 'await tools.browser_tabs({ op: "list" })\nreturn await tools.browser_text({})',
      }),
      done,
    ])
    expect(actions).toEqual(['tabs', 'text'])
    expect(browserTools(ran[0] ?? [])).toEqual(FIRST)
    expect(browserTools(ran[1] ?? [])).toHaveLength(20)
    const [afterScript] = await turn(
      await scripted.open(scripted.conversation, { browserHost: other }),
      [done],
    )
    expect(afterScript).toEqual(ran[1])
  })

  test('a call to one that still waits is refused, and brings them for the next try', async () => {
    const { open, conversation } = setup()
    const { host, actions } = browser()
    const requests = await turn(await open(conversation, { browserHost: host }), [
      call('browser_tabs', { op: 'list' }),
      call('browser_tabs', { op: 'list' }),
      done,
    ])
    expect(browserTools(requests[0] ?? [])).toEqual(FIRST)
    expect(browserTools(requests[1] ?? [])).toHaveLength(20)
    expect(actions).toEqual(['tabs'])
  })

  test('other work leaves them waiting', async () => {
    const { open, conversation } = setup()
    const { host } = browser()
    const requests = await turn(await open(conversation, { browserHost: host }), [
      call('bash', { command: 'echo hello' }),
      call('codemode', { code: 'return (await tools.read({ path: "report.md" })).length' }),
      done,
    ])
    expect(requests).toHaveLength(3)
    for (const declared of requests) expect(browserTools(declared)).toEqual(FIRST)
  })

  test('they stay when the call is summarized, and wait again when it is edited away', async () => {
    const { open, conversation, agentDir, teamDir } = setup()
    const { host } = browser()
    await turn(await open(conversation, { browserHost: host }), [done])
    await turn(await open(conversation, { browserHost: host }), [
      call('browser_navigate', { url: 'https://example.com' }),
      done,
    ])
    const sessions = join(agentDir, 'sessions')
    const read = () =>
      SessionManager.open(join(sessions, `${conversation.id}.jsonl`), sessions, teamDir)
    const summarized = read()
    const kept = summarized.appendMessage({ role: 'user', content: 'And now?', timestamp: 1 })
    summarized.appendCompaction('The user had a page looked at.', kept, 9_000)
    const [after] = await turn(await open(conversation, { browserHost: host }), [done])
    expect(browserTools(after ?? [])).toHaveLength(20)

    // As the chat does when a message is edited: the file goes on from before it.
    const edited = read()
    const branch = edited.getBranch()
    const asked = branch.filter(
      (entry) => entry.type === 'message' && entry.message.role === 'user',
    )
    const before = branch[branch.indexOf(asked[1] as (typeof branch)[number]) - 1]
    edited.branch(before?.id as string)
    edited.appendCustomEntry('bazilion.truncate', { keep: 2 })
    const [again] = await turn(await open(conversation, { browserHost: host }), [done])
    expect(browserTools(again ?? [])).toEqual(FIRST)
  })

  test('a search looks among the connections’ tools alone', async () => {
    const { open, conversation } = setup()
    const { host } = browser()
    const requests = await turn(await open(conversation, { browserHost: host }), [
      call('tool_search', { query: 'read the text of a page, click a link, search pages' }),
      done,
    ])
    const loaded = (requests[1] ?? []).filter((name) => !requests[0]?.includes(name))
    expect(loaded.sort()).toEqual(['mcp__docs__lookup', 'mcp__docs__search'])
  })

  test('the context report counts those the next turn would declare', async () => {
    const { open, conversation, paths, agentDir, teamDir } = setup()
    const { host } = browser()
    const described = (branch?: Parameters<typeof describeTurn>[1]) =>
      describeTurn(
        {
          agent: agentIn(agentDir, teamDir),
          paths,
          env: { BAZILION_BASH_SANDBOX: 'off', BAZILION_BASH_APPROVAL: 'off' },
          memory,
          browserHost: host,
        },
        branch,
      ).tools.map((tool) => tool.name)
    expect(browserTools(described())).toEqual(FIRST)
    expect(described()).not.toContain('tool_search')

    await turn(await open(conversation, { browserHost: host }), [
      call('browser_navigate', { url: 'https://example.com' }),
      done,
    ])
    const handle = await open(conversation, { browserHost: host })
    try {
      const branch = handle.session.sessionManager.getBranch()
      expect(browserTools(described(branch))).toHaveLength(20)
    } finally {
      handle.dispose()
    }
  })
})

describe('the tools a search loads', () => {
  /**
   * A connection's tool whose schema shares its definitions: a few kilobytes as JSON, larger than
   * any window once each reference is written out (as OpenAI does), which is also never built.
   */
  const parts: Record<string, unknown> = {
    Part0: { type: 'string', description: 'A line of the outline.' },
  }
  for (let level = 1; level <= 24; level++)
    parts[`Part${level}`] = {
      type: 'object',
      properties: {
        first: { $ref: `#/$defs/Part${level - 1}` },
        second: { $ref: `#/$defs/Part${level - 1}` },
      },
    }
  const outline: InjectedMcpTool = {
    toolName: 'mcp__docs__outline',
    serverId: 'server-docs',
    serverName: 'docs',
    rawName: 'outline',
    description: 'The docs outline tool: outline pages of the product documentation',
    inputSchema: {
      type: 'object',
      properties: { outline: { $ref: '#/$defs/Part24' } },
      $defs: parts,
    },
  }
  const docsName = (name: string) => name.startsWith('mcp__docs__')

  /** The requests of one prompt on an open session: the tools each declared, and its messages. */
  async function prompt(
    session: Awaited<ReturnType<ReturnType<typeof setup>['open']>>['session'],
    steps: Parameters<ReturnType<typeof createFauxCore>['setResponses']>[0],
    text = 'Find the docs',
  ) {
    const requests: { tools: string[]; messages: unknown[] }[] = []
    const faux = createFauxCore({ provider: 'faux', models: [{ id: 'm', contextWindow: 200_000 }] })
    faux.setResponses(steps)
    session.agent.streamFunction = (_model, context, options) => {
      requests.push({
        tools: getCurrentTools(context.messages).map((tool) => tool.name),
        messages: [...context.messages],
      })
      return faux.streamSimple(faux.getModel(), context, options)
    }
    await session.prompt(text)
    await session.agent.waitForIdle()
    return requests
  }
  const search = fauxAssistantMessage(
    [fauxToolCall('tool_search', { query: 'outline lookup search pages of the documentation' })],
    { stopReason: 'toolUse' },
  )
  const done = fauxAssistantMessage(fauxText('Done.'))
  const searchAnswer = (messages: unknown[]) =>
    (
      messages as {
        role?: string
        toolName?: string
        content?: { text?: string }[]
        details?: unknown
      }[]
    )
      .filter((message) => message.role === 'toolResult' && message.toolName === 'tool_search')
      .at(-1)

  test('load only what fits before the next compaction; the rest is named, for a script', async () => {
    const { open, conversation } = setup()
    const handle = await open(conversation, { mcpTools: [...docsTools, outline] })
    try {
      const requests = await prompt(handle.session, [search, done])
      const loaded = (requests[1]?.tools ?? []).filter(docsName).sort()
      expect(loaded).toEqual(['mcp__docs__lookup', 'mcp__docs__search'])
      const answer = searchAnswer(requests[1]?.messages ?? [])
      const text = answer?.content?.map((part) => part.text ?? '').join('') ?? ''
      expect(text).toContain('Loaded 2 tools')
      expect(text).toMatch(/Found, but not loaded: its declaration does not fit/)
      expect(text).toMatch(/- mcp__docs__outline \(about [\d,]+ tokens\): The docs outline tool/)
      expect(text).toContain('`codemode` script')
      expect(answer?.details).toMatchObject({
        loaded: expect.arrayContaining(['mcp__docs__lookup', 'mcp__docs__search']),
        tooLarge: ['mcp__docs__outline'],
      })
    } finally {
      handle.dispose()
    }
  })

  test('a compaction during a turn takes away what the searches before it loaded', async () => {
    const { open, conversation } = setup()
    const handle = await open(conversation)
    try {
      // Enough before the search for a compaction to summarize.
      await prompt(handle.session, [fauxAssistantMessage(fauxText('x'.repeat(120_000)))], 'Begin')
      await prompt(handle.session, [search, done])
      const faux = createFauxCore({
        provider: 'faux',
        models: [{ id: 'm', contextWindow: 200_000 }],
      })
      faux.setResponses([fauxAssistantMessage(fauxText('The user had the docs searched.'))])
      handle.session.agent.streamFunction = (_model, context, options) =>
        faux.streamSimple(faux.getModel(), context, options)
      await handle.session.compact()
      const [after] = await prompt(handle.session, [done], 'And now?')
      expect((after?.tools ?? []).filter(docsName)).toEqual([])
      // Searched again, they are there again.
      const again = await prompt(handle.session, [search, done])
      expect((again[1]?.tools ?? []).filter(docsName).sort()).toEqual([
        'mcp__docs__lookup',
        'mcp__docs__search',
      ])
    } finally {
      handle.dispose()
    }
  })

  test('a turn after a compaction declares none of them, even of a search it kept', async () => {
    const { open, conversation, agentDir, teamDir } = setup()
    const first = await open(conversation)
    try {
      expect((await prompt(first.session, [search, done]))[1]?.tools.filter(docsName)).toHaveLength(
        2,
      )
    } finally {
      first.dispose()
    }
    const sessions = join(agentDir, 'sessions')
    const file = SessionManager.open(join(sessions, `${conversation.id}.jsonl`), sessions, teamDir)
    // It keeps the whole turn, the search with it.
    const asked = file.getBranch().find((entry) => entry.type === 'message')
    file.appendCompaction('The user had the docs searched.', asked?.id as string, 9_000)
    const next = await open(conversation)
    try {
      const [request] = await prompt(next.session, [done], 'And now?')
      expect((request?.tools ?? []).filter(docsName)).toEqual([])
    } finally {
      next.dispose()
    }
  })
})
