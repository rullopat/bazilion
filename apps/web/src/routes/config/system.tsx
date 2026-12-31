// Setup → System: the installation itself.

import type {
  BackupStatus,
  HealthReport,
  SystemSettingsResponse,
  UpdateStatus,
} from '@bazilion/api-types'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { Archive, HeartPulse, ListCollapse, type LucideIcon, ScanSearch, Tag } from 'lucide-react'
import { useState } from 'react'
import { ConfigDetail, ConfigPage } from '../../components/ConfigPage'
import {
  BackupCard,
  CONVERSATIONS_CARD,
  ConversationsCard,
  DeveloperCard,
  HealthCard,
  SCHEDULE,
  summarizesAhead,
  VersionCard,
} from '../../components/setup/SystemCards'
import { IconTile, OpenList, OpenRow } from '../../components/ui/parts'
import { lastBackupLabel } from '../../lib/backup'
import { daemonClient } from '../../lib/daemon-client'
import type { Tone } from '../../lib/model-facts'
import { DEVELOPER_CARD, recordsRequests } from '../../lib/model-requests'
import { useUpdateStatus } from '../../lib/update'
import { useHydrated } from '../../lib/use-resource'

const PARTS = ['version', 'health', 'backup', 'conversations', 'developer'] as const
type Part = (typeof PARTS)[number]

const isPart = (value: unknown): value is Part => (PARTS as readonly unknown[]).includes(value)

const fetchSystem = createServerFn({ method: 'GET' }).handler(async () => {
  const daemon = daemonClient()
  const [health, { system }, update, backup] = await Promise.all([
    daemon.get<HealthReport>('/api/health/details'),
    daemon.get<SystemSettingsResponse>('/api/config/system'),
    // The page says what it can without it.
    daemon.get<UpdateStatus>('/api/update').catch(() => null),
    // Without it the page still has its download.
    daemon.get<BackupStatus>('/api/backup/status').catch(() => null),
  ])
  return {
    version: health.version,
    update,
    ok: health.ok,
    problems: health.problems ?? [],
    backup,
    // The schedule's settings, with the other settings of the installation itself.
    backupSettings: system.find((card) => card.id === 'backup') ?? null,
    // When a long conversation is summarized (BAZ-163).
    conversationSettings: system.find((card) => card.id === CONVERSATIONS_CARD) ?? null,
    // Recording the requests sent to the model (BAZ-120).
    developerSettings: system.find((card) => card.id === DEVELOPER_CARD) ?? null,
  }
})

export const Route = createFileRoute('/config/system')({
  validateSearch: (search: Record<string, unknown>): { open?: Part } =>
    isPart(search.open) ? { open: search.open } : {},
  loader: () => fetchSystem(),
  // Opened, closed or gone back to: what was changed on a line's page is on its line.
  shouldReload: true,
  component: SystemPage,
})

interface Line {
  title: string
  icon: LucideIcon
  text: string
  status: { label: string; tone: Tone } | null
}

function useLines(data: Awaited<ReturnType<typeof fetchSystem>>): Record<Part, Line> {
  const update = useUpdateStatus(data.update)
  const hydrated = useHydrated()
  const { ok, problems, backup, conversationSettings, developerSettings } = data
  const latest = update?.latest ?? null
  const available = Boolean(update?.available && latest)
  const recording = developerSettings ? recordsRequests([developerSettings]) : false
  const ahead = conversationSettings ? summarizesAhead(conversationSettings) : true
  const [last] = backup?.archives ?? []
  return {
    version: {
      title: 'Version',
      icon: Tag,
      text: available ? `Bazilion ${data.version}; ${latest} is out.` : `Bazilion ${data.version}`,
      status: available
        ? { label: 'Update available', tone: 'warning' }
        : latest
          ? { label: 'Up to date', tone: 'success' }
          : null,
    },
    health: {
      title: 'Health',
      icon: HeartPulse,
      text: ok
        ? 'The Bazilion home, its database and what they hold.'
        : (problems[0] ?? 'Something is not as it should be.'),
      status: ok
        ? { label: 'Healthy', tone: 'success' }
        : { label: 'Issues found', tone: 'warning' },
    },
    backup: {
      title: 'Backup',
      icon: Archive,
      // The day it was made is said in the browser's own time zone.
      text:
        backup && backup.schedule !== 'off' && last && hydrated
          ? `The last one: ${lastBackupLabel(last)}.`
          : 'One archive of everything, by hand or on a schedule.',
      status: backup?.failure
        ? { label: 'Failed', tone: 'warning' }
        : backup && backup.schedule !== 'off'
          ? { label: SCHEDULE[backup.schedule], tone: 'success' }
          : { label: 'By hand', tone: 'neutral' },
    },
    conversations: {
      title: 'Long conversations',
      icon: ListCollapse,
      text: ahead
        ? 'Summarized between turns, before the window fills.'
        : 'Summarized when a turn fills the model’s window.',
      status: ahead
        ? { label: 'Ahead of time', tone: 'success' }
        : { label: 'When full', tone: 'neutral' },
    },
    developer: {
      title: 'Developer tools',
      icon: ScanSearch,
      text: 'How each conversation is sent to the model.',
      status: recording
        ? { label: 'Recording', tone: 'success' }
        : { label: 'Off', tone: 'neutral' },
    },
  }
}

function SystemPage() {
  const data = Route.useLoaderData()
  const { open } = Route.useSearch()
  const router = useRouter()
  const lines = useLines(data)
  // A saved schedule starts again from what is stored now.
  const [saves, setSaves] = useState(0)
  const { conversationSettings, developerSettings } = data

  if (!open) {
    return (
      <ConfigPage title="System" description="This installation.">
        <OpenList id="system-parts" title="This installation">
          {PARTS.map((part) => {
            const { title, text, status, icon: Icon } = lines[part]
            return (
              <OpenRow
                key={part}
                to="/config/system"
                open={part}
                icon={
                  <IconTile on={part !== 'developer' || status?.tone === 'success'}>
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
      </ConfigPage>
    )
  }

  return (
    <ConfigDetail
      key={open}
      back={{ to: '/config/system', label: 'System' }}
      title={lines[open].title}
    >
      {open === 'version' && <VersionCard version={data.version} update={data.update} />}
      {open === 'health' && <HealthCard ok={data.ok} problems={data.problems} />}
      {open === 'backup' && (
        <BackupCard
          key={saves}
          status={data.backup}
          settings={data.backupSettings}
          justSaved={saves > 0}
          onSaved={async () => {
            await router.invalidate({ sync: true })
            setSaves((count) => count + 1)
          }}
          // The list says when a scheduled backup failed, and no longer when one worked.
          onWritten={() => void router.invalidate()}
        />
      )}
      {open === 'conversations' && conversationSettings && (
        <ConversationsCard
          settings={conversationSettings}
          onSaved={() => router.invalidate({ sync: true })}
        />
      )}
      {open === 'developer' && developerSettings && (
        <DeveloperCard
          settings={developerSettings}
          onSaved={() => router.invalidate({ sync: true })}
        />
      )}
    </ConfigDetail>
  )
}
