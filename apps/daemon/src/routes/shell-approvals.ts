import type {
  CommandApprovalDecisionRequest,
  CommandApprovalDecisionResponse,
  ListCommandApprovalsResponse,
} from '@bazilion/api-types'
import { checkRulePrefix } from '../core/command-rules.ts'
import { commandRuleRepo } from '../core/index.ts'
import { commandApprovalRegistry } from '../lib/bash-approval.ts'
import { getCtx } from '../lib/ctx.ts'
import { stopAsking } from '../lib/mcp/settings.ts'
import { jsonBody, newRouter, routeAgentRef } from './http.ts'

/** The commands and tools that wait to be allowed: kept in the home until answered (BAZ-161). */
export const shellApprovalsRouter = newRouter()

/** Those waiting: of one Agent (id, prefix or name), or of every Agent. */
shellApprovalsRouter.get('/', (c) => {
  const ref = c.req.query('agentId')?.trim()
  const body: ListCommandApprovalsResponse = {
    approvals: commandApprovalRegistry.list(ref ? routeAgentRef(ref).id : undefined),
  }
  return c.json(body)
})

shellApprovalsRouter.post('/:id', async (c) => {
  const body = await jsonBody<CommandApprovalDecisionRequest>(c)
  const decision = body?.decision
  if (decision !== 'allow' && decision !== 'deny') {
    return c.json({ error: 'body must be {"decision":"allow"|"deny"}' }, 400)
  }
  // Always: what it keeps is kept first, so a refused one allows nothing.
  const remember = body?.remember
  if (remember !== undefined && (typeof remember !== 'object' || remember === null)) {
    return c.json({ error: 'remember must be {"prefix": "..."} or {"tool": true}' }, 400)
  }
  if (remember) {
    const pending = commandApprovalRegistry.get(c.req.param('id'))
    if (!pending) return c.json({ error: 'no pending shell approval with this id' }, 404)
    if ('tool' in remember) {
      // An MCP tool asks no more, for every Agent: the same choice as under Setup → Accounts and apps.
      if (decision !== 'allow' || !pending.mcpTool || remember.tool !== true) {
        return c.json({ error: 'only an allowed MCP tool can stop asking' }, 400)
      }
      const { db, authToken } = getCtx()
      stopAsking(db, authToken, pending.mcpTool.serverId, pending.mcpTool.name)
    } else {
      if (decision !== 'allow' || pending.tool) {
        return c.json({ error: 'only an allowed shell command can be remembered' }, 400)
      }
      let prefix: string
      try {
        prefix = checkRulePrefix(String(remember.prefix ?? ''), pending.command)
      } catch (error) {
        return c.json({ error: (error as Error).message }, 400)
      }
      commandRuleRepo.add(getCtx().db, pending.agentId, prefix)
    }
  }
  const approval = commandApprovalRegistry.respond(c.req.param('id'), decision, {
    always: remember !== undefined && 'tool' in remember,
  })
  if (!approval) return c.json({ error: 'no pending shell approval with this id' }, 404)
  const response: CommandApprovalDecisionResponse = { approval }
  return c.json(response)
})
