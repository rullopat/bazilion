// /api/mcp-servers — CRUD + connection test for MCP servers.
//
// Servers are configured globally: every enabled server's tools are offered to every Agent turn,
// namespaced `mcp__<name>__<tool>`. The bearer token for HTTP transports is write-only — it's
// stored in the encrypted secrets table under `MCP_TOKEN_<id>` and never returned. Any mutation
// closes the live connection so the next use reconnects with the new configuration.

import type {
  McpCheckRequest,
  McpCheckResponse,
  McpServer,
  McpServerInput,
  McpSignInRequest,
  McpToolInfo,
  McpTransport,
} from '@bazilion/api-types'
import type { BazilionDb } from '../core/db/client.ts'
import { mcpServerRepo, openSecrets } from '../core/index.ts'
import { getCtx } from '../lib/ctx.ts'
import { closeMcpConnection } from '../lib/mcp/pool.ts'
import { mcpConnectOptions, mcpTokenSecretKey } from '../lib/mcp/resolve.ts'
import {
  askChoices,
  looksOutward,
  removeServerSettings,
  serverEnvNames,
  setAskChoices,
  setServerEnv,
  toolAsks,
  validEnvName,
} from '../lib/mcp/settings.ts'
import { checkMcp, forgetMcpStatus, mcpStatus, signInMcp } from '../lib/mcp/status.ts'
import { jsonBody, newRouter } from './http.ts'

export const mcpRouter = newRouter()

const TRANSPORTS = new Set<McpTransport>(['stdio', 'http'])

/** A server as the API shows it: how it is, its variables' names, which tools ask first. */
function shown(server: McpServer): McpServer {
  const { db, authToken } = getCtx()
  const status = mcpStatus(server.id)
  return {
    ...server,
    ...(status ? { status } : {}),
    envNames: serverEnvNames(db, authToken, server.id),
    ask: askChoices(db, authToken, server.id),
  }
}

/** What is wrong with the variables or the ask choices of an input, or null. */
function validateSettings(
  input: Pick<McpServerInput, 'env' | 'ask'>,
  transport: McpTransport,
): string | null {
  if (input.env !== undefined) {
    if (transport !== 'stdio')
      return 'env is for stdio servers; an http server takes a bearer token'
    if (!input.env || typeof input.env !== 'object' || Array.isArray(input.env))
      return 'env must be an object of variable names to values (or null to remove one)'
    for (const [name, value] of Object.entries(input.env)) {
      if (!validEnvName(name)) return `env: ${name} is not a variable name`
      if (value !== null && typeof value !== 'string')
        return `env: ${name} must be a string or null`
    }
  }
  if (input.ask !== undefined && input.ask !== null) {
    if (
      typeof input.ask !== 'object' ||
      Array.isArray(input.ask) ||
      !Object.values(input.ask).every((asks) => typeof asks === 'boolean')
    )
      return 'ask must map tool names to true (asks first) or false (never asks), or be null'
  }
  return null
}

function applySettings(id: string, input: Pick<McpServerInput, 'env' | 'ask'>): void {
  const { db, authToken } = getCtx()
  if (input.env) setServerEnv(db, authToken, id, input.env)
  if (input.ask !== undefined) setAskChoices(db, authToken, id, input.ask)
}

function validate(input: McpServerInput): string | null {
  // Restrict to [a-zA-Z0-9_] so the name IS its tool namespace. Allowing `-`
  // would let `foo-bar` and `foo_bar` both sanitize to `foo_bar`, colliding
  // their `mcp__foo_bar__*` tool names.
  if (!input.name || !/^[a-zA-Z0-9_]+$/.test(input.name)) {
    return 'name is required and must match [a-zA-Z0-9_]+ (letters, digits, underscore)'
  }
  if (!TRANSPORTS.has(input.transport)) return 'transport must be stdio or http'
  if (input.transport === 'stdio') {
    if (!input.command) return 'stdio transport requires a command'
  } else {
    if (!input.url) return 'http transport requires a url'
    try {
      const url = new URL(input.url)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash)
        return 'http requires an HTTP(S) endpoint without embedded credentials or fragment'
    } catch {
      return 'http requires a valid endpoint URL'
    }
  }
  return null
}

mcpRouter.get('/', (c) => {
  const { db } = getCtx()
  return c.json({ servers: mcpServerRepo.list(db).map(shown) })
})

mcpRouter.post('/', async (c) => {
  const body = (await jsonBody<McpServerInput>(c)) as McpServerInput | null
  if (!body) return c.json({ error: 'invalid JSON body' }, 400)
  const err = validate(body) ?? validateSettings(body, body.transport)
  if (err) return c.json({ error: err }, 400)
  const { db, authToken } = getCtx()
  if (mcpServerRepo.getByName(db, body.name)) {
    return c.json({ error: `an MCP server named "${body.name}" already exists` }, 409)
  }
  const hasAuth = typeof body.authToken === 'string' && body.authToken.length > 0
  const server = mcpServerRepo.insert(db, {
    name: body.name,
    transport: body.transport,
    command: body.command ?? null,
    args: body.args ?? [],
    url: body.url ?? null,
    hasAuth,
    enabled: body.enabled,
  })
  if (hasAuth) {
    openSecrets(db, authToken).set(mcpTokenSecretKey(server.id), body.authToken as string)
  }
  applySettings(server.id, body)
  return c.json({ server: shown(server) }, 201)
})

/** A server by its id or its name, which is unique: `bazilion mcp test github`. */
function serverByRef(db: BazilionDb, ref: string): McpServer | null {
  return mcpServerRepo.get(db, ref) ?? mcpServerRepo.getByName(db, ref)
}

mcpRouter.get('/:id', (c) => {
  const { db } = getCtx()
  const server = serverByRef(db, c.req.param('id'))
  if (!server) return c.json({ error: 'MCP server not found' }, 404)
  return c.json({ server: shown(server) })
})

mcpRouter.patch('/:id', async (c) => {
  const body = await jsonBody<McpServerInput>(c)
  if (!body) return c.json({ error: 'invalid JSON body' }, 400)
  const { db, authToken } = getCtx()
  const existing = serverByRef(db, c.req.param('id'))
  if (!existing) return c.json({ error: 'MCP server not found' }, 404)
  const id = existing.id

  // Name/transport changes still need to satisfy the same invariants.
  const merged: McpServerInput = {
    name: body.name ?? existing.name,
    transport: body.transport ?? existing.transport,
    command: body.command !== undefined ? body.command : existing.command,
    args: body.args ?? existing.args,
    url: body.url !== undefined ? body.url : existing.url,
  }
  const err = validate(merged) ?? validateSettings(body, merged.transport)
  if (err) return c.json({ error: err }, 400)
  if (merged.name !== existing.name && mcpServerRepo.getByName(db, merged.name)) {
    return c.json({ error: `an MCP server named "${merged.name}" already exists` }, 409)
  }

  const secrets = openSecrets(db, authToken)
  let hasAuth: boolean | undefined
  if (body.authToken === null) {
    secrets.remove(mcpTokenSecretKey(id))
    hasAuth = false
  } else if (typeof body.authToken === 'string' && body.authToken.length > 0) {
    secrets.set(mcpTokenSecretKey(id), body.authToken)
    hasAuth = true
  }

  const server = mcpServerRepo.update(db, id, {
    name: merged.name,
    transport: merged.transport,
    command: merged.command,
    args: merged.args,
    url: merged.url,
    enabled: body.enabled,
    hasAuth,
  })
  if (!server) return c.json({ error: 'MCP server not found' }, 404)
  applySettings(id, body)
  // Choosing which tools ask first changes nothing about how it runs.
  if (Object.keys(body).some((key) => key !== 'ask')) {
    // Config changed — drop the cached connection so the next turn reconnects.
    await closeMcpConnection(id)
    forgetMcpStatus(id)
  }
  return c.json({ server: shown(server) })
})

mcpRouter.delete('/:id', async (c) => {
  const { db, authToken } = getCtx()
  const found = serverByRef(db, c.req.param('id'))
  if (!found) return c.json({ error: 'MCP server not found' }, 404)
  const id = found.id
  await closeMcpConnection(id)
  forgetMcpStatus(id)
  openSecrets(db, authToken).remove(mcpTokenSecretKey(id))
  removeServerSettings(db, authToken, id)
  mcpServerRepo.remove(db, id)
  return c.body(null, 204)
})

/** How a server is now, with its tools: which ask first, by the owner's choice or by default. */
async function check(server: McpServer, signedIn = false): Promise<McpCheckResponse> {
  const { db, authToken } = getCtx()
  const connect = () => mcpConnectOptions(db, authToken, server)
  const { status, tools = [] } = await checkMcp(server, connect, signedIn)
  const chosen = askChoices(db, authToken, server.id)
  return {
    server: { ...shown(server), status },
    tools: tools.map(
      (tool): McpToolInfo => ({
        name: tool.rawName,
        description: tool.description,
        asks: toolAsks(chosen, tool.rawName),
        asksByDefault: looksOutward(tool.rawName),
      }),
    ),
  }
}

// How it is, on the connection it has: what its page asks when it opens, and while it waits for a
// sign-in, which would be lost with the connection.
mcpRouter.post('/:id/check', async (c) => {
  const server = serverByRef(getCtx().db, c.req.param('id'))
  if (!server) return c.json({ error: 'MCP server not found' }, 404)
  const body = await jsonBody<McpCheckRequest>(c)
  return c.json(await check(server, body?.signedIn === true))
})

// The same on a new connection: what changed outside Bazilion is read again.
mcpRouter.post('/:id/test', async (c) => {
  const server = serverByRef(getCtx().db, c.req.param('id'))
  if (!server) return c.json({ error: 'MCP server not found' }, 404)
  await closeMcpConnection(server.id)
  return c.json(await check(server))
})

// Sign in again, the server's own way: what the owner opens, and the code to enter there.
mcpRouter.post('/:id/sign-in', async (c) => {
  const { db, authToken } = getCtx()
  const server = serverByRef(db, c.req.param('id'))
  if (!server) return c.json({ error: 'MCP server not found' }, 404)
  const body = await jsonBody<McpSignInRequest>(c)
  return c.json(
    await signInMcp(server, () => mcpConnectOptions(db, authToken, server), {
      ...(typeof body?.email === 'string' ? { email: body.email } : {}),
    }),
  )
})
