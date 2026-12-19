import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CommandApproval, McpServer } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { mcpHttpFixture } from '../fixtures/mcp-http.ts'

let home: string
const saved: Record<string, string | undefined> = {}
const fixtures: Awaited<ReturnType<typeof mcpHttpFixture>>[] = []
beforeEach(() => {
  for (const key of ['BAZILION_HOME', 'BAZILION_SCHEDULER', 'BAZILION_TOKEN', 'COPIED_BOOTSTRAP'])
    saved[key] = process.env[key]
  home = mkdtempSync(join(tmpdir(), 'baz-mcp-route-'))
  process.env.BAZILION_HOME = home
  process.env.BAZILION_SCHEDULER = 'off'
  vi.resetModules()
})
afterEach(async () => {
  const { shutdownResources } = await import('../../src/lib/resources.ts')
  await shutdownResources()
  for (const f of fixtures.splice(0)) await f.close()
  const { getCtx } = await import('../../src/lib/ctx.ts')
  getCtx().db.close()
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(home, { recursive: true, force: true })
  vi.resetModules()
})
async function router() {
  return (await import('../../src/routes/mcp.ts')).mcpRouter
}
async function post(body: unknown) {
  return (await router()).request('/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}
async function patch(id: string, body: unknown) {
  return (await router()).request(`/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}
async function httpServer(name = 'fixture') {
  const f = await mcpHttpFixture()
  fixtures.push(f)
  const res = await post({ name, transport: 'http', url: f.url, authToken: 'PRIVATE_MCP_TOKEN' })
  expect(res.status).toBe(201)
  return { f, server: ((await res.json()) as { server: McpServer }).server }
}
async function turn() {
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const { resolveMcpForTurn } = await import('../../src/lib/mcp/resolve.ts')
  const ctx = getCtx()
  return resolveMcpForTurn(ctx.db, ctx.authToken)
}

test('the bearer token is write-only, and /test connects afresh with it', async () => {
  const { f, server } = await httpServer()
  expect(server.hasAuthToken).toBe(true)
  expect(JSON.stringify(server)).not.toContain('PRIVATE_MCP_TOKEN')
  const r = await router()
  expect(await (await r.request('/')).text()).not.toContain('PRIVATE_MCP_TOKEN')
  expect(f.requests).toEqual([]) // Saving a server never connects to it.
  const tested = await r.request(`/${server.id}/test`, { method: 'POST' })
  expect(tested.status).toBe(200)
  expect(await tested.json()).toMatchObject({ ok: true, tools: [{ name: 'foo' }] })
  expect(f.requests[0]?.authorization).toBe('Bearer PRIVATE_MCP_TOKEN')
})

test('/test reports why a server cannot start', async () => {
  const created = await post({ name: 'missing', transport: 'stdio', command: '/nonexistent/mcp' })
  const { server } = (await created.json()) as { server: McpServer }
  const tested = await (await router()).request(`/${server.id}/test`, { method: 'POST' })
  expect(tested.status).toBe(502)
  expect(((await tested.json()) as { error: string }).error).toMatch(
    // Windows says so in its own words.
    /failed to start: [\s\S]*(ENOENT|cannot find the path)/,
  )
})

test('disabling or deleting a server stops a running turn from calling it', async () => {
  const { f, server } = await httpServer()
  const admitted = await turn()
  expect(admitted?.tools).toHaveLength(1)
  expect((await patch(server.id, { enabled: false })).status).toBe(200)
  await expect(admitted?.host.invoke(server.id, 'foo', {})).rejects.toThrow(/disabled or removed/)
  expect(await turn()).toBeNull()
  expect((await (await router()).request(`/${server.id}`, { method: 'DELETE' })).status).toBe(204)
  await expect(admitted?.host.invoke(server.id, 'foo', {})).rejects.toThrow(/disabled or removed/)
  expect(f.requests.filter((q) => q.method === 'tools/call')).toEqual([])
})

test('a rotated token reaches the server on the next connection', async () => {
  const { f, server } = await httpServer()
  await (await turn())?.host.invoke(server.id, 'foo', {})
  await patch(server.id, { authToken: 'NEW_MCP_TOKEN' })
  await (await turn())?.host.invoke(server.id, 'foo', {})
  expect(f.requests.filter((q) => q.method === 'tools/call').map((q) => q.authorization)).toEqual([
    'Bearer PRIVATE_MCP_TOKEN',
    'Bearer NEW_MCP_TOKEN',
  ])
})

test('a repeated tool name keeps the first server’s tool, not neither', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const first = await httpServer('a')
  await first.f.changeTools([{ name: 'bar__foo', inputSchema: { type: 'object' } }])
  const second = await httpServer('a__bar')
  const admitted = await turn()
  expect(admitted?.tools.map((tool) => [tool.toolName, tool.serverId])).toEqual([
    ['mcp__a__bar__foo', first.server.id],
  ])
  await expect(admitted?.host.invoke(second.server.id, 'foo', {})).rejects.toThrow(
    /not available in this turn/,
  )
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('repeats a name'))
})

test('a server that never answers delays a turn by the discovery deadline only', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await post({
      name: 'silent',
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
    })
    const { f, server } = await httpServer()
    const { resources } = await import('../../src/lib/resources.ts')
    const pending = turn()
    // The answering server's tool list is in before the deadline passes.
    await vi.waitFor(() => {
      expect(f.requests.some((q) => q.method === 'tools/list')).toBe(true)
      expect(resources().mcp.get(server.id)?.tools).toHaveLength(1)
    })
    await vi.advanceTimersByTimeAsync(10_000)
    const admitted = await pending
    expect(admitted?.tools.map((tool) => tool.serverId)).toEqual([server.id])
    expect(warn).toHaveBeenCalledWith('mcp: server silent is unavailable: no answer within 10 s')
  } finally {
    vi.useRealTimers()
  }
})

test('a stdio server gets provider keys but never Bazilion’s own credentials', async () => {
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const { openSecrets } = await import('../../src/core/index.ts')
  const ctx = getCtx()
  const secrets = openSecrets(ctx.db, ctx.authToken)
  secrets.set('ANTHROPIC_API_KEY', 'provider-key')
  secrets.set('OPENAI_CODEX_OAUTH', '{"refresh":"r","access":"a","expires":1}')
  secrets.set('BAZILION_TELEGRAM_BOT_TOKEN', '123:bot')
  await httpServer() // stores an MCP_TOKEN_<id> secret
  process.env.BAZILION_TOKEN = 'cli-bearer'
  process.env.COPIED_BOOTSTRAP = ctx.authToken
  const created = await post({
    name: 'local',
    transport: 'stdio',
    command: process.execPath,
    args: [fileURLToPath(new URL('../fixtures/mcp-stdio.mjs', import.meta.url))],
  })
  const { server } = (await created.json()) as { server: McpServer }
  const parts = await (await turn())?.host.invoke(server.id, 'foo', {})
  const { keys } = JSON.parse(parts?.[0]?.type === 'text' ? parts[0].text : '{}') as {
    keys: string[]
  }
  expect(keys).toContain('ANTHROPIC_API_KEY')
  for (const internal of [
    'OPENAI_CODEX_OAUTH',
    'BAZILION_TELEGRAM_BOT_TOKEN',
    'BAZILION_TOKEN',
    'COPIED_BOOTSTRAP',
  ])
    expect(keys).not.toContain(internal)
  expect(keys.filter((key) => key.startsWith('MCP_TOKEN_'))).toEqual([])
})

test.each([
  'file:///tmp/mcp',
  'https://user:password@example.invalid/mcp',
  'https://example.invalid/mcp#fragment',
])('refuses unsafe endpoint %s without connecting', async (url) => {
  expect((await post({ name: 'bad', transport: 'http', url })).status).toBe(400)
})

test('only stdio and http transports can be saved', async () => {
  const res = await post({ name: 'legacy', transport: 'sse', url: 'https://example.invalid/sse' })
  expect(res.status).toBe(400)
  expect(await res.text()).toContain('transport must be stdio or http')
})

test('a stdio server’s own variables are write-only and reach that server only', async () => {
  const fixture = fileURLToPath(new URL('../fixtures/mcp-stdio.mjs', import.meta.url))
  const created = await post({
    name: 'withenv',
    transport: 'stdio',
    command: process.execPath,
    args: [fixture],
    env: { MCP_FIXTURE_SECRET: 'PRIVATE_SERVER_VALUE' },
  })
  expect(created.status).toBe(201)
  const { server } = (await created.json()) as { server: McpServer }
  expect(server.envNames).toEqual(['MCP_FIXTURE_SECRET'])
  expect(JSON.stringify(server)).not.toContain('PRIVATE_SERVER_VALUE')
  const resolved = await turn()
  const out = await resolved?.host.invoke(server.id, 'foo', {})
  expect(JSON.stringify(out)).toContain('PRIVATE_SERVER_VALUE')
  // No Agent environment, nor another server's, carries it.
  const { toolEnvironment } = await import('../../src/runtime/shell/security.ts')
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const { mergeSecretsIntoEnv } = await import('../../src/core/index.ts')
  const ctx = getCtx()
  expect(
    JSON.stringify(toolEnvironment(mergeSecretsIntoEnv(ctx.db, ctx.authToken), ctx.authToken)),
  ).not.toContain('PRIVATE_SERVER_VALUE')
  // Removing it takes it away.
  await patch(server.id, { env: { MCP_FIXTURE_SECRET: null } })
  const again = (await (await (await router()).request(`/${server.id}`)).json()) as {
    server: McpServer
  }
  expect(again.server.envNames).toEqual([])
})

test('a tool that asks first runs only once the operator allows it', async () => {
  const { f, server } = await httpServer()
  expect(server.ask).toEqual({})
  await patch(server.id, { ask: { foo: true } })
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const { resolveMcpForTurn } = await import('../../src/lib/mcp/resolve.ts')
  const ctx = getCtx()

  // Without a way to ask, it is refused.
  const unattended = await resolveMcpForTurn(ctx.db, ctx.authToken)
  expect(unattended?.tools[0]?.ask).toBe(true)
  await expect(unattended?.host.invoke(server.id, 'foo', {})).rejects.toThrow('approval')

  const decide = (status: 'allowed' | 'denied') =>
    resolveMcpForTurn(ctx.db, ctx.authToken, undefined, (request) => {
      const approval = {
        id: 'a',
        turnId: 't',
        toolCallId: request.toolCallId,
        agentId: 'x',
        teamId: 'y',
        command: request.command,
        risks: [],
        tool: request.tool,
        status: 'pending' as const,
        createdAt: 0,
        expiresAt: 0,
      }
      return { approval, settled: Promise.resolve({ ...approval, status }) }
    })
  const seen: string[] = []
  const denied = await decide('denied')
  await expect(
    denied?.host.invoke(server.id, 'foo', {}, { onApproval: (a) => seen.push(a.status) }),
  ).rejects.toThrow('was not approved')
  const allowed = await decide('allowed')
  await expect(allowed?.host.invoke(server.id, 'foo', {})).resolves.toBeDefined()
  expect(seen).toEqual(['pending', 'denied'])
  // The worker that asked is gone: an approval given after that sends nothing.
  const before = f.requests.length
  await expect(
    allowed?.host.invoke(server.id, 'foo', {}, { signal: AbortSignal.abort() }),
  ).rejects.toThrow()
  expect(f.requests.slice(before).map((request) => request.method)).not.toContain('tools/call')
})

test('Always on an approval: the tool asks no more, from the same turn’s next call on', async () => {
  const { server } = await httpServer()
  // A choice for a tool the server does not list yet stays as it was.
  await patch(server.id, { ask: { foo: true, later_tool: true } })
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const { resolveMcpForTurn } = await import('../../src/lib/mcp/resolve.ts')
  const { commandApprovalRegistry } = await import('../../src/lib/bash-approval.ts')
  const { shellApprovalsRouter } = await import('../../src/routes/shell-approvals.ts')
  const { askChoices } = await import('../../src/lib/mcp/settings.ts')
  const ctx = getCtx()
  const asked: string[] = []
  const mcp = await resolveMcpForTurn(ctx.db, ctx.authToken, undefined, (request) => {
    asked.push(request.mcpTool.name)
    return commandApprovalRegistry.begin({
      id: randomUUID(),
      turnId: 't',
      toolCallId: request.toolCallId,
      agentId: 'always-agent',
      teamId: 'y',
      command: request.command,
      risks: [],
      mode: 'interactive',
      tool: request.tool,
      mcpTool: request.mcpTool,
    })
  })
  const decide = (id: string, body: unknown) =>
    shellApprovalsRouter.request(`/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  const first = mcp?.host.invoke(server.id, 'foo', {})
  await vi.waitFor(() => expect(commandApprovalRegistry.list('always-agent')).toHaveLength(1))
  const [pending] = commandApprovalRegistry.list('always-agent')
  expect(pending?.mcpTool).toEqual({ serverId: server.id, name: 'foo' })
  // Always is for an allowed tool, and takes nothing but the tool or a command's prefix.
  expect(
    (await decide(pending?.id ?? '', { decision: 'deny', remember: { tool: true } })).status,
  ).toBe(400)
  expect((await decide(pending?.id ?? '', { decision: 'allow', remember: 'tool' })).status).toBe(
    400,
  )
  expect(askChoices(ctx.db, ctx.authToken, server.id)).toEqual({ foo: true, later_tool: true })

  const res = await decide(pending?.id ?? '', { decision: 'allow', remember: { tool: true } })
  expect(res.status).toBe(200)
  expect(((await res.json()) as { approval: CommandApproval }).approval).toMatchObject({
    status: 'allowed',
    always: true,
  })
  await expect(first).resolves.toBeDefined()
  expect(askChoices(ctx.db, ctx.authToken, server.id)).toEqual({ foo: false, later_tool: true })

  // The same turn's next call goes out without asking.
  await expect(mcp?.host.invoke(server.id, 'foo', {})).resolves.toBeDefined()
  expect(asked).toEqual(['foo'])
})
