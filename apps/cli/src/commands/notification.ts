import type {
  AttentionRecordedKind,
  NotificationSettingsResponse,
  PushDevice,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import { jsonFlag, positional, printJson, printRows, terminalSafe } from '../command-helpers.ts'
import { UsageError } from '../errors.ts'

function print(settings: NotificationSettingsResponse, json: boolean | undefined): void {
  if (json) {
    printJson(settings)
    return
  }
  const quiet = settings.quietHours
    ? `${settings.quietHours.start}–${settings.quietHours.end} (${settings.timezone})`
    : 'none'
  console.log(`notifications: ${settings.enabled ? 'on' : 'off'}`)
  console.log(`kinds:         ${settings.kinds.join(', ')}`)
  console.log(`quiet hours:   ${quiet}`)
  if (!settings.telegramReady)
    console.log('telegram:      not connected — notices go out once the bot runs')
}

/** `bazilion telegram notices show`: new Attention items posted to Telegram. */
export const noticesShowCmd = defineCommand({
  meta: {
    name: 'show',
    description: 'Whether new Attention items are posted to Telegram, which, and when',
  },
  args: { json: jsonFlag },
  async run({ args }) {
    print(await createClient().notifications.settings(), args.json)
  },
})

/** `bazilion telegram notices set`. */
export const noticesSetCmd = defineCommand({
  meta: {
    name: 'set',
    description:
      'Change which Attention items are posted to Telegram, and when; options left out stay',
  },
  args: {
    enable: { type: 'boolean', description: 'Send new Attention items to Telegram' },
    disable: { type: 'boolean', description: 'Stop sending them' },
    kinds: { type: 'string', description: 'Comma-separated Attention kinds' },
    timezone: { type: 'string', description: 'IANA timezone, for example Europe/Warsaw' },
    'quiet-start': { type: 'string', description: 'Start of quiet hours, HH:mm' },
    'quiet-end': { type: 'string', description: 'End of quiet hours, HH:mm' },
    'clear-quiet-hours': { type: 'boolean', description: 'Notify at any hour' },
    json: jsonFlag,
  },
  async run({ args }) {
    if (args.enable && args.disable) throw new UsageError('Choose --enable or --disable')
    if (Boolean(args['quiet-start']) !== Boolean(args['quiet-end']))
      throw new UsageError('Provide both --quiet-start and --quiet-end')
    if (args['clear-quiet-hours'] && args['quiet-start'])
      throw new UsageError('Choose a quiet window or --clear-quiet-hours')
    const api = createClient().notifications
    const current = await api.settings()
    const updated = await api.configure({
      enabled: args.enable ? true : args.disable ? false : current.enabled,
      kinds: args.kinds
        ? (args.kinds.split(',').map((kind) => kind.trim()) as AttentionRecordedKind[])
        : current.kinds,
      timezone: args.timezone ?? current.timezone,
      quietHours: args['clear-quiet-hours']
        ? null
        : args['quiet-start'] && args['quiet-end']
          ? { start: args['quiet-start'], end: args['quiet-end'] }
          : current.quietHours,
    })
    print(updated, args.json)
  },
})

const time = (at: number | null) =>
  at === null ? 'never' : new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** A device as its browser named it: a text from outside, shown without what drives a terminal. */
const named = (device: PushDevice) => terminalSafe(device.label)

const devices = defineCommand({
  meta: {
    name: 'list',
    description: 'List the devices notified while Bazilion is closed',
  },
  args: { json: jsonFlag },
  async run({ args }) {
    const state = await createClient().push.state()
    if (args.json) {
      printJson(state.devices)
      return
    }
    printRows(
      state.devices.map((device) => [
        device.id,
        named(device),
        `since ${time(device.createdAt)}`,
        `last notified ${time(device.lastSentAt)}`,
        device.lastError ? `not reached: ${terminalSafe(device.lastError)}` : '',
      ]),
      'no device is notified while Bazilion is closed: turn notifications on from the menu of Bazilion on that device',
    )
  },
})

const removeDevice = defineCommand({
  meta: {
    name: 'rm',
    description:
      'Stop notifying a device; it asks again the next time Bazilion is opened on it with notifications on',
  },
  args: { id: positional('Device id, from `notification device list`') },
  async run({ args }) {
    await createClient().push.removeDevice(args.id)
    console.log(`device ${args.id} is no longer notified`)
  },
})

const test = defineCommand({
  meta: { name: 'test', description: 'Send a test notification to every device, or to one' },
  args: {
    device: { type: 'string', description: 'Device id, from `notification device list`' },
    json: jsonFlag,
  },
  async run({ args }) {
    const outcome = await createClient().push.test(args.device)
    if (args.json) printJson(outcome)
    else {
      console.log(`sent to ${outcome.sent} ${outcome.sent === 1 ? 'device' : 'devices'}`)
      for (const failure of outcome.failed)
        console.log(
          `not reached: ${terminalSafe(failure.label)} (${failure.id}): ${terminalSafe(failure.error)}`,
        )
    }
    if (outcome.failed.length > 0 || outcome.sent === 0) process.exitCode = 1
  },
})

const device = defineCommand({
  meta: { name: 'device', description: 'The devices notified while Bazilion is closed' },
  subCommands: { list: devices, rm: removeDevice },
})

export const notificationCommand = defineCommand({
  meta: {
    name: 'notification',
    description:
      'The devices notified while Bazilion is closed (Telegram notices: `bazilion telegram notices`)',
  },
  subCommands: { device, test },
})
