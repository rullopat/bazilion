// `bazilion update`: whether a newer release is out, and updating to it. It asks the running
// Bazilion to do what **Update now** on Setup → System does, then waits and says how it went.

import { type UpdateStatus, updateWaitsFor } from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { ApiClientError, createClient } from '../client.ts'
import { confirm, jsonFlag, printJson, yesFlag } from '../command-helpers.ts'
import { UsageError } from '../errors.ts'

const POLL_MS = 1_000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function count(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`
}

/** How to update by hand, when Bazilion cannot do it itself. */
function byHand(status: UpdateStatus): string[] {
  return [
    ...(status.updater.why ? [status.updater.why] : []),
    ...(status.updater.command ? [`Update it with:  ${status.updater.command}`] : []),
  ]
}

/** The same when the release needs a Node.js this install does not have. */
function needsNode(status: UpdateStatus): string[] {
  const { command, bringsNode } = status.updater
  return [
    `Bazilion ${status.latest} needs Node.js ${status.needsNode}, which this install does not have.`,
    ...(command && !bringsNode ? ['Install that Node.js first.'] : []),
    ...(command ? [`${bringsNode ? 'Update it with' : 'Then update with'}:  ${command}`] : []),
  ]
}

/** What a proxy in front of Bazilion answers while Bazilion is away. */
const AWAY = [502, 503, 504]

export const updateCommand = defineCommand({
  meta: {
    name: 'update',
    description: 'Update Bazilion to the newest release (--check only says whether there is one)',
  },
  args: {
    check: { type: 'boolean', description: 'Only say whether a newer release is out' },
    yes: yesFlag,
    cancel: { type: 'boolean', description: 'Give up an update that waits for running turns' },
    json: jsonFlag,
  },
  async run({ args }) {
    const client = createClient()
    if (args.cancel) {
      const before = await client.get<UpdateStatus>('/api/update')
      await client.del<UpdateStatus>('/api/update')
      console.log(
        before.phase === 'waiting'
          ? `the update to ${before.target} was given up`
          : 'no update was waiting',
      )
      return
    }

    // Asked for by hand: the registry is asked now, whatever the setting says.
    const status = await client.post<UpdateStatus>('/api/update/check')
    // JSON says whether there is one; it never asks, nor updates.
    if (args.json && !args.check) throw new UsageError('--json goes with --check')
    if (args.json) return printJson(status)
    if (!status.available || status.latest === null) {
      if (status.checkError) {
        throw new Error(`the registry could not be asked: ${status.checkError}`)
      }
      console.log(`Bazilion ${status.current} is the newest release.`)
      return
    }
    console.log(`Bazilion ${status.latest} is out; this is ${status.current}.`)
    console.log(`What's new: ${status.whatsNew}`)
    if (args.check) {
      if (status.needsNode) for (const line of needsNode(status)) console.log(line)
      else if (status.updater.inPlace) console.log('Update with:  bazilion update')
      else for (const line of byHand(status)) console.log(line)
      return
    }
    if (status.needsNode) throw new Error(needsNode(status).join('\n'))
    if (!status.updater.inPlace) {
      throw new Error(['This install cannot update itself.', ...byHand(status)].join('\n'))
    }

    const { turns, media, jobs } = status.running
    if (turns + media > 0) console.log(`It waits until ${updateWaitsFor(status.running)} finished.`)
    if (jobs > 0) console.log(`${count(jobs, 'background job')} will be stopped.`)
    if (!args.yes) {
      if (!process.stdin.isTTY) throw new UsageError('pass --yes to update without being asked')
      if (!(await confirm(`Update Bazilion from ${status.current} to ${status.latest}?`))) {
        console.log('not updated')
        return
      }
    }

    const target = status.latest
    await client.post<UpdateStatus>('/api/update', { version: target })
    let said = ''
    const say = (line: string) => {
      if (line !== said) console.log(line)
      said = line
    }
    while (true) {
      let now: UpdateStatus
      try {
        now = await client.get<UpdateStatus>('/api/update')
      } catch (error) {
        // A refusal is an answer; anything else is Bazilion being away while it restarts.
        if (error instanceof ApiClientError && !AWAY.includes(error.status)) throw error
        say(`installing Bazilion ${target} and starting it (Ctrl+C stops waiting, not the update)…`)
        await sleep(POLL_MS)
        continue
      }
      if (now.phase === 'waiting') {
        say(
          `waiting until ${updateWaitsFor(now.running)} finished (bazilion update --cancel gives it up)…`,
        )
      } else if (now.phase === 'restarting') {
        say(`installing Bazilion ${target} and starting it (Ctrl+C stops waiting, not the update)…`)
      } else if (now.last?.to === target) {
        if (!now.last.ok) {
          throw new Error(
            [now.last.message, ...(now.last.detail ? [now.last.detail] : [])].join('\n'),
          )
        }
        console.log(now.last.message)
        return
      } else if (now.current === target) {
        console.log(`Bazilion was updated from ${status.current} to ${target}.`)
        return
      } else {
        // Idle on the release it was, with no outcome: given up from elsewhere.
        console.log('the update was given up')
        return
      }
      await sleep(POLL_MS)
    }
  },
})
