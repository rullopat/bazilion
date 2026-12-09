// `bazilion agent-template schedule`: the repeating schedules an Agent template gives every Agent
// spawned from it (BAZ-140), as `bazilion schedule` handles an Agent's own.

import type {
  CreateTemplateScheduleRequest,
  ListTemplateSchedulesResponse,
  TemplateSchedule,
  TemplateScheduleResponse,
  UpdateTemplateScheduleRequest,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import { apiPath, askFirst, positional, printRows, yesFlag } from '../command-helpers.ts'
import { UsageError } from '../errors.ts'
import { TIMING_ARGS, timingOf } from './schedule.ts'

const templateArg = positional('Agent template id')
const scheduleArg = positional("Template schedule id (from 'agent-template schedule list')")

/** --every and --cron: a template's schedule repeats, so --at has no place. */
const REPEAT_ARGS = { every: TIMING_ARGS.every, cron: TIMING_ARGS.cron } as const

function repeating(args: { every?: string; cron?: string }) {
  const timing = timingOf(args)
  if (timing?.kind === 'once') throw new UsageError('a template schedule repeats: no --at')
  return timing
}

export function scheduleSpec(schedule: TemplateSchedule): string {
  return schedule.kind === 'interval'
    ? `every ${schedule.intervalSec}s`
    : `cron "${schedule.cronExpr ?? '?'}"`
}

function printed(schedule: TemplateSchedule): string {
  return `${schedule.id}\t${scheduleSpec(schedule)}\t${schedule.enabled ? 'enabled' : 'disabled'}`
}

const addCmd = defineCommand({
  meta: {
    name: 'add',
    description: 'Give every Agent spawned from a template an interval or cron schedule',
  },
  args: {
    template: templateArg,
    ...REPEAT_ARGS,
    message: {
      type: 'string',
      required: true,
      description: 'The message each Agent gets when it runs',
    },
    disabled: { type: 'boolean', description: 'Agents get it paused' },
    notify: {
      type: 'boolean',
      default: true,
      description:
        'Notify your devices when each run ends (default true); --no-notify for a quiet one',
    },
  },
  async run({ args }) {
    const timing = repeating(args)
    if (!timing) throw new UsageError('give one of --every <seconds> or --cron "<expr>"')
    const body: CreateTemplateScheduleRequest = {
      ...timing,
      message: args.message,
      ...(args.disabled ? { enabled: false } : {}),
      ...(args.notify === false ? { notify: false } : {}),
    }
    const { schedule } = await createClient().post<TemplateScheduleResponse>(
      apiPath('profiles', args.template, 'schedules'),
      body,
    )
    console.log(printed(schedule))
  },
})

const editCmd = defineCommand({
  meta: { name: 'edit', description: "Change a template schedule's timing or message" },
  args: {
    id: scheduleArg,
    ...REPEAT_ARGS,
    message: { type: 'string', description: 'The new message' },
  },
  async run({ args }) {
    const timing = repeating(args)
    if (!timing && args.message === undefined) {
      throw new UsageError('give a new --message, or one of --every and --cron')
    }
    const body: UpdateTemplateScheduleRequest = {
      ...(timing ?? {}),
      ...(args.message !== undefined ? { message: args.message } : {}),
    }
    const { schedule } = await createClient().patch<TemplateScheduleResponse>(
      apiPath('template-schedules', args.id),
      body,
    )
    console.log(printed(schedule))
  },
})

const listCmd = defineCommand({
  meta: { name: 'list', description: "List an Agent template's schedules" },
  args: { template: templateArg },
  async run({ args }) {
    const { schedules } = await createClient().get<ListTemplateSchedulesResponse>(
      apiPath('profiles', args.template, 'schedules'),
    )
    printRows(
      schedules.map((schedule) => [
        schedule.id,
        schedule.enabled ? 'enabled' : 'disabled',
        scheduleSpec(schedule),
        schedule.notify ? 'notifies' : 'quiet',
        `"${schedule.message.length > 60 ? `${schedule.message.slice(0, 60)}…` : schedule.message}"`,
      ]),
      '(no schedules)',
    )
  },
})

const rmCmd = defineCommand({
  meta: {
    name: 'rm',
    description: 'Delete a template schedule (Agents already spawned keep theirs)',
  },
  args: { id: scheduleArg, yes: yesFlag },
  async run({ args }) {
    if (!(await askFirst(args.yes, `Delete template schedule ${args.id}?`)))
      return console.log('nothing was changed')
    await createClient().del(apiPath('template-schedules', args.id))
    console.log(`removed template schedule ${args.id}`)
  },
})

function setter(
  name: string,
  description: string,
  body: UpdateTemplateScheduleRequest,
  done: string,
) {
  return defineCommand({
    meta: { name, description },
    args: { id: scheduleArg },
    async run({ args }) {
      await createClient().patch(apiPath('template-schedules', args.id), body)
      console.log(`${done} template schedule ${args.id}`)
    },
  })
}

const notifyCmd = defineCommand({
  meta: {
    name: 'notify',
    description:
      "Say whether a template schedule's runs notify your devices (on) or not (off); without on or off, print which",
  },
  args: {
    id: scheduleArg,
    notify: { type: 'positional', required: false, description: 'on or off' },
  },
  async run({ args }) {
    const says = (schedule: TemplateSchedule) =>
      schedule.notify
        ? `template schedule ${schedule.id} notifies your devices when each run ends`
        : `template schedule ${schedule.id} is quiet: its runs notify no device`
    if (args.notify === undefined) {
      const { schedule } = await createClient().get<TemplateScheduleResponse>(
        apiPath('template-schedules', args.id),
      )
      console.log(says(schedule))
      return
    }
    if (args.notify !== 'on' && args.notify !== 'off') throw new UsageError('say on or off')
    const body: UpdateTemplateScheduleRequest = { notify: args.notify === 'on' }
    const { schedule } = await createClient().patch<TemplateScheduleResponse>(
      apiPath('template-schedules', args.id),
      body,
    )
    console.log(says(schedule))
  },
})

export const agentTemplateScheduleCommand = defineCommand({
  meta: {
    name: 'schedule',
    description: 'The schedules every Agent spawned from a template starts with',
  },
  subCommands: {
    add: addCmd,
    edit: editCmd,
    list: listCmd,
    rm: rmCmd,
    enable: setter('enable', 'Agents get this schedule on', { enabled: true }, 'enabled'),
    disable: setter('disable', 'Agents get this schedule paused', { enabled: false }, 'disabled'),
    notify: notifyCmd,
  },
})
