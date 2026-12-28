// Setup → You and your devices: what Agents know about the operator, where they reach them, and
// the devices that open Bazilion.

import type {
  AboutYou,
  AuthenticatedOwnerResponse,
  ListSessionsResponse,
  ListTokensResponse,
  NotificationSettingsResponse,
  PushState,
  SystemSettingsResponse,
  Team,
  TelegramConfigState,
} from '@bazilion/api-types'
import { DEFAULT_WEB_PORT, isLoopbackHost } from '@bazilion/api-types'
import { ApiClientError } from '@bazilion/client'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { BellRing, Globe, KeyRound, type LucideIcon, Send, UserRound } from 'lucide-react'
import { useState } from 'react'
import { ConfigDetail, ConfigPage } from '../../components/ConfigPage'
import { AboutYouDetail } from '../../components/setup/AboutYouDetail'
import { SignedInCard } from '../../components/setup/AccessCards'
import { DeviceNotificationsCard } from '../../components/setup/DeviceNotificationsCard'
import { MAC_APP_TAILSCALE, OtherDevicesCard } from '../../components/setup/OtherDevicesCard'
import { TelegramDetail } from '../../components/setup/TelegramDetail'
import { IconTile, OpenList, OpenRow } from '../../components/ui/parts'
import { daemonClient } from '../../lib/daemon-client'
import type { Tone } from '../../lib/model-facts'
import { botState } from '../../lib/telegram-setup'
import { tokenState } from '../../lib/token-form'

const PARTS = ['about-you', 'telegram', 'notifications', 'other-devices', 'signed-in'] as const
type Part = (typeof PARTS)[number]

const isPart = (value: unknown): value is Part => (PARTS as readonly unknown[]).includes(value)

/** Before first run is settled the daemon answers only what Setup needs. */
const orNull = <T,>(answer: Promise<T>): Promise<T | null> =>
  answer.catch((error: unknown) => {
    if (error instanceof ApiClientError && error.status === 409) return null
    throw error
  })

const fetchYou = createServerFn({ method: 'GET' })
  .validator((data: { all: boolean }) => data)
  .handler(async ({ data }) => {
    const client = daemonClient()
    const [about, teams, telegram, notices, tokens, sessions, push, { system }, owner] =
      await Promise.all([
        client.get<AboutYou>('/api/about-you'),
        orNull(client.get<Team[]>('/api/teams')),
        client.get<TelegramConfigState>('/api/config/telegram'),
        orNull(client.get<NotificationSettingsResponse>('/api/notifications')),
        client.get<ListTokensResponse>(`/api/tokens${data.all ? '?includeRevoked=1' : ''}`),
        client.get<ListSessionsResponse>('/api/sessions'),
        client.get<PushState>('/api/push'),
        client.get<SystemSettingsResponse>('/api/config/system'),
        client.get<AuthenticatedOwnerResponse>('/api/auth/whoami'),
      ])
    return {
      written: about.text.trim() !== '',
      teams,
      telegram,
      telegramReady: notices?.telegramReady,
      ...tokens,
      ...sessions,
      devices: push.devices,
      // The address for other devices, with the other settings of the installation itself.
      otherDevices: system.find((card) => card.id === 'gateway') ?? null,
      address: owner.publicOrigin,
      // Whether Bazilion answers at it: the daemon says which address it honours, and this web
      // server honours one only while it listens on this computer alone (lib/address.ts).
      otherDevicesInUse:
        owner.publicOrigin !== null && isLoopbackHost(process.env.BAZILION_HOST ?? '127.0.0.1'),
      // Where this web server listens: what a gateway is put in front of.
      localAddress: `http://127.0.0.1:${process.env.BAZILION_PORT ?? DEFAULT_WEB_PORT}`,
      // This web server runs on the computer the gateway is set up on.
      macApp:
        process.platform === 'darwin' && (await import('node:fs')).existsSync(MAC_APP_TAILSCALE),
      // Whether a token has expired is counted from one clock, on the server and in the browser.
      now: Date.now(),
    }
  })

export const Route = createFileRoute('/config/you')({
  // The router parses `?all=1` into the number 1 (and would rewrite a string '1' as `"1"`).
  validateSearch: (search: Record<string, unknown>): { open?: Part; all?: 1 } => ({
    ...(isPart(search.open) ? { open: search.open } : {}),
    ...(search.all === 1 ? { all: 1 } : {}),
  }),
  loaderDeps: ({ search }) => ({ all: search.all === 1 }),
  loader: ({ deps }) => fetchYou({ data: deps }),
  // Opened, closed or gone back to: what was changed on a line's page is on its line.
  shouldReload: true,
  component: YouPage,
})

const BACK = { to: '/config/you', label: 'You and your devices' } as const

interface Line {
  title: string
  icon: LucideIcon
  text: string
  status: { label: string; tone: Tone } | null
}

const count = (n: number, one: string) => (n === 1 ? `1 ${one}` : `${n} ${one}s`)

function lines(data: Awaited<ReturnType<typeof fetchYou>>): Record<Part, Line> {
  const { written, teams, telegram, telegramReady, tokens, sessions, devices, now } = data
  const readers = teams?.filter((team) => team.readsAboutYou).length ?? 0
  const live = tokens.filter((token) => tokenState(token, now).tone !== 'neutral').length
  return {
    'about-you': {
      title: 'About you',
      icon: UserRound,
      text: written
        ? `Who you are and how you like to work${readers > 0 ? `, read by the Agents of ${count(readers, 'Team')}` : ''}.`
        : 'Nothing written yet: who you are and how you like to work.',
      status: written ? { label: 'Written', tone: 'success' } : { label: 'Empty', tone: 'neutral' },
    },
    telegram: {
      title: 'Telegram',
      icon: Send,
      text: telegram.configured
        ? 'One group, with a topic for each Agent.'
        : 'Talk to your Agents from your phone, a topic for each.',
      status: telegram.migratedChatId
        ? { label: 'Needs you', tone: 'warning' }
        : botState({
            configured: telegram.configured,
            restarting: false,
            health: null,
            ready: telegramReady,
          }),
    },
    notifications: {
      title: 'Notifications',
      icon: BellRing,
      text:
        devices.length > 0
          ? `Also while Bazilion is closed: ${devices.map((device) => device.label).join(', ')}.`
          : 'When an Agent waits for you or has finished, on the devices you choose.',
      status:
        devices.length > 0
          ? { label: count(devices.length, 'device'), tone: 'success' }
          : { label: 'Off', tone: 'neutral' },
    },
    'other-devices': {
      title: 'From other devices',
      icon: Globe,
      text: data.address ?? 'Bazilion on your phone or another computer, over your own network.',
      status: data.address
        ? data.otherDevicesInUse
          ? { label: 'On', tone: 'success' }
          : { label: 'Not in use', tone: 'warning' }
        : { label: 'This computer only', tone: 'neutral' },
    },
    'signed-in': {
      title: 'Signed in',
      icon: KeyRound,
      text: `${count(live, 'token')} and ${count(sessions.length, 'browser')}.`,
      status: null,
    },
  }
}

const GROUPS: readonly { id: string; title: string; parts: readonly Part[] }[] = [
  { id: 'you-you', title: 'You', parts: ['about-you'] },
  { id: 'you-reach', title: 'Where Agents reach you', parts: ['telegram', 'notifications'] },
  { id: 'you-devices', title: 'Devices', parts: ['other-devices', 'signed-in'] },
]

function YouPage() {
  const data = Route.useLoaderData()
  const { open, all } = Route.useSearch()
  const router = useRouter()
  // A saved address starts the card again from what is stored now.
  const [saves, setSaves] = useState(0)
  const reload = () => router.invalidate({ sync: true })
  const shown = lines(data)

  if (!open) {
    return (
      <ConfigPage
        title="You and your devices"
        description="What Agents know about you, and how you reach each other."
      >
        {GROUPS.map((group) => (
          <OpenList key={group.id} id={group.id} title={group.title}>
            {group.parts.map((part) => {
              const { title, text, status, icon: Icon } = shown[part]
              return (
                <OpenRow
                  key={part}
                  to="/config/you"
                  open={part}
                  icon={
                    <IconTile on={part === 'signed-in' || status?.tone === 'success'}>
                      <Icon className="size-5" />
                    </IconTile>
                  }
                  title={title}
                  text={text}
                  status={status}
                />
              )
            })}
          </OpenList>
        ))}
      </ConfigPage>
    )
  }

  const page = (children: React.ReactNode, description?: string) => (
    <ConfigDetail key={open} back={BACK} title={shown[open].title} description={description}>
      {children}
    </ConfigDetail>
  )
  switch (open) {
    case 'about-you':
      return page(<AboutYouDetail teams={data.teams} />)
    case 'telegram':
      return page(
        <TelegramDetail stored={data.telegram} />,
        'Connect one forum-supergroup bot with one topic per Agent, so conversations stay reachable from your phone.',
      )
    case 'notifications':
      return page(<DeviceNotificationsCard devices={data.devices} onChanged={reload} />)
    case 'other-devices':
      return page(
        data.otherDevices && (
          <OtherDevicesCard
            key={saves}
            settings={data.otherDevices}
            inUse={data.otherDevicesInUse}
            localAddress={data.localAddress}
            macApp={data.macApp}
            justSaved={saves > 0}
            onSaved={async () => {
              await reload()
              setSaves((times) => times + 1)
            }}
          />
        ),
      )
    case 'signed-in':
      return page(
        <SignedInCard
          tokens={data.tokens}
          sessions={data.sessions}
          includeRevoked={all === 1}
          now={data.now}
          onMinted={reload}
          onRevoked={async (signedOut) => {
            // Revoking what this browser signed in with signs it out.
            if (signedOut) window.location.assign('/login')
            else await reload()
          }}
        />,
        'Everything that can open Bazilion. The bootstrap token, in ~/.bazilion/auth.json, is the one the CLI on this computer uses: it can be replaced, not revoked.',
      )
  }
}
