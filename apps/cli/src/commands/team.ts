import type {
  Agent,
  DeleteTeamRequest,
  RegisterTeamRequest,
  SetOrderRequest,
  SetTeamReadsAboutYouRequest,
  SetTeamTopicFormatRequest,
  SetTeamUserMdRequest,
  Team,
  UpdateTeamRequest,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import {
  apiPath,
  askFirst,
  givenText,
  printRows,
  printText,
  rawFlag,
  teamArg,
  textFlags,
  yesFlag,
} from '../command-helpers.ts'
import { UsageError } from '../errors.ts'
import { leaveAboutYouOut } from '../team-about-you.ts'
import { exchangeListCmd, exchangeStopCmd } from './inbox.ts'
import { teamEnvironmentCommand } from './team-environment.ts'
import { teamMessagesCommand } from './team-messages.ts'
import { teamPolicyCommand } from './team-policy.ts'
import { teamReviewCommand } from './team-review.ts'
import { teamTodayCommand } from './team-today.ts'

const addCmd = defineCommand({
  meta: {
    name: 'add',
    description:
      'Register a team at ~/.bazilion/teams/<slug>/ (use --link to point at an existing tree)',
  },
  args: {
    id: teamArg,
    name: { type: 'string', description: 'Display name (defaults to slug)' },
    link: {
      type: 'string',
      description: 'Absolute path of an existing directory; the team slot becomes a symlink to it',
    },
    'about-you': {
      type: 'boolean',
      default: true,
      description:
        'Its Agents are told About you (default true); --no-about-you for a Team that works for someone else',
    },
  },
  async run({ args }) {
    const body: RegisterTeamRequest = {
      id: args.id,
      ...(args.name ? { name: args.name } : {}),
      ...(args['about-you'] === false ? { readsAboutYou: false } : {}),
      ...(args.link ? { link: args.link } : {}),
    }
    const team = await createClient().post<Team>('/api/teams', body)
    if (args['about-you'] === false) await leaveAboutYouOut(team)
    console.log(`registered team ${team.id} at ${team.path}`)
  },
})

const editCmd = defineCommand({
  meta: { name: 'edit', description: 'Rename a Team (its slug, folder and addresses stay)' },
  args: {
    id: teamArg,
    name: { type: 'string', description: 'The new name' },
  },
  async run({ args }) {
    if (args.name === undefined) throw new UsageError('specify --name')
    const body: UpdateTeamRequest = { name: args.name }
    const team = await createClient().patch<Team>(apiPath('teams', args.id), body)
    console.log(`updated team ${team.id} (${team.name})`)
  },
})

const listCmd = defineCommand({
  meta: { name: 'list', description: 'List teams' },
  async run() {
    const list = await createClient().get<Team[]>('/api/teams')
    printRows(
      list.map((team) => [
        team.id,
        team.name,
        team.path,
        // A server from before 0.70.0 does not say: its Teams are not marked.
        ...(team.readsAboutYou === false ? ['(does not read About you)'] : []),
      ]),
      '(no teams)',
    )
  },
})

const orderCmd = defineCommand({
  meta: {
    name: 'order',
    description:
      'Set the order of the Teams in every list: those named come first, the others keep their order after them',
  },
  args: { team: { type: 'positional', description: 'Team slugs, in order', required: true } },
  async run({ args }) {
    const ids = args._.map(String)
    const body: SetOrderRequest = { ids }
    const list = await createClient().put<Team[]>('/api/teams/order', body)
    printRows(
      list.map((team, index) => [String(index + 1), team.id, team.name]),
      '(no teams)',
    )
  },
})

const rmCmd = defineCommand({
  meta: {
    name: 'rm',
    description:
      'Delete a Team with its folder and memory (a --link target is kept); --with-agents deletes its Agents too',
  },
  args: {
    id: teamArg,
    'with-agents': {
      type: 'boolean',
      description: 'Delete its Agents with it: their conversations and files, for good',
    },
    yes: yesFlag,
  },
  async run({ args }) {
    const client = createClient()
    const team = await client.get<Team>(apiPath('teams', args.id))
    // All of them, the archived ones too: they are what the daemon deletes, and only these.
    const agents = (await client.get<Agent[]>('/api/agents?includeArchived=true')).filter(
      (agent) => agent.teamId === team.id,
    )
    const names = agents.map((agent) => agent.name).join(', ')
    const theirs = agents.length === 1 ? 'its Agent' : `its ${agents.length} Agents`
    if (agents.length > 0 && !args['with-agents']) {
      throw new UsageError(
        `Team ${team.id} still has ${agents.length === 1 ? 'an Agent' : `${agents.length} Agents`}: ${names}. To delete ${agents.length === 1 ? 'it' : 'them'} with the Team: bazilion team rm ${team.id} --with-agents`,
      )
    }
    const question =
      agents.length === 0
        ? `Delete Team ${team.id} and its folder (a project it links to is kept)?`
        : `Delete Team ${team.id} with ${theirs} (${names}), their conversations and files, for good? The Team's folder and memory go too (a project it links to is kept).`
    if (!(await askFirst(args.yes, question))) return console.log('nothing was changed')
    const body: DeleteTeamRequest | undefined =
      agents.length === 0 ? undefined : { agents: agents.map((agent) => agent.id) }
    await client.del(apiPath('teams', team.id), body)
    console.log(
      agents.length === 0 ? `removed team ${team.id}` : `removed team ${team.id} and ${theirs}`,
    )
  },
})

const userMdShowCmd = defineCommand({
  meta: { name: 'show', description: "Print the Team's own notes about you (its USER.md)" },
  args: { id: teamArg, raw: rawFlag },
  async run({ args }) {
    const team = await createClient().get<Team>(apiPath('teams', args.id))
    printText(team.userMd, args.raw)
  },
})

const userMdSetCmd = defineCommand({
  meta: {
    name: 'set',
    description:
      "Replace the Team's own notes about you (from --file, --from-stdin, or inline text)",
  },
  args: { id: teamArg, ...textFlags },
  async run({ args }) {
    const content = await givenText(args)
    const body: SetTeamUserMdRequest = { userMd: content }
    await createClient().put(apiPath('teams', args.id, 'user-md'), body)
    console.log(`updated About you in this Team for ${args.id} (${content.length} bytes)`)
  },
})

const userMdClearCmd = defineCommand({
  meta: { name: 'clear', description: "Clear the Team's own notes about you" },
  args: { id: teamArg },
  async run({ args }) {
    const body: SetTeamUserMdRequest = { userMd: '' }
    await createClient().put(apiPath('teams', args.id, 'user-md'), body)
    console.log(`cleared About you in this Team for ${args.id}`)
  },
})

const readsAboutYouCmd = defineCommand({
  meta: {
    name: 'read',
    description:
      "Say whether a Team's Agents read About you (on) or its own notes only (off); without on or off, print which",
  },
  args: {
    id: teamArg,
    reads: { type: 'positional', required: false, description: 'on or off' },
  },
  async run({ args }) {
    const client = createClient()
    const says = (team: Team) =>
      team.readsAboutYou
        ? `${team.id} reads About you, beside its own notes`
        : `${team.id} does not read About you: its Agents are told its own notes only`
    if (args.reads === undefined) {
      const team = await client.get<Team>(apiPath('teams', args.id))
      // A server from before 0.70.0 has one USER.md per Team and no About you.
      if (typeof team.readsAboutYou !== 'boolean') {
        throw new UsageError('this server has no About you: it runs a release before 0.70.0')
      }
      console.log(says(team))
      return
    }
    if (args.reads !== 'on' && args.reads !== 'off') throw new UsageError('say on or off')
    const body: SetTeamReadsAboutYouRequest = { reads: args.reads === 'on' }
    console.log(says(await client.put<Team>(apiPath('teams', args.id, 'about-you'), body)))
  },
})

const aboutYouCmd = defineCommand({
  meta: {
    name: 'about-you',
    description:
      'About you in this Team: its own notes, and whether it reads About you (`bazilion about-you`)',
  },
  subCommands: {
    show: userMdShowCmd,
    set: userMdSetCmd,
    clear: userMdClearCmd,
    read: readsAboutYouCmd,
  },
})

const topicFormatShowCmd = defineCommand({
  meta: { name: 'show', description: "Print the team's Telegram topic-name template" },
  args: { id: teamArg },
  async run({ args }) {
    const team = await createClient().get<Team>(apiPath('teams', args.id))
    console.log(team.telegramTopicNameFormat ?? '(default naming)')
  },
})

const topicFormatSetCmd = defineCommand({
  meta: {
    name: 'set',
    description:
      'Set the topic-name template. Tokens: {agent.name} {team.name} {team.slug} (must include {agent.name})',
  },
  args: {
    id: teamArg,
    format: {
      type: 'positional',
      required: true,
      description: 'e.g. "{team.name} / {agent.name}"',
    },
  },
  async run({ args }) {
    const body: SetTeamTopicFormatRequest = { format: args.format }
    const team = await createClient().put<Team>(apiPath('teams', args.id, 'topic-format'), body)
    console.log(`set topic-name template for team ${args.id}: ${team.telegramTopicNameFormat}`)
  },
})

const topicFormatClearCmd = defineCommand({
  meta: { name: 'clear', description: 'Clear the template (revert to built-in naming)' },
  args: { id: teamArg },
  async run({ args }) {
    const body: SetTeamTopicFormatRequest = { format: null }
    await createClient().put(apiPath('teams', args.id, 'topic-format'), body)
    console.log(`cleared topic-name template for team ${args.id}`)
  },
})

const topicFormatCmd = defineCommand({
  meta: {
    name: 'topic-format',
    description: "View or edit a team's Telegram forum-topic name template",
  },
  subCommands: {
    show: topicFormatShowCmd,
    set: topicFormatSetCmd,
    clear: topicFormatClearCmd,
  },
})

const exchangeCmd = defineCommand({
  meta: { name: 'exchange', description: "The exchanges between a Team's Agents going on now" },
  subCommands: { list: exchangeListCmd, stop: exchangeStopCmd },
})

export const teamCommand = defineCommand({
  meta: { name: 'team', description: 'Manage teams (collaboration contexts)' },
  subCommands: {
    environment: teamEnvironmentCommand,
    review: teamReviewCommand,
    messages: teamMessagesCommand,
    exchange: exchangeCmd,
    today: teamTodayCommand,
    add: addCmd,
    edit: editCmd,
    list: listCmd,
    order: orderCmd,
    rm: rmCmd,
    'about-you': aboutYouCmd,
    'topic-format': topicFormatCmd,
    policy: teamPolicyCommand,
  },
})
