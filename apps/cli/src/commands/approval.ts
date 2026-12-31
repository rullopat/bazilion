import type {
  Agent,
  CommandApproval,
  CommandApprovalDecisionRequest,
  CommandApprovalDecisionResponse,
  ListCommandApprovalsResponse,
  ListCommandRulesResponse,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { approvalLines, reviewLine } from '../approval-lines.ts'
import { createClient } from '../client.ts'
import {
  apiPath,
  jsonFlag,
  positional,
  printJson,
  printRows,
  terminalSafe,
} from '../command-helpers.ts'

type Client = ReturnType<typeof createClient>

/** The commands and MCP tool calls waiting for a decision: of one Agent, or of every Agent. */
async function waiting(client: Client, agent?: string): Promise<CommandApproval[]> {
  const query = agent ? `?agentId=${encodeURIComponent(agent)}` : ''
  const body = await client.get<ListCommandApprovalsResponse>(`/api/shell-approvals${query}`)
  return body.approvals
}

const GONE = 'it was decided elsewhere, or its turn was stopped (bazilion approval list)'

/** The waiting approval that an id, or the beginning of one, names. */
export function approvalNamed(approvals: CommandApproval[], ref: string): CommandApproval {
  const given = ref.trim()
  if (!given) throw new Error('Name an approval by its id, or the beginning of it')
  const exact = approvals.find((approval) => approval.id === given)
  if (exact) return exact
  const matches = approvals.filter((approval) => approval.id.startsWith(given))
  if (matches.length === 1) return matches[0] as CommandApproval
  if (matches.length === 0) throw new Error(`No approval ${given} is waiting: ${GONE}`)
  throw new Error(`${given} begins ${matches.length} waiting approvals: give more of the id`)
}

/**
 * What `allow` asks for: once, or from now on (Always). For a shell command Always keeps a rule
 * for the beginning the approval suggests, or for `prefix`; for an MCP tool, the tool asks no
 * more, for every Agent. The daemon checks the beginning against the command.
 */
export function allowRequest(
  approval: CommandApproval,
  options: { always?: boolean; prefix?: string },
): CommandApprovalDecisionRequest {
  if (options.prefix !== undefined) {
    if (approval.tool) throw new Error('--prefix is for a shell command; a tool takes --always')
    return { decision: 'allow', remember: { prefix: options.prefix } }
  }
  if (!options.always) return { decision: 'allow' }
  if (approval.mcpTool) return { decision: 'allow', remember: { tool: true } }
  if (approval.tool || !approval.suggestedRule)
    throw new Error(
      approval.tool
        ? 'This can only be allowed once'
        : 'This command can only be allowed once: a rule applies to a single simple command, not one joined to another or redirected',
    )
  return { decision: 'allow', remember: { prefix: approval.suggestedRule } }
}

/** How Always would answer it, for the listing; nothing when it can only be allowed once. */
function alwaysLine(approval: CommandApproval): string | undefined {
  if (approval.mcpTool)
    return `--always: ${terminalSafe(approval.mcpTool.name)} stops asking first, for every Agent`
  if (approval.tool || !approval.suggestedRule) return undefined
  return `--always: from now on, this Agent's commands that start with "${terminalSafe(approval.suggestedRule)}" run without asking (or --prefix <words>)`
}

const yourBrowser = (approval: CommandApproval) =>
  approval.risks.some((risk) => risk.code === 'your-browser')

/** Answer one waiting approval; one decided meanwhile is said as such. */
async function answer(
  client: Client,
  ref: string,
  request: (approval: CommandApproval) => CommandApprovalDecisionRequest,
): Promise<{ approval: CommandApproval; request: CommandApprovalDecisionRequest }> {
  const approval = approvalNamed(await waiting(client), ref)
  const body = request(approval)
  try {
    await client.post<CommandApprovalDecisionResponse>(
      apiPath('shell-approvals', approval.id),
      body,
    )
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error
    throw new Error(`The approval ${approval.id.slice(0, 8)} is no longer waiting: ${GONE}`)
  }
  return { approval, request: body }
}

const listCmd = defineCommand({
  meta: {
    name: 'list',
    description: 'The commands and MCP tool calls waiting for your approval',
  },
  args: {
    agent: { type: 'string', description: 'Only this Agent’s (id, prefix or name)' },
    json: jsonFlag,
  },
  async run({ args }) {
    const client = createClient()
    const approvals = await waiting(client, args.agent)
    if (args.json) return printJson(approvals)
    if (!approvals.length) return console.log('(nothing waiting for approval)')
    const names = new Map(
      (await client.get<Agent[]>('/api/agents')).map((agent) => [agent.id, agent.name]),
    )
    for (const approval of approvals) {
      const kind = yourBrowser(approval)
        ? 'your Chrome, for this conversation'
        : approval.tool
          ? 'a tool call'
          : 'a shell command'
      const agent = terminalSafe(names.get(approval.agentId) ?? approval.agentId.slice(0, 8))
      const since = new Date(approval.createdAt).toLocaleString()
      console.log(`${approval.id.slice(0, 8)} · ${agent} · ${kind} · waiting since ${since}`)
      for (const line of approvalLines(approval)) console.log(`  ${line}`)
      const review = reviewLine(approval)
      if (review) console.log(`  ${review}`)
      const always = alwaysLine(approval)
      if (always) console.log(`  ${always}`)
    }
  },
})

const allowCmd = defineCommand({
  meta: { name: 'allow', description: 'Allow a waiting command or MCP tool call' },
  args: {
    id: positional('Approval id, or the beginning of it'),
    always: {
      type: 'boolean',
      description:
        "And from now on: this Agent's commands that start the same way, or the MCP tool for every Agent",
    },
    prefix: {
      type: 'string',
      description: 'Always, for the commands that start with these words instead (whole words)',
    },
  },
  async run({ args }) {
    const { approval, request } = await answer(createClient(), args.id, (pending) =>
      allowRequest(pending, {
        always: args.always === true,
        ...(args.prefix !== undefined ? { prefix: args.prefix } : {}),
      }),
    )
    const remember = request.remember
    if (remember && 'tool' in remember)
      console.log(
        `Allowed, and ${terminalSafe(approval.mcpTool?.name ?? '')} no longer asks first, for every Agent (Setup → Accounts and apps, or bazilion mcp set --ask, changes it back).`,
      )
    else if (remember)
      console.log(
        `Allowed, and from now on this Agent's commands that start with "${terminalSafe(remember.prefix.trim())}" run without asking (bazilion approval rule list).`,
      )
    else if (yourBrowser(approval))
      console.log('Allowed: the Agent uses your Chrome for the rest of this conversation.')
    else console.log(approval.tool ? 'Allowed once: the call goes out.' : 'Allowed once: it runs.')
  },
})

const denyCmd = defineCommand({
  meta: { name: 'deny', description: 'Deny a waiting command or MCP tool call' },
  args: { id: positional('Approval id, or the beginning of it') },
  async run({ args }) {
    await answer(createClient(), args.id, () => ({ decision: 'deny' }))
    console.log('Denied: the Agent is told.')
  },
})

const rulesCmd = defineCommand({
  meta: {
    name: 'list',
    description: 'List the commands Agents may run without asking (kept with "always")',
  },
  args: { agent: { type: 'string', description: 'Only this Agent’s rules (id, prefix or name)' } },
  async run({ args }) {
    const query = args.agent ? `?agentId=${encodeURIComponent(args.agent)}` : ''
    const { rules } = await createClient().get<ListCommandRulesResponse>(
      `/api/command-rules${query}`,
    )
    printRows(
      rules.map((rule) => [
        rule.id,
        rule.agentId,
        new Date(rule.createdAt).toISOString(),
        rule.prefix,
      ]),
      '(no rules)',
    )
  },
})

const rmCmd = defineCommand({
  meta: { name: 'rm', description: 'Remove a rule: its commands ask again' },
  args: { id: positional('Rule id') },
  async run({ args }) {
    await createClient().del(apiPath('command-rules', args.id))
    console.log(`removed rule ${args.id}`)
  },
})

const ruleCmd = defineCommand({
  meta: {
    name: 'rule',
    description: 'The commands Agents may run without asking, kept with "always"',
  },
  subCommands: { list: rulesCmd, rm: rmCmd },
})

export const approvalCommand = defineCommand({
  meta: {
    name: 'approval',
    description:
      'Answer the commands and MCP tool calls waiting for your approval; the rules that let Agents run commands without asking',
  },
  subCommands: { list: listCmd, allow: allowCmd, deny: denyCmd, rule: ruleCmd },
})
