// Setup → You and your devices: the devices that are notified while Bazilion is closed (BAZ-116). Each browser
// asks for itself, so the card turns this one on or off, lists the others, and sends a test.

import type { PushDevice, PushTestResponse } from '@bazilion/api-types'
import { BellRing } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import {
  type NotificationsReach,
  type NotificationsState,
  reachWhileClosed,
  turnNotificationsOff,
  turnNotificationsOn,
  useNotificationsReach,
  useNotificationsState,
} from '../../lib/device-notifications'
import type { Tone } from '../../lib/model-facts'
import { useWhen } from '../../lib/token-form'
import { oneAfterAnother } from '../../lib/utils'
import { Button } from '../Button'
import { CardList, CardRow, Chip, ListRow, Notice, SetupCard } from '../ui/parts'

const STATE: Record<NotificationsState, { tone: Tone; label: string }> = {
  on: { tone: 'success', label: 'On for this device' },
  off: { tone: 'neutral', label: 'Off for this device' },
  blocked: { tone: 'warning', label: 'Blocked by this browser' },
  install: { tone: 'neutral', label: 'Not installed here' },
  unsupported: { tone: 'neutral', label: 'Not available here' },
}

/** What this browser can be told about its own state, in a sentence. */
function sentence(state: NotificationsState, reach: NotificationsReach): string {
  switch (state) {
    case 'on':
      return reach === 'closed'
        ? 'This device is notified, also while Bazilion is closed.'
        : reach === 'asking'
          ? 'This device is notified while a Bazilion tab is open. Its browser’s push service is being asked, so that notifications arrive while Bazilion is closed too: the first time, that can take half a minute.'
          : 'This device is notified while a Bazilion tab is open and Bazilion is in the background. Nothing reaches it once the tab is closed.'
    case 'off':
      return 'This device is not notified.'
    case 'blocked':
      return 'This browser blocks notifications for this site. Allow them in its site settings, then turn them on here.'
    case 'install':
      return 'An iPhone or iPad notifies for the installed app only: add Bazilion to the Home Screen (Share, then Add to Home Screen), open it from there and turn notifications on.'
    default:
      return 'Browsers offer notifications on https:// addresses and on this computer only.'
  }
}

export function DeviceNotificationsCard({
  devices,
  onChanged,
}: {
  devices: PushDevice[]
  /** Called after a device was added, removed or tested; resolves once the page has the list. */
  onChanged: () => Promise<void>
}) {
  const when = useWhen()
  const state = useNotificationsState()
  const reach = useNotificationsReach()
  // One look at the list after another. A look asked for while another is on its way would be
  // answered by that one, with what it read before the change: a device saved in between (its
  // push service answers when it likes) would stay off the list.
  const latest = useRef(onChanged)
  latest.current = onChanged
  const [refresh] = useState(() => oneAfterAnother(() => latest.current()))
  // The list has this device from the moment its push service has answered.
  const reached = useRef(reach)
  useEffect(() => {
    if (reach === 'closed' && reached.current !== 'closed') void refresh()
    reached.current = reach
  }, [reach, refresh])
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<{ tone: 'success' | 'warning'; text: string } | null>(null)

  async function run(work: () => Promise<{ tone: 'success' | 'warning'; text: string } | null>) {
    if (busy) return
    setBusy(true)
    setOutcome(null)
    try {
      setOutcome(await work())
      await refresh()
    } catch (cause) {
      setOutcome({ tone: 'warning', text: errorMessage(cause) })
    } finally {
      setBusy(false)
    }
  }

  const toggle = () =>
    run(async () => {
      if (state === 'on') await turnNotificationsOff()
      else await turnNotificationsOn()
      return null
    })

  const alsoClosed = () =>
    run(async () =>
      (await reachWhileClosed())
        ? null
        : {
            tone: 'warning',
            text: 'This browser has no push service, or it did not answer: the device stays notified while a Bazilion tab is open.',
          },
    )

  const test = (device: PushDevice) =>
    run(async () => {
      const sent = await api<PushTestResponse>('/api/push/test', { body: { id: device.id } })
      const failure = sent.failed[0]
      return failure
        ? { tone: 'warning', text: `${device.label} was not reached: ${failure.error}.` }
        : { tone: 'success', text: `A test notification is on its way to ${device.label}.` }
    })

  const remove = (device: PushDevice) =>
    run(async () => {
      // This device forgets too; another one is asked again the next time it opens Bazilion.
      if (device.current) await turnNotificationsOff()
      else await api(`/api/push/devices/${encodeURIComponent(device.id)}`, { method: 'DELETE' })
      return null
    })

  return (
    <SetupCard
      labelledBy="access-notifications"
      icon={<BellRing className="size-5" />}
      title="Notifications on your devices"
      description="When an Agent waits for you, ends a turn of a conversation with you or ends a schedule's run, and no Bazilion page has the focus on any device. Each device is turned on from that device, and is reached through its browser’s push service, encrypted for that browser."
      action={<Chip tone={STATE[state].tone}>{STATE[state].label}</Chip>}
    >
      <CardRow className="flex flex-wrap items-center justify-between gap-3 py-4 text-sm">
        <p className="m-0 max-w-[62ch] text-muted-foreground">{sentence(state, reach)}</p>
        {(state === 'on' || state === 'off') && (
          <span className="flex flex-wrap gap-2">
            {state === 'on' && reach === 'open' && (
              <Button variant="primary" disabled={busy} onClick={alsoClosed}>
                Also while Bazilion is closed
              </Button>
            )}
            <Button variant={state === 'on' ? 'ghost' : 'primary'} disabled={busy} onClick={toggle}>
              {state === 'on' ? 'Turn off for this device' : 'Notify this device'}
            </Button>
          </span>
        )}
      </CardRow>
      {outcome && (
        <CardRow className="py-3">
          <Notice tone={outcome.tone} role={outcome.tone === 'warning' ? 'alert' : 'status'}>
            {outcome.text}
          </Notice>
        </CardRow>
      )}
      {devices.length === 0 ? (
        <CardRow className="py-4 text-sm text-muted-foreground">
          No device is notified while Bazilion is closed. On a phone or tablet, open Bazilion
          through your private gateway, add it to the home screen, and turn notifications on from
          its menu.
        </CardRow>
      ) : (
        <CardList>
          {devices.map((device) => (
            <ListRow
              key={device.id}
              title={device.label}
              chip={
                device.lastError ? (
                  <Chip tone="warning">Not reached</Chip>
                ) : (
                  device.current && <Chip tone="success">This device</Chip>
                )
              }
              meta={
                <>
                  <span>since {when(device.createdAt)}</span>
                  <span>
                    {device.lastSentAt === null
                      ? 'not notified yet'
                      : `last notified ${when(device.lastSentAt)}`}
                  </span>
                </>
              }
              actions={
                <>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    aria-label={`Send a test notification to ${device.label}`}
                    onClick={() => test(device)}
                  >
                    Send a test
                  </Button>
                  <Button
                    variant="danger"
                    disabled={busy}
                    aria-label={`Remove ${device.label}`}
                    onClick={() => remove(device)}
                  >
                    Remove
                  </Button>
                </>
              }
            >
              {device.lastError && (
                <p className="m-0 text-sm text-muted-foreground">
                  The last notification did not go out: {device.lastError}.
                </p>
              )}
            </ListRow>
          ))}
        </CardList>
      )}
    </SetupCard>
  )
}
