import type {
  AgentTrigger,
  CreateTriggerRequest,
  CreateTriggerResponse,
  GetTriggerResponse,
  ListTriggerDispatchesResponse,
  ListTriggersResponse,
  TriggerTiming,
  UpdateTriggerRequest,
  UpdateTriggerResponse,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import { agentArg, apiPath, askFirst, positional, printRows, yesFlag } from '../command-helpers.ts'
import { UsageError } from '../errors.ts'

const scheduleArg = positional('Schedule id')

function spec(t: AgentTrigger): string {
  if (t.kind === 'once') return `once ${t.runAt === null ? '?' : localTime(t.runAt)}`
  return t.kind === 'interval' ? `every ${t.intervalSec}s` : `cron "${t.cronExpr}"`
}

/** "2026-11-28 09:00" on this computer's clock, as `--at` takes it. */
function localTime(ms: number): string {
  const date = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** `--at "2026-11-28 09:00"`: a time on this computer's clock, where the daemon runs. */
function parseAt(text: string): number {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2})$/.exec(text.trim())
  const ms = match
    ? new Date(`${match[1]}T${(match[2] as string).padStart(5, '0')}`).getTime()
    : NaN
  if (!Number.isFinite(ms)) throw new Error(`--at takes "YYYY-MM-DD HH:MM", not "${text}"`)
  return ms
}

export const TIMING_ARGS = {
  every: {
    type: 'string',
    description: 'Interval in seconds (e.g. --every 300 = every 5 minutes)',
  },
  cron: {
    type: 'string',
    description: 'Cron expression (5 fields: minute hour dom month dow)',
  },
  at: {
    type: 'string',
    description: 'Once, at "YYYY-MM-DD HH:MM" on this computer\'s clock',
  },
} as const

/** The timing the flags give: none, or exactly one of --every, --cron and --at. */
export function timingOf(args: {
  every?: string
  cron?: string
  at?: string
}): TriggerTiming | null {
  const given = [args.every, args.cron, args.at].filter((value) => value !== undefined)
  if (given.length === 0) return null
  if (given.length > 1) throw new Error('give only one of --every, --cron and --at')
  if (args.every !== undefined) return { kind: 'interval', intervalSec: Number(args.every) }
  if (args.cron !== undefined) return { kind: 'cron', cronExpr: args.cron }
  return { kind: 'once', runAt: parseAt(args.at as string) }
}

const addCmd = defineCommand({
  meta: { name: 'add', description: 'Add an interval, cron or one-time schedule to an Agent' },
  args: {
    agent: agentArg,
    ...TIMING_ARGS,
    message: {
      type: 'string',
      required: true,
      description: 'The message the Agent gets when it runs',
    },
    disabled: { type: 'boolean', description: 'Create in disabled state' },
    notify: {
      type: 'boolean',
      default: true,
      description:
        'Notify your devices when each run ends (default true); --no-notify for a quiet one',
    },
  },
  async run({ args }) {
    const timing = timingOf(args)
    if (!timing) throw new Error('give one of --every <seconds>, --cron "<expr>" or --at "<time>"')
    const body: CreateTriggerRequest = {
      ...timing,
      message: args.message,
      enabled: !args.disabled,
      ...(args.notify === false ? { notify: false } : {}),
    }
    const { trigger } = await createClient().post<CreateTriggerResponse>(
      apiPath('agents', args.agent, 'triggers'),
      body,
    )
    console.log(`${trigger.id}\t${spec(trigger)}\t${trigger.enabled ? 'enabled' : 'disabled'}`)
  },
})

const editCmd = defineCommand({
  meta: {
    name: 'edit',
    description: "Change a schedule's timing or message, whether you or its Agent set it",
  },
  args: {
    id: positional('Schedule id'),
    ...TIMING_ARGS,
    message: { type: 'string', description: 'The new message' },
  },
  async run({ args }) {
    const timing = timingOf(args)
    if (!timing && args.message === undefined) {
      throw new Error('give a new --message, or one of --every, --cron and --at')
    }
    const body: UpdateTriggerRequest = {
      ...(timing ?? {}),
      ...(args.message !== undefined ? { message: args.message } : {}),
    }
    const { trigger } = await createClient().patch<UpdateTriggerResponse>(
      apiPath('triggers', args.id),
      body,
    )
    console.log(`${trigger.id}\t${spec(trigger)}\t${trigger.enabled ? 'enabled' : 'disabled'}`)
  },
})

function triggerRow(t: AgentTrigger, next: number | null | undefined): string[] {
  const last = t.lastFiredAt ? new Date(t.lastFiredAt).toISOString() : '(never)'
  const state = t.enabled ? 'enabled' : 'disabled'
  const msgPreview = t.message.length > 60 ? `${t.message.slice(0, 60)}…` : t.message
  const upcoming =
    typeof next === 'number'
      ? new Date(next).toISOString()
      : t.kind === 'once' && t.lastFiredAt !== null
        ? 'done'
        : '-'
  const setBy = t.setBy === 'agent' ? 'set by the agent' : 'set by you'
  const tells = t.notify === false ? 'quiet' : 'notifies'
  return [
    t.id,
    state,
    spec(t),
    setBy,
    tells,
    `next: ${upcoming}`,
    `last: ${last}`,
    `"${msgPreview}"`,
  ]
}

const listCmd = defineCommand({
  meta: { name: 'list', description: "List an Agent's schedules" },
  args: { agent: agentArg },
  async run({ args }) {
    const { triggers, nextRuns, schedulerOff } = await createClient().get<ListTriggersResponse>(
      apiPath('agents', args.agent, 'triggers'),
    )
    printRows(
      triggers.map((trigger) => triggerRow(trigger, nextRuns[trigger.id])),
      '(no schedules)',
    )
    if (schedulerOff && triggers.length > 0)
      console.log('The daemon runs no schedules: it was started with BAZILION_SCHEDULER=off.')
  },
})

const rmCmd = defineCommand({
  meta: { name: 'rm', description: 'Delete a schedule' },
  args: { id: scheduleArg, yes: yesFlag },
  async run({ args }) {
    if (!(await askFirst(args.yes, `Delete schedule ${args.id}?`)))
      return console.log('nothing was changed')
    await createClient().del(apiPath('triggers', args.id))
    console.log(`removed schedule ${args.id}`)
  },
})

const enableCmd = defineCommand({
  meta: { name: 'enable', description: 'Turn a schedule on' },
  args: { id: scheduleArg },
  async run({ args }) {
    const body: UpdateTriggerRequest = { enabled: true }
    await createClient().patch(apiPath('triggers', args.id), body)
    console.log(`enabled schedule ${args.id}`)
  },
})

const disableCmd = defineCommand({
  meta: { name: 'disable', description: 'Pause a schedule' },
  args: { id: scheduleArg },
  async run({ args }) {
    const body: UpdateTriggerRequest = { enabled: false }
    await createClient().patch(apiPath('triggers', args.id), body)
    console.log(`disabled schedule ${args.id}`)
  },
})

const notifyCmd = defineCommand({
  meta: {
    name: 'notify',
    description:
      'Say whether your devices are notified when each run of a schedule ends (on) or not (off); without on or off, print which',
  },
  args: {
    id: scheduleArg,
    notify: { type: 'positional', required: false, description: 'on or off' },
  },
  async run({ args }) {
    const says = (trigger: AgentTrigger) =>
      trigger.notify
        ? `schedule ${trigger.id} notifies your devices when each run ends`
        : `schedule ${trigger.id} is quiet: its runs notify no device`
    if (args.notify === undefined) {
      const { trigger } = await createClient().get<GetTriggerResponse>(apiPath('triggers', args.id))
      console.log(says(trigger))
      return
    }
    if (args.notify !== 'on' && args.notify !== 'off') throw new UsageError('say on or off')
    const body: UpdateTriggerRequest = { notify: args.notify === 'on' }
    const { trigger } = await createClient().patch<UpdateTriggerResponse>(
      apiPath('triggers', args.id),
      body,
    )
    console.log(says(trigger))
  },
})

const historyCmd = defineCommand({
  meta: { name: 'history', description: 'Show recent runs of a schedule' },
  args: {
    id: scheduleArg,
    limit: { type: 'string', description: 'Maximum rows (default 20)' },
  },
  async run({ args }) {
    const limit = args.limit ? Number(args.limit) : 20
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('--limit must be an integer from 1 to 100')
    }
    const { dispatches } = await createClient().get<ListTriggerDispatchesResponse>(
      `${apiPath('triggers', args.id, 'dispatches')}?limit=${limit}`,
    )
    printRows(
      dispatches.map((dispatch) => [
        new Date(dispatch.scheduledAt).toISOString(),
        dispatch.status,
        dispatch.error ?? '',
      ]),
      '(no runs yet)',
    )
  },
})

export const scheduleCommand = defineCommand({
  meta: {
    name: 'schedule',
    description: 'What Agents do on a schedule: add, change, pause, notify',
  },
  subCommands: {
    add: addCmd,
    edit: editCmd,
    list: listCmd,
    rm: rmCmd,
    enable: enableCmd,
    disable: disableCmd,
    notify: notifyCmd,
    history: historyCmd,
  },
})
