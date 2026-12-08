import {
  OUTSIDE_TEAM,
  type TeamPolicy,
  type TeamPolicyMode,
  type UpdateTeamPolicyRequest,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import { columnize } from '../columnize.ts'
import { apiPath, jsonFlag, positional, printJson, teamArg } from '../command-helpers.ts'

function label(policy: TeamPolicy, endpoint: string): string {
  if (endpoint === OUTSIDE_TEAM) return 'outside'
  return policy.members.find((agent) => agent.id === endpoint)?.name ?? endpoint
}

/** `outside`, or a member's id, id prefix or name. */
function resolveEndpoint(policy: TeamPolicy, value: string): string {
  if (value === OUTSIDE_TEAM) return OUTSIDE_TEAM
  const byId = policy.members.find((agent) => agent.id === value)
  if (byId) return byId.id
  for (const matches of [
    policy.members.filter((agent) => agent.name === value),
    policy.members.filter((agent) => agent.id.startsWith(value)),
  ]) {
    if (matches.length > 1) throw new Error(`${value} matches several members of ${policy.teamId}`)
    if (matches[0]) return matches[0].id
  }
  throw new Error(`${value} is not a member of Team ${policy.teamId} (or outside)`)
}

/** What an edge lets its sender write, as the tables of `show` say it. */
export function edgeMaySend(edge: { answersOnly?: boolean }): string {
  return edge.answersOnly ? 'answers only' : 'any message'
}

const show = defineCommand({
  meta: { name: 'show', description: "Show a Team's policy mode, members and allow edges" },
  args: { team: teamArg, json: jsonFlag },
  async run({ args }) {
    const policy = await createClient().get<TeamPolicy>(apiPath('teams', args.team, 'policy'))
    if (args.json) return printJson(policy)
    console.log(`# Team ${policy.teamId} policy`)
    console.log(
      `mode:    ${policy.mode}${policy.mode === 'open' ? ' (everyone can message everyone)' : ' (only along connections)'}`,
    )
    console.log(`members: ${policy.members.map((agent) => agent.name).join(', ') || '(none)'}`)
    if (!policy.edges.length) return console.log('edges:   (none)')
    console.log('')
    for (const line of columnize([
      ['from', 'to', 'may send'],
      ...policy.edges.map((edge) => [
        label(policy, edge.from),
        label(policy, edge.to),
        edgeMaySend(edge),
      ]),
    ]))
      console.log(line)
  },
})

const mode = defineCommand({
  meta: {
    name: 'mode',
    description: 'Set a Team to open (members talk freely) or restricted (allow edges only)',
  },
  args: { team: teamArg, mode: positional('open | restricted') },
  async run({ args }) {
    if (args.mode !== 'open' && args.mode !== 'restricted') {
      throw new Error('mode must be open or restricted')
    }
    const body: UpdateTeamPolicyRequest = { mode: args.mode as TeamPolicyMode }
    await createClient().patch(apiPath('teams', args.team, 'policy'), body)
    console.log(`Team ${args.team} is now ${args.mode}`)
  },
})

const ends = {
  team: teamArg,
  from: positional('Sender: member or outside'),
  to: positional('Recipient: member or outside'),
}

/** The policy as it is, the edge the command names, and the other edges. */
async function named(args: { team: string; from: string; to: string }) {
  const client = createClient()
  const policy = await client.get<TeamPolicy>(apiPath('teams', args.team, 'policy'))
  const from = resolveEndpoint(policy, args.from)
  const to = resolveEndpoint(policy, args.to)
  return {
    client,
    from,
    to,
    shown: `${label(policy, from)} -> ${label(policy, to)}`,
    now: policy.edges.find((edge) => edge.from === from && edge.to === to),
    others: policy.edges.filter((edge) => edge.from !== from || edge.to !== to),
  }
}

const allow = defineCommand({
  meta: {
    name: 'allow',
    description:
      'Let one endpoint message another (a member name or id, or outside), or only answer it',
  },
  args: {
    ...ends,
    'answers-only': {
      type: 'boolean',
      description:
        'The sender writes only in answer: one message for each message the recipient sent it. --no-answers-only makes such an edge one for any message again; with neither, an edge there is stays as it is',
    },
  },
  async run({ args }) {
    const { client, from, to, shown, now, others } = await named(args)
    const asked = typeof args['answers-only'] === 'boolean' ? args['answers-only'] : null
    // An edge there is changes only when the command says which kind: run again without the
    // switch, it does not widen what was narrowed.
    const answersOnly = asked ?? now?.answersOnly === true
    const kind = answersOnly ? ', in answer only' : ''
    if (now && (now.answersOnly === true) === answersOnly) {
      return console.log(
        `${shown} is already allowed${kind}${answersOnly && asked === null ? ' (--no-answers-only allows any message)' : ''}`,
      )
    }
    const body: UpdateTeamPolicyRequest = {
      edges: [...others, { from, to, ...(answersOnly ? { answersOnly } : {}) }],
    }
    const saved = await client.patch<TeamPolicy>(apiPath('teams', args.team, 'policy'), body)
    // A daemon from before 0.84.0, still running after an update by hand, keeps the edge and
    // not its kind: it would allow any message, more than was asked for. So what was saved is
    // looked at, and the edges are put back as they were, which that daemon stores as it is
    // given them. A refusal, not a way of working with that daemon (AGENTS.md, `apps/cli`).
    const kept = saved.edges.find((edge) => edge.from === from && edge.to === to)
    if (answersOnly && kept?.answersOnly !== true) {
      const before: UpdateTeamPolicyRequest = { edges: now ? [...others, now] : others }
      await client.patch(apiPath('teams', args.team, 'policy'), before)
      throw new Error(
        `nothing was changed: this server runs a release before 0.84.0, which has no edges for answers only. Update Bazilion.`,
      )
    }
    console.log(`allowed ${shown}${kind}`)
  },
})

const deny = defineCommand({
  meta: { name: 'deny', description: 'Remove an allow edge' },
  args: ends,
  async run({ args }) {
    const { client, shown, now, others } = await named(args)
    if (!now) return console.log(`no edge ${shown}; nothing changed`)
    const body: UpdateTeamPolicyRequest = { edges: others }
    await client.patch(apiPath('teams', args.team, 'policy'), body)
    console.log(`removed ${shown}`)
  },
})

export const teamPolicyCommand = defineCommand({
  meta: { name: 'policy', description: 'Who may message whom inside and across a Team' },
  subCommands: {
    show,
    mode,
    allow,
    deny,
  },
})
