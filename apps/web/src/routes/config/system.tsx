import type { BackupStatus, HealthReport, ToolsResponse, UpdateStatus } from '@bazilion/api-types'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { useState } from 'react'
import { ConfigPage } from '../../components/ConfigPage'
import {
  BackupCard,
  DeveloperCard,
  HealthCard,
  RuntimeCard,
  VersionCard,
} from '../../components/setup/SystemCards'
import { daemonClient } from '../../lib/daemon-client'
import { DEVELOPER_CARD } from '../../lib/model-requests'

const fetchSystem = createServerFn({ method: 'GET' }).handler(async () => {
  const daemon = daemonClient()
  const [health, { tools, system }, update, backup] = await Promise.all([
    daemon.get<HealthReport>('/api/health/details'),
    daemon.get<ToolsResponse>('/api/config/tools'),
    // The card says what it can without it.
    daemon.get<UpdateStatus>('/api/update').catch(() => null),
    // Without it the card still has its download.
    daemon.get<BackupStatus>('/api/backup/status').catch(() => null),
  ])
  return {
    version: health.version,
    update,
    ok: health.ok,
    problems: health.problems ?? [],
    runtime: health.shellSecurity,
    // The same words as on the Commands card, where these are set.
    commands: tools.find((tool) => tool.id === 'commands')?.state ?? null,
    backup,
    // The schedule's settings, with the other settings of the installation itself.
    backupSettings: system.find((card) => card.id === 'backup') ?? null,
    // Recording the requests sent to the model (BAZ-120).
    developerSettings: system.find((card) => card.id === DEVELOPER_CARD) ?? null,
  }
})

export const Route = createFileRoute('/config/system')({
  loader: () => fetchSystem(),
  component: SystemPage,
})

function SystemPage() {
  const {
    version,
    update,
    ok,
    problems,
    runtime,
    commands,
    backup,
    backupSettings,
    developerSettings,
  } = Route.useLoaderData()
  const router = useRouter()
  // A saved schedule starts again from what is stored now.
  const [saves, setSaves] = useState(0)
  return (
    <ConfigPage
      title="System"
      description="The installation itself: its version and updates, its health, how Agents run commands, a backup of everything, and what is sent to the model."
    >
      <VersionCard version={version} update={update} />
      <HealthCard ok={ok} problems={problems} />
      <RuntimeCard shell={runtime} state={commands} />
      <BackupCard
        key={saves}
        status={backup}
        settings={backupSettings}
        justSaved={saves > 0}
        onSaved={async () => {
          await router.invalidate({ sync: true })
          setSaves((count) => count + 1)
        }}
        // The Health card says when a scheduled backup failed, and no longer when one worked.
        onWritten={() => void router.invalidate()}
      />
      {developerSettings && (
        <DeveloperCard
          settings={developerSettings}
          onSaved={() => router.invalidate({ sync: true })}
        />
      )}
    </ConfigPage>
  )
}
